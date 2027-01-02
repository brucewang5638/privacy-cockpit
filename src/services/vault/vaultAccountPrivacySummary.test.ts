import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatProxyHostSafe,
  hasAppliedFingerprintTarget,
  normalizeFingerprintPlatform,
  summarizeAccountFingerprint,
  summarizeAccountNetwork,
} from './vaultAccountPrivacySummary';
import type { AccountPrivacyProfile } from '../../stores/privacy/useAccountPrivacyStore';
import type { FingerprintProfileView } from '../privacyShieldService';

const baseProfile: AccountPrivacyProfile = {
  accountKey: 'codex:a1',
  platformId: 'codex',
  accountId: 'a1',
  accountLabel: 'alice@example.test',
  networkPolicy: 'standard',
  useCustomProxy: false,
  proxyUrl: '',
  telemetryBlocked: false,
  updatedAt: 1,
};

const baseFp: FingerprintProfileView = {
  accountKey: 'codex:a1',
  platformId: 'codex',
  accountId: 'a1',
  accountLabel: 'alice@example.test',
  mode: 'simulated',
  installationIdMasked: '1111••••9999',
  machineIdMasked: 'abcd••••wxyz',
  devDeviceIdMasked: '2222••••8888',
  sqmIdMasked: '3333••••7777',
  appliedTargets: [],
  createdAt: 1,
  updatedAt: 1,
};

test('formatProxyHostSafe strips credentials and paths', () => {
  assert.equal(formatProxyHostSafe('http://user:secret@127.0.0.1:7890/path?token=1'), '127.0.0.1:7890');
  assert.equal(formatProxyHostSafe('socks5://pass@proxy.example.com:1080'), 'proxy.example.com:1080');
  assert.equal(formatProxyHostSafe('127.0.0.1:7890'), '127.0.0.1:7890');
  assert.equal(formatProxyHostSafe(''), '');
});

test('summarizeAccountNetwork produces plain-language summaries for all 6 states', () => {
  const none = { conflict: false, sharedNormal: false, unsupported: false };

  const follow = summarizeAccountNetwork(undefined, none);
  assert.equal(follow.shortText, '网络：跟随电脑');
  assert.equal(follow.tone, 'is-muted');

  const followShared = summarizeAccountNetwork(
    { ...baseProfile, lastTestedIp: '1.2.3.4' },
    { ...none, sharedNormal: true },
  );
  assert.equal(followShared.shortText, '网络：跟随电脑 · 1.2.3.4');
  assert.equal(followShared.tone, 'is-info');

  const pendingProxy = summarizeAccountNetwork(
    { ...baseProfile, useCustomProxy: true, proxyUrl: 'http://u:p@127.0.0.1:7890' },
    none,
  );
  assert.equal(pendingProxy.shortText, '网络：独立代理 127.0.0.1:7890');
  assert.equal(pendingProxy.tone, 'is-warn');
  assert.ok(!pendingProxy.detailText.includes('u:p'));

  const verifiedProxy = summarizeAccountNetwork(
    {
      ...baseProfile,
      useCustomProxy: true,
      proxyUrl: 'http://127.0.0.1:7890',
      lastTestedIp: '5.6.7.8',
      clientConnectionVerified: true,
    },
    none,
  );
  assert.equal(verifiedProxy.shortText, '网络：独立代理 · 5.6.7.8');
  assert.equal(verifiedProxy.tone, 'is-ok');

  const conflict = summarizeAccountNetwork(
    { ...baseProfile, useCustomProxy: true, proxyUrl: 'http://127.0.0.1:7890', lastTestedIp: '9.9.9.9' },
    { ...none, conflict: true },
  );
  assert.equal(conflict.shortText, '网络：独立出口冲突');
  assert.equal(conflict.tone, 'is-err');

  const unsupported = summarizeAccountNetwork(
    { ...baseProfile, useCustomProxy: true, proxyUrl: 'socks5://127.0.0.1:1080' },
    { ...none, unsupported: true },
  );
  assert.equal(unsupported.shortText, '网络：代理不兼容');
  assert.equal(unsupported.tone, 'is-err');
});

test('hasAppliedFingerprintTarget matches exact target ids and strict config paths only', () => {
  assert.equal(hasAppliedFingerprintTarget({ ...baseFp, appliedTargets: ['codex'] }, 'codex'), true);
  assert.equal(
    hasAppliedFingerprintTarget(
      { ...baseFp, appliedTargets: ['C:\\Users\\bruce\\.codex\\installation_id'] },
      'codex',
    ),
    true,
  );
  assert.equal(
    hasAppliedFingerprintTarget(
      { ...baseFp, appliedTargets: ['~/.codex/installation_id'] },
      'codex',
    ),
    true,
  );
  // Reject backup/sibling filenames and cross-IDE storage.json paths
  assert.equal(
    hasAppliedFingerprintTarget(
      { ...baseFp, appliedTargets: ['C:\\Users\\bruce\\.codex\\installation_id.bak'] },
      'codex',
    ),
    false,
  );
  const agyFp: FingerprintProfileView = {
    ...baseFp,
    accountKey: 'antigravity:a1',
    platformId: 'antigravity',
    appliedTargets: ['C:\\Users\\bruce\\AppData\\Roaming\\Antigravity\\User\\globalStorage\\storage.json'],
  };
  assert.equal(hasAppliedFingerprintTarget(agyFp, 'antigravity'), true);
  assert.equal(hasAppliedFingerprintTarget(agyFp, 'codex'), false);
  const agyWithCursorPath: FingerprintProfileView = {
    ...agyFp,
    appliedTargets: ['C:\\Users\\bruce\\AppData\\Roaming\\Cursor\\User\\globalStorage\\storage.json'],
  };
  assert.equal(hasAppliedFingerprintTarget(agyWithCursorPath, 'antigravity'), false);
  assert.equal(hasAppliedFingerprintTarget({ ...baseFp, appliedTargets: [] }, 'codex'), false);
});

