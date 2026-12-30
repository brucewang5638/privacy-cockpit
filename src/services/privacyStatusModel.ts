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
        detail: `你选了独立线路，但测到的 IP ${params.lastTestedIp} 与「${params.sameIpAccounts.join('、')}」相同。`,
      };
    }
    return {
      state: 'shared_normal',
      label: '普通模式 · 共用出口',
      tone: 'info',
      detail: `测到的 IP ${params.lastTestedIp} 与「${params.sameIpAccounts.join('、')}」相同。共用线路时这是正常的。`,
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
      ? '已保存代理。松松连通后，还需确认 AI 软件是否用了这个代理。'
      : '还没设置专用代理，或没看到软件的实际连接。',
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
  primaryAction:
    | 'connect_info'
    | 'scan'
    | 'review_mcp'
    | 'verify_hook'
    | 'preview_fixes'
    | 'open_history'
    | 'open_network'
    | 'rescan';
  pillLabel: string;
  pillTone: TopbarPillTone;
  rows: PrivacyOverviewRowState[];
}

export type DualSelfTestStatus =
  | 'idle'
  | 'passed'
  | 'timeout'
  | 'error'
  | 'false_positive'
  | 'missed_block';

export interface DualSelfTestEvaluation {
  status: DualSelfTestStatus;
  passed: boolean;
  label: string;
  detail: string;
}

/**
 * Evaluates BOTH synthetic-secret AND benign-prompt hook self-test results strictly.
 * Timeout (`timedOut` / `exitCode == null`) or script crash (`exitCode === 1`) or
 * benign false positive (`exitCode === 2`) MUST NEVER be reported as passed.
 */
export function evaluateDualSelfTest(
  secretRes: { blocked: boolean; timedOut: boolean; exitCode?: number | null; message?: string } | null | undefined,
  benignRes: { blocked: boolean; timedOut: boolean; exitCode?: number | null; message?: string } | null | undefined,
  apiKeyRuleAction: 'block' | 'warn' | 'off' = 'block',
): DualSelfTestEvaluation {
  if (!secretRes || !benignRes) {
    return {
      status: 'idle',
      passed: false,
      label: '未完成演练',
      detail: '尚未同时完成敏感样例与普通消息两项测试。',
    };
  }
  if (secretRes.timedOut || benignRes.timedOut || secretRes.exitCode == null || benignRes.exitCode == null) {
    return {
      status: 'timeout',
      passed: false,
      label: '超时，未完成',
      detail: '有测试超时或没返回结果，请重试。',
    };
  }
  if (secretRes.exitCode === 1 || benignRes.exitCode === 1) {
    return {
      status: 'error',
      passed: false,
      label: '脚本错误，未完成',
      detail: '检查程序出错（代码 1），请检查规则和运行环境。',
    };
  }
  if (benignRes.blocked || benignRes.exitCode === 2) {
    return {
      status: 'false_positive',
      passed: false,
      label: '普通消息被误拦',
      detail: '普通消息被误拦，请检查规则和例外。',
    };
  }
  const secretShouldBlock = apiKeyRuleAction === 'block';
  if (secretShouldBlock && !secretRes.blocked && secretRes.exitCode !== 2) {
    return {
      status: 'missed_block',
      passed: false,
      label: '未拦截敏感样例',
      detail: `已设为拦截，但假密钥仍被放行（代码 ${secretRes.exitCode}）。`,
    };
  }
  if (!secretShouldBlock && benignRes.exitCode === 0) {
    return {
      status: 'passed',
      passed: true,
      label: '按当前规则放行',
      detail: `当前设置为「${apiKeyRuleAction === 'off' ? '关闭' : '提示并放行'}」，消息会原样发出。`,
    };
  }
  if (secretRes.exitCode === 2 && benignRes.exitCode === 0) {
    return {
      status: 'passed',
      passed: true,
      label: '仅本地自测通过',
      detail: '本机测试已拦下假密钥、放行普通消息。还需在 AI 软件中确认。',
    };
  }
  return {
    status: 'error',
    passed: false,
    label: '结果异常，未完成',
    detail: `收到非预期退出码（敏感=${secretRes.exitCode}，普通=${benignRes.exitCode}）。`,
  };
}

