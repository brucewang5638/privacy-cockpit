import assert from 'node:assert/strict';
import test from 'node:test';
import {
  activeAccountStore,
  applyBatchRefreshResult,
  beginRefreshTokensForBatch,
  describeActiveAccountStatus,
  isValidPlatformActiveAccountState,
  resetActiveAccountSeqForTests,
} from './activeAccountStore';
import { buildWorkbenchModel } from '../../pages/workbenchModel';
import type {
  ActiveAccountStatus,
  PlatformActiveAccountState,
  UnifiedVaultAccount,
} from './vaultTypes';

const makeAccount = (id: string, active: boolean): UnifiedVaultAccount => ({
  id,
  platformId: 'codex',
  label: `${id}@example.test`,
  active,
  authStatus: 'ok',
  resourceStatus: 'healthy',
  syncStatus: 'ok',
  quotaSnapshot: {
    authStatus: 'ok',
    resourceStatus: 'healthy',
    refreshStatus: 'succeeded',
    freshness: 'fresh',
    source: 'live',
    remainingPercent: 80,
    lastSuccessAt: 1_700_000_000_000,
    lastAttemptAt: 1_700_000_000_000,
    requestVersion: 0,
    errorCode: null,
    errorMessage: null,
    hasCachedData: true,
  },
  alerts: [],
  quotaPct: 80,
  quotaMetrics: [],
  provenance: { addedSource: 'oauth' },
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
    supportsExtensionSync: true,
    supportsAgyToolsImport: true,
  },
  source: 'live',
});

const makeObs = (
  status: ActiveAccountStatus,
  overrides: Partial<PlatformActiveAccountState['localConfig']> = {},
): PlatformActiveAccountState['localConfig'] => ({
  status,
  accountId: null,
  displayHint: null,
  conflictAccountIds: [],
  reasonCode: null,
  detail: null,
  checkedAt: 1700000000,
  ...overrides,
});

const makeState = (
  status: ActiveAccountStatus,
  selectedAccountId: string | null,
  overrides: Partial<PlatformActiveAccountState['localConfig']> = {},
): PlatformActiveAccountState => ({
  platformId: 'codex',
  selectedAccountId,
  localConfig: makeObs(status, overrides),
  runtimeClient: makeObs('not_checked', {
    reasonCode: 'RUNTIME_PROCESS_NOT_PROBED',
    detail: '未探测运行中进程',
    checkedAt: null,
  }),
});

const privacyFixture = {
  scope: 'all' as const,
  workspace: 'C:/Projects/demo',
  conclusion: {
    pillLabel: '基础已核对',
    pillTone: 'safe' as const,
    headline: '正常',
    detail: 'ok',
    primaryAction: 'rescan' as const,
    primaryLabel: '重新检查',
    rows: [],
  },
  status: 'verified' as const,
  summaryText: 'ok',
  lastScannedAt: 1700000000,
} as unknown as Parameters<typeof buildWorkbenchModel>[0]['privacy'];

test('describeActiveAccountStatus covers all 7 explicit states without spoofing selection', () => {
  const accounts = [makeAccount('a1', false), makeAccount('a2', false)];

  assert.equal(describeActiveAccountStatus(undefined, accounts).status, 'not_checked');

  const confirmed = describeActiveAccountStatus(
    makeState('confirmed', 'a2', { accountId: 'a1' }),
    accounts,
  );
  assert.equal(confirmed.status, 'confirmed');
  assert.equal(confirmed.confirmedAccount?.id, 'a1');
  assert.equal(confirmed.selectedAccount?.id, 'a2');
  assert.equal(confirmed.tone, 'ok');

  const signedOut = describeActiveAccountStatus(makeState('signed_out', 'a1'), accounts);
  assert.equal(signedOut.status, 'signed_out');
  assert.equal(signedOut.confirmedAccount, null);
  assert.equal(signedOut.selectedAccount?.id, 'a1');
  assert.match(signedOut.detailText, /不代表本机已登录/);

  const unmanaged = describeActiveAccountStatus(
    makeState('unmanaged', 'a1', { displayHint: 'ot***r@e*.com' }),
    accounts,
  );
  assert.equal(unmanaged.status, 'unmanaged');
  assert.equal(unmanaged.confirmedAccount, null);
  assert.match(unmanaged.shortLabel, /ot\*\*\*r@e\*\.com/);
  assert.equal(unmanaged.tone, 'warn');

  const conflict = describeActiveAccountStatus(
    makeState('conflict', 'a1', { conflictAccountIds: ['a1', 'a2'] }),
    accounts,
  );
  assert.equal(conflict.status, 'conflict');
  assert.equal(conflict.tone, 'err');

  const readError = describeActiveAccountStatus(
    makeState('read_error', 'a1', { detail: 'auth.json 损坏' }),
    accounts,
  );
  assert.equal(readError.status, 'read_error');
  assert.equal(readError.tone, 'err');
  assert.match(readError.detailText, /auth\.json 损坏/);

  const unsupported = describeActiveAccountStatus(makeState('unsupported', 'a1'), accounts);
  assert.equal(unsupported.status, 'unsupported');
  assert.equal(unsupported.tone, 'muted');

  const notChecked = describeActiveAccountStatus(makeState('not_checked', 'a1'), accounts);
  assert.equal(notChecked.status, 'not_checked');
});

