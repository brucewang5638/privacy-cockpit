import { clientLabel } from './accountIdentity';
import type { UnifiedVaultAccount } from './vaultTypes';

export type VaultStatusFilter = 'all' | 'healthy' | 'low_or_exhausted' | 'attention';
export type VaultSortMode =
  | 'default'
  | 'quota_desc'
  | 'quota_asc'
  | 'reset_soon'
  | 'recent_used'
  | 'label_asc';

export interface VaultFilterSortOptions {
  query: string;
  statusFilter: VaultStatusFilter;
  planFilter: string;
  tagFilter: string;
  sortMode: VaultSortMode;
}

export function collectVaultPlans(items: UnifiedVaultAccount[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    const plan = item.planBadge?.trim();
    if (!plan || seen.has(plan)) continue;
    seen.add(plan);
    out.push(plan);
  }
  return out.sort((a, b) => a.localeCompare(b));
}

export function collectVaultTags(items: UnifiedVaultAccount[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    for (const raw of item.extras.tags) {
      const tag = raw.trim();
      if (!tag || seen.has(tag)) continue;
      seen.add(tag);
      out.push(tag);
    }
  }
  return out.sort((a, b) => a.localeCompare(b));
}

function toTimestampMs(value: string | number | null | undefined): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value > 1e12 ? value : value * 1000;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (/^\d+$/.test(trimmed)) {
      const n = Number(trimmed);
      if (Number.isFinite(n) && n > 0) return n > 1e12 ? n : n * 1000;
    }
    const parsed = Date.parse(trimmed);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return null;
}

export function extractSoonestResetMs(item: UnifiedVaultAccount): number | null {
  let soonest: number | null = null;
  const consider = (raw: string | number | null | undefined) => {
    const ms = toTimestampMs(raw);
    if (ms === null) return;
    if (soonest === null || ms < soonest) soonest = ms;
  };
  for (const metric of item.quotaMetrics) {
    consider(metric.resetAt);
  }
  if (item.quotaGroups) {
    for (const group of item.quotaGroups) {
      for (const win of group.windows) {
        consider(win.resetText);
      }
    }
  }
  return soonest;
}

function isAttentionAccount(item: UnifiedVaultAccount): boolean {
  return (
    item.authStatus === 'pending_oauth' ||
    item.authStatus === 'reauth_required' ||
    item.authStatus === 'verification_required' ||
    item.authStatus === 'banned' ||
    item.authStatus === 'disabled' ||
    item.syncStatus === 'error'
  );
}

function matchesStatusFilter(item: UnifiedVaultAccount, statusFilter: VaultStatusFilter): boolean {
  if (statusFilter === 'all') return true;
  if (statusFilter === 'attention') return isAttentionAccount(item);
  if (statusFilter === 'healthy') {
    return (
      !isAttentionAccount(item) &&
      (item.quotaSnapshot.resourceStatus === 'healthy' ||
        item.quotaSnapshot.resourceStatus === 'unlimited')
    );
  }
  return (
    item.quotaSnapshot.resourceStatus === 'low' ||
    item.quotaSnapshot.resourceStatus === 'exhausted' ||
    item.quotaSnapshot.resourceStatus === 'expired' ||
    item.quotaSnapshot.resourceStatus === 'overdue'
  );
}

function matchesQuery(item: UnifiedVaultAccount, normalizedQuery: string): boolean {
  if (!normalizedQuery) return true;
  return (
    item.label.toLowerCase().includes(normalizedQuery) ||
    clientLabel(item, '').toLowerCase().includes(normalizedQuery) ||
    (item.subLabel ?? '').toLowerCase().includes(normalizedQuery) ||
    (item.planBadge ?? '').toLowerCase().includes(normalizedQuery) ||
    item.extras.tags.some((tag) => tag.toLowerCase().includes(normalizedQuery)) ||
    item.extras.note.toLowerCase().includes(normalizedQuery)
  );
}

function compareNullableAsc(a: number | null, b: number | null): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a - b;
}

function compareNullableDesc(a: number | null, b: number | null): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return b - a;
}

function parseUsedTimestamp(item: UnifiedVaultAccount): number | null {
  return toTimestampMs(item.provenance.lastSwitchedAtText ?? item.switchedAtText);
}

export function planTierRank(planClass?: string, planBadge?: string): number {
  const cls = (planClass ?? '').toLowerCase();
  const label = (planBadge ?? '').toLowerCase();
  const hay = `${cls} ${label}`;
  if (/\bultra\b|\bmax\b/.test(hay)) return 70;
  if (/\bteams?-ultimate\b|\benterprise\b|\bteam\b|\bbusiness\b/.test(hay)) return 60;
  if (/\bpro-plus\b|\bpro\+\b|\bpro plus\b/.test(hay)) return 55;
  if (/\bpro\b/.test(hay)) return 50;
  if (/\bplus\b/.test(hay)) return 40;
  if (/\bgo\b|\btrial\b|\bindividual\b/.test(hay)) return 30;
  if (/\bfree\b/.test(hay)) return 10;
  return 0;
}

