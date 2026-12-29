import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computePrivacyPillStatus,
  evaluateAccountNetworkStatus,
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
