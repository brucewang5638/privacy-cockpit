import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  buildWorkbenchModel,
  type WorkbenchModelInput,
} from './workbenchModel';
import type { UnifiedVaultAccount } from '../services/vault/vaultTypes';
import type { PrivacyAuditReport } from '../services/privacyShieldService';
import { buildOverviewInput, privacySummary, type PrivacyEvidence } from '../services/privacyOverview';
import { createPrivacyOverviewStore } from '../stores/privacy/usePrivacyOverviewStore';
import { adaptGenericAccount } from '../services/vault/platformAdapters';

function makeAccount(overrides: Partial<UnifiedVaultAccount> = {}): UnifiedVaultAccount {
  const authStatus = overrides.authStatus ?? 'ok';
  const resourceStatus = overrides.resourceStatus ?? 'healthy';
  const syncStatus = overrides.syncStatus ?? 'ok';
  const quotaPct = overrides.quotaPct !== undefined ? overrides.quotaPct : 76;
  return {
    id: 'acc-1',
    platformId: 'codex',
    label: 'dev@example.com',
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
    quotaMetrics: [
      {
        key: 'h5',
        label: '5 小时',
        valueText: '76%',
        percentage: 76,
        tone: 'ok',
        tier: 'primary',
      },
    ],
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
      supportsCliLaunch: false,
      supportsSubscriptionRefresh: false,
      supportsExtensionSync: false,
      supportsAgyToolsImport: false,
    },
    source: 'live',
    ...overrides,
  };
}

function makeReport(overrides: Partial<PrivacyAuditReport> = {}): PrivacyAuditReport {
  return {
    backendConnected: true,
    scannedAt: Date.UTC(2026, 11, 28, 12, 30, 0),
    proxyEnabled: false,
    proxyUrlMasked: '',
    dimensions: [],
    localIds: [],
    telemetrySwitches: [],
    workspace: {
      workspacePath: 'C:\\work\\privacy-cockpit',
      osUsername: 'alice',
      exposesUsernameInPath: false,
      gitRemoteUrls: [],
      gitRemoteHasRisk: false,
      sensitiveFilesFound: [],
      hasGitignore: true,
      hasCodexignore: true,
    },
    environment: {
      os: 'windows',
      arch: 'x86_64',
      shell: 'pwsh',
      doNotTrack: true,
      otelDisabled: true,
      disableTelemetry: true,
      sensitiveEnvKeyCount: 0,
      antiprobeRulesInstalled: true,
      antiprobeRulesPath: 'C:\\work\\.rules',
    },
    safetyBoundaryNote: '',
    ...overrides,
  };
}

function makePrivacy(changes: Partial<PrivacyEvidence> = {}, scope: 'all' | 'codex' | 'claude_manager' = 'all') {
  const evidence: PrivacyEvidence = {
    report: makeReport(),
    hookHealth: {
      scriptInstalled: true, codexHookRegistered: true, codexClientVerifiedAt: 100,
      claudeHookRegistered: false, claudeFailClosed: false, definitionChanged: false,
      codexTrustStatus: 'client_verified', detail: '',
    },
    mcpAudit: {
      scannedAt: 100, scannedConfigs: ['example'], totalServers: 0, highRiskCount: 0,
      mediumRiskCount: 0, servers: [], summary: '',
    },
    operations: [], fileVerify: null, lastObserve: null, hookTestEval: null,
    checking: false, checkFailed: false, ...changes,
  };
  return privacySummary(evidence, buildOverviewInput(evidence, scope, [], {}));
}

function baseInput(overrides: Partial<WorkbenchModelInput> = {}): WorkbenchModelInput {
  return {
    tauriLive: true,
    loading: false,
    accounts: [],
    providersCount: 0,
    privacy: makePrivacy(),
    extensionCoverage: {
      loading: false,
      mcpTotal: 0,
      skillsTotal: 0,
      byAgent: {},
    },
    platformLabel: (pid) => pid,
    ...overrides,
  };
}