test('Account Center and Workbench report consistent conclusions for conflict, unmanaged, and read_error', () => {
  const accounts = [makeAccount('a1', false)];
  for (const [status, pattern] of [
    ['unmanaged', /未纳管/],
    ['conflict', /冲突/],
    ['read_error', /读取失败/],
  ] as const) {
    const state = makeState(status, 'a1', {
      detail: 'fixture detail',
      displayHint: status === 'unmanaged' ? 'ne***w@e*.com' : null,
    });
    const vaultSummary = describeActiveAccountStatus(state, accounts);
    const workbench = buildWorkbenchModel({
      tauriLive: true,
      loading: false,
      accounts,
      activeAccountStates: { codex: state },
      providersCount: 0,
      privacy: privacyFixture,
      extensionCoverage: { loading: false, mcpTotal: 0, skillsTotal: 0, byAgent: {} },
      platformLabel: (pid) => (pid === 'codex' ? 'Codex' : pid),
    });
    assert.match(vaultSummary.shortLabel, pattern);
    assert.match(workbench.activeAccountSummary ?? '', pattern);
    assert.ok(workbench.attentions.some((it) => it.id === `identity-codex-${status}`));
  }
});

test('golden Rust serde JSON contract guard accepts valid payloads and rejects drift', () => {
  const goldenRustJson = {
    platformId: 'codex',
    selectedAccountId: 'sel-1',
    localConfig: {
      status: 'confirmed',
      accountId: 'loc-1',
      displayHint: 'al***e@e*.com',
      conflictAccountIds: [],
      reasonCode: null,
      detail: null,
      checkedAt: 1700000000,
    },
    runtimeClient: {
      status: 'not_checked',
      accountId: null,
      displayHint: null,
      conflictAccountIds: [],
      reasonCode: 'RUNTIME_PROCESS_NOT_PROBED',
      detail: 'not probed',
      checkedAt: null,
    },
  };
  assert.equal(isValidPlatformActiveAccountState(goldenRustJson), true);

  assert.equal(
    isValidPlatformActiveAccountState({
      ...goldenRustJson,
      localConfig: { ...goldenRustJson.localConfig, status: 'unknown_bogus' },
    }),
    false,
  );
  assert.equal(
    isValidPlatformActiveAccountState({
      platformId: 'codex',
      selectedAccountId: null,
    }),
    false,
  );
});

test('slow batch refresh never overwrites a newer single-platform refresh result', () => {
  resetActiveAccountSeqForTests();
  // Batch refresh starts first and captures token seq=1 for codex.
  const batchTokens = beginRefreshTokensForBatch(['codex', 'claude_manager']);
  // Single-platform refresh starts later and advances codex to seq=2, writing fresh state.
  const newerTokens = beginRefreshTokensForBatch(['codex']);
  applyBatchRefreshResult(newerTokens, [
    {
      platformId: 'codex',
      selectedAccountId: 'new-acc',
      localConfig: makeObs('confirmed', { accountId: 'new-acc' }),
      runtimeClient: makeObs('not_checked'),
    },
  ]);

  // Slow batch response arrives late with stale codex account and fresh claude account.
  applyBatchRefreshResult(batchTokens, [
    {
      platformId: 'codex',
      selectedAccountId: 'stale-acc',
      localConfig: makeObs('confirmed', { accountId: 'stale-acc' }),
      runtimeClient: makeObs('not_checked'),
    },
    {
      platformId: 'claude_manager',
      selectedAccountId: 'cl-1',
      localConfig: makeObs('confirmed', { accountId: 'cl-1' }),
      runtimeClient: makeObs('not_checked'),
    },
  ]);

  assert.equal(activeAccountStore.getState().states.codex?.localConfig.accountId, 'new-acc');
  assert.equal(activeAccountStore.getState().states.claude_manager?.localConfig.accountId, 'cl-1');
});
