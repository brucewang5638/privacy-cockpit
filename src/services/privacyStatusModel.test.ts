import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computePrivacyPillStatus,
  evaluateAccountNetworkStatus,
  evaluateDualSelfTest,
  evaluatePrivacyOverview,
} from './privacyStatusModel';

test('computePrivacyPillStatus never returns green unless backend connected and all required items verified', () => {
  const disconnected = computePrivacyPillStatus({
    scanned: true,
    backendConnected: false,
    highRiskCount: 0,
    pendingCount: 0,
    partialCount: 0,
    unverifiedCount: 0,
    allRequiredVerified: true,
  });
  assert.notEqual(disconnected.label, '保护就绪');
  assert.equal(disconnected.label, '待验证');
  assert.equal(disconnected.tone, 'muted');

  const unverified = computePrivacyPillStatus({
    scanned: true,
    backendConnected: true,
    highRiskCount: 0,
    pendingCount: 0,
    partialCount: 0,
    unverifiedCount: 1,
    allRequiredVerified: true,
  });
  assert.notEqual(unverified.label, '保护就绪');
  assert.equal(unverified.tone, 'muted');

  const notAllRequired = computePrivacyPillStatus({
    scanned: true,
    backendConnected: true,
    highRiskCount: 0,
    pendingCount: 0,
    partialCount: 0,
    unverifiedCount: 0,
    allRequiredVerified: false,
  });
  assert.notEqual(notAllRequired.label, '保护就绪');

  const hasRisk = computePrivacyPillStatus({
    scanned: true,
    backendConnected: true,
    highRiskCount: 2,
    pendingCount: 1,
    partialCount: 1,
    unverifiedCount: 1,
    allRequiredVerified: false,
  });
  assert.equal(hasRisk.tone, 'risk');
  assert.equal(hasRisk.label, '2 项高风险');

  const ready = computePrivacyPillStatus({
    scanned: true,
    backendConnected: true,
    highRiskCount: 0,
    pendingCount: 0,
    partialCount: 0,
    unverifiedCount: 0,
    allRequiredVerified: true,
  });
  assert.equal(ready.label, '保护就绪');
  assert.equal(ready.tone, 'safe');
});

test('evaluateAccountNetworkStatus flags Claude SOCKS5, dedicated IP conflict, and normal shared IP accurately', () => {
  const claudeSocks = evaluateAccountNetworkStatus({
    platformId: 'claude_manager',
    policy: 'standard',
    useCustomProxy: true,
    proxyUrl: 'socks5://127.0.0.1:1080',
    sameIpAccounts: [],
  });
  assert.equal(claudeSocks.state, 'unsupported_scheme');
  assert.equal(claudeSocks.tone, 'risk');

  const dedicatedConflict = evaluateAccountNetworkStatus({
    platformId: 'codex',
    policy: 'dedicated_egress',
    useCustomProxy: true,
    proxyUrl: 'http://127.0.0.1:7890',
    lastTestedIp: '203.0.113.10',
    lastTestOk: true,
    sameIpAccounts: ['Account B'],
  });
  assert.equal(dedicatedConflict.state, 'policy_conflict');
  assert.equal(dedicatedConflict.tone, 'risk');

  const standardShared = evaluateAccountNetworkStatus({
    platformId: 'codex',
    policy: 'standard',
    useCustomProxy: true,
    proxyUrl: 'http://127.0.0.1:7890',
    lastTestedIp: '203.0.113.10',
    lastTestOk: true,
    sameIpAccounts: ['Account B'],
  });
  assert.equal(standardShared.state, 'shared_normal');
  assert.equal(standardShared.tone, 'info');
});

