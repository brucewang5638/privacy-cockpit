import assert from 'node:assert/strict';
import test from 'node:test';
import {
  IDLE_COOLDOWN_MS,
  RESET_COOLDOWN_MS,
  evaluateAutoWarmupCandidate,
  runAutoWarmupPass,
} from './vaultAutoWarmupService';
import type { UnifiedVaultAccount } from './vaultTypes';

function makeAccount(overrides: Partial<UnifiedVaultAccount>): UnifiedVaultAccount {
  const authStatus = overrides.authStatus ?? 'ok';
  const resourceStatus = overrides.resourceStatus ?? 'healthy';
  const syncStatus = overrides.syncStatus ?? 'ok';
  const quotaPct = overrides.quotaPct !== undefined ? overrides.quotaPct : 80;
  return {
    id: 'acc-1',
    platformId: 'codex',
    label: 'alice@test.com',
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

test('evaluateAutoWarmupCandidate triggers when reset deadline has elapsed and respects cooldown', () => {
  const now = 2_000_000_000_000;
  const account = makeAccount({ quotaPct: 100 });
  const prev = {
    lastObservedPct: 20,
    lastObservedResetMs: now - 1000,
    lastWarmupAtMs: now - RESET_COOLDOWN_MS - 1000,
  };

  const evalReady = evaluateAutoWarmupCandidate(account, prev, now);
  assert.equal(evalReady.shouldWarmup, true);
  assert.equal(evalReady.reason, 'quota_reset');

  const evalCooling = evaluateAutoWarmupCandidate(
    account,
    { ...prev, lastWarmupAtMs: now - 60_000 },
    now,
  );
  assert.equal(evalCooling.shouldWarmup, false);
});

test('evaluateAutoWarmupCandidate triggers when quota refills from partial to full', () => {
  const now = 2_000_000_000_000;
  const account = makeAccount({
    quotaPct: 100,
    quotaMetrics: [{ key: '5h', label: '5h', valueText: '100%', percentage: 100, tone: 'ok', tier: 'primary', resetAt: now + 3_600_000 }],
  });
  const res = evaluateAutoWarmupCandidate(
    account,
    { lastObservedPct: 60, lastObservedResetMs: now + 3_600_000, lastWarmupAtMs: null },
    now,
  );
  assert.equal(res.shouldWarmup, true);
  assert.equal(res.reason, 'quota_reset');
});

test('evaluateAutoWarmupCandidate triggers cycle_idle for full window without future reset timer', () => {
  const now = 2_000_000_000_000;
  const account = makeAccount({
    quotaPct: 100,
    quotaMetrics: [{ key: '5h', label: '5h', valueText: '100%', percentage: 100, tone: 'ok', tier: 'primary', resetAt: null }],
  });
  const first = evaluateAutoWarmupCandidate(account, undefined, now);
  assert.equal(first.shouldWarmup, true);
  assert.equal(first.reason, 'cycle_idle');

  const blocked = evaluateAutoWarmupCandidate(
    account,
    { lastObservedPct: 100, lastObservedResetMs: null, lastWarmupAtMs: now - IDLE_COOLDOWN_MS + 1000 },
    now,
  );
  assert.equal(blocked.shouldWarmup, false);
});

test('evaluateAutoWarmupCandidate skips unsupported platforms and non-ok auth accounts', () => {
  const now = 2_000_000_000_000;
  const unsupported = makeAccount({ platformId: 'cursor', quotaPct: 100 });
  const needsReauth = makeAccount({ authStatus: 'reauth_required', quotaPct: 100 });
  assert.equal(evaluateAutoWarmupCandidate(unsupported, undefined, now).shouldWarmup, false);
  assert.equal(evaluateAutoWarmupCandidate(needsReauth, undefined, now).shouldWarmup, false);
});

test('runAutoWarmupPass runs warmup and refreshes succeeded accounts sequentially', async () => {
  const now = 2_000_000_000_000;
  const refreshed: string[] = [];
  const warmed: string[] = [];
  const accounts = [
    makeAccount({
      id: 'a1',
      label: 'a1@test.com',
      quotaPct: 100,
      quotaMetrics: [{ key: '5h', label: '5h', valueText: '100%', percentage: 100, tone: 'ok', tier: 'primary' }],
    }),
    makeAccount({
      id: 'a2',
      label: 'a2@test.com',
      quotaPct: 50,
      quotaMetrics: [{ key: '5h', label: '5h', valueText: '50%', percentage: 50, tone: 'ok', tier: 'primary', resetAt: now + 3_600_000 }],
    }),
  ];

  const result = await runAutoWarmupPass(accounts, {
    nowMs: now,
    warmup: async (items) => {
      warmed.push(...items.map((i) => i.id));
      return {
        total: items.length,
        succeeded: items.length,
        failed: 0,
        unsupported: 0,
        errors: [],
        succeededItems: items,
      };
    },
    refreshAccount: async (acc) => {
      refreshed.push(acc.id);
    },
  });

  assert.equal(result.checked, 2);
  assert.equal(result.triggered, 1);
  assert.equal(result.succeeded, 1);
  assert.deepEqual(warmed, ['a1']);
  assert.deepEqual(refreshed, ['a1']);
});

test('预热中关闭后不再刷新或发送下一个账号，计数只含已发送的请求', async () => {
  let enabled = true;
  const sent: string[] = [];
  const refreshed: string[] = [];
  const accounts = ['first', 'second'].map((id) => makeAccount({
    id, quotaPct: 100,
    quotaMetrics: [{ key: '5h', label: '5h', valueText: '100%', percentage: 100, tone: 'ok', tier: 'primary' }],
  }));
  const result = await runAutoWarmupPass(accounts, {
    shouldContinue: () => enabled,
    warmup: async (items) => {
      sent.push(items[0].id);
      enabled = false;
      return { total: 1, succeeded: 1, failed: 0, unsupported: 0, errors: [], succeededItems: items };
    },
    refreshAccount: async (account) => { refreshed.push(account.id); },
  });
  assert.deepEqual(sent, ['first']);
  assert.deepEqual(refreshed, []);
  assert.equal(result.triggered, 1);
  assert.equal(result.succeeded, 1);
  assert.equal((await runAutoWarmupPass(accounts, { shouldContinue: () => false })).triggered, 0);
});
