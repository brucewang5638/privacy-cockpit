import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyRefreshOverlayToAccount,
  notifyActiveAccountChanged,
  quotaRefreshState,
  refreshVaultQuota,
  resetQuotaRefreshStateForTests,
  startTrackedQuotaRefreshForRaceTest,
} from './vaultQuotaRefresh';
import { adaptGenericAccount } from './platformAdapters';
import { buildWorkbenchModel } from '../../pages/workbenchModel';
import { filterAndSortVaultAccounts } from './vaultFilterSort';
import type { PrivacySummary } from '../privacyOverview';

const makeClaudeRaw = (overrides: Record<string, unknown> = {}) => ({
  id: 'claude-acc-1',
  email: 'alice@example.com',
  auth_mode: 'oauth',
  created_at: 1_700_000_000,
  last_used: 1_700_000_000,
  usage_updated_at: 1_700_000_000_000,
  quota: {
    five_hour_percentage: 20,
    seven_day_percentage: 30,
  },
  ...overrides,
});

const emptyPrivacy = (): PrivacySummary => ({
  scope: 'all',
  workspace: 'C:/repo',
  scannedAt: 1_700_000_000_000,
  conclusion: {
    pillTone: 'safe',
    pillLabel: '已核对',
    headline: '本地检查完成',
    detail: '当前无高风险项',
    primaryLabel: '重新检查',
    primaryAction: 'rescan',
    rows: [],
  },
});

test('1. 查询成功且额度发生变化：推进成功时间与尝试时间，更新剩余额度', async () => {
  resetQuotaRefreshStateForTests();
  let raw = makeClaudeRaw({
    usage_updated_at: 1_700_000_000_000,
    quota: { five_hour_percentage: 20, seven_day_percentage: 30 },
  });
  const read = () => adaptGenericAccount('claude_manager', raw, 'claude-acc-1')!;
  const res = await refreshVaultQuota(
    'claude_manager',
    'claude-acc-1',
    {
      refreshToken: async () => {
        raw = makeClaudeRaw({
          usage_updated_at: 1_700_000_060_000,
          usage_last_attempt_at: 1_700_000_060_000,
          quota: { five_hour_percentage: 55, seven_day_percentage: 35 },
        });
        return { usage_updated_at: 1_700_000_060_000 };
      },
    },
    read,
    { nowMs: () => 1_700_000_060_000 },
  );
  assert.equal(res.outcome, 'succeeded');
  assert.equal(res.lastSuccessAt, 1_700_000_060_000);
  const after = read();
  assert.equal(after.quotaSnapshot.lastSuccessAt, 1_700_000_060_000);
  assert.equal(after.quotaSnapshot.lastAttemptAt, 1_700_000_060_000);
  assert.equal(after.quotaSnapshot.freshness, 'fresh');
});

test('2. 查询成功但额度没有变化：具备新时间戳/回执仍判定成功', async () => {
  resetQuotaRefreshStateForTests();
  let raw = makeClaudeRaw({ usage_updated_at: 1_700_000_000_000 });
  const read = () => adaptGenericAccount('claude_manager', raw, 'claude-acc-1')!;
  const res = await refreshVaultQuota(
    'claude_manager',
    'claude-acc-1',
    {
      refreshToken: async () => {
        raw = makeClaudeRaw({
          usage_updated_at: 1_700_000_120_000,
          usage_last_attempt_at: 1_700_000_120_000,
        });
        return { fresh: true, usage_updated_at: 1_700_000_120_000 };
      },
    },
    read,
    { nowMs: () => 1_700_000_120_000 },
  );
  assert.equal(res.outcome, 'succeeded');
  assert.equal(res.lastSuccessAt, 1_700_000_120_000);
});

test('3. 查询成功且剩余额度为零：允许成功并标记 exhausted', async () => {
  resetQuotaRefreshStateForTests();
  let raw = makeClaudeRaw({ usage_updated_at: 1_700_000_000_000 });
  const read = () => adaptGenericAccount('claude_manager', raw, 'claude-acc-1')!;
  const res = await refreshVaultQuota(
    'claude_manager',
    'claude-acc-1',
    {
      refreshToken: async () => {
        raw = makeClaudeRaw({
          usage_updated_at: 1_700_000_180_000,
          quota: { five_hour_percentage: 100, seven_day_percentage: 50 },
        });
        return { fresh: true, usage_updated_at: 1_700_000_180_000 };
      },
    },
    read,
    { nowMs: () => 1_700_000_180_000 },
  );
  assert.equal(res.outcome, 'succeeded');
  assert.equal(read().quotaSnapshot.resourceStatus, 'exhausted');
});

