import assert from 'node:assert/strict';
import test from 'node:test';
import { loadHookModule } from '../../tests/helpers/reactHookHarness';
import { buildOverviewInput, privacySummary, type PrivacyEvidence } from './privacyOverview';
import { DEFAULT_DLP_ACTIONS } from './privacyDlpService';
import {
  detectPostSnapshotModifications,
  fingerprintMcpSpec,
  type CapabilitySnapshot,
} from '../components/extensions/extensionSnapshots';
import type { McpServerSpec } from '../types/clientExtensions';
import type { Row } from '../components/client-extensions/matrix';

function makeMemoryWindow() {
  const map = new Map<string, string>();
  return {
    localStorage: {
      get length() { return map.size; },
      key: (idx: number) => Array.from(map.keys())[idx] ?? null,
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => { map.set(key, value); },
      removeItem: (key: string) => { map.delete(key); },
    },
  };
}

test('privacy consent revoke and backend read failure both fail closed without trusting stale localStorage', async () => {
  const win = makeMemoryWindow();
  win.localStorage.setItem(
    'songsong.self_privacy.v1',
    JSON.stringify({ basicUsageStatsEnabled: true, localSemanticAnalysisEnabled: true }),
  );
  let backendFail = false;
  const mod = loadHookModule(
    new URL('../stores/privacy/useSelfPrivacyStore.ts', import.meta.url),
    {
      '../../services/privacyDlpService': { DEFAULT_DLP_ACTIONS },
      '../../services/privacyShieldService': {
        fetchConsentFromBackend: async () => {
          if (backendFail) throw new Error('CONSENT_READ_FAILED');
          return { basicUsageStatsEnabled: true, localSemanticEnabled: true, consentState: 'configured' };
        },
        syncConsentToBackend: async (basic: boolean, semantic: boolean) => {
          if (!basic) throw new Error('CONSENT_SYNC_FAILED');
          return { basicUsageStatsEnabled: basic, localSemanticEnabled: semantic, consentState: 'configured' };
        },
      },
    },
    { window: win },
  );

  // Boot state must ignore stale localStorage opt-in.
  assert.equal(mod.exports.useSelfPrivacyStore.getState().basicUsageStatsEnabled, false);

  // Backend confirms opt-in -> turns on.
  await mod.exports.useSelfPrivacyStore.getState().hydrateConsentFromBackend();
  assert.equal(mod.exports.useSelfPrivacyStore.getState().basicUsageStatsEnabled, true);

  // Revoke fails on backend -> store MUST still fail-closed immediately.
  const revokeResult = await mod.exports.useSelfPrivacyStore.getState().setConsentPref('basicUsageStatsEnabled', false);
  assert.equal(revokeResult.ok, false);
  assert.equal(mod.exports.useSelfPrivacyStore.getState().basicUsageStatsEnabled, false);
  assert.equal(mod.exports.useSelfPrivacyStore.getState().localSemanticAnalysisEnabled, false);

  // Backend read error -> stays paused with read_error state.
  backendFail = true;
  await mod.exports.useSelfPrivacyStore.getState().hydrateConsentFromBackend();
  assert.equal(mod.exports.useSelfPrivacyStore.getState().basicUsageStatsEnabled, false);
  assert.equal(mod.exports.useSelfPrivacyStore.getState().consentState, 'read_error');
});