test('evaluatePrivacyOverview separates disconnected, self-test vs client verify, and incomplete MCP', () => {
  const base = {
    backendConnected: true,
    scanned: true,
    selectedAgent: 'codex' as const,
    hookInstalled: true,
    hookOtherCount: 1,
    hookParseError: false,
    hookSelfTestPassed: true,
    hookClientVerified: false,
    hookVerificationStale: false,
    hookSupported: true,
    workspaceSelected: true,
    exposedFilesCount: 0,
    claudeDenyConfigured: false,
    codexIgnorePresent: true,
    telemetryTotal: 6,
    telemetryHardened: 6,
    mcpScanned: true,
    mcpConfigCount: 2,
    mcpUnreadableCount: 0,
    mcpHighRiskCount: 0,
    mcpMediumRiskCount: 0,
    networkObserved: false,
    networkObservedConnections: 0,
    networkPolicyConflictCount: 0,
    networkUnsupportedSocksCount: 0,
    hasPartialRestoreConflict: false,
  };

  // Disconnected MUST NEVER imply direct or protected
  const disc = evaluatePrivacyOverview({ ...base, backendConnected: false });
  assert.match(disc.headline, /未连接桌面端/);
  assert.equal(disc.pillTone, 'muted');
  assert.ok(disc.rows.every((r) => r.statusLabel === '未知'));

  // Self-test passed without real client verification MUST stay "待验证"
  const pending = evaluatePrivacyOverview(base);
  assert.match(pending.headline, /还需在 Codex 确认发送前检查/);
  assert.equal(pending.rows[0].statusLabel, '待验证');
  assert.equal(pending.rows[1].statusLabel, '仅有提示');
  assert.equal(pending.rows[4].statusLabel, '未知');

  // Unreadable MCP config MUST report "检查不全" (never "无风险")
  const inc = evaluatePrivacyOverview({
    ...base,
    hookClientVerified: true,
    mcpUnreadableCount: 1,
  });
  assert.equal(inc.rows[3].statusLabel, '检查不全');
  assert.match(inc.headline, /检查不全/);

  // Partial restore conflict surfaces at top
  const conflict = evaluatePrivacyOverview({
    ...base,
    hasPartialRestoreConflict: true,
    conflictSummary: '已恢复 1 项，另 1 项后来被改过。',
  });
  assert.equal(conflict.primaryAction, 'open_history');
  assert.match(conflict.headline, /保留|后来被改过/);

  // Strict Agent isolation: Claude permissions.deny MUST NOT bleed into Codex!
  const codexNoLeak = evaluatePrivacyOverview({
    ...base,
    selectedAgent: 'codex',
    workspaceSelected: false,
    claudeDenyConfigured: true,
  });
  assert.equal(codexNoLeak.rows[1].statusLabel, '未选项目');

  // Unscanned MCP MUST NEVER turn green "已检查"
  const unscannedMcp = evaluatePrivacyOverview({
    ...base,
    hookClientVerified: true,
    mcpScanned: false,
    mcpConfigCount: 0,
  });
  assert.equal(unscannedMcp.rows[3].statusLabel, '未检查');
  assert.equal(unscannedMcp.pillLabel, '检查不全');
  assert.notEqual(unscannedMcp.pillTone, 'safe');

  // Network conflict routes to open_network (never just rescan)
  const netConflict = evaluatePrivacyOverview({
    ...base,
    networkPolicyConflictCount: 1,
  });
  assert.equal(netConflict.primaryAction, 'open_network');

  // File scan truncation marks incomplete
  const truncatedFile = evaluatePrivacyOverview({
    ...base,
    hookClientVerified: true,
    fileTruncated: true,
  });
  assert.equal(truncatedFile.rows[1].statusLabel, '检查不全');
  assert.equal(truncatedFile.pillLabel, '检查不全');
});

test('evaluateDualSelfTest rejects timeout, crash, and benign false-positive', () => {
  const secretBlocked = { blocked: true, timedOut: false, exitCode: 2 };

  // Case 1: Normal pass
  const pass = evaluateDualSelfTest(secretBlocked, { blocked: false, timedOut: false, exitCode: 0 }, 'block');
  assert.equal(pass.status, 'passed');
  assert.equal(pass.passed, true);
  assert.equal(pass.label, '仅本地自测通过');

  // Case 2: Timeout with null exit code -> MUST NOT pass
  const timeout = evaluateDualSelfTest(secretBlocked, { blocked: false, timedOut: true, exitCode: null }, 'block');
  assert.equal(timeout.status, 'timeout');
  assert.equal(timeout.passed, false);

  // Case 3: Crash exit code 1 -> MUST NOT pass
  const crash = evaluateDualSelfTest(secretBlocked, { blocked: false, timedOut: false, exitCode: 1 }, 'block');
  assert.equal(crash.status, 'error');
  assert.equal(crash.passed, false);

  // Case 4: Benign false positive exit code 2 -> MUST report false_positive
  const fp = evaluateDualSelfTest(secretBlocked, { blocked: true, timedOut: false, exitCode: 2 }, 'block');
  assert.equal(fp.status, 'false_positive');
  assert.equal(fp.passed, false);

  // Case 5: Rule set to warn -> clearly distinguishes allowed under rule
  const warnRule = evaluateDualSelfTest(
    { blocked: false, timedOut: false, exitCode: 0 },
    { blocked: false, timedOut: false, exitCode: 0 },
    'warn',
  );
  assert.equal(warnRule.status, 'passed');
  assert.equal(warnRule.label, '按当前规则放行');
});