test('4. 查询失败但存在有效历史缓存：保留历史额度与成功时间，仅推进尝试时间', async () => {
  resetQuotaRefreshStateForTests();
  const initialSuccess = 1_700_000_000_000;
  const attemptAt = 1_700_000_240_000;
  const raw = makeClaudeRaw({ usage_updated_at: initialSuccess });
  const read = () => adaptGenericAccount('claude_manager', raw, 'claude-acc-1')!;
  await assert.rejects(
    refreshVaultQuota(
      'claude_manager',
      'claude-acc-1',
      { refreshToken: async () => { throw new Error('network timeout'); } },
      read,
      { nowMs: () => attemptAt },
    ),
    /network timeout/,
  );
  const overlaid = applyRefreshOverlayToAccount(
    read(),
    quotaRefreshState.getState()['claude_manager:claude-acc-1'],
    null,
  );
  assert.equal(overlaid.quotaMetrics.length > 0, true, 'cached metrics must be preserved');
  assert.equal(overlaid.quotaSnapshot.lastSuccessAt, initialSuccess);
  assert.equal(overlaid.quotaSnapshot.lastAttemptAt, attemptAt);
  assert.equal(overlaid.quotaSnapshot.freshness, 'stale');
  assert.equal(overlaid.quotaSnapshot.source, 'cache');
  assert.equal(overlaid.quotaSnapshot.refreshStatus, 'failed');
});

test('5. 查询未取得新数据，历史数据仍标记正常：必须拒绝报成功', async () => {
  resetQuotaRefreshStateForTests();
  const frozenRaw = makeClaudeRaw({ usage_updated_at: 1_700_000_000_000 });
  const read = () => adaptGenericAccount('claude_manager', frozenRaw, 'claude-acc-1')!;
  await assert.rejects(
    refreshVaultQuota(
      'claude_manager',
      'claude-acc-1',
      { refreshToken: async () => undefined },
      read,
      { nowMs: () => 1_700_000_300_000 },
    ),
    /未取得最新额度/,
  );
  const st = quotaRefreshState.getState()['claude_manager:claude-acc-1'];
  assert.equal(st?.status, 'failed');
  assert.equal(st?.lastSuccessAt, 1_700_000_000_000);
  assert.equal(st?.lastAttemptAt, 1_700_000_300_000);
});

test('6. 登录失效后保留历史记录且不推进成功时间', () => {
  const raw = makeClaudeRaw({
    usage_updated_at: 1_700_000_000_000,
    usage_last_attempt_at: 1_700_000_400_000,
    quota_error: {
      code: 'desktop_session_invalid',
      message: '登录已失效，请重新登录。',
      timestamp: 1_700_000_400,
    },
  });
  const adapted = adaptGenericAccount('claude_manager', raw, 'claude-acc-1')!;
  assert.equal(adapted.authStatus, 'reauth_required');
  assert.equal(adapted.quotaMetrics.length > 0, true);
  assert.equal(adapted.quotaSnapshot.hasCachedData, true);
  assert.equal(adapted.quotaSnapshot.freshness, 'stale');
  assert.equal(adapted.quotaSnapshot.source, 'cache');
  assert.equal(adapted.quotaSnapshot.lastSuccessAt, 1_700_000_000_000);
  assert.equal(adapted.quotaSnapshot.lastAttemptAt, 1_700_000_400_000);
});

test('7. 账号 A 查询期间切换至账号 B：标记 contextChanged 且不污染 B 状态', async () => {
  resetQuotaRefreshStateForTests();
  notifyActiveAccountChanged('claude_manager', 'acc-a');
  let rawA = makeClaudeRaw({ id: 'acc-a', usage_updated_at: 1_700_000_000_000 });
  const rawB = makeClaudeRaw({ id: 'acc-b', usage_updated_at: 1_700_000_050_000 });
  const resA = await refreshVaultQuota(
    'claude_manager',
    'acc-a',
    {
      refreshToken: async () => {
        // User switches active account to B while A is in flight.
        notifyActiveAccountChanged('claude_manager', 'acc-b');
        rawA = makeClaudeRaw({ id: 'acc-a', usage_updated_at: 1_700_000_500_000 });
        return { usage_updated_at: 1_700_000_500_000 };
      },
    },
    () => adaptGenericAccount('claude_manager', rawA, 'acc-a')!,
    { nowMs: () => 1_700_000_500_000 },
  );
  assert.equal(resA.outcome, 'succeeded');
  assert.equal(resA.contextChanged, true);
  assert.equal(quotaRefreshState.getState()['claude_manager:acc-b'], undefined);
  const adaptedB = adaptGenericAccount('claude_manager', rawB, 'acc-b')!;
  assert.equal(adaptedB.quotaSnapshot.lastSuccessAt, 1_700_000_050_000);
});

