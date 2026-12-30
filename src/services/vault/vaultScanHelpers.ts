import type { PlatformId } from '../../types/platform';
import type { DiscoveredToolSource, ExtractedAccountCandidate } from './vaultTypes';

export const VAULT_SOURCE_CATEGORY_ORDER = [
  { key: 'desktop_app', label: '本机 App', icon: 'app' },
  { key: 'cli', label: 'CLI', icon: 'cli' },
  { key: 'ide_extension', label: '插件扩展', icon: 'ext' },
  { key: 'migration_tool', label: '第三方工具', icon: 'tool' },
] as const;

export type VaultSourceCategoryKey = (typeof VAULT_SOURCE_CATEGORY_ORDER)[number]['key'];
export type VaultScanTabKey = 'all' | VaultSourceCategoryKey;

export interface CandidatePeerSource {
  id: string;
  sourceId: string;
  sourceName: string;
  category: VaultSourceCategoryKey;
  categoryLabel: string;
  status: ExtractedAccountCandidate['status'];
}

export interface CandidateDedupInfo {
  dedupKey: string;
  groupSize: number;
  isPrimaryInGroup: boolean;
  isCrossSourceDuplicate: boolean;
  primaryCandidateId: string;
  primarySourceName: string;
  primaryCategory: VaultSourceCategoryKey;
  primaryCategoryLabel: string;
  peerSources: CandidatePeerSource[];
}

export interface AnnotatedCandidate {
  item: ExtractedAccountCandidate;
  dedup: CandidateDedupInfo;
}

export interface ThirdPartyToolGroup {
  sourceId: string;
  displayName: string;
  subtitle: string;
  items: AnnotatedCandidate[];
  accountCount: number;
  providerCount: number;
  detected: boolean;
  missingDefaultDb: boolean;
}

export interface MergedAccountSource {
  candidate: ExtractedAccountCandidate;
  category: VaultSourceCategoryKey;
  categoryLabel: string;
  badgeLabel: string;
}

export interface MergedAccountCandidate {
  /** Stable dedupKey identifying this unique account/provider across sources. */
  accountKey: string;
  /** Normalized platformId (`antigravity_ide` unified into `antigravity`). */
  platformId: string;
  kind: 'account' | 'provider';
  label: string;
  detail: string;
  status: ExtractedAccountCandidate['status'];
  reason: string;
  hasApiKey: boolean;
  primaryCandidate: ExtractedAccountCandidate;
  /** All sources where this account was found, ordered: desktop_app -> cli -> ide_extension -> migration_tool. */
  sources: MergedAccountSource[];
}

export interface AgentAccountGroup {
  platformId: string;
  items: MergedAccountCandidate[];
}

const CATEGORY_RANK: Record<VaultSourceCategoryKey, number> = {
  desktop_app: 0,
  cli: 1,
  ide_extension: 2,
  migration_tool: 3,
};

const CATEGORY_LABEL: Record<VaultSourceCategoryKey, string> = {
  desktop_app: '本机 App',
  cli: 'CLI',
  ide_extension: '插件扩展',
  migration_tool: '第三方工具',
};

const STATUS_PRIORITY: Record<ExtractedAccountCandidate['status'], number> = {
  new: 0,
  conflict: 1,
  needs_auth: 2,
  duplicate: 3,
};

const CANONICAL_AGENT_ORDER: readonly string[] = [
  'codex',
  'claude_manager',
  'antigravity',
  'cursor',
  'github-copilot',
  'windsurf',
  'kiro',
  'gemini_desktop',
  'codebuddy',
  'codebuddy_cn',
  'qoder',
  'qoder_cn',
  'trae',
  'trae_cn',
  'trae_solo',
  'trae_solo_cn',
  'workbuddy',
  'workbuddy_ai',
  'minimaxcode',
  'zed',
  'zcode',
  't3code',
  'grok',
];

const KNOWN_SHARED_AUTH_FILES = [
  'auth.json',
  '.credentials.json',
  '.claude.json',
  'state.vscdb',
  'tencent-cloud.coding-copilot.info',
];

const PLACEHOLDER_LABEL_RE = /待导入识别|点击导入提取/;