test('工作台只把身份、额度和同步结果均已确认的账号计为可用', () => {
  for (const state of [
    { authStatus: 'unknown' }, { authStatus: 'pending_oauth' }, { resourceStatus: 'unknown' },
    { syncStatus: 'never' }, { syncStatus: 'stale' }, { syncStatus: 'syncing' }, { syncStatus: 'error' },
  ] as const) {
    const model = buildWorkbenchModel(baseInput({ accounts: [
      makeAccount({ ...state, active: true }), makeAccount({ id: 'backup', resourceStatus: 'low' }),
    ] }));
    assert.equal(model.cards[0].value, '1 / 2 可用');
    assert.match(model.cards[0].sub, /1 个待确认/);
    assert.equal(model.cards[0].tone, 'warning');
    assert.doesNotMatch(model.activeAccountSummary ?? '', /76%/);
    assert.ok(model.attentions.some(item => item.id.startsWith('unconfirmed-')));
  }
});

test('首页必须沿用隐私详情的范围、结论和风险级别，不能用环境变量推断安全', () => {
  const model = buildWorkbenchModel(baseInput({
    accounts: [makeAccount({ active: true })],
    privacy: {
      scope: 'codex', workspace: 'demo', scannedAt: 1234567890,
      conclusion: {
        headline: '配置未能读取', detail: '重新检查', primaryAction: 'rescan',
        primaryLabel: '重新检查', pillLabel: '检查不全', pillTone: 'warning', rows: [],
      },
    },
  }));
  assert.equal(model.cards[1].value, '检查不全');
  assert.equal(model.cards[1].tone, 'warning');
  assert.match(model.cards[1].sub, /codex.*demo/);
  assert.ok(model.attentions.some(item => item.title === '配置未能读取'));
  assert.doesNotMatch(model.squirrelMessage, /基础隐私防护正常|当前直连|走代理/);
});

test('empty accounts selects 添加账号 primary action and onboarding squirrel sentence', () => {
  const m = buildWorkbenchModel(baseInput());
  assert.equal(m.primaryAction.kind, 'add_account');
  assert.equal(m.primaryAction.label, '添加账号');
  assert.match(m.squirrelMessage, /添加账号/);
  assert.equal(m.attentions.length, 0);
});

test('browser preview never shows safe green tones on cards', () => {
  const m = buildWorkbenchModel(
    baseInput({
      tauriLive: false,
      privacy: makePrivacy({ report: makeReport({ backendConnected: false }) }),
    }),
  );
  assert.equal(m.cards[0].value, '未验证（预览）');
  assert.equal(m.cards[1].value, '未验证（预览）');
  assert.equal(m.cards[2].value, '未验证（预览）');
  assert.ok(m.cards.every((c) => c.tone !== 'safe'));
});

test('all healthy state hides attention section and uses 重新检查 secondary button', () => {
  const m = buildWorkbenchModel(
    baseInput({
      accounts: [makeAccount({ active: true })],
      extensionCoverage: {
        loading: false,
        mcpTotal: 2,
        skillsTotal: 3,
        byAgent: {
          codex: {
            platformId: 'codex',
            mcpInstalled: 2,
            mcpTotal: 2,
            skillsInstalled: 3,
            skillsTotal: 3,
            items: [],
          },
        },
      },
    }),
  );
  assert.equal(m.attentions.length, 0);
  assert.equal(m.primaryAction.kind, 'refresh');
  assert.equal(m.primaryAction.emphasis, 'secondary');
  assert.equal(m.cards[0].value, '1 / 1 可用');
  assert.equal(m.cards[1].value, '用户已确认');
  assert.match(m.cards[1].sub, /项目未检查/);
  assert.equal(m.cards[2].value, '5 / 5 已添加');
  assert.match(m.activeAccountSummary ?? '', /codex · dev@example\.com/);
});

