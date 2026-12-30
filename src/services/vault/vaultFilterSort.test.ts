import assert from 'node:assert/strict';
import test from 'node:test';
import {
  collectVaultPlans,
  collectVaultTags,
  filterAndSortVaultAccounts,
  planTierRank,
  sortVaultAccountsSmart,
} from './vaultFilterSort';
import type { UnifiedVaultAccount } from './vaultTypes';

function makeAccount(overrides: Partial<UnifiedVaultAccount>): UnifiedVaultAccount {
  const authStatus = overrides.authStatus ?? 'ok';
  const resourceStatus = overrides.resourceStatus ?? 'healthy';
  const syncStatus = overrides.syncStatus ?? 'ok';
  const quotaPct = overrides.quotaPct !== undefined ? overrides.quotaPct : 50;
  return {
    id: 'id-1',
    platformId: 'codex',
    label: 'user@example.test',
    active: false,
    authStatus,
    resourceStatus,
    syncStatus,
    quotaSnapshot: overrides.quotaSnapshot ?? {
      authStatus,
      resourceStatus,
      refreshStatus: syncStatus === 'error' ? 'failed' : syncStatus === 'syncing' ? 'refreshing' : 'succeeded',
      freshness: syncStatus === 'stale' || syncStatus === 'error' ? 'stale' : 'fresh',
      source: syncStatus === 'stale' || syncStatus === 'error' ? 'cache' : 'live',
      remainingPercent: quotaPct,
      lastSuccessAt: 1_700_000_000_000,
      lastAttemptAt: 1_700_000_000_000,
      requestVersion: 0,
      errorCode: null,
      errorMessage: null,
      hasCachedData: quotaPct !== null,
    },
    alerts: [],
    quotaPct,
    quotaMetrics: [],
    provenance: { addedSource: 'local' },
    extras: { tags: [], note: '', detailFields: [] },
    capabilities: {
      platformId: 'codex',
      label: 'Codex',
      supportsSwitch: true,
      supportsSingleRefresh: true,
      supportsAllRefresh: true,
      supportsOAuth: true,
      supportsLocalImport: true,
      supportsJsonImport: true,
      supportsApiKeyImport: true,
      supportsExport: true,
      supportsTags: true,
      supportsNotes: true,
      supportsCliLaunch: true,
      supportsSubscriptionRefresh: true,
      supportsExtensionSync: false,
      supportsAgyToolsImport: false,
    },
    source: 'live',
    ...overrides,
  };
}

const SAMPLE: UnifiedVaultAccount[] = [
  makeAccount({
    id: 'a',
    label: 'charlie@test.com',
    planBadge: 'PRO',
    quotaPct: 20,
    resourceStatus: 'low',
    quotaMetrics: [{ key: 'm1', label: '5h', valueText: '20%', percentage: 20, tone: 'warn', tier: 'primary', resetAt: 1_900_000_000 }],
    extras: { tags: ['work', 'backup'], note: '', detailFields: [] },
  }),
  makeAccount({
    id: 'b',
    label: 'alice@test.com',
    active: true,
    planBadge: 'ULTRA',
    quotaPct: 90,
    resourceStatus: 'healthy',
    quotaMetrics: [{ key: 'm1', label: '5h', valueText: '90%', percentage: 90, tone: 'ok', tier: 'primary', resetAt: 1_800_000_000 }],
    extras: { tags: ['work'], note: '', detailFields: [] },
  }),
  makeAccount({
    id: 'c',
    label: 'bob@test.com',
    planBadge: 'FREE',
    authStatus: 'pending_oauth',
    resourceStatus: 'unknown',
    quotaPct: null,
    extras: { tags: ['personal'], note: '', detailFields: [] },
  }),
];

test('collectVaultPlans and collectVaultTags return sorted unique values', () => {
  assert.deepEqual(collectVaultPlans(SAMPLE), ['FREE', 'PRO', 'ULTRA']);
  assert.deepEqual(collectVaultTags(SAMPLE), ['backup', 'personal', 'work']);
});

