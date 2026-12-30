import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildUnifiedProtectionDimensions,
  type EvaluatePrivacyOverviewInput,
} from './privacyStatusModel';

const baseInput = (overrides: Partial<EvaluatePrivacyOverviewInput> = {}): EvaluatePrivacyOverviewInput => ({
  backendConnected: true,
  scanned: true,
  selectedAgent: 'codex',
  hookInstalled: true,
  hookOtherCount: 0,
  hookParseError: false,
  hookSelfTestPassed: true,
  hookSelfTestStatus: 'passed',
  hookClientVerified: false,
  hookVerificationStale: false,
  hookSupported: true,
  workspaceSelected: true,
  exposedFilesCount: 0,
  fileUnreadableEntries: 0,
  fileCheckFailed: false,
  fileTruncated: false,
  fileDepthLimited: false,
  claudeDenyConfigured: false,
  codexIgnorePresent: true,
  telemetryTotal: 2,
  telemetryHardened: 2,
  mcpScanned: true,
  mcpConfigCount: 1,
  mcpUnreadableCount: 0,
  mcpHighRiskCount: 0,
  mcpMediumRiskCount: 0,
  networkObserved: false,
  proxyConfigured: true,
  networkObservedConnections: 0,
  networkPolicyConflictCount: 0,
  networkUnsupportedSocksCount: 0,
  hasPartialRestoreConflict: false,
  ...overrides,
});

test('配置已写入且本地自测通过时，不得伪装为真实客户端已验证', () => {
  const dims = buildUnifiedProtectionDimensions(baseInput());
  const sending = dims.find((d) => d.id === 'sending')!;
  assert.equal(sending.configState, 'configured');
  assert.equal(sending.capabilityStatus, 'partial');
  assert.equal(sending.evidenceSource, 'self_test');
  assert.equal(sending.verifiedInClient, false);

  const network = dims.find((d) => d.id === 'network')!;
  assert.equal(network.configState, 'configured');
  assert.equal(network.capabilityStatus, 'configured');
  assert.equal(network.verifiedInClient, false);
});

test('只有客户端验证通过且无误拦/过期时才允许标记 verified', () => {
  // Observed connections WITHOUT proof they went through the configured proxy must remain partial!
  const unconfirmedNet = buildUnifiedProtectionDimensions(
    baseInput({
      networkObserved: true,
      networkObservedConnections: 3,
      networkObservedViaProxy: false,
    }),
  ).find((d) => d.id === 'network')!;
  assert.equal(unconfirmedNet.capabilityStatus, 'partial');
  assert.equal(unconfirmedNet.verifiedInClient, false);
  assert.match(unconfirmedNet.evidenceSummary, /尚未证实经过所配置代理/);

  const dims = buildUnifiedProtectionDimensions(
    baseInput({
      hookClientVerified: true,
      networkObserved: true,
      networkObservedConnections: 3,
      networkObservedViaProxy: true,
    }),
  );
  const sending = dims.find((d) => d.id === 'sending')!;
  assert.equal(sending.capabilityStatus, 'verified');
  assert.equal(sending.evidenceSource, 'live_probe');
  assert.equal(sending.verifiedInClient, true);

  const network = dims.find((d) => d.id === 'network')!;
  assert.equal(network.capabilityStatus, 'verified');
  assert.equal(network.verifiedInClient, true);
});

test('恢复冲突与设备编号冲突显式透传，且不将本机配置宣称为客户端已采用', () => {
  const dims = buildUnifiedProtectionDimensions(
    baseInput({ hasPartialRestoreConflict: true, networkUnsupportedSocksCount: 1 }),
    {
      fingerprintSupported: true,
      fingerprintConfigured: true,
      fingerprintMatched: true,
      fingerprintConflict: false,
      lastExecutionOutcome: { fingerprint: 'already_matched' },
    },
  );
  const sending = dims.find((d) => d.id === 'sending')!;
  assert.equal(sending.executionOutcome, 'conflict');
  assert.equal(sending.conflictCount, 1);

  const net = dims.find((d) => d.id === 'network')!;
  assert.equal(net.capabilityStatus, 'risk');
  assert.equal(net.configState, 'unsupported');

  const fp = dims.find((d) => d.id === 'fingerprint')!;
  assert.equal(fp.capabilityStatus, 'configured');
  assert.equal(fp.executionOutcome, 'already_matched');
  assert.equal(fp.verifiedInClient, false);
  assert.match(fp.evidenceSummary, /重启后确认/);
});
