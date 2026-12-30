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
  compactLabel: '未验证',
  pillLabel: '未验证',
  tooltip:
    '未做过实测验证，暂不清楚实际表现与可用情况。目前仅 Claude、Codex、Antigravity 已实测验证。',
  bannerTitle: '该平台未做过实测验证',
  bannerDetail:
    '目前仅对 Claude、Codex、Antigravity 做过完整实测；该平台我们暂未验证过，不确定实际读取、切号、防护或统计是否可用，请谨慎使用。',
};

export function isAgentVerified(platformId: PlatformId | string): boolean {
  return VERIFIED_AGENT_IDS.has(platformId as PlatformId);
}

export function getAgentVerification(platformId: PlatformId | string): AgentVerificationInfo {
  return isAgentVerified(platformId) ? VERIFIED_INFO : COMMUNITY_UNVERIFIED_INFO;
}