const THIRD_PARTY_META: Record<string, { displayName: string; subtitle: string; order: number }> = {
  cc_switch: {
    displayName: 'CC Switch',
    subtitle: '含 Key 的 Codex / Claude 配置直接导入到「账号列表」（可切换生效与配出口 IP）；无 Key 或 Gemini 配置存入「自定义供应商」',
    order: 0,
  },
  agy_tools: {
    displayName: 'Antigravity Tools',
    subtitle: 'Antigravity 官方账号索引，直接导入到「账号列表」',
    order: 1,
  },
};

export function matchesAgentScope(
  scopeAgent: PlatformId | 'all',
  platformId: string,
): boolean {
  if (scopeAgent === 'all') return true;
  if (scopeAgent === platformId) return true;
  if (scopeAgent === 'antigravity' && platformId === 'antigravity_ide') return true;
  if (scopeAgent === 'antigravity_ide' && platformId === 'antigravity') return true;
  return false;
}

function normalizePlatformForDedup(platformId: string): string {
  const norm = platformId.trim().toLowerCase();
  if (norm === 'antigravity_ide') return 'antigravity';
  return norm;
}

function isPlaceholderCandidateLabel(label: string): boolean {
  return PLACEHOLDER_LABEL_RE.test(label);
}

export function formatSourceBadgeLabel(source: ExtractedAccountCandidate): string {
  if (source.category === 'migration_tool') {
    if (source.sourceId === 'cc_switch') return 'CC Switch';
    if (source.sourceId === 'agy_tools') return 'Antigravity Tools';
    return source.sourceName;
  }
  if (source.category === 'desktop_app') {
    return source.sourceId === 'antigravity_ide' ? 'App · IDE' : '本机 App';
  }
  if (source.category === 'cli') return 'CLI';
  if (source.category === 'ide_extension') return '插件扩展';
  return source.sourceName;
}

export function getCandidateDedupKey(item: ExtractedAccountCandidate): string {
  const normPlatform = normalizePlatformForDedup(item.platformId);
  const trimmedLabel = item.label.trim().toLowerCase();

  if (item.kind === 'provider') {
    return `provider::${normPlatform}::${trimmedLabel}`;
  }

  if (trimmedLabel && !isPlaceholderCandidateLabel(item.label)) {
    return `account::${normPlatform}::${trimmedLabel}`;
  }

  const rawPath = item.sourcePath?.trim();
  if (rawPath) {
    const normalizedPath = rawPath.replace(/\\/g, '/').toLowerCase();
    const isSharedAuthFile = KNOWN_SHARED_AUTH_FILES.some(
      (suffix) => normalizedPath === suffix || normalizedPath.endsWith(`/${suffix}`),
    );
    if (isSharedAuthFile) {
      return `account-path::${normPlatform}::${normalizedPath}`;
    }
  }

  return `unique::${item.id}`;
}

function comparePrimaryCandidate(
  a: { item: ExtractedAccountCandidate; index: number },
  b: { item: ExtractedAccountCandidate; index: number },
): number {
  const statusDiff =
    (STATUS_PRIORITY[a.item.status] ?? 9) - (STATUS_PRIORITY[b.item.status] ?? 9);
  if (statusDiff !== 0) return statusDiff;

  const catDiff =
    (CATEGORY_RANK[a.item.category] ?? 9) - (CATEGORY_RANK[b.item.category] ?? 9);
  if (catDiff !== 0) return catDiff;

  const phA = isPlaceholderCandidateLabel(a.item.label) ? 1 : 0;
  const phB = isPlaceholderCandidateLabel(b.item.label) ? 1 : 0;
  if (phA !== phB) return phA - phB;

  return a.index - b.index;
}

