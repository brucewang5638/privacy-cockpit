import assert from 'node:assert/strict';
import { after, afterEach, before, test } from 'node:test';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import {
  deleteRecycledAccounts,
  listRecycledAccounts,
  restoreRecycledAccount,
  saveRecycledAccounts,
} from './accountRecycleBinService';

before(() => Object.defineProperty(globalThis, 'window', { configurable: true, value: {} }));
afterEach(clearMocks);
after(() => { Reflect.deleteProperty(globalThis, 'window'); });

for (const platform of ['antigravity', 'codex'] as const) {
  test(platform + ' 回收站按平台分发，导出只使用确认时的条目', async () => {
    const calls: unknown[] = [];
    const ids = ['one'];
    mockIPC((command, payload) => {
      if (command === 'plugin:dialog|save') {
        ids.push('later');
        return 'copy.json';
      }
      calls.push([command, payload]);
      return [];
    });
    await listRecycledAccounts(platform);
    await restoreRecycledAccount(platform, 'one');
    assert.equal(await saveRecycledAccounts(platform, ids), true);
    await deleteRecycledAccounts(platform, ['one'], false);
    await deleteRecycledAccounts(platform, ['one', 'two'], true);
    assert.deepEqual(calls, [
      ['list_' + platform + '_recycled_accounts', {}],
      ['restore_' + platform + '_recycled_account', { recycleId: 'one' }],
      ['export_' + platform + '_recycled_accounts', { recycleIds: ['one'], path: 'copy.json' }],
      platform === 'codex'
        ? ['delete_codex_recycled_account', { recycleId: 'one' }]
        : ['delete_antigravity_recycled_accounts', { recycleIds: ['one'] }],
      [platform === 'codex' ? 'empty_codex_recycle_bin' : 'delete_antigravity_recycled_accounts',
        { recycleIds: ['one', 'two'] }],
    ]);
  });
}

test('用户取消导出时不提交任何回收站操作，Gemini 桌面端恢复仍走专属命令', async () => {
  const calls: unknown[] = [];
  mockIPC((command, payload) => {
    if (command === 'plugin:dialog|save') return null;
    calls.push([command, payload]);
  });
  assert.equal(await saveRecycledAccounts('codex', ['one']), false);
  assert.equal(await saveRecycledAccounts('antigravity', []), false);
  await restoreRecycledAccount('gemini_desktop', 'two');
  assert.deepEqual(calls, [['restore_gemini_desktop_recycled_account', { recycleId: 'two' }]]);
});
