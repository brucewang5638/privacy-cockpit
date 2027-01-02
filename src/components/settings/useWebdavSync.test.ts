import assert from 'node:assert/strict';
import test from 'node:test';
import { deferred, loadHookModule, settlePromises } from '../../../tests/helpers/reactHookHarness';
import type { WebdavSyncSettings } from '../../services/webdavSyncService';

async function openPanel() {
  const calls: string[] = [];
  const saving = deferred<void>();
  let remote: WebdavSyncSettings = {
    enabled: true, url: 'https://server.invalid/dav/', username: 'alice', remote_dir: 'daily',
    has_password: true, retention_days: 15, last_upload_at: null, last_download_at: null,
    last_upload_file_name: null, last_download_file_name: null,
  };
  const sync = {
    getWebdavSyncSettings: async () => remote,
    testWebdavSyncConnection: async () => { calls.push('test'); return { ok: true }; },
    saveWebdavSyncSettings: async ({ retentionDays }: { retentionDays: number }) => {
      calls.push('save');
      await saving.promise;
      remote = { ...remote, retention_days: retentionDays };
      return remote;
    },
    readWebdavBackupFile: async (name: string) => { calls.push('read ' + name); return 'snapshot-' + calls.length; },
    deleteWebdavBackupFile: async (name: string) => { calls.push('delete ' + name); },
  };
  const backup = { getAutoBackupSettings: async () => ({ include_accounts: true, include_config: true }) };
  const transfer = {
    inspectFullEnvironmentBackup: () => ({ accountCount: 1, hasConfig: true }),
    importFullEnvironmentBackup: async (json: string) => {
      calls.push('import ' + json);
      return { importedAccountCount: 1, restoredConfig: true, warnings: [] };
    },
  };
  // 复用实际的目标核对与预览逻辑，只替换读写本机和远端的边界。
  const service = loadHookModule(new URL('../../services/webdavBackup.ts', import.meta.url), {
    './webdavSyncService': sync, './scheduledBackupService': backup, './fullEnvironmentBackupService': transfer,
  }, { URL, Error });
  const list = { files: [], selectSource() {}, update() {}, refresh: async () => { calls.push('list'); } };
  const hook = loadHookModule(new URL('./useWebdavSync.ts', import.meta.url), {
    '../../services/webdavBackup': service.exports,
    '../../services/webdavSyncService': sync,
    '../../services/scheduledBackupService': backup,
    '../../services/fullEnvironmentBackupService': transfer,
    '../../hooks/useWebdavBackupList': { useWebdavBackupList: () => list },
  }, { Error });
  hook.render(() => hook.exports.useWebdavSync());
  await settlePromises();
  const state = () => hook.flush() as ReturnType<typeof import('./useWebdavSync').useWebdavSync>;
  return { state, calls, saving };
}

test('WebDAV 打开面板不联网，测试不保存，更改未保存时不从旧目录下载', async () => {
  const { state, calls, saving } = await openPanel();
  assert.deepEqual(calls, []);
  state().change({ days: '21' });
  await state().test();
  await state().refresh();
  await state().preview('one.zip');
  state().ask({ kind: 'save' });
  assert.deepEqual(calls, ['test']);
  const confirm = state();
  const pending = confirm.execute();
  await confirm.execute();
  saving.resolve();
  await pending;
  assert.deepEqual(calls, ['test', 'save']);
  assert.equal(state().dirty, false);
  assert.equal(state().saved?.retention_days, 21);
  await state().refresh();
  assert.deepEqual(calls, ['test', 'save', 'list']);
});

test('WebDAV 取消预览不写入，确认恢复使用看到的那一份，删除只操作指定的远端文件', async () => {
  const { state, calls } = await openPanel();
  await state().preview('one.zip');
  assert.equal(state().confirm?.kind, 'restore');
  state().ask();
  await state().execute();
  assert.deepEqual(calls, ['read one.zip']);
  await state().preview('two.zip');
  await state().execute();
  state().ask({ kind: 'delete', name: 'one.json' });
  state().ask();
  await state().execute();
  assert.deepEqual(calls, ['read one.zip', 'read two.zip', 'import snapshot-2']);
  state().ask({ kind: 'delete', name: 'one.zip' });
  await state().execute();
  assert.deepEqual(calls, ['read one.zip', 'read two.zip', 'import snapshot-2', 'delete one.zip']);
});