test('filterAndSortVaultAccounts filters by status, plan, tag, and query', () => {
  const base = { query: '', statusFilter: 'all' as const, planFilter: 'all', tagFilter: 'all', sortMode: 'default' as const };
  assert.deepEqual(filterAndSortVaultAccounts(SAMPLE, base).map((x) => x.id), ['b', 'a', 'c']);
  assert.deepEqual(filterAndSortVaultAccounts(SAMPLE, { ...base, statusFilter: 'healthy' }).map((x) => x.id), ['b']);
  assert.deepEqual(filterAndSortVaultAccounts(SAMPLE, { ...base, statusFilter: 'low_or_exhausted' }).map((x) => x.id), ['a']);
  assert.deepEqual(filterAndSortVaultAccounts(SAMPLE, { ...base, statusFilter: 'attention' }).map((x) => x.id), ['c']);
  assert.deepEqual(filterAndSortVaultAccounts(SAMPLE, { ...base, planFilter: 'PRO' }).map((x) => x.id), ['a']);
  assert.deepEqual(filterAndSortVaultAccounts(SAMPLE, { ...base, tagFilter: 'work' }).map((x) => x.id), ['b', 'a']);
  assert.deepEqual(filterAndSortVaultAccounts(SAMPLE, { ...base, query: 'ALICE' }).map((x) => x.id), ['b']);
});

test('filterAndSortVaultAccounts sorts by quota, reset time, and label with nulls last', () => {
  const base = { query: '', statusFilter: 'all' as const, planFilter: 'all', tagFilter: 'all' };
  assert.deepEqual(filterAndSortVaultAccounts(SAMPLE, { ...base, sortMode: 'quota_desc' }).map((x) => x.id), ['b', 'a', 'c']);
  assert.deepEqual(filterAndSortVaultAccounts(SAMPLE, { ...base, sortMode: 'quota_asc' }).map((x) => x.id), ['a', 'b', 'c']);
  assert.deepEqual(filterAndSortVaultAccounts(SAMPLE, { ...base, sortMode: 'reset_soon' }).map((x) => x.id), ['b', 'a', 'c']);
  assert.deepEqual(filterAndSortVaultAccounts(SAMPLE, { ...base, sortMode: 'label_asc' }).map((x) => x.id), ['b', 'c', 'a']);
});

test('sortVaultAccountsSmart prioritizes active, then available by quota/tier/reset, unrefreshed, exhausted by soonest reset, then auth issues', () => {
  const items: UnifiedVaultAccount[] = [
    makeAccount({ id: 'reauth', label: 'z@test.com', authStatus: 'reauth_required', resourceStatus: 'unknown', quotaPct: null, planClass: 'ultra', planBadge: 'ULTRA' }),
    makeAccount({ id: 'exh-late', label: 'e2@test.com', resourceStatus: 'exhausted', quotaPct: 0, planClass: 'pro', quotaMetrics: [{ key: 'm', label: '5h', valueText: '0%', percentage: 0, tone: 'err', tier: 'primary', resetAt: 2_000_000_000 }] }),
    makeAccount({ id: 'exh-soon', label: 'e1@test.com', resourceStatus: 'exhausted', quotaPct: 0, planClass: 'plus', quotaMetrics: [{ key: 'm', label: '5h', valueText: '0%', percentage: 0, tone: 'err', tier: 'primary', resetAt: 1_500_000_000 }] }),
    makeAccount({ id: 'unknown-pro', label: 'u@test.com', resourceStatus: 'unknown', quotaPct: null, planClass: 'pro', planBadge: 'PRO' }),
    makeAccount({ id: 'ok-low', label: 'l@test.com', resourceStatus: 'low', quotaPct: 25, planClass: 'ultra', planBadge: 'ULTRA' }),
    makeAccount({ id: 'ok-plus', label: 'p1@test.com', resourceStatus: 'healthy', quotaPct: 80, planClass: 'plus', planBadge: 'PLUS' }),
    makeAccount({ id: 'ok-pro', label: 'p2@test.com', resourceStatus: 'healthy', quotaPct: 80, planClass: 'pro', planBadge: 'PRO' }),
    makeAccount({ id: 'active-low', label: 'cur@test.com', active: true, resourceStatus: 'low', quotaPct: 10, planClass: 'free', planBadge: 'FREE' }),
  ];

  assert.equal(planTierRank('ultra') > planTierRank('enterprise'), true);
  assert.equal(planTierRank('pro') > planTierRank('plus'), true);
  assert.equal(planTierRank('plus') > planTierRank('free'), true);

  const ordered = sortVaultAccountsSmart(items).map((x) => x.id);
  assert.deepEqual(ordered, [
    'active-low',
    'ok-pro',
    'ok-plus',
    'ok-low',
    'unknown-pro',
    'exh-soon',
    'exh-late',
    'reauth',
  ]);
});