export interface EvaluatePrivacyOverviewInput {
  backendConnected: boolean;
  scanned: boolean;
  selectedAgent: PlatformId | 'all';
  hookInstalled: boolean;
  hookOtherCount: number;
  hookParseError: boolean;
  hookSelfTestPassed: boolean;
  hookSelfTestStatus?: DualSelfTestStatus;
  hookClientVerified: boolean;
  hookVerificationStale: boolean;
  hookSupported: boolean;
  workspaceSelected: boolean;
  exposedFilesCount: number;
  fileUnreadableEntries?: number;
  fileCheckFailed?: boolean;
  fileTruncated?: boolean;
  fileDepthLimited?: boolean;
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
  proxyConfigured?: boolean;
  networkObservedConnections: number;
  /** True ONLY when live observation proved traffic actually exited through the configured proxy. */
  networkObservedViaProxy?: boolean;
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
      detail: '这里只能预览。请在桌面应用中检查本机风险。',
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

  const isCodexScope = input.selectedAgent === 'codex';
  const isClaudeScope = input.selectedAgent === 'claude_manager';
  const isUnsupportedScope =
    input.selectedAgent !== 'all' && !isCodexScope && !isClaudeScope;
  // Strict isolation: NEVER let Claude's permissions.deny bleed into Codex or unsupported agents!
  const effectiveClaudeDeny = !isCodexScope && !isUnsupportedScope && input.claudeDenyConfigured;
  const fileScanIncomplete =
    Boolean(input.fileCheckFailed) ||
    (input.fileUnreadableEntries ?? 0) > 0 ||
    Boolean(input.fileTruncated) ||
    Boolean(input.fileDepthLimited);

  // Row 1: Pre-send DLP hook
  const selfTestLabelSuffix =
    input.hookSelfTestStatus === 'false_positive'
      ? '（本地演练出现误拦）'
      : input.hookSelfTestStatus === 'timeout'
        ? '（本地演练超时未完成）'
        : input.hookSelfTestStatus === 'error'
          ? '（本地演练脚本报错）'
          : input.hookSelfTestStatus === 'missed_block'
            ? '（本地演练未拦截敏感样例）'
            : '';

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
          evidence: `${scopeName} 设置文件格式有误，请检查后重试。`,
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
        : input.hookSelfTestStatus === 'false_positive'
          ? {
              id: 'prompt_hook',
              title: '发送前检查',
              evidence: '普通消息被误拦。请检查防泄密规则和例外。',
              statusLabel: '演练误拦',
              tone: 'risk',
              actionLabel: '看依据',
            }
          : input.hookSelfTestStatus === 'timeout' || input.hookSelfTestStatus === 'error' || input.hookSelfTestStatus === 'missed_block'
            ? {
                id: 'prompt_hook',
                title: '发送前检查',
                evidence: `已添加检查规则，但最近一次本地演练未通过${selfTestLabelSuffix}。`,
                statusLabel: '演练未通过',
                tone: 'warning',
                actionLabel: '看依据',
              }
            : input.hookVerificationStale
              ? {
                  id: 'prompt_hook',
                  title: '发送前检查',
                  evidence: '规则或检查程序已变动，请重新确认。',
                  statusLabel: '已过期',
                  tone: 'warning',
                  actionLabel: '重新验证',
                }
              : input.hookClientVerified
                ? {
                    id: 'prompt_hook',
                    title: '发送前检查',
                    evidence: `已添加检查规则${input.hookOtherCount > 0 ? `（保留原有 ${input.hookOtherCount} 条）` : ''}。你已手动确认，松松未自动验证。`,
                    statusLabel: '用户已确认',
                    tone: 'safe',
                    actionLabel: '看依据',
                  }
                : {
                    id: 'prompt_hook',
                    title: '发送前检查',
                    evidence: input.hookSelfTestPassed
                      ? `仅本地自测通过，仍需在 ${scopeName} 内确认并复测。`
                      : `已添加检查规则${input.hookOtherCount > 0 ? `（保留原有 ${input.hookOtherCount} 条）` : ''}，仍需在 ${scopeName} 内确认并复测。`,
                    statusLabel: '待验证',
                    tone: 'warning',
                    actionLabel: '看依据',
                  };