test('summarizeAccountFingerprint distinguishes verified, mismatched, unverified, allocated and off states', () => {
  assert.equal(normalizeFingerprintPlatform('antigravity_ide'), null);
  assert.equal(normalizeFingerprintPlatform('claude_manager'), null);

  const unsupportedIde = summarizeAccountFingerprint('antigravity_ide', null, true, true);
  assert.equal(unsupportedIde.supported, false);
  assert.equal(unsupportedIde.shortText, '指纹：暂不支持');

  const unsupported = summarizeAccountFingerprint('claude_manager', null, true);
  assert.equal(unsupported.supported, false);
  assert.equal(unsupported.shortText, '指纹：暂不支持');

  const followLocal = summarizeAccountFingerprint('codex', null, false);
  assert.equal(followLocal.supported, true);
  assert.equal(followLocal.shortText, '指纹：沿用当前配置');
  assert.equal(followLocal.tone, 'is-muted');

  const generatedOff = summarizeAccountFingerprint('codex', baseFp, false);
  assert.equal(generatedOff.shortText, '指纹：沿用当前配置');
  assert.equal(generatedOff.tone, 'is-muted');

  const nextSwitchNoFp = summarizeAccountFingerprint('codex', null, true, false);
  assert.equal(nextSwitchNoFp.shortText, '指纹：独立编号（下次切号生效）');
  assert.equal(nextSwitchNoFp.tone, 'is-info');

  const allocatedInactive = summarizeAccountFingerprint('codex', baseFp, true, false);
  assert.equal(allocatedInactive.shortText, '指纹：已分配编号 1111••••9999');
  assert.equal(allocatedInactive.tone, 'is-info');

  const activeNoProfile = summarizeAccountFingerprint('codex', null, true, true);
  assert.equal(activeNoProfile.shortText, '指纹：尚未分配（重新切号生效）');
  assert.equal(activeNoProfile.tone, 'is-warn');

  // Missing localConfigStatus or explicit not_checked/unreadable/invalid MUST report unconfirmed
  for (const status of [undefined, 'not_checked', 'unreadable', 'invalid'] as const) {
    const unconfirmed = summarizeAccountFingerprint(
      'codex',
      { ...baseFp, appliedTargets: [], localConfigStatus: status, matchesLocalConfig: false },
      true,
      true,
    );
    assert.equal(unconfirmed.shortText, '指纹：暂时无法确认');
    assert.equal(unconfirmed.tone, 'is-warn');
  }

  for (const status of ['mismatched', 'missing'] as const) {
    const activeMismatch = summarizeAccountFingerprint(
      'codex',
      { ...baseFp, appliedTargets: [], localConfigStatus: status, matchesLocalConfig: false },
      true,
      true,
    );
    assert.equal(activeMismatch.shortText, '指纹：设备编号与预期不一致');
    assert.equal(activeMismatch.tone, 'is-warn');
  }

  const activeMatched = summarizeAccountFingerprint(
    'codex',
    {
      ...baseFp,
      appliedTargets: ['C:\\Users\\bruce\\.codex\\installation_id'],
      localConfigStatus: 'matched',
      matchesLocalConfig: true,
    },
    true,
    true,
  );
  assert.equal(activeMatched.shortText, '指纹：本机配置已确认 · 1111••••9999');
  assert.equal(activeMatched.tone, 'is-ok');
  assert.match(activeMatched.detailText, /重启/);

  const inactiveMatched = summarizeAccountFingerprint(
    'codex',
    {
      ...baseFp,
      appliedTargets: ['C:\\Users\\bruce\\.codex\\installation_id'],
      localConfigStatus: 'matched',
      matchesLocalConfig: true,
    },
    true,
    false,
  );
  assert.equal(inactiveMatched.shortText, '指纹：本机当前为此编号 · 1111••••9999');
  assert.equal(inactiveMatched.tone, 'is-warn');
  assert.match(inactiveMatched.detailText, /不是当前使用中账号/);

  const appliedHistorical = summarizeAccountFingerprint(
    'codex',
    {
      ...baseFp,
      appliedTargets: ['C:\\Users\\bruce\\.codex\\installation_id'],
      localConfigStatus: 'mismatched',
      matchesLocalConfig: false,
    },
    true,
    false,
  );
  assert.equal(appliedHistorical.shortText, '指纹：已分配编号 1111••••9999');
  assert.equal(appliedHistorical.tone, 'is-info');
  assert.match(appliedHistorical.detailText, /下次切到此账号时会自动写入/);

  const readError = summarizeAccountFingerprint('codex', null, true, true, {
    status: 'error',
    error: '档案 JSON 损坏',
  });
  assert.equal(readError.shortText, '指纹：档案读取失败');
  assert.equal(readError.tone, 'is-err');
  assert.match(readError.detailText, /档案 JSON 损坏/);
  assert.match(readError.detailText, /未被覆盖/);

  const staleCache = summarizeAccountFingerprint(
    'codex',
    { ...baseFp, localConfigStatus: 'matched', matchesLocalConfig: true },
    true,
    true,
    { status: 'stale', error: '权限不足' },
  );
  assert.equal(staleCache.shortText, '指纹：缓存状态（最新读取失败）');
  assert.equal(staleCache.tone, 'is-warn');
  assert.match(staleCache.detailText, /历史缓存/);
  assert.match(staleCache.detailText, /权限不足/);
});
