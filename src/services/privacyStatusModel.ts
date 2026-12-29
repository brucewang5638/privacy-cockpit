import type { PlatformId } from '../types/platform';

/**
 * Strict 8-state privacy capability model.
 * Rule: `not_implemented` and `unverified` must NEVER be conflated.
 */
export type CapabilityStatus =
  | 'verified'
  | 'configured'
  | 'partial'
  | 'risk'
  | 'unverified'
  | 'not_implemented'
  | 'unsupported'
  | 'na';

export type StatusTone = 'safe' | 'info' | 'warning' | 'risk' | 'muted';

export const CAPABILITY_STATUS_META: Record<
  CapabilityStatus,
  { label: string; tone: StatusTone }
> = {
  verified: { label: '已验证', tone: 'safe' },
  configured: { label: '已配置', tone: 'info' },
  partial: { label: '部分生效', tone: 'warning' },
  risk: { label: '存在风险', tone: 'risk' },
  unverified: { label: '未验证', tone: 'muted' },
  not_implemented: { label: '尚未实现', tone: 'muted' },
  unsupported: { label: '当前客户端不支持', tone: 'risk' },
  na: { label: '不适用', tone: 'muted' },
};

export type TopbarPillTone = 'risk' | 'warning' | 'muted' | 'safe';

export interface TopbarPillState {
  label: string;
  tone: TopbarPillTone;
  priority: 1 | 2 | 3 | 4 | 5 | 6;
}

/**
 * Exact 6-priority topbar pill resolver (NO 0-100 percentage scores!).
 * Green ("保护就绪") is strictly forbidden unless backendConnected && !expired
 * && highRisk === 0 && pending === 0 && allRequiredVerified.
 */
export function computePrivacyPillStatus(input: {
  scanned: boolean;
  backendConnected: boolean;
  expired?: boolean;
  highRiskCount: number;
  pendingCount: number;
  partialCount: number;
  unverifiedCount: number;
  allRequiredVerified: boolean;
}): TopbarPillState {
  if (!input.scanned) {
    return { label: '尚未检查', tone: 'muted', priority: 6 };
  }
  if (input.highRiskCount > 0) {
    return { label: `${input.highRiskCount} 项高风险`, tone: 'risk', priority: 1 };
  }
  if (input.pendingCount > 0) {
    return { label: `${input.pendingCount} 项待处理`, tone: 'warning', priority: 2 };
  }
  if (input.partialCount > 0) {
    return { label: '部分保护', tone: 'warning', priority: 3 };
  }
  if (!input.backendConnected || input.expired || input.unverifiedCount > 0) {
    return { label: '待验证', tone: 'muted', priority: 4 };
  }
  if (input.allRequiredVerified) {
    return { label: '保护就绪', tone: 'safe', priority: 5 };
  }
  return { label: '尚未检查', tone: 'muted', priority: 6 };
}

export type NetworkPolicyMode = 'standard' | 'dedicated_egress';

export type NetworkAlertTone = 'info' | 'risk' | 'muted' | 'safe';

export interface NetworkEvaluationResult {
  state:
    | 'shared_normal'
    | 'policy_conflict'
    | 'proxy_unreachable'
    | 'unsupported_scheme'
    | 'saved_unverified'
    | 'verified_match';
  label: string;
  tone: NetworkAlertTone;
  detail: string;
}

export function isSocksProxyUrl(url: string): boolean {
  const lower = url.trim().toLowerCase();
  return lower.startsWith('socks://') || lower.startsWith('socks5://') || lower.startsWith('socks4://');
}

export function platformSupportsSocks5(platformId: PlatformId): boolean {
  return platformId !== 'claude_manager';
}

/**
 * Exact 6-state Network Policy Evaluator.
 * Never treats different proxy URLs as proof of different egress IPs.
 */