test('8. 两次查询乱序返回：先发后到的旧请求结果被丢弃', async () => {
  resetQuotaRefreshStateForTests();
  let resolveSlow!: (v: { updatedAt: number }) => void;
  let resolveFast!: (v: { updatedAt: number }) => void;
  const raw = makeClaudeRaw({ usage_updated_at: 1_700_000_000_000 });
  const read = () => adaptGenericAccount('claude_manager', raw, 'claude-acc-1')!;

  const slowPromise = startTrackedQuotaRefreshForRaceTest(
    'claude_manager',
    'claude-acc-1',
    () => new Promise((resolve) => { resolveSlow = resolve; }),
    read,
    () => 1_700_000_600_000,
  );
  const fastPromise = startTrackedQuotaRefreshForRaceTest(
    'claude_manager',
    'claude-acc-1',
    () => new Promise((resolve) => { resolveFast = resolve; }),
    read,
    () => 1_700_000_605_000,
  );

  resolveFast({ updatedAt: 1_700_000_605_000 });
  const fastRes = await fastPromise;
  resolveSlow({ updatedAt: 1_700_000_600_000 });
  const slowRes = await slowPromise;

  assert.equal(fastRes.outcome, 'succeeded');
  assert.equal(slowRes.outcome, 'stale_discarded');
  assert.equal(
    quotaRefreshState.getState()['claude_manager:claude-acc-1']?.requestVersion,
    fastRes.requestVersion,
  );
});

test('9. 五小时额度正常但周额度耗尽：统一标记 exhausted', () => {
  const raw = makeClaudeRaw({
    quota: { five_hour_percentage: 10, seven_day_percentage: 100 },
  });
  const adapted = adaptGenericAccount('claude_manager', raw, 'claude-acc-1')!;
  assert.equal(adapted.quotaSnapshot.resourceStatus, 'exhausted');
  assert.equal(adapted.resourceStatus, 'exhausted');
});

test('10. 跨页面展示一致性：账号中心、工作台与筛选排序共享同一 quotaSnapshot 判断', () => {
  const apiKeyAccount = adaptGenericAccount(
    'claude_manager',
    {
      id: 'api-1',
      email: 'key@example.com',
      auth_mode: 'api_key',
      created_at: 1_700_000_000,
      last_used: 1_700_000_000,
    },
    null,
  )!;
  const exhaustedAccount = adaptGenericAccount(
    'claude_manager',
    makeClaudeRaw({
      id: 'ex-1',
      email: 'ex@example.com',
      quota: { five_hour_percentage: 5, seven_day_percentage: 100 },
    }),
    'ex-1',
  )!;
  const freshAccount = adaptGenericAccount(
    'claude_manager',
    makeClaudeRaw({
      id: 'ok-1',
      email: 'ok@example.com',
      quota: { five_hour_percentage: 20, seven_day_percentage: 30 },
    }),
    null,
  )!;

  assert.equal(apiKeyAccount.quotaSnapshot.resourceStatus, 'unsupported');
  assert.equal(exhaustedAccount.quotaSnapshot.resourceStatus, 'exhausted');
  assert.equal(freshAccount.quotaSnapshot.resourceStatus, 'healthy');

  const wb = buildWorkbenchModel({
    tauriLive: true,
    loading: false,
    accounts: [apiKeyAccount, exhaustedAccount, freshAccount],
    providersCount: 0,
    privacy: emptyPrivacy(),
    extensionCoverage: { loading: false, mcpTotal: 0, skillsTotal: 0, byAgent: {} },
    platformLabel: (pid) => String(pid),
  });
  assert.match(wb.activeAccountSummary ?? '', /不可用/);
  assert.equal(wb.attentions.some((a) => a.id.includes('ex-1')), true);
  assert.equal(wb.attentions.some((a) => a.id.includes('api-1')), false, 'unsupported API key must not alarm as unconfirmed error');

  const healthyOnly = filterAndSortVaultAccounts([apiKeyAccount, exhaustedAccount, freshAccount], {
    query: '',
    statusFilter: 'healthy',
    planFilter: 'all',
    tagFilter: 'all',
    sortMode: 'default',
  });
  assert.deepEqual(healthyOnly.map((a) => a.id), ['ok-1']);

  const lowOrExhausted = filterAndSortVaultAccounts([apiKeyAccount, exhaustedAccount, freshAccount], {
    query: '',
    statusFilter: 'low_or_exhausted',
    planFilter: 'all',
    tagFilter: 'all',
    sortMode: 'default',
  });
  assert.deepEqual(lowOrExhausted.map((a) => a.id), ['ex-1']);
});