test('partial_restored conflict_preserved operation prevents privacyOverview from claiming green', () => {
  const evidence: PrivacyEvidence = {
    report: {
      backendConnected: true,
      scannedAt: 1700000000000,
      proxyEnabled: true,
      proxyUrlMasked: 'http://127.0.0.1:7890',
      dimensions: [],
      localIds: [],
      telemetrySwitches: [],
      workspace: {
        workspaceSelected: true,
        workspacePath: 'C:/work/safe',
        osUsername: 'u',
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
        antiprobeRulesPath: 'C:/rules',
      },
      safetyBoundaryNote: '',
    },
    hookHealth: {
      scriptInstalled: true,
      codexHookRegistered: true,
      codexOtherHooksCount: 0,
      codexParseError: false,
      codexClientVerifiedAt: 1700000000000,
      codexVerificationStale: false,
    } as never,
    fileVerify: {
      files: [],
      unreadableEntries: 0,
      truncated: false,
      depthLimited: false,
      claudeDenyConfigured: true,
      codexIgnorePresent: true,
    } as never,
    mcpAudit: {
      scannedConfigs: ['mcp.json'],
      unreadableConfigs: [],
      incomplete: false,
      highRiskCount: 0,
      mediumRiskCount: 0,
    } as never,
    operations: [
      {
        opId: 'restore-1',
        sourceOpId: 'apply-1',
        kind: 'restore',
        scope: 'codex',
        status: 'partial_restored',
        summary: '检测到外部改动，已保留新配置',
        items: [],
      } as never,
      {
        opId: 'apply-1',
        kind: 'apply',
        scope: 'codex',
        status: 'applied',
        items: [{ restoreStatus: 'conflict_preserved' }],
      } as never,
    ],
    lastObserve: { totalConnections: 0, connections: [] } as never,
    hookTestEval: { passed: true, status: 'verified' } as never,
    checkFailed: false,
    checking: false,
  };

  const input = buildOverviewInput(evidence, 'codex', [], {});
  assert.equal(input.hasPartialRestoreConflict, true);
  assert.match(input.conflictSummary ?? '', /外部改动/);
  const summary = privacySummary(evidence, input);
  assert.notEqual(summary.conclusion.pillTone, 'ok');
});

test('data cleanup preserves safe trash/backup defaults and capability snapshots flag external modifications', async () => {
  const calls: Array<{ cmd: string; args?: Record<string, unknown> }> = [];
  const dm = loadHookModule(new URL('./dataManagerService.ts', import.meta.url), {
    '@tauri-apps/api/core': {
      invoke: async (cmd: string, args?: Record<string, unknown>) => {
        calls.push({ cmd, args });
        return { freedBytes: 0, items: [] };
      },
    },
    '@tauri-apps/api/event': { listen: async () => () => {} },
    './privacyShieldService': { isTauriRuntime: () => true },
  });

  await dm.exports.cleanAgentDataTargets(['cache-1'], false);
  await dm.exports.deleteAgentSessions('codex', ['C:/sessions/a.jsonl']);
  const plain = JSON.parse(JSON.stringify(calls));
  assert.equal(plain[0].args.allowSessions, false);
  assert.equal(plain[0].args.deleteMode, 'trash');
  assert.equal(plain[1].args.deleteMode, 'trash');
  assert.equal(plain[1].args.backupBeforeDelete, true);

  const originalSpec: McpServerSpec = {
    transport: 'stdio',
    command: 'npx',
    args: ['srv-a'],
    cwd: null,
    env: {},
    bearerTokenEnvVar: null,
    url: null,
    headers: {},
    disabled: false,
  };
  const snapshot: CapabilitySnapshot = {
    id: 'cap-1',
    createdAt: '2026-12-30',
    label: 'sync',
    items: [
      {
        kind: 'mcp',
        entryId: 'srv-a',
        targetId: 'codex',
        targetLabel: 'Codex',
        existedBefore: true,
        postWriteFingerprint: fingerprintMcpSpec(originalSpec, true),
      },
    ],
  };
  const externallyEdited: Row = {
    id: 'srv-a',
    sites: new Map([['codex', { spec: { ...originalSpec, args: ['srv-a', '--new-flag'] }, enabled: true }]]),
  } as unknown as Row;
  const conflicts = detectPostSnapshotModifications(snapshot, [externallyEdited], []);
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].targetId, 'codex');
  assert.match(conflicts[0].reason, /修改过/);
});