function usabilityBucket(item: UnifiedVaultAccount): number {
  if (item.authStatus !== 'ok') return 3;
  if (item.quotaSnapshot.resourceStatus === 'unlimited') return 0;
  if (
    item.quotaSnapshot.resourceStatus === 'unsupported' ||
    item.quotaSnapshot.resourceStatus === 'no_window'
  ) {
    return 1;
  }
  if (
    item.quotaSnapshot.resourceStatus === 'exhausted' ||
    item.quotaSnapshot.resourceStatus === 'overdue' ||
    item.quotaSnapshot.resourceStatus === 'expired' ||
    item.quotaPct === 0
  ) {
    return 2;
  }
  if (item.quotaPct != null && item.quotaPct > 0) return 0;
  return 1;
}

function compareSmart(a: UnifiedVaultAccount, b: UnifiedVaultAccount): number {
  const activeDiff = Number(b.active) - Number(a.active);
  if (activeDiff !== 0) return activeDiff;

  const bucketA = usabilityBucket(a);
  const bucketB = usabilityBucket(b);
  if (bucketA !== bucketB) return bucketA - bucketB;

  if (bucketA === 0) {
    const quotaDiff = compareNullableDesc(a.quotaPct, b.quotaPct);
    if (quotaDiff !== 0) return quotaDiff;
    const planDiff = planTierRank(b.planClass, b.planBadge) - planTierRank(a.planClass, a.planBadge);
    if (planDiff !== 0) return planDiff;
    const resetDiff = compareNullableAsc(extractSoonestResetMs(a), extractSoonestResetMs(b));
    if (resetDiff !== 0) return resetDiff;
    const usedDiff = compareNullableDesc(parseUsedTimestamp(a), parseUsedTimestamp(b));
    if (usedDiff !== 0) return usedDiff;
    return a.label.localeCompare(b.label);
  }

  if (bucketA === 2) {
    const resetDiff = compareNullableAsc(extractSoonestResetMs(a), extractSoonestResetMs(b));
    if (resetDiff !== 0) return resetDiff;
    const planDiff = planTierRank(b.planClass, b.planBadge) - planTierRank(a.planClass, a.planBadge);
    if (planDiff !== 0) return planDiff;
    return a.label.localeCompare(b.label);
  }

  const planDiff = planTierRank(b.planClass, b.planBadge) - planTierRank(a.planClass, a.planBadge);
  if (planDiff !== 0) return planDiff;
  const usedDiff = compareNullableDesc(parseUsedTimestamp(a), parseUsedTimestamp(b));
  if (usedDiff !== 0) return usedDiff;
  return a.label.localeCompare(b.label);
}

export function sortVaultAccountsSmart(items: UnifiedVaultAccount[]): UnifiedVaultAccount[] {
  const indexed = items.map((item, idx) => ({ item, idx }));
  indexed.sort((a, b) => {
    const diff = compareSmart(a.item, b.item);
    return diff !== 0 ? diff : a.idx - b.idx;
  });
  return indexed.map((entry) => entry.item);
}

export function filterAndSortVaultAccounts(
  items: UnifiedVaultAccount[],
  options: VaultFilterSortOptions,
): UnifiedVaultAccount[] {
  const q = options.query.trim().toLowerCase();
  const filtered = items.filter((item) => {
    if (!matchesQuery(item, q)) return false;
    if (!matchesStatusFilter(item, options.statusFilter)) return false;
    if (options.planFilter && options.planFilter !== 'all' && item.planBadge !== options.planFilter) {
      return false;
    }
    if (
      options.tagFilter &&
      options.tagFilter !== 'all' &&
      !item.extras.tags.some((tag) => tag.trim() === options.tagFilter)
    ) {
      return false;
    }
    return true;
  });

  if (options.sortMode === 'default') {
    return sortVaultAccountsSmart(filtered);
  }

  const indexed = filtered.map((item, idx) => ({ item, idx }));
  indexed.sort((a, b) => {
    let diff = 0;
    switch (options.sortMode) {
      case 'quota_desc':
        diff = compareNullableDesc(a.item.quotaPct, b.item.quotaPct);
        break;
      case 'quota_asc':
        diff = compareNullableAsc(a.item.quotaPct, b.item.quotaPct);
        break;
      case 'reset_soon':
        diff = compareNullableAsc(extractSoonestResetMs(a.item), extractSoonestResetMs(b.item));
        break;
      case 'recent_used':
        diff = compareNullableDesc(parseUsedTimestamp(a.item), parseUsedTimestamp(b.item));
        break;
      case 'label_asc':
        diff = a.item.label.localeCompare(b.item.label);
        break;
    }
    return diff !== 0 ? diff : a.idx - b.idx;
  });

  return indexed.map((entry) => entry.item);
}
