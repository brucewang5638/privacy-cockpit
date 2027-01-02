import assert from 'node:assert/strict';
import test from 'node:test';
import { buildOverviewInput, privacySummary, type PrivacyEvidence } from './privacyOverview';
import type { AccountPrivacyProfile } from '../stores/privacy/useAccountPrivacyStore';

function baseEvidence(overrides: Partial<PrivacyEvidence> = {}): PrivacyEvidence {
  return {
    report: {
      backendConnected: true,
      scannedAt: 1700000000000,
      proxyEnabled: false,
      proxyUrlMasked: '',
      dimensions: [],
      localIds: [],
      telemetrySwitches: [
        { agent: 'Codex', path: 'c', exists: true, key: 'analytics', value: 'false', hardened: true },
        { agent: 'Claude Code', path: 'cl', exists: true, key: 'telemetry', value: '1', hardened: false },
      ],
      workspace: {
        workspaceSelected: true,
        workspacePath: 'C:/work/demo',
        osUsername: 'user',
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
      scriptPath: 'C:/hook.ps1',
      scriptSha256: 'abc',
      codexHookRegistered: true,
      codexOtherHooksCount: 0,
      codexParseError: false,
      codexClientVerifiedAt: 1700000000000,
      codexVerificationStale: false,
      claudeHookRegistered: true,
      claudeOtherHooksCount: 1,
      claudeParseError: false,
      claudeClientVerifiedAt: 0,
      claudeVerificationStale: true,
    } as never,
    fileVerify: {
      workspacePath: 'C:/work/demo',
      files: [
        { path: '.env', protectionLevel: 'exposed', rule: '' },
      ],
      unreadableEntries: 1,
      truncated: false,
      depthLimited: false,
      claudeDenyConfigured: true,
      codexIgnorePresent: true,
    } as never,
    mcpAudit: {
      scannedConfigs: ['mcp.json'],
      unreadableConfigs: ['bad.json'],
      incomplete: false,
      highRiskCount: 2,
      mediumRiskCount: 1,
    } as never,
    operations: [],
    lastObserve: {
      totalConnections: 3,
      connections: [
        { client: 'codex', processName: 'codex.exe' },
        { client: 'claude', processName: 'claude.exe' },
      ],
    } as never,
    hookTestEval: { passed: true, status: 'verified' } as never,
    checkFailed: false,
    checking: false,
    ...overrides,
  };
}

function makeProfile(overrides: Partial<AccountPrivacyProfile>): AccountPrivacyProfile {
  return {
    accountKey: 'codex:a1',
    platformId: 'codex',
    accountId: 'a1',
    accountLabel: 'a***@example.invalid',
    networkPolicy: 'standard',
    useCustomProxy: false,
    proxyUrl: '',
    telemetryBlocked: true,
    updatedAt: 1,
    ...overrides,
  };
}

test('buildOverviewInput scopes hooks, telemetry, MCP errors, and egress conflicts accurately', () => {
  const accounts = [
    { platformId: 'codex' as const, id: 'a1', label: 'a1@example.invalid' },
    { platformId: 'claude_manager' as const, id: 'b1', label: 'b1@example.invalid' },
  ];
  const profiles: Record<string, AccountPrivacyProfile> = {
    'codex:a1': makeProfile({
      accountKey: 'codex:a1',
      platformId: 'codex',
      accountId: 'a1',
      networkPolicy: 'dedicated_egress',
      useCustomProxy: true,
      proxyUrl: 'http://127.0.0.1:7890',
      lastTestOk: true,
      lastTestedIp: '203.0.113.10',
    }),
    'claude_manager:b1': makeProfile({
      accountKey: 'claude_manager:b1',
      platformId: 'claude_manager',
      accountId: 'b1',
      networkPolicy: 'standard',
      useCustomProxy: true,
      proxyUrl: 'socks5://127.0.0.1:1080',
      lastTestOk: true,
      lastTestedIp: '203.0.113.10',
    }),
  };

  const evidence = baseEvidence();
  const codexInput = buildOverviewInput(evidence, 'codex', accounts, profiles);
  assert.equal(codexInput.hookInstalled, true);
  assert.equal(codexInput.hookClientVerified, true);
  assert.equal(codexInput.hookVerificationStale, false);
  assert.equal(codexInput.telemetryTotal, 1);
  assert.equal(codexInput.telemetryHardened, 1);
  assert.equal(codexInput.exposedFilesCount, 1);
  assert.equal(codexInput.mcpUnreadableCount, 1);
  assert.equal(codexInput.networkObservedConnections, 1);
  assert.equal(codexInput.networkPolicyConflictCount, 1);
  assert.equal(codexInput.networkUnsupportedSocksCount, 0);

  const claudeInput = buildOverviewInput(evidence, 'claude_manager', accounts, profiles);
  assert.equal(claudeInput.hookClientVerified, false);
  assert.equal(claudeInput.hookVerificationStale, true);
  assert.equal(claudeInput.hookOtherCount, 1);
  assert.equal(claudeInput.telemetryTotal, 1);
  assert.equal(claudeInput.telemetryHardened, 0);
  assert.equal(claudeInput.networkPolicyConflictCount, 0);
  assert.equal(claudeInput.networkUnsupportedSocksCount, 1);

  const allInput = buildOverviewInput(evidence, 'all', accounts, profiles);
  assert.equal(allInput.telemetryTotal, 2);
  assert.equal(allInput.networkObservedConnections, 3);
  assert.equal(allInput.networkPolicyConflictCount, 1);
});

test('privacySummary overrides stale green conclusions while checking or checkFailed, and handles disconnected state', () => {
  const accounts: Array<{ platformId: 'codex'; id: string; label: string }> = [];
  const checkingEvidence = baseEvidence({ checking: true });
  const checkingSummary = privacySummary(
    checkingEvidence,
    buildOverviewInput(checkingEvidence, 'codex', accounts, {}),
  );
  assert.equal(checkingSummary.scannedAt, 0);
  assert.equal(checkingSummary.conclusion.pillLabel, '检查中');
  assert.equal(checkingSummary.conclusion.primaryAction, 'rescan');

  const failedEvidence = baseEvidence({ checkFailed: true });
  const failedSummary = privacySummary(
    failedEvidence,
    buildOverviewInput(failedEvidence, 'codex', accounts, {}),
  );
  assert.equal(failedSummary.scannedAt, 0);
  assert.equal(failedSummary.conclusion.pillLabel, '检查失败');
  assert.equal(failedSummary.conclusion.pillTone, 'warning');

  const disconnected = baseEvidence({ report: null, fileVerify: null, mcpAudit: null, lastObserve: null, hookHealth: null });
  const discInput = buildOverviewInput(disconnected, 'all', accounts, {});
  assert.equal(discInput.backendConnected, false);
  assert.equal(discInput.scanned, false);
  assert.equal(discInput.workspaceSelected, false);
  assert.equal(discInput.hookParseError, true);
  assert.equal(privacySummary(disconnected, discInput).workspace, '');
});
