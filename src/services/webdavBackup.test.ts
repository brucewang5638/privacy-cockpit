import assert from 'node:assert/strict';
import test from 'node:test';
import { loadHookModule } from '../../tests/helpers/reactHookHarness';
import type { WebdavSyncSettings } from './webdavSyncService';

const saved: WebdavSyncSettings = {
  enabled: true, url: 'https://server.invalid/dav/', username: 'alice', remote_dir: 'daily',
  has_password: true, retention_days: 15, last_upload_at: null, last_download_at: null,
  last_upload_file_name: null, last_download_file_name: null,
};
const local = { include_accounts: true, include_config: false, enabled: true,
  retention_days: 8, directory_path: '', last_backup_at: null };
function fixture(problem?: 'timeout' | 'conflict' | 'changed') {
  const calls: string[] = [];
  let current = saved;
  const service = loadHookModule(new URL('./webdavBackup.ts', import.meta.url), {
    './webdavSyncService': {
      getWebdavSyncSettings: async () => current,
      uploadAutoBackupToWebdav: async (name: string) => {
        calls.push('upload ' + name);
        if (problem) throw Error(problem + ' https://example.invalid/private');
        return { uploaded_files: [{file_name: 'one.zip'}], deleted_files: [] };
      },
      readWebdavBackupFile: async (name: string) => { calls.push('read ' + name); return 'payload'; },
      deleteWebdavBackupFile: async (name: string) => { calls.push('delete ' + name); },
    },
    './scheduledBackupService': {
      getAutoBackupSettings: async () => local,
      getSelectionFromAutoBackupSettings: () => ({ includeAccounts: true, includeConfig: false }),
      createManagedBackup: async (args: { selection: { includeConfig: boolean }; retentionDays: number; markAsLastRun: boolean }) => {
        assert.equal(args.selection.includeConfig, false);
        assert.equal(args.retentionDays, 8);
        assert.equal(args.markAsLastRun, true);
        calls.push('create');
        if (problem === 'changed') current = { ...saved, remote_dir: 'replaced' };
        return {file_name: 'one.json'};
      },
    },
    './fullEnvironmentBackupService': {
      inspectFullEnvironmentBackup: () => ({ accountCount: 2, hasConfig: false }),
      importFullEnvironmentBackup: async () => { calls.push('import'); },
    },
  }, { URL, Error });
  const api = service.exports as typeof import('./webdavBackup');
  return { api, calls, change: () => { current = { ...saved, remote_dir: 'another' }; } };
}

test('WebDAV 留空沿用密码，更换地址或账号须重新填写，清除时不能同时启用', () => {
  const { api } = fixture();
  const draft = api.toDraft(saved);
  assert.equal(draft.password, '');
  assert.equal(api.settingsInput(saved, draft).password, null);
  assert.throws(() => api.settingsInput(saved, { ...draft, url: 'https://another.invalid' }));
  assert.throws(() => api.settingsInput(saved, { ...draft, username: 'bob' }));
  assert.throws(() => api.settingsInput(saved, { ...draft, clearPassword: true }));
  assert.equal(api.settingsInput(saved, { ...draft, enabled: false, clearPassword: true }).clearPassword, true);
  for (const days of ['0', '366', '1.2', '']) assert.throws(() => api.settingsInput(saved, { ...draft, days }));
  assert.throws(() => api.settingsInput(saved, { ...draft, url: 'https://foo:bar@server.invalid', password: 'new' }));
});

test('WebDAV 手动上传沿用本地备份范围、保留期和计时，未启用时不创建文件', async () => {
  const { api, calls } = fixture();
  await assert.rejects(api.uploadSnapshot({ ...saved, enabled: false }, local));
  await assert.rejects(api.uploadSnapshot(saved, { ...local, include_config: true }));
  assert.deepEqual(calls, []);
  await api.uploadSnapshot(saved, local);
  assert.deepEqual(calls, ['create', 'upload one.json']);
});

test('WebDAV 读取只生成预览，确认前不写入本机，切换目录后拒绝旧列表操作', async () => {
  const { api, calls, change } = fixture();
  const preview = await api.previewBackup(saved, 'one.zip');
  assert.equal(preview.summary.accountCount, 2);
  assert.deepEqual(calls, ['read one.zip']);
  change();
  await assert.rejects(api.previewBackup(saved, 'one.zip'));
  await assert.rejects(api.removeBackup(saved, 'one.zip'));
  assert.deepEqual(calls, ['read one.zip']);
});

test('WebDAV 出错时不把请求内容、应用密码或服务器返回的原文写入界面', () => {
  const { api } = fixture();
  assert.doesNotMatch(api.connectionError(new Error('secret-example'), '测试失败'), /secret-example/);
  assert.match(api.connectionError('已关闭外连：WebDAV 同步不可用', '测试失败'), /外连/);
});

test('WebDAV 上传超时或远端冲突时保留已生成的本地副本，提示核对，不重试或删除', async () => {
  for (const problem of ['timeout', 'conflict'] as const) {
    const { api, calls } = fixture(problem);
    await assert.rejects(api.uploadSnapshot(saved, local), error => {
      const message = api.connectionError(error, 'failed');
      assert.match(message, /本地备份已生成/);
      assert.doesNotMatch(message, /private|invalid/);
      return true;
    });
    assert.deepEqual(calls, ['create', 'upload one.json']);
  }
});

test('备份写入期间用户更改远端目录时，禁止继续向新目录自动上传', async () => {
  const { api, calls } = fixture('changed');
  await assert.rejects(api.uploadSnapshot(saved, local), /设置已变化/);
  assert.deepEqual(calls, ['create']);
});