test('exception-first list prioritizes danger > warning > info and caps at 4 items', () => {
  const privacy = makePrivacy({
    mcpAudit: {
      scannedAt: 100, scannedConfigs: ['example'], totalServers: 2, highRiskCount: 2,
      mediumRiskCount: 0, servers: [], summary: '',
    },
  });
  const m = buildWorkbenchModel(
    baseInput({
      privacy,
      accounts: [
        makeAccount({ id: 'a1', authStatus: 'reauth_required', active: true }),
        makeAccount({ id: 'a2', resourceStatus: 'exhausted', quotaPct: 0 }),
        makeAccount({ id: 'a4', syncStatus: 'error' }),
        makeAccount({
          id: 'a3',
          extras: { tags: [], note: '', detailFields: [], subscriptionRemainingDays: 3 },
        }),
      ],
    }),
  );
  assert.equal(m.attentions.length, 4);
  assert.ok(m.totalAttentionCount >= 5);
  assert.equal(m.attentions[0].severity, 'danger');
  assert.equal(m.attentions[1].severity, 'danger');
  assert.equal(m.primaryAction.kind, 'open_privacy');
  assert.equal(m.cards[1].value, '2 项高风险');
  assert.equal(m.cards[0].value, '1 / 4 可用');
  assert.equal(m.cards[0].tone, 'risk');
});

test('unverified proxy prevents privacy card from claiming safe status', () => {
  const m = buildWorkbenchModel(
    baseInput({
      accounts: [makeAccount({ active: true })],
      privacy: makePrivacy({ report: makeReport({ proxyEnabled: true }) }),
    }),
  );
  assert.equal(m.cards[1].value, '代理待验证');
  assert.equal(m.cards[1].tone, 'warning');
  assert.ok(m.attentions.some((a) => a.id === 'privacy-overview' && a.title.includes('代理')));
});

test('unusable active account switches primary button to 切换可用账号 when privacy is clean', () => {
  const m = buildWorkbenchModel(
    baseInput({
      accounts: [
        makeAccount({ id: 'a1', platformId: 'claude_manager', active: true, resourceStatus: 'exhausted', quotaPct: 0 }),
        makeAccount({ id: 'a2', platformId: 'claude_manager', active: false }),
      ],
    }),
  );
  assert.equal(m.primaryAction.kind, 'switch_account');
  assert.equal(m.primaryAction.label, '切换可用账号');
  assert.equal(m.primaryAction.platformId, 'claude_manager');
});

test('真实 Codex 适配器保留同步异常，工作台不能将其计为健康账号', () => {
  const acc = adaptGenericAccount('codex', {
    id: 'test', email: 'user@example.invalid', quota_error: { message: 'timeout' },
  }, 'test');
  assert.ok(acc);
  const { cards, squirrelMessage } = buildWorkbenchModel(baseInput({ accounts: [acc] }));
  assert.equal(cards[0].value, '0 / 1 可用');
  assert.match(cards[0].sub, /待确认/);
  assert.doesNotMatch(squirrelMessage, /全部账号状态正常/);
});

test('同一份证据切换客户端后不能沿用 Codex 验证结果，待配置时只预览', () => {
  const codex = makePrivacy({}, 'codex');
  const claude = makePrivacy({}, 'claude_manager');
  assert.equal(codex.conclusion.pillLabel, '用户已确认');
  assert.equal(claude.conclusion.pillLabel, '待配置');
  const model = buildWorkbenchModel(baseInput({ privacy: claude, accounts: [makeAccount()] }));
  assert.equal(model.primaryAction.kind, 'one_click_protect');
  assert.equal(model.primaryAction.label, '预览防护改动');
  assert.equal(model.cards[1].value, claude.conclusion.pillLabel);
});

test('项目文件检查失败、MCP 未读取或检查请求失败时同一结论不显示绿色', () => {
  const report = makeReport();
  report.workspace.workspaceSelected = true;
  for (const privacy of [makePrivacy({ report }), makePrivacy({ mcpAudit: null }),
    makePrivacy({ checkFailed: true }), makePrivacy({ checking: true })]) {
    const model = buildWorkbenchModel(baseInput({ privacy }));
    assert.equal(model.cards[1].value, privacy.conclusion.pillLabel);
    assert.notEqual(model.cards[1].tone, 'safe');
  }
});

