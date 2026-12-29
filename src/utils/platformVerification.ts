import type { PlatformId } from '../types/platform';

export type AgentVerificationStatus = 'verified' | 'community_unverified';

/**
 * Objective end-to-end verification truth.
 * Independent of user-customized drag-and-drop primary ordering in useAgentTreeStore.
 */
export const VERIFIED_AGENT_IDS: ReadonlySet<PlatformId> = new Set<PlatformId>([
  'claude_manager',
  'codex',
  'antigravity',
  'antigravity_ide',
]);

export interface AgentVerificationInfo {
  status: AgentVerificationStatus;
  isVerified: boolean;
  compactLabel: string;
  pillLabel: string;
  tooltip: string;
  bannerTitle: string;
  bannerDetail: string;
}

const VERIFIED_INFO: AgentVerificationInfo = {
  status: 'verified',
  isVerified: true,
  compactLabel: '已验证',
  pillLabel: '已验证',
  tooltip: '主力支持平台，已完成端到端实测验证',
  bannerTitle: '',
  bannerDetail: '',
};

const COMMUNITY_UNVERIFIED_INFO: AgentVerificationInfo = {
  status: 'community_unverified',
  isVerified: false,
  compactLabel: '待社区验证',
  pillLabel: '待社区验证',
  tooltip:
    '除 Claude、Codex、Antigravity 三个主力外，其余平台尚未完成实测验证，需要社区共同验证与反馈',
  bannerTitle: '待社区验证',
  bannerDetail:
    '目前仅 Claude、Codex、Antigravity 三个主力 Agent 已完成端到端实测验证；其余平台已提供适配入口但暂未逐一实测，实际读取、切换、防护与日志解析效果欢迎社区验证并反馈。',
};

export function isAgentVerified(platformId: PlatformId | string): boolean {
  return VERIFIED_AGENT_IDS.has(platformId as PlatformId);
}

export function getAgentVerification(platformId: PlatformId | string): AgentVerificationInfo {
  return isAgentVerified(platformId) ? VERIFIED_INFO : COMMUNITY_UNVERIFIED_INFO;
}