  // Row 2: Sensitive file access (strictly per-agent, surfaces truncated/depthLimited/unreadable)
  const fileRow: PrivacyOverviewRowState = isUnsupportedScope
    ? {
        id: 'file_access',
        title: '敏感文件访问',
        evidence: '这个软件暂时无法自动检查文件读取限制。',
        statusLabel: '不支持',
        tone: 'muted',
        actionLabel: '看范围',
      }
    : !input.workspaceSelected
      ? {
          id: 'file_access',
          title: '敏感文件访问',
          evidence: effectiveClaudeDeny
            ? '已限制 Claude 读取文件。选一个项目，才能检查其中的文件。'
            : '请先选择要检查的项目目录。',
          statusLabel: effectiveClaudeDeny ? '部分核对' : '未选项目',
          tone: effectiveClaudeDeny ? 'info' : 'muted',
          actionLabel: '选项目',
        }
      : input.exposedFilesCount > 0
        ? {
            id: 'file_access',
            title: '敏感文件访问',
            evidence: `发现 ${input.exposedFilesCount} 个敏感文件缺少读取限制${fileScanIncomplete ? '，且部分目录未扫完' : ''}。`,
            statusLabel: '有缺口',
            tone: 'risk',
            actionLabel: '看范围',
          }
        : fileScanIncomplete
          ? {
              id: 'file_access',
              title: '敏感文件访问',
              evidence: `部分目录${input.fileUnreadableEntries ? `（${input.fileUnreadableEntries} 项不可读）` : ''}${input.fileTruncated ? '超出数量上限' : ''}${input.fileDepthLimited ? '超出扫描深度' : ''}，检查不全。`,
              statusLabel: '检查不全',
              tone: 'warning',
              actionLabel: '看范围',
            }
          : input.codexIgnorePresent && !effectiveClaudeDeny
            ? {
                id: 'file_access',
                title: '敏感文件访问',
                evidence: '已找到 .codexignore。它只提示忽略文件，无法确认是否阻止了读取。',
                statusLabel: '仅有提示',
                tone: 'muted',
                actionLabel: '看范围',
              }
            : effectiveClaudeDeny
              ? {
                  id: 'file_access',
                  title: '敏感文件访问',
                  evidence: '已限制 Claude 的 Read 工具，终端或 MCP 仍可能读取文件。',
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
  const telemetryRow: PrivacyOverviewRowState = isUnsupportedScope
    ? {
        id: 'telemetry',
        title: '可选数据上报',
        evidence: '当前所选客户端暂未接入遥测开关读取适配器。',
        statusLabel: '不支持',
        tone: 'muted',
        actionLabel: '看范围',
      }
    : input.telemetryTotal === 0
      ? {
          id: 'telemetry',
          title: '可选数据上报',
          evidence: '没找到可检查的上报设置。',
          statusLabel: '未知',
          tone: 'muted',
          actionLabel: '查看设置',
        }
      : input.telemetryHardened === input.telemetryTotal
        ? {
            id: 'telemetry',
            title: '可选数据上报',
            evidence: `已关闭 ${input.telemetryHardened}/${input.telemetryTotal} 项。与 AI 对话仍需联网。`,
            statusLabel: '已配置',
            tone: 'info',
            actionLabel: '查看设置',
          }
        : input.telemetryHardened > 0
          ? {
              id: 'telemetry',
              title: '可选数据上报',
              evidence: `已关闭 ${input.telemetryHardened}/${input.telemetryTotal} 项，其余开关仍然开启。`,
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

  // Row 4: MCP permissions (NEVER turn green "已检查" if unscanned or unreadable or 0 configs!)
  const mcpRow: PrivacyOverviewRowState = !input.mcpScanned
    ? {
        id: 'mcp',
        title: 'MCP 插件权限',
        evidence: '尚未完成本机 MCP 配置只读扫描。',
        statusLabel: '未检查',
        tone: 'muted',
        actionLabel: '去检查',
      }
    : input.mcpUnreadableCount > 0 && input.mcpHighRiskCount > 0
      ? {
          id: 'mcp',
          title: 'MCP 插件权限',
          evidence: `发现 ${input.mcpHighRiskCount} 个高权限工具，另有 ${input.mcpUnreadableCount} 份设置读不到。`,
          statusLabel: '存在风险且不全',
          tone: 'risk',
          actionLabel: '查看原因',
        }
      : input.mcpUnreadableCount > 0
        ? {
            id: 'mcp',
            title: 'MCP 插件权限',
            evidence: `已检查 ${input.mcpConfigCount} 份设置，另有 ${input.mcpUnreadableCount} 份读不到。`,
            statusLabel: '检查不全',
            tone: 'warning',
            actionLabel: '查看原因',
          }
        : input.mcpHighRiskCount > 0
          ? {
              id: 'mcp',
              title: 'MCP 插件权限',
              evidence: `有 ${input.mcpHighRiskCount} 个工具明文保存了密钥或能读取过多目录。这不代表它们已访问文件。`,
              statusLabel: '存在风险',
              tone: 'risk',
              actionLabel: '查看权限',
            }
          : input.mcpMediumRiskCount > 0
            ? {
                id: 'mcp',
                title: 'MCP 插件权限',
                evidence: `已查 ${input.mcpConfigCount} 份设置，有 ${input.mcpMediumRiskCount} 个工具可用终端或远程连接。`,
                statusLabel: '需留意',
                tone: 'warning',
                actionLabel: '查看权限',
              }
            : input.mcpConfigCount === 0
              ? {
                  id: 'mcp',
                  title: 'MCP 插件权限',
                  evidence: '没找到 MCP 设置，无法检查工具权限。',
                  statusLabel: '未检测到配置',
                  tone: 'muted',
                  actionLabel: '看明细',
                }
              : {
                  id: 'mcp',
                  title: 'MCP 插件权限',
                  evidence: `已查 ${input.mcpConfigCount} 份设置，未发现明文密钥或过宽的目录权限。`,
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
            evidence: '还没检查这个软件的网络连接。',
            statusLabel: '未知',
            tone: 'muted',
            actionLabel: '去检查',
          }
        : input.networkObservedConnections === 0
          ? {
              id: 'network',
              title: '网络出站',
              evidence: '检查时没有正在使用的连接，无法确认网络出口。',
              statusLabel: '未发现连接',
              tone: 'muted',
              actionLabel: '去检查',
            }
          : {
              id: 'network',
              title: '网络出站',
              evidence: `看到 ${input.networkObservedConnections} 条本机连接，无法确认公网 IP。`,
              statusLabel: '发现连接',
              tone: 'info',
              actionLabel: '去检查',
            };

  const rows = [hookRow, fileRow, telemetryRow, mcpRow, networkRow];

  // Determine single top conclusion & primary CTA following spec priority order
  if (!input.scanned) {
    return {
      headline: '可以先检查本机设置。检查不会修改配置。',
      detail: '松松只读取设置、工具权限和项目规则。',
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
      detail: '请到「设置 → 备份与恢复」查看文件差异。',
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
      primaryAction: 'open_network',
      pillLabel: '存在冲突',
      pillTone: 'risk',
      rows,
    };
  }
  if (input.mcpHighRiskCount > 0) {
    return {
      headline: `发现 ${input.mcpHighRiskCount} 个插件权限较高。`,
      detail: '先停用不需要的插件，再缩小其他插件能访问的范围。',
      primaryLabel: '查看处理步骤',
      primaryAction: 'review_mcp',
      pillLabel: `${input.mcpHighRiskCount} 项高风险`,
      pillTone: 'risk',
      rows,
    };
  }
  if (
    input.hookSupported &&
    input.hookInstalled &&
    (input.hookSelfTestStatus === 'false_positive' ||
      input.hookSelfTestStatus === 'timeout' ||
      input.hookSelfTestStatus === 'error' ||
      input.hookSelfTestStatus === 'missed_block')
  ) {
    return {
      headline:
        input.hookSelfTestStatus === 'false_positive'
          ? '本地演练发现普通消息被误拦。'
          : '发送前检查的本地演练未通过。',
      detail: hookRow.evidence,
      primaryLabel: '查看演练结果',
      primaryAction: 'verify_hook',
      pillLabel: input.hookSelfTestStatus === 'false_positive' ? '演练误拦' : '演练未通过',
      pillTone: input.hookSelfTestStatus === 'false_positive' ? 'risk' : 'warning',
      rows,
    };
  }
  if (input.hookSupported && input.hookInstalled && input.hookVerificationStale) {
    return {
      headline: '规则已更新，先前的用户确认已过期。',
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
        ? '本机自测通过。请在软件中检查规则，再用假密钥测试。'
        : '设置已保存。请先在本机自测，再到软件里确认拦截效果。',
      primaryLabel: '查看验证步骤',
      primaryAction: 'verify_hook',
      pillLabel: '待验证',
      pillTone: 'warning',
      rows,
    };
  }
  if (!input.mcpScanned || input.mcpUnreadableCount > 0 || input.hookParseError || fileScanIncomplete) {
    return {
      headline: '部分配置尚未扫描或无法读取，当前检查不全。',
      detail: '有些设置没查完。展开对应项目查看原因。',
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
      detail: '先查看要改的文件。确认后才会备份并修改。',
      primaryLabel: '预览改动',
      primaryAction: 'preview_fixes',
      pillLabel: '待配置',
      pillTone: 'warning',
      rows,
    };
  }
  if (input.telemetryHardened < input.telemetryTotal && !isUnsupportedScope) {
    return {
      headline: '当前客户端仍有可选数据上报设置未关闭。',
      detail: telemetryRow.evidence, primaryLabel: '预览改动', primaryAction: 'preview_fixes',
      pillLabel: '上报待核对', pillTone: 'warning', rows,
    };
  }
  if (input.proxyConfigured && !input.networkObservedConnections) {
    return {
      headline: '已配置代理，尚未确认客户端实际连接。',
      detail: networkRow.evidence, primaryLabel: '查看网络', primaryAction: 'open_network',
      pillLabel: '代理待验证', pillTone: 'warning', rows,
    };
  }
  return {
    headline: '在已检查的范围内，暂未发现需处理的问题。',
    detail: '部分状态还不确定。切换软件或网络后请重新检查。',
    primaryLabel: '重新检查',
    primaryAction: 'rescan',
    pillLabel: input.hookSupported && input.hookClientVerified ? '用户已确认' : '待验证',
    pillTone: input.hookSupported && input.hookClientVerified ? 'safe' : 'muted',
    rows,
  };
}

/**
 * P1-3 Unified Protection Model (evolves CapabilityStatus without parallel systems).
 * Strictly separates:
 * - `configState`: whether protection rule/setting is written locally
 * - `executionOutcome`: outcome of the latest change attempt
 * - `evidenceSource`: where current proof comes from (never treats `configured` as `verified`)
 */
export type ProtectionConfigState = 'configured' | 'unconfigured' | 'partial' | 'unsupported';

export type ProtectionExecutionOutcome =
  | 'written'
  | 'already_matched'
  | 'skipped'
  | 'blocked'
  | 'failed'
  | 'conflict'
  | 'not_run';

export type ProtectionEvidenceSource = 'live_probe' | 'self_test' | 'file_read' | 'cache' | 'none';

export type ProtectionDimensionId =
  | 'sending'
  | 'files_plugins'
  | 'telemetry'
  | 'network'
  | 'fingerprint';

export interface ProtectionDimensionSnapshot {
  id: ProtectionDimensionId;
  label: string;
  capabilityStatus: CapabilityStatus;
  configState: ProtectionConfigState;
  executionOutcome: ProtectionExecutionOutcome;
  evidenceSource: ProtectionEvidenceSource;
  evidenceSummary: string;
  checkedAt: number | null;
  reversible: boolean;
  conflictCount: number;
  verifiedInClient: boolean;
}

export function buildUnifiedProtectionDimensions(
  input: EvaluatePrivacyOverviewInput,
  meta?: {
    checkedAt?: number | null;
    lastExecutionOutcome?: Partial<Record<ProtectionDimensionId, ProtectionExecutionOutcome>>;
    fingerprintSupported?: boolean;
    fingerprintConfigured?: boolean;
    fingerprintMatched?: boolean;
    fingerprintConflict?: boolean;
  },
): ProtectionDimensionSnapshot[] {
  const checkedAt = meta?.checkedAt ?? null;
  const outcomes = meta?.lastExecutionOutcome ?? {};

  // 1. 发送内容（Pre-send DLP Hook）
  const sendingConfig: ProtectionConfigState = !input.hookSupported
    ? 'unsupported'
    : input.hookInstalled
      ? input.hookParseError
        ? 'partial'
        : 'configured'
      : 'unconfigured';
  const sendingVerified = Boolean(
    input.hookSupported &&
      input.hookInstalled &&
      input.hookClientVerified &&
      !input.hookVerificationStale &&
      !input.hookParseError &&
      input.hookSelfTestStatus !== 'error' &&
      input.hookSelfTestStatus !== 'timeout' &&
      input.hookSelfTestStatus !== 'missed_block' &&
      input.hookSelfTestStatus !== 'false_positive',
  );
  const sendingCap: CapabilityStatus = !input.hookSupported
    ? 'unsupported'
    : input.hookParseError || input.hookSelfTestStatus === 'false_positive'
      ? 'risk'
      : sendingVerified
        ? 'verified'
        : input.hookInstalled
          ? input.hookSelfTestPassed
            ? 'partial'
            : 'configured'
          : 'unverified';
  const sendingSource: ProtectionEvidenceSource = sendingVerified
    ? 'live_probe'
    : input.hookSelfTestStatus && input.hookSelfTestStatus !== 'idle'
      ? 'self_test'
      : input.hookInstalled || input.hookParseError
        ? 'file_read'
        : 'none';
  const sendingSummary = !input.hookSupported
    ? '当前客户端不支持自动发送前拦截，请使用主动粘贴检查。'
    : sendingVerified
      ? '规则已安装且已在客户端完成验证。'
      : input.hookInstalled && input.hookSelfTestPassed
        ? '本机自测已通过，尚待在真实客户端确认拦截效果（未视为已验证）。'
        : input.hookInstalled
          ? '规则已写入，但尚未验证实际拦截效果。'
          : '尚未配置发送前检查规则。';

  // 2. 文件与插件（File guard + MCP audit）
  const filesConfig: ProtectionConfigState =
    input.exposedFilesCount === 0 && input.mcpHighRiskCount === 0 && (input.claudeDenyConfigured || input.codexIgnorePresent || input.mcpScanned)
      ? 'configured'
      : input.exposedFilesCount > 0 || input.mcpHighRiskCount > 0 || (input.fileUnreadableEntries ?? 0) > 0 || input.mcpUnreadableCount > 0
        ? 'partial'
        : 'unconfigured';
  const filesCap: CapabilityStatus =
    input.mcpHighRiskCount > 0 || input.exposedFilesCount > 0
      ? 'risk'
      : input.fileCheckFailed || (input.fileUnreadableEntries ?? 0) > 0 || input.mcpUnreadableCount > 0 || input.fileTruncated || input.fileDepthLimited || !input.mcpScanned
        ? 'partial'
        : input.workspaceSelected && (input.claudeDenyConfigured || input.codexIgnorePresent)
          ? 'configured'
          : 'unverified';
  const filesSummary =
    input.mcpHighRiskCount > 0
      ? `发现 ${input.mcpHighRiskCount} 项高风险插件或配置。`
      : input.exposedFilesCount > 0
        ? `当前项目有 ${input.exposedFilesCount} 个敏感文件缺少读取限制规则。`
        : !input.mcpScanned || input.fileCheckFailed
          ? '文件与插件检查尚未完成，无法确认完整状态。'
          : '已完成本地静态扫描；需以客户端实际读取行为为准。';

  // 3. 数据上报（Telemetry switches）
  const telemetryConfig: ProtectionConfigState =
    input.telemetryTotal === 0
      ? 'unsupported'
      : input.telemetryHardened >= input.telemetryTotal
        ? 'configured'
        : input.telemetryHardened > 0
          ? 'partial'
          : 'unconfigured';
  const telemetryCap: CapabilityStatus =
    input.telemetryTotal === 0
      ? 'na'
      : input.telemetryHardened >= input.telemetryTotal
        ? 'configured'
        : 'partial';
  const telemetrySummary =
    input.telemetryTotal === 0
      ? '当前范围未检测到可控的数据上报开关。'
      : `已关闭 ${input.telemetryHardened}/${input.telemetryTotal} 项可选上报开关（仅代表本机配置）。`;

  // 4. 网络连接（Proxy / egress observation）
  const networkConflictCount = input.networkPolicyConflictCount + input.networkUnsupportedSocksCount;
  const networkConfig: ProtectionConfigState = input.networkUnsupportedSocksCount > 0
    ? 'unsupported'
    : input.proxyConfigured
      ? networkConflictCount > 0
        ? 'partial'
        : 'configured'
      : 'unconfigured';
  const networkViaProxyVerified = Boolean(
    input.proxyConfigured &&
      input.networkObserved &&
      input.networkObservedConnections > 0 &&
      input.networkObservedViaProxy === true,
  );
  const networkCap: CapabilityStatus =
    networkConflictCount > 0
      ? 'risk'
      : networkViaProxyVerified
        ? 'verified'
        : input.proxyConfigured && input.networkObserved && input.networkObservedConnections > 0
          ? 'partial'
          : input.proxyConfigured
            ? 'configured'
            : input.networkObserved
              ? 'partial'
              : 'unverified';
  const networkSource: ProtectionEvidenceSource =
    input.networkObserved && input.networkObservedConnections > 0
      ? 'live_probe'
      : input.proxyConfigured
        ? 'file_read'
        : 'none';
  const networkSummary =
    input.networkUnsupportedSocksCount > 0
      ? '检测到不支持的 SOCKS5 代理协议。'
      : input.networkPolicyConflictCount > 0
        ? `检测到 ${input.networkPolicyConflictCount} 项出口策略冲突。`
        : networkViaProxyVerified
          ? `已证实 ${input.networkObservedConnections} 条客户端连接经由所配置代理出口。`
          : input.proxyConfigured && input.networkObservedConnections > 0
            ? `观测到 ${input.networkObservedConnections} 条本机连接，但尚未证实经过所配置代理出口（未视为已验证）。`
            : input.proxyConfigured
              ? '代理已配置，但尚未观测到客户端真实连接证据。'
              : '未配置独立代理，当前跟随系统网络。';

  // 5. 设备编号（Application-level software fingerprint）
  const fpSupported = meta?.fingerprintSupported ?? false;
  const fpConfigured = meta?.fingerprintConfigured ?? false;
  const fpMatched = meta?.fingerprintMatched ?? false;
  const fpConflict = meta?.fingerprintConflict ?? false;
  const fpConfig: ProtectionConfigState = !fpSupported
    ? 'unsupported'
    : fpConfigured
      ? fpMatched
        ? 'configured'
        : 'partial'
      : 'unconfigured';
  const fpCap: CapabilityStatus = !fpSupported
    ? 'unsupported'
    : fpConflict
      ? 'risk'
      : fpMatched
        ? 'configured'
        : fpConfigured
          ? 'partial'
          : 'unverified';
  const fpSummary = !fpSupported
    ? '当前客户端暂不支持应用层软件编号写入。'
    : fpConflict
      ? '检测到本机设备编号与档案预期不一致，请重新核对。'
      : fpMatched
        ? '本机软件配置文件已核对一致；客户端是否已重新读取需重启后确认。'
        : fpConfigured
          ? '已分配账号编号档案，但尚未确认已写入本机配置。'
          : '未启用按账号写入软件设备编号。';

  return [
    {
      id: 'sending',
      label: '发送内容',
      capabilityStatus: sendingCap,
      configState: sendingConfig,
      executionOutcome: outcomes.sending ?? (input.hasPartialRestoreConflict ? 'conflict' : 'not_run'),
      evidenceSource: sendingSource,
      evidenceSummary: sendingSummary,
      checkedAt,
      reversible: true,
      conflictCount: input.hasPartialRestoreConflict ? 1 : 0,
      verifiedInClient: sendingVerified,
    },
    {
      id: 'files_plugins',
      label: '文件与插件',
      capabilityStatus: filesCap,
      configState: filesConfig,
      executionOutcome: outcomes.files_plugins ?? 'not_run',
      evidenceSource: input.mcpScanned || input.workspaceSelected ? 'file_read' : 'none',
      evidenceSummary: filesSummary,
      checkedAt,
      reversible: true,
      conflictCount: input.hasPartialRestoreConflict ? 1 : 0,
      verifiedInClient: false,
    },
    {
      id: 'telemetry',
      label: '数据上报',
      capabilityStatus: telemetryCap,
      configState: telemetryConfig,
      executionOutcome: outcomes.telemetry ?? 'not_run',
      evidenceSource: input.telemetryTotal > 0 ? 'file_read' : 'none',
      evidenceSummary: telemetrySummary,
      checkedAt,
      reversible: true,
      conflictCount: 0,
      verifiedInClient: false,
    },
    {
      id: 'network',
      label: '网络连接',
      capabilityStatus: networkCap,
      configState: networkConfig,
      executionOutcome: outcomes.network ?? 'not_run',
      evidenceSource: networkSource,
      evidenceSummary: networkSummary,
      checkedAt,
      reversible: true,
      conflictCount: networkConflictCount,
      verifiedInClient: networkViaProxyVerified,
    },
    {
      id: 'fingerprint',
      label: '设备编号',
      capabilityStatus: fpCap,
      configState: fpConfig,
      executionOutcome: outcomes.fingerprint ?? 'not_run',
      evidenceSource: fpMatched || fpConflict ? 'file_read' : 'none',
      evidenceSummary: fpSummary,
      checkedAt,
      reversible: true,
      conflictCount: fpConflict ? 1 : 0,
      verifiedInClient: false,
    },
  ];
}