export function annotateCrossSourceDuplicates(
  items: ExtractedAccountCandidate[],
): AnnotatedCandidate[] {
  const groups = new Map<string, Array<{ item: ExtractedAccountCandidate; index: number }>>();

  items.forEach((item, index) => {
    const key = getCandidateDedupKey(item);
    const list = groups.get(key);
    if (list) list.push({ item, index });
    else groups.set(key, [{ item, index }]);
  });

  const primaryByKey = new Map<string, ExtractedAccountCandidate>();
  for (const [key, members] of groups.entries()) {
    const sorted = [...members].sort(comparePrimaryCandidate);
    primaryByKey.set(key, sorted[0].item);
  }

  return items.map((item) => {
    const dedupKey = getCandidateDedupKey(item);
    const members = groups.get(dedupKey) ?? [{ item, index: 0 }];
    const primary = primaryByKey.get(dedupKey) ?? item;
    const isPrimaryInGroup = primary.id === item.id;
    const groupSize = members.length;

    const peerSources: CandidatePeerSource[] = members
      .filter((m) => m.item.id !== item.id)
      .map((m) => ({
        id: m.item.id,
        sourceId: m.item.sourceId,
        sourceName: m.item.sourceName,
        category: m.item.category,
        categoryLabel: CATEGORY_LABEL[m.item.category] ?? m.item.category,
        status: m.item.status,
      }));

    return {
      item,
      dedup: {
        dedupKey,
        groupSize,
        isPrimaryInGroup,
        isCrossSourceDuplicate: groupSize > 1 && !isPrimaryInGroup,
        primaryCandidateId: primary.id,
        primarySourceName: primary.sourceName,
        primaryCategory: primary.category,
        primaryCategoryLabel: CATEGORY_LABEL[primary.category] ?? primary.category,
        peerSources,
      },
    };
  });
}

export function mergeCandidatesByAccount(
  items: ExtractedAccountCandidate[],
): MergedAccountCandidate[] {
  const annotated = annotateCrossSourceDuplicates(items);
  const grouped = new Map<string, AnnotatedCandidate[]>();
  const order: string[] = [];

  for (const entry of annotated) {
    const key = entry.dedup.dedupKey;
    const list = grouped.get(key);
    if (list) {
      list.push(entry);
    } else {
      grouped.set(key, [entry]);
      order.push(key);
    }
  }

  return order.map((accountKey) => {
    const members = grouped.get(accountKey)!;
    const primaryEntry = members.find((m) => m.dedup.isPrimaryInGroup) ?? members[0];
    const primaryCandidate = primaryEntry.item;

    const sortedMembers = [...members].sort((a, b) => {
      const catDiff =
        (CATEGORY_RANK[a.item.category] ?? 9) - (CATEGORY_RANK[b.item.category] ?? 9);
      if (catDiff !== 0) return catDiff;
      return a.item.sourceName.localeCompare(b.item.sourceName);
    });

    const sources: MergedAccountSource[] = sortedMembers.map((m) => ({
      candidate: m.item,
      category: m.item.category,
      categoryLabel: CATEGORY_LABEL[m.item.category] ?? m.item.category,
      badgeLabel: formatSourceBadgeLabel(m.item),
    }));

    const nonPlaceholderLabel = !isPlaceholderCandidateLabel(primaryCandidate.label)
      ? primaryCandidate.label
      : sortedMembers.find((m) => !isPlaceholderCandidateLabel(m.item.label))?.item.label;

    const label = nonPlaceholderLabel || primaryCandidate.label;
    const kind: 'account' | 'provider' = sources.some((s) => s.candidate.kind === 'account')
      ? 'account'
      : 'provider';
    const hasApiKey = sources.some((s) => s.candidate.hasApiKey);
    const detail =
      primaryCandidate.detail ||
      sortedMembers.find((m) => m.item.detail.trim().length > 0)?.item.detail ||
      '';

    return {
      accountKey,
      platformId: normalizePlatformForDedup(primaryCandidate.platformId),
      kind,
      label,
      detail,
      status: primaryCandidate.status,
      reason: primaryCandidate.reason,
      hasApiKey,
      primaryCandidate,
      sources,
    };
  });
}

export function filterPendingMergedAccounts(
  merged: MergedAccountCandidate[],
): { pending: MergedAccountCandidate[]; hiddenImportedCount: number } {
  const pending = merged.filter(
    (entry) =>
      entry.status !== 'duplicate' &&
      !entry.sources.some((s) => s.candidate.status === 'duplicate'),
  );
  return {
    pending,
    hiddenImportedCount: merged.length - pending.length,
  };
}

export function filterMergedByTab(
  merged: MergedAccountCandidate[],
  tab: VaultScanTabKey,
  toolFilter = 'all',
): MergedAccountCandidate[] {
  if (tab === 'all') return merged;
  if (tab === 'migration_tool' && toolFilter !== 'all') {
    return merged.filter((entry) =>
      entry.sources.some(
        (s) => s.category === 'migration_tool' && s.candidate.sourceId === toolFilter,
      ),
    );
  }
  return merged.filter((entry) => entry.sources.some((s) => s.category === tab));
}

