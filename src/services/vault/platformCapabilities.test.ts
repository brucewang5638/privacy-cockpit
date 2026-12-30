import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getPlatformCapabilities,
  getPlatformCapabilitiesForOs,
} from './platformAdapters';
import { normalizeFingerprintPlatform } from './vaultAccountPrivacySummary';

test('主力平台能力边界严格对齐且 antigravity_ide 不回落经典版指纹', () => {
  const codex = getPlatformCapabilities('codex');
  assert.equal(codex.supportsActiveAccountDetection, true);
  assert.equal(codex.supportsDeviceFingerprint, true);
  assert.equal(codex.supportsPreSendHook, true);
  assert.equal(codex.supportsSocks5Proxy, true);
  assert.equal(normalizeFingerprintPlatform('codex'), 'codex');

  const agy = getPlatformCapabilities('antigravity');
  assert.equal(agy.supportsDeviceFingerprint, true);
  assert.equal(normalizeFingerprintPlatform('antigravity'), 'antigravity');

  const agyIde = getPlatformCapabilities('antigravity_ide');
  assert.equal(agyIde.supportsDeviceFingerprint, false);
  assert.equal(normalizeFingerprintPlatform('antigravity_ide'), null);
  assert.equal(agyIde.featureVerification?.deviceFingerprint, 'unsupported');

  const claude = getPlatformCapabilities('claude_manager');
  assert.equal(claude.supportsSocks5Proxy, false);
  assert.equal(claude.supportsDeviceFingerprint, false);
  assert.equal(claude.supportsPreSendHook, true);
  assert.equal(normalizeFingerprintPlatform('claude_manager'), null);
});

test('操作系统差异按 OS 实际合并能力与验证等级，不将自动化测试冒充为真实客户端已验证', () => {
  const codexWin = getPlatformCapabilitiesForOs('codex', 'windows');
  const codexMac = getPlatformCapabilitiesForOs('codex', 'macos');
  const codexLinux = getPlatformCapabilitiesForOs('codex', 'linux');
  assert.match(codexWin.osNote ?? '', /MachineGuid/);
  assert.match(codexMac.osNote ?? '', /Keychain/);
  assert.equal(codexWin.featureVerification?.accountSwitch, 'automated_tested');
  assert.equal(codexMac.featureVerification?.accountSwitch, 'implemented_unverified');
  assert.equal(codexLinux.supportsDeviceFingerprint, false);
  assert.equal(codexLinux.featureVerification?.deviceFingerprint, 'unsupported');
  assert.notEqual(codexWin.featureVerification?.accountSwitch, 'real_client_verified');

  const geminiWin = getPlatformCapabilitiesForOs('gemini_desktop', 'windows');
  const geminiMac = getPlatformCapabilitiesForOs('gemini_desktop', 'macos');
  assert.equal(geminiWin.supportsSwitch, false);
  assert.equal(geminiWin.supportsOAuth, false);
  assert.equal(geminiWin.featureVerification?.accountSwitch, 'unsupported');
  assert.equal(geminiMac.supportsSwitch, true);
  assert.equal(geminiMac.supportsOAuth, true);
});
