import assert from 'node:assert/strict';
import test from 'node:test';
import { loadHookModule } from '../../tests/helpers/reactHookHarness';
import { quotaAlertFields } from '../components/quickSettingsPlatform';

function simulator(config: Record<string, unknown>) {
  const patches: unknown[] = [];
  let changed = 0;
  const window = new EventTarget();
  window.addEventListener('config-updated', () => changed++);
  const service = loadHookModule(new URL('./quotaAlertSettings.ts', import.meta.url), {
    '../components/quickSettingsPlatform': { quotaAlertFields },
    '@tauri-apps/api/core': { async invoke(command: string, args?: { updates: object }) {
      if (command === 'get_general_config') return config;
      assert.equal(command, 'patch_general_config');
      assert.ok(args);
      patches.push({ ...args.updates });
      Object.assign(config, args.updates);
    } },
  }, { window, Event }).exports;
  return { service, patches, changes: () => changed };
}

test('预警设置保存和撤销只影响对应的 Codex 时间窗口', async () => {
  const { service, patches, changes } = simulator({
    codex_quota_alert_enabled: true,
    codex_quota_alert_primary_threshold: 20,
    codex_quota_alert_secondary_threshold: 10,
  });
  const initial = await service.readQuotaPreferences('codex');
  assert.deepEqual(patches, []);
  await service.saveQuotaPreferences('codex', initial, { ...initial, weekly: '0' });
  const updated = await service.readQuotaPreferences('codex');
  assert.equal(updated.weekly, '0');
  await service.saveQuotaPreferences('codex', updated, initial);
  assert.deepEqual(patches, [
    { codex_quota_alert_secondary_threshold: 0 },
    { codex_quota_alert_secondary_threshold: 10 },
  ]);
  assert.equal(changes(), 2);
});

test('预警字段缺失和输入非法均不能写入，关闭时只提交对应平台开关', async () => {
  const { service, patches, changes } = simulator({
    trae_solo_cn_quota_alert_enabled: true, trae_solo_cn_quota_alert_threshold: 30,
  });
  await assert.rejects(service.readQuotaPreferences('trae'));
  const value = await service.readQuotaPreferences('trae_solo_cn');
  for (const primary of ['', '0.5', '-1', '101', '2e1']) {
    await assert.rejects(service.saveQuotaPreferences('trae_solo_cn', value, { ...value, primary }));
  }
  assert.equal(changes(), 0);
  await service.saveQuotaPreferences('trae_solo_cn', value, { ...value, enabled: false });
  assert.deepEqual(patches, [{ trae_solo_cn_quota_alert_enabled: false }]);
});