export function resolveCandidateForScope(
  merged: MergedAccountCandidate,
  tab: VaultScanTabKey,
  toolFilter = 'all',
): ExtractedAccountCandidate {
  if (tab === 'all') return merged.primaryCandidate;

  const matching = merged.sources.filter((s) => {
    if (s.category !== tab) return false;
    if (tab === 'migration_tool' && toolFilter !== 'all') {
      return s.candidate.sourceId === toolFilter;
    }
    return true;
  });

  if (matching.length === 0) return merged.primaryCandidate;

  const best = [...matching].sort((a, b) => {
    const statusDiff =
      (STATUS_PRIORITY[a.candidate.status] ?? 9) - (STATUS_PRIORITY[b.candidate.status] ?? 9);
    if (statusDiff !== 0) return statusDiff;
    return (CATEGORY_RANK[a.category] ?? 9) - (CATEGORY_RANK[b.category] ?? 9);
  })[0];

  return best.candidate;
}

export function resolveStatusForScope(
  merged: MergedAccountCandidate,
  tab: VaultScanTabKey,
  toolFilter = 'all',
): ExtractedAccountCandidate['status'] {
  return resolveCandidateForScope(merged, tab, toolFilter).status;
}

export function groupMergedByAgent(merged: MergedAccountCandidate[]): AgentAccountGroup[] {
  const byPlatform = new Map<string, MergedAccountCandidate[]>();
  for (const entry of merged) {
    const list = byPlatform.get(entry.platformId);
    if (list) list.push(entry);
    else byPlatform.set(entry.platformId, [entry]);
  }

  const orderIndex = (pid: string) => {
    const idx = CANONICAL_AGENT_ORDER.indexOf(pid);
    return idx === -1 ? 999 : idx;
  };

  return Array.from(byPlatform.entries())
    .map(([platformId, items]) => ({ platformId, items }))
    .sort((a, b) => {
      const diff = orderIndex(a.platformId) - orderIndex(b.platformId);
      if (diff !== 0) return diff;
      return a.platformId.localeCompare(b.platformId);
    });
}

export function defaultSelectedAccountKeys(merged: MergedAccountCandidate[]): Set<string> {
  return new Set(
    merged.filter((entry) => entry.status === 'new').map((entry) => entry.accountKey),
  );
}

export function selectNewAccountKeysForScope(
  merged: MergedAccountCandidate[],
  tab: VaultScanTabKey,
  toolFilter = 'all',
): Set<string> {
  const scoped = filterMergedByTab(merged, tab, toolFilter);
  return new Set(
    scoped
      .filter((entry) => resolveStatusForScope(entry, tab, toolFilter) === 'new')
      .map((entry) => entry.accountKey),
  );
}

export function groupAndOrderCandidates(
  items: ExtractedAccountCandidate[],
  scopeAgent: PlatformId | 'all',
): Array<{
  key: VaultSourceCategoryKey;
  label: string;
  icon: 'app' | 'cli' | 'ext' | 'tool';
  items: ExtractedAccountCandidate[];
}> {
  const scoped = items.filter((item) => matchesAgentScope(scopeAgent, item.platformId));
  return VAULT_SOURCE_CATEGORY_ORDER.map((cat) => ({
    ...cat,
    items: scoped.filter((item) => item.category === cat.key),
  })).filter((group) => group.items.length > 0);
}

export function defaultSelectedCandidateIds(
  items: ExtractedAccountCandidate[],
): Set<string> {
  const annotated = annotateCrossSourceDuplicates(items);
  return new Set(
    annotated
      .filter((entry) => entry.item.status === 'new' && entry.dedup.isPrimaryInGroup)
      .map((entry) => entry.item.id),
  );
}

export function selectNewIdsForTab(
  annotated: AnnotatedCandidate[],
  tab: VaultScanTabKey,
  toolFilter = 'all',
): Set<string> {
  const filtered = annotated.filter((entry) => {
    if (tab !== 'all' && entry.item.category !== tab) return false;
    if (tab === 'migration_tool' && toolFilter !== 'all' && entry.item.sourceId !== toolFilter) {
      return false;
    }
    return entry.item.status === 'new';
  });

  const chosenByKey = new Map<string, AnnotatedCandidate>();
  for (const entry of filtered) {
    const key = entry.dedup.dedupKey;
    const existing = chosenByKey.get(key);
    if (!existing) {
      chosenByKey.set(key, entry);
      continue;
    }
    if (!existing.dedup.isPrimaryInGroup && entry.dedup.isPrimaryInGroup) {
      chosenByKey.set(key, entry);
    }
  }

  return new Set(Array.from(chosenByKey.values()).map((entry) => entry.item.id));
}

