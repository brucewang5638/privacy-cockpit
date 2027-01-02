import assert from 'node:assert/strict';
import test from 'node:test';
import { loadHookModule } from '../../tests/helpers/reactHookHarness';

test('读取和保存共用默认值，保留明确关闭的选项且只发送变更字段', async () => {
  const calls: [string, unknown][] = [];
  const service = loadHookModule(new URL('./updateService.ts', import.meta.url), {
    '@tauri-apps/api/core': {
      async invoke(command: string, params?: unknown) {
        calls.push([command, params]);
        return { auto_install: false, remind_on_update: false, skipped_version: ' 1.2.3 ' };
      },
    },
  }).exports;
  const original = await service.getUpdateSettings();
  assert.equal(original.auto_check, true);
  assert.equal(original.auto_install, false);
  assert.equal(original.remind_on_update, false);
  assert.equal(original.skipped_version, '1.2.3');
  const updated = await service.patchUpdateSettings({ remindOnUpdate: false });
  assert.deepEqual(updated, original);
  assert.deepEqual(calls, [
    ['get_update_settings', undefined],
    ['patch_update_settings', { remindOnUpdate: false }],
  ]);
});
