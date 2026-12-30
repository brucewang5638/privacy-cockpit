import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  buildWorkbenchModel,
  type WorkbenchModelInput,
} from './workbenchModel';
import type { UnifiedVaultAccount } from '../services/vault/vaultTypes';
import type { PrivacyAuditReport } from '../services/privacyShieldService';

function makeAccount(overrides: Partial<UnifiedVaultAccount> = {}): UnifiedVaultAccount {
  return {
    id: 'acc-1',
    platformId: 'codex',
    label: 'dev@example.com',
    active: false,
    authStatus: 'ok',
    resourceStatus: 'healthy',
    syncStatus: 'ok',
    alerts: [],
    quotaPct: 76,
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

function baseInput(overrides: Partial<WorkbenchModelInput> = {}): WorkbenchModelInput {
  return {
    tauriLive: true,
    loading: false,
    accounts: [],
    providersCount: 0,
    report: makeReport(),
    proxyEnabled: false,
    proxyUrl: '',
    privacyProfiles: {},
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
      report: makeReport({ backendConnected: false }),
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
  assert.equal(m.cards[1].value, '基础已加固');
  assert.equal(m.cards[2].value, '5 / 5 已装配');
  assert.match(m.activeAccountSummary ?? '', /codex · dev@example\.com/);
});

test('exception-first list prioritizes danger > warning > info and caps at 4 items', () => {
  const report = makeReport({
    workspace: {
      workspacePath: 'C:\\Users\\alice\\proj',
      osUsername: 'alice',
      exposesUsernameInPath: true,
      gitRemoteUrls: [],
      gitRemoteHasRisk: false,
      sensitiveFilesFound: ['.env'],
      hasGitignore: true,
      hasCodexignore: false,
    },
    environment: {
      os: 'windows',
      arch: 'x86_64',
      shell: 'pwsh',
      doNotTrack: false,
      otelDisabled: false,
      disableTelemetry: false,
      sensitiveEnvKeyCount: 0,
      antiprobeRulesInstalled: false,
      antiprobeRulesPath: '',
    },
  });
  const m = buildWorkbenchModel(
    baseInput({
      report,
      proxyEnabled: true,
      proxyUrl: 'http://127.0.0.1:7890',
      accounts: [
        makeAccount({ id: 'a1', authStatus: 'reauth_required', active: true }),
        makeAccount({ id: 'a2', resourceStatus: 'exhausted', quotaPct: 0 }),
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
  assert.equal(m.primaryAction.kind, 'one_click_protect');
  assert.equal(m.primaryAction.label, '预览防护改动');
  assert.equal(m.cards[0].value, '1 / 3 可用');
  assert.equal(m.cards[0].tone, 'risk');
});

test('unverified proxy prevents privacy card from claiming safe status', () => {
  const m = buildWorkbenchModel(
    baseInput({
      accounts: [makeAccount({ active: true })],
      proxyEnabled: true,
      proxyUrl: 'http://127.0.0.1:7890',
      privacyProfiles: {},
    }),
  );
  assert.equal(m.cards[1].value, '代理待验证');
  assert.equal(m.cards[1].tone, 'warning');
  assert.ok(m.attentions.some((a) => a.id === 'proxy-unverified'));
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

test('SongsongHomePage has no dangling protecting reference and exports default workbench component', () => {
  const src = readFileSync(new URL('./SongsongHomePage.tsx', import.meta.url), 'utf8');
  assert.ok(src.includes('export function SongsongHomePage'));
  assert.ok(!/\bprotecting\b/.test(src));
});
