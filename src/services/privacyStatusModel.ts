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