export function evaluateAccountNetworkStatus(params: {
  platformId: PlatformId;
  policy: NetworkPolicyMode;
  useCustomProxy: boolean;
  proxyUrl: string;
  lastTestedIp?: string;
  lastTestOk?: boolean;
  lastTestError?: string;
  sameIpAccounts: string[];
  clientConnectionVerified?: boolean;
}): NetworkEvaluationResult {
  const trimmedUrl = params.proxyUrl.trim();

  if (params.useCustomProxy && trimmedUrl && !platformSupportsSocks5(params.platformId) && isSocksProxyUrl(trimmedUrl)) {
    return {
      state: 'unsupported_scheme',
      label: '配置异常 · 不支持 SOCKS5',
      tone: 'risk',
      detail: 'Claude Code 官方不支持 SOCKS 代理，请改用 http:// 或 https:// 代理。',
    };
  }

  if (params.useCustomProxy && trimmedUrl && params.lastTestOk === false) {
    return {
      state: 'proxy_unreachable',
      label: '配置异常 · 代理不可用',
      tone: 'risk',
      detail: params.lastTestError || '代理连通性测试失败，请核对地址与端口。',
    };
  }

  if (params.sameIpAccounts.length > 0 && params.lastTestedIp) {
    if (params.policy === 'dedicated_egress') {
      return {
        state: 'policy_conflict',
        label: '策略冲突 · 出口相同',
        tone: 'risk',
        detail: `你设置了「独立出口」策略，但实测出口 ${params.lastTestedIp} 与「${params.sameIpAccounts.join('、')}」相同。`,
      };
    }
    return {
      state: 'shared_normal',
      label: '普通模式 · 共用出口',
      tone: 'info',
      detail: `当前实测出口 ${params.lastTestedIp} 与「${params.sameIpAccounts.join('、')}」相同；普通模式下属正常信息提示，不判定为安全风险。`,
    };
  }

  if (params.clientConnectionVerified) {
    return {
      state: 'verified_match',
      label: '本次验证通过',
      tone: 'safe',
      detail: '已观测到客户端本次连接符合当前网络策略。',
    };
  }

  return {
    state: 'saved_unverified',
    label: trimmedUrl ? '已保存 · 未验证客户端连接' : '未验证实际出口',
    tone: 'muted',
    detail: trimmedUrl
      ? '代理地址已保存；仅测通松松自身不代表客户端实际连接已走该代理（且需留意 VS Code/Electron 进程复用）。'
      : '尚未配置专属代理或未观测实际客户端连接。',
  };
}

export type OverviewRowTone = 'safe' | 'info' | 'warning' | 'risk' | 'muted';

export interface PrivacyOverviewRowState {
  id: 'prompt_hook' | 'file_access' | 'telemetry' | 'mcp' | 'network';
  title: string;
  evidence: string;
  statusLabel: string;
  tone: OverviewRowTone;
  actionLabel: string;
}

export interface PrivacyOverviewConclusion {
  headline: string;
  detail: string;
  primaryLabel: string;
  primaryAction: 'connect_info' | 'scan' | 'review_mcp' | 'verify_hook' | 'preview_fixes' | 'open_history' | 'rescan';
  pillLabel: string;
  pillTone: TopbarPillTone;
  rows: PrivacyOverviewRowState[];
}

export interface EvaluatePrivacyOverviewInput {
  backendConnected: boolean;
  scanned: boolean;
  selectedAgent: PlatformId | 'all';
  hookInstalled: boolean;
  hookOtherCount: number;
  hookParseError: boolean;
  hookSelfTestPassed: boolean;
  hookClientVerified: boolean;
  hookVerificationStale: boolean;
  hookSupported: boolean;
  workspaceSelected: boolean;
  exposedFilesCount: number;
  claudeDenyConfigured: boolean;
  codexIgnorePresent: boolean;
  telemetryTotal: number;
  telemetryHardened: number;
  mcpScanned: boolean;
  mcpConfigCount: number;
  mcpUnreadableCount: number;
  mcpHighRiskCount: number;
  mcpMediumRiskCount: number;
  networkObserved: boolean;
  networkObservedConnections: number;
  networkPolicyConflictCount: number;
  networkUnsupportedSocksCount: number;
  hasPartialRestoreConflict: boolean;
  conflictSummary?: string;
}

/**
 * Single source of truth for topbar pill, overview conclusion banner, and 5 compact rows.
 * Never outputs green "已保护" / "保护就绪" without live desktop evidence & client verification.
 */