export function isCcSwitchMissingDbWarning(warning: string): boolean {
  return warning.includes('cc-switch.db');
}

export function groupThirdPartyTools(
  annotated: AnnotatedCandidate[],
  detectedSources: DiscoveredToolSource[],
  warnings: string[],
): ThirdPartyToolGroup[] {
  const hasCcMissingDbWarning = warnings.some(isCcSwitchMissingDbWarning);
  const groupMap = new Map<
    string,
    { sourceName: string; items: AnnotatedCandidate[]; detected: boolean }
  >();

  for (const entry of annotated) {
    if (entry.item.category !== 'migration_tool') continue;
    const existing = groupMap.get(entry.item.sourceId);
    if (existing) {
      existing.items.push(entry);
    } else {
      groupMap.set(entry.item.sourceId, {
        sourceName: entry.item.sourceName,
        items: [entry],
        detected: true,
      });
    }
  }

  for (const src of detectedSources) {
    if (src.category !== 'migration_tool' || !src.detected) continue;
    const existing = groupMap.get(src.id);
    if (existing) {
      existing.detected = true;
    } else {
      groupMap.set(src.id, {
        sourceName: src.name,
        items: [],
        detected: true,
      });
    }
  }

  const groups: ThirdPartyToolGroup[] = [];
  for (const [sourceId, info] of groupMap.entries()) {
    const meta = THIRD_PARTY_META[sourceId];
    const displayName = meta?.displayName ?? info.sourceName;
    const subtitle = meta?.subtitle ?? '第三方迁移工具';
    const accountCount = info.items.filter((e) => e.item.kind === 'account').length;
    const providerCount = info.items.filter((e) => e.item.kind === 'provider').length;
    const missingDefaultDb =
      sourceId === 'cc_switch' &&
      info.items.length === 0 &&
      (info.detected || hasCcMissingDbWarning);

    groups.push({
      sourceId,
      displayName,
      subtitle,
      items: info.items,
      accountCount,
      providerCount,
      detected: info.detected,
      missingDefaultDb,
    });
  }

  groups.sort((a, b) => {
    const orderA = THIRD_PARTY_META[a.sourceId]?.order ?? 99;
    const orderB = THIRD_PARTY_META[b.sourceId]?.order ?? 99;
    if (orderA !== orderB) return orderA - orderB;
    return a.displayName.localeCompare(b.displayName);
  });

  return groups;
}

export function deduplicatePickedForImport(picked: AnnotatedCandidate[]): {
  toImport: AnnotatedCandidate[];
  skippedDuplicates: Array<{ candidate: AnnotatedCandidate; keptBy: AnnotatedCandidate }>;
} {
  const sorted = [...picked].sort((a, b) => {
    const pA = a.dedup.isPrimaryInGroup ? 0 : 1;
    const pB = b.dedup.isPrimaryInGroup ? 0 : 1;
    if (pA !== pB) return pA - pB;
    const catA = CATEGORY_RANK[a.item.category] ?? 9;
    const catB = CATEGORY_RANK[b.item.category] ?? 9;
    return catA - catB;
  });

  const keptByKey = new Map<string, AnnotatedCandidate>();
  const toImport: AnnotatedCandidate[] = [];
  const skippedDuplicates: Array<{ candidate: AnnotatedCandidate; keptBy: AnnotatedCandidate }> = [];

  for (const entry of sorted) {
    const existing = keptByKey.get(entry.dedup.dedupKey);
    if (existing) {
      skippedDuplicates.push({ candidate: entry, keptBy: existing });
    } else {
      keptByKey.set(entry.dedup.dedupKey, entry);
      toImport.push(entry);
    }
  }

  return { toImport, skippedDuplicates };
}

export function supportsManualApiKey(scopeAgent: PlatformId | 'all'): boolean {
  return scopeAgent === 'all' || scopeAgent === 'codex' || scopeAgent === 'claude_manager';
}