test('首次重复挂载共享同一次检查，用户主动重查仍会读取最新状态', async () => {
  let scans = 0;
  const store = createPrivacyOverviewStore(async () => {
    scans += 1;
    return makeReport({ backendConnected: false });
  });
  const { refresh } = store.getState();
  const initial = await Promise.all([refresh(undefined, true), refresh(undefined, true)]);
  assert.equal(scans, 1);
  assert.ok(initial[0]);
  assert.equal(initial[0], initial[1]);
  await refresh();
  assert.equal(scans, 2);
});

test('主目录或不存在的项目不能用全局报告冒充项目结果，失效范围不得继续生成计划', async () => {
  const store = createPrivacyOverviewStore(async () => makeReport());
  await assert.rejects(store.getState().refresh('home'), /未检查此目录/);
  const state = store.getState();
  assert.equal(state.report, null);
  assert.equal(state.checkFailed, true);
  assert.equal(state.activeWorkspace, '');
  assert.equal(state.checking, false);
  await state.refresh();
  assert.ok(store.getState().report);
});

test('新项目检查优先，重查沿用项目，失败撤销上次结论', async () => {
  let resolveOld!: (report: PrivacyAuditReport) => void;
  const old = new Promise<PrivacyAuditReport>((resolve) => { resolveOld = resolve; });
  const calls: Array<string | undefined> = [];
  const store = createPrivacyOverviewStore(async (workspace) => {
    calls.push(workspace);
    if (workspace === 'a') return old;
    if (calls.length > 2) throw new Error('offline');
    return makeReport({ backendConnected: false, scannedAt: 2 });
  });
  const first = store.getState().refresh('a');
  await store.getState().refresh('b');
  resolveOld(makeReport({ backendConnected: false, scannedAt: 1 }));
  assert.equal(await first, null);
  assert.equal(store.getState().report?.scannedAt, 2);
  await assert.rejects(store.getState().refresh(), /offline/);
  assert.deepEqual(calls, ['a', 'b', 'b']);
  assert.equal(store.getState().report, null);
  assert.equal(store.getState().checkFailed, true);
});

test('SongsongHomePage has no dangling protecting reference and exports default workbench component', () => {
  const src = readFileSync(new URL('./SongsongHomePage.tsx', import.meta.url), 'utf8');
  assert.ok(src.includes('export function SongsongHomePage'));
  assert.ok(!/\bprotecting\b/.test(src));
});

test('工作台分别列出两端，Desktop 核对失败仍能从统一入口返回，不重复汇总告警', () => {
  const code = makeAccount({ id: 'code', platformId: 'claude_manager', claudeClient: 'claude_code', active: true });
  const desk = makeAccount({ id: 'desk', platformId: 'claude_manager', claudeClient: 'claude_desktop', active: true });
  const both = buildWorkbenchModel(baseInput({ accounts: [code, desk] }));
  assert.match(both.activeAccountSummary ?? '', /Claude Code/);
  assert.match(both.activeAccountSummary ?? '', /Claude Desktop/);
  const failed = (platformId: string) => ({
    platformId, localConfig: { status: 'read_error' },
  }) as import('../services/vault/vaultTypes').PlatformActiveAccountState;
  const model = buildWorkbenchModel(baseInput({
    accounts: [code, { ...desk, active: false }],
    activeAccountStates: { claude_manager: failed('claude_manager'), claude_desktop: failed('claude_desktop') },
  }));
  const issues = model.attentions.filter(x => x.id.startsWith('identity-'));
  assert.equal(issues.length, 1);
  assert.match(issues[0].title, /Claude Desktop/);
  assert.deepEqual(issues[0].action, { kind: 'open_platform', platformId: 'claude_manager' });
});