export function evaluatePrivacyOverview(input: EvaluatePrivacyOverviewInput): PrivacyOverviewConclusion {
  const scopeName =
    input.selectedAgent === 'codex'
      ? 'Codex'
      : input.selectedAgent === 'claude_manager'
        ? 'Claude Code'
        : '本机';

  if (!input.backendConnected) {
    return {
      headline: '未连接桌面端，无法确认本机保护状态。',
      detail: '可以浏览说明与规则样式，但松松不会在未连接时推断风险数量、网络状态或保护结论。',
      primaryLabel: '查看连接说明',
      primaryAction: 'connect_info',
      pillLabel: '未连接桌面端',
      pillTone: 'muted',
      rows: [
        { id: 'prompt_hook', title: '发送前检查', evidence: '需连接桌面端读取本机钩子状态。', statusLabel: '未知', tone: 'muted', actionLabel: '查看说明' },
        { id: 'file_access', title: '敏感文件访问', evidence: '需连接桌面端读取项目与拒绝规则。', statusLabel: '未知', tone: 'muted', actionLabel: '查看说明' },
        { id: 'telemetry', title: '可选数据上报', evidence: '需连接桌面端读取客户端配置文件。', statusLabel: '未知', tone: 'muted', actionLabel: '查看说明' },
        { id: 'mcp', title: 'MCP 插件权限', evidence: '需连接桌面端读取本机插件配置。', statusLabel: '未知', tone: 'muted', actionLabel: '查看说明' },
        { id: 'network', title: '网络出站', evidence: '未连接桌面端，无法读取本机网络。', statusLabel: '未知', tone: 'muted', actionLabel: '去查看' },
      ],
    };
  }

  // Row 1: Pre-send DLP hook
  const hookRow: PrivacyOverviewRowState = !input.hookSupported
    ? {
        id: 'prompt_hook',
        title: '发送前检查',
        evidence: '当前所选客户端暂不支持自动挂载发送前检查。',
        statusLabel: '不支持',
        tone: 'muted',
        actionLabel: '看范围',
      }
    : input.hookParseError
      ? {
          id: 'prompt_hook',
          title: '发送前检查',
          evidence: `${scopeName} 配置文件格式异常，无法确认当前检查状态。`,
          statusLabel: '检查不全',
          tone: 'warning',
          actionLabel: '看原因',
        }
      : !input.hookInstalled
        ? {
            id: 'prompt_hook',
            title: '发送前检查',
            evidence: `${scopeName} 尚未登记松松发送前检查。`,
            statusLabel: '未开启',
            tone: 'muted',
            actionLabel: '预览改动',
          }
        : input.hookVerificationStale
          ? {
              id: 'prompt_hook',
              title: '发送前检查',
              evidence: '规则或脚本已更新，先前的客户端验证结果已过期。',
              statusLabel: '已过期',
              tone: 'warning',
              actionLabel: '重新验证',
            }
          : input.hookClientVerified
            ? {
                id: 'prompt_hook',
                title: '发送前检查',
                evidence: `已登记脚本${input.hookOtherCount > 0 ? `（保留原有 ${input.hookOtherCount} 条）` : ''}，并已记录客户端验证。`,
                statusLabel: '已确认',
                tone: 'safe',
                actionLabel: '看依据',
              }
            : {
                id: 'prompt_hook',
                title: '发送前检查',
                evidence: input.hookSelfTestPassed
                  ? `脚本自测已通过，仍需在 ${scopeName} 内确认并复测。`
                  : `已登记脚本${input.hookOtherCount > 0 ? `（保留原有 ${input.hookOtherCount} 条）` : ''}，仍需在 ${scopeName} 内确认并复测。`,
                statusLabel: '待验证',
                tone: 'warning',
                actionLabel: '看依据',
              };

  // Row 2: Sensitive file access
  const fileRow: PrivacyOverviewRowState = !input.workspaceSelected
    ? {
        id: 'file_access',
        title: '敏感文件访问',
        evidence: input.claudeDenyConfigured
          ? '已配置 Claude 读取拒绝规则；未选择项目目录，无法检查项目文件。'
          : '尚未选择项目目录（不会把用户主目录当作项目目录）。',
        statusLabel: input.claudeDenyConfigured ? '部分核对' : '未选项目',
        tone: input.claudeDenyConfigured ? 'info' : 'muted',
        actionLabel: '选项目',
      }
    : input.exposedFilesCount > 0
      ? {
          id: 'file_access',
          title: '敏感文件访问',
          evidence: `发现 ${input.exposedFilesCount} 个未受读取拒绝规则覆盖的敏感文件。`,
          statusLabel: '有缺口',
          tone: 'risk',
          actionLabel: '看范围',
        }
      : input.codexIgnorePresent && !input.claudeDenyConfigured
        ? {
            id: 'file_access',
            title: '敏感文件访问',
            evidence: '已找到一份项目忽略说明（.codexignore），尚未验证硬读取限制。',
            statusLabel: '仅有提示',
            tone: 'muted',
            actionLabel: '看范围',
          }
        : input.claudeDenyConfigured
          ? {
              id: 'file_access',
              title: '敏感文件访问',
              evidence: '已写入 Claude 内置 Read 拒绝规则（不保证覆盖终端或 MCP）。',
              statusLabel: '已配置',
              tone: 'info',
              actionLabel: '看范围',
            }
          : {
              id: 'file_access',
              title: '敏感文件访问',
              evidence: '未配置敏感文件读取限制。',
              statusLabel: '未开启',
              tone: 'muted',
              actionLabel: '看范围',
            };

  // Row 3: Optional telemetry
  const telemetryRow: PrivacyOverviewRowState =
    input.telemetryTotal === 0
      ? {
          id: 'telemetry',
          title: '可选数据上报',
          evidence: '当前范围内未检测到可核对的官方上报配置文件。',
          statusLabel: '未知',
          tone: 'muted',
          actionLabel: '查看设置',
        }
      : input.telemetryHardened === input.telemetryTotal
        ? {
            id: 'telemetry',
            title: '可选数据上报',
            evidence: `已核对 ${input.telemetryHardened}/${input.telemetryTotal} 项开关为关闭（模型请求仍需联网）。`,
            statusLabel: '已配置',
            tone: 'info',
            actionLabel: '查看设置',
          }
        : input.telemetryHardened > 0
          ? {
              id: 'telemetry',
              title: '可选数据上报',
              evidence: `已确认 ${input.telemetryHardened}/${input.telemetryTotal} 项关闭，其余上报设置尚未关闭。`,
              statusLabel: '部分核对',
              tone: 'info',
              actionLabel: '查看设置',
            }
          : {
              id: 'telemetry',
              title: '可选数据上报',
              evidence: `检测到 ${input.telemetryTotal} 项默认/未关闭的可选上报设置。`,
              statusLabel: '未关闭',
              tone: 'muted',
              actionLabel: '查看设置',
            };

  // Row 4: MCP permissions
  const mcpRow: PrivacyOverviewRowState = !input.mcpScanned
    ? {
        id: 'mcp',
        title: 'MCP 插件权限',
        evidence: '尚未完成本机 MCP 配置只读扫描。',
        statusLabel: '未检查',
        tone: 'muted',
        actionLabel: '去检查',
      }
    : input.mcpUnreadableCount > 0
      ? {
          id: 'mcp',
          title: 'MCP 插件权限',
          evidence: `已检查 ${input.mcpConfigCount} 份配置，另有 ${input.mcpUnreadableCount} 份无法读取或解析。`,
          statusLabel: '检查不全',
          tone: 'warning',
          actionLabel: '查看原因',
        }
      : input.mcpHighRiskCount > 0
        ? {
            id: 'mcp',
            title: 'MCP 插件权限',
            evidence: `发现 ${input.mcpHighRiskCount} 个插件含明文凭据或过宽目录授权（仅代表权限，非已访问）。`,
            statusLabel: '存在风险',
            tone: 'risk',
            actionLabel: '查看权限',
          }
        : input.mcpMediumRiskCount > 0
          ? {
              id: 'mcp',
              title: 'MCP 插件权限',
              evidence: `已检查 ${input.mcpConfigCount} 份配置，有 ${input.mcpMediumRiskCount} 个插件含终端或远程接入提醒。`,
              statusLabel: '需留意',
              tone: 'warning',
              actionLabel: '查看权限',
            }
          : {
              id: 'mcp',
              title: 'MCP 插件权限',
              evidence: `已检查 ${input.mcpConfigCount} 份配置，暂未发现明文密钥或过宽目录授权。`,
              statusLabel: '暂未见风险',
              tone: 'info',
              actionLabel: '看明细',
            };

  // Row 5: Network egress
  const networkRow: PrivacyOverviewRowState =
    input.networkUnsupportedSocksCount > 0 || input.networkPolicyConflictCount > 0
      ? {
          id: 'network',
          title: '网络出站',
          evidence:
            input.networkUnsupportedSocksCount > 0
              ? `${input.networkUnsupportedSocksCount} 个 Claude Code 账号误配了不支持的 SOCKS 代理。`
              : `${input.networkPolicyConflictCount} 个设为独立出口的账号实测出口相同。`,
          statusLabel: '配置冲突',
          tone: 'risk',
          actionLabel: '去检查',
        }
      : !input.networkObserved
        ? {
            id: 'network',
            title: '网络出站',
            evidence: '尚未对当前客户端做本机连接观测。',
            statusLabel: '未知',
            tone: 'muted',
            actionLabel: '去检查',
          }
        : input.networkObservedConnections === 0
          ? {
              id: 'network',
              title: '网络出站',
              evidence: '采样时未观测到活跃 TCP 连接，暂时无法判断实际出口。',
              statusLabel: '未观测到',
              tone: 'muted',
              actionLabel: '去检查',
            }
          : {
              id: 'network',
              title: '网络出站',
              evidence: `已观测到 ${input.networkObservedConnections} 条本机连接线索（不代表完整公网出口）。`,
              statusLabel: '已观测线索',
              tone: 'info',
              actionLabel: '去检查',
            };

  const rows = [hookRow, fileRow, telemetryRow, mcpRow, networkRow];

  // Determine single top conclusion & primary CTA following spec priority order
  if (!input.scanned) {
    return {
      headline: '可以先检查本机设置。检查不会修改配置。',
      detail: '松松会只读读取所选范围的设置、插件权限与项目边界。',
      primaryLabel: '检查本机',
      primaryAction: 'scan',
      pillLabel: '尚未检查',
      pillTone: 'muted',
      rows,
    };
  }
  if (input.hasPartialRestoreConflict) {
    return {
      headline: input.conflictSummary || '上次恢复有冲突，松松保留了后来手工修改的内容。',
      detail: '请到「操作与恢复」逐文件查看差异并决定是否继续处理。',
      primaryLabel: '查看差异',
      primaryAction: 'open_history',
      pillLabel: '恢复待核对',
      pillTone: 'warning',
      rows,
    };
  }
  if (input.networkUnsupportedSocksCount > 0 || input.networkPolicyConflictCount > 0) {
    return {
      headline: '发现网络配置冲突，建议先核对账号代理设置。',
      detail: networkRow.evidence,
      primaryLabel: '去检查网络',
      primaryAction: 'scan',
      pillLabel: '存在冲突',
      pillTone: 'risk',
      rows,
    };
  }
  if (input.mcpHighRiskCount > 0) {
    return {
      headline: `发现 ${input.mcpHighRiskCount} 个高权限 MCP 插件，建议核对它是否需要这些权限。`,
      detail: '此处区分“被授予权限”与“曾经访问”，绝不回显密钥值。',
      primaryLabel: '查看权限',
      primaryAction: 'review_mcp',
      pillLabel: `${input.mcpHighRiskCount} 项高风险`,
      pillTone: 'risk',
      rows,
    };
  }
  if (input.hookSupported && input.hookInstalled && input.hookVerificationStale) {
    return {
      headline: '规则已更新，先前的验证结果已过期。',
      detail: `请在 ${scopeName} 内重新审查并用无害样例验证。`,
      primaryLabel: '重新验证',
      primaryAction: 'verify_hook',
      pillLabel: '验证已过期',
      pillTone: 'warning',
      rows,
    };
  }
  if (input.hookSupported && input.hookInstalled && !input.hookClientVerified) {
    return {
      headline: `还需在 ${scopeName} 确认发送前检查。`,
      detail: input.hookSelfTestPassed
        ? '脚本自测已通过。请在客户端审查这条规则，再用无害样例验证。'
        : '已写入配置，但脚本自测与客户端实际拦截都尚未完成验证。',
      primaryLabel: '查看验证步骤',
      primaryAction: 'verify_hook',
      pillLabel: '待验证',
      pillTone: 'warning',
      rows,
    };
  }
  if (input.mcpUnreadableCount > 0 || input.hookParseError) {
    return {
      headline: '部分配置无法读取或解析，当前检查不全。',
      detail: '松松不会把读不到的配置算作“无风险”。请展开对应项查看原因。',
      primaryLabel: '重新检查',
      primaryAction: 'rescan',
      pillLabel: '检查不全',
      pillTone: 'warning',
      rows,
    };
  }
  if (input.exposedFilesCount > 0) {
    return {
      headline: `当前项目有 ${input.exposedFilesCount} 个敏感文件缺少读取限制规则。`,
      detail: '可先预览改动影响范围，确认后再写入配置。',
      primaryLabel: '预览改动',
      primaryAction: 'preview_fixes',
      pillLabel: `${input.exposedFilesCount} 项缺口`,
      pillTone: 'warning',
      rows,
    };
  }
  if (input.hookSupported && !input.hookInstalled) {
    return {
      headline: `还未为 ${scopeName} 配置发送前检查。`,
      detail: '可先预览将修改的文件清单；确认后才会写入并逐文件备份。',
      primaryLabel: '预览改动',
      primaryAction: 'preview_fixes',
      pillLabel: '待配置',
      pillTone: 'warning',
      rows,
    };
  }
  return {
    headline: '在已检查的范围内，暂未发现需处理的问题。',
    detail: '未观测的运行态项仍保持未知，切换客户端或网络后请重新检查。',
    primaryLabel: '重新检查',
    primaryAction: 'rescan',
    pillLabel: input.hookClientVerified ? '已检查' : '待验证',
    pillTone: input.hookClientVerified ? 'safe' : 'muted',
    rows,
  };
}
