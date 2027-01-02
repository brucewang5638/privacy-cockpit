import assert from 'node:assert/strict';
import test from 'node:test';
import { getAppPathKeyForTarget, quickSettingsPlatform } from './quickSettingsPlatform';

test('快捷设置按客户端和平台读写相同的路径字段', () => {
  const current = quickSettingsPlatform('antigravity', 'antigravity_ide');
  const legacy = quickSettingsPlatform('antigravity', 'antigravity');
  assert.equal(getAppPathKeyForTarget(current.appTarget!), 'antigravity_app_path');
  assert.equal(getAppPathKeyForTarget(legacy.appTarget!), 'antigravity_legacy_app_path');
  const copilot = quickSettingsPlatform('github_copilot', 'antigravity_ide');
  assert.equal(getAppPathKeyForTarget(copilot.appTarget!), 'vscode_app_path');
  assert.equal(copilot.refreshKey, 'ghcp_auto_refresh_minutes');
  const mini = quickSettingsPlatform('minimaxcode', 'antigravity_ide');
  assert.equal(getAppPathKeyForTarget(mini.appTarget!), 'minimax_code_app_path');
  assert.equal(mini.quotaAlertThresholdKey, 'minimax_code_quota_alert_threshold');
  assert.equal(quickSettingsPlatform('workbuddy_ai', 'antigravity_ide').appTarget, undefined);
  assert.equal(quickSettingsPlatform('grok', 'antigravity_ide').appTarget, undefined);
});
