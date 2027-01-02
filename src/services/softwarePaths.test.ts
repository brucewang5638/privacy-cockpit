import test from 'node:test';
import assert from 'node:assert/strict';
import { loadHookModule } from '../../tests/helpers/reactHookHarness';

function pathsService() {
  const calls: unknown[][] = [];
  const harness = loadHookModule(new URL('./softwarePaths.ts', import.meta.url), {
    '@tauri-apps/api/core': {
      invoke: async (...args: unknown[]) => { calls.push(args); },
    },
  });
  const { saveSoftwarePaths, pickSoftwarePaths } = harness.exports;
  return { calls, saveSoftwarePaths, pickSoftwarePaths };
}

test('只保存变更的路径，允许显式清空并忽略备份中的其他设置', async () => {
  const { calls, saveSoftwarePaths } = pathsService();
  await saveSoftwarePaths({
    codex_app_path: '', claude_app_path: 'C:/Apps/Claude',
    theme: 'x', show_tray_icon: false, auto_switch_enabled: true,
    cursor_app_path: 0, windsurf_app_path: null, arbitrary_app_path: '/tmp/example',
  });
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [[
    'patch_general_config', { updates: { codex_app_path: '', claude_app_path: 'C:/Apps/Claude' } },
  ]]);
});

test('空补丁、非字符串和继承字段都不应触发写入', async () => {
  const { calls, saveSoftwarePaths } = pathsService();
  await saveSoftwarePaths(Object.create({ codex_app_path: 'other' }));
  await saveSoftwarePaths({ cursor_app_path: false });
  assert.equal(calls.length, 0);
});

test('路径读取和导出仅接受设置页的五种路径字段', () => {
  const { pickSoftwarePaths } = pathsService();
  const config = {
    codex_app_path: 'c', claude_app_path: 'a', cursor_app_path: 'b',
    windsurf_app_path: 'w', antigravity_app_path: 'g',
  };
  assert.deepEqual(JSON.parse(JSON.stringify(pickSoftwarePaths({ ...config, theme: 'dark' }))), config);
});
