const test = require('node:test');
const assert = require('node:assert/strict');
const { verifyService, verifyDisabledPreferences } = require('./desktop-startup.cjs');

test('正常启动须核对服务记录与同一 PID 真实监听，不能接受旧记录或外网绑定', () => {
  const app = { pid: 47, port: 19528, enabled: true };
  const record = { pid: 47, ws_port: 19528 };
  const socket = [{ port: 19528, address: '127.0.0.1' }];
  verifyService(app, record, socket);
  for (const invalid of [null, { ...record, pid: 42 }, { ...record, ws_port: 1 }]) {
    assert.throws(() => verifyService(app, invalid, socket));
  }
  for (const sockets of [[], [{ port: 19528, address: '0.0.0.0' }],
    [...socket, { port: 18081, address: '127.0.0.1' }]]) {
    assert.throws(() => verifyService(app, record, sockets));
  }
  const disabled = { ...app, enabled: false };
  verifyService(disabled, null, []);
  assert.throws(() => verifyService(disabled, record, []));
  assert.throws(() => verifyService(disabled, null, socket));
  // 主端口释放但备用端口仍在工作时，不能报告已关闭。
  assert.throws(() => verifyService(disabled, null, [{ port: 19529, address: '127.0.0.1' }]));
  assert.throws(() => verifyService(app, record, [...socket, { port: 19529, address: '127.0.0.1' }]));
  assert.throws(() => verifyService(app, record, [...socket, { port: 19528, address: '::' }]));
  verifyService({ ...app, port: 19529, preferred: 19528 }, { ...record, ws_port: 19529 },
    [{ port: 19529, address: '127.0.0.1' }]);
});

test('关闭后重启必须读到明确的统计撤销和更新停用，缺文件、只关闭一项都不能视为通过', () => {
  const consent = { basicUsageStatsEnabled: false, localSemanticEnabled: false, consentState: 'configured' };
  const updates = { auto_check: false, auto_install: false };
  verifyDisabledPreferences(consent, updates);
  for (const state of [null, {}, { ...consent, consentState: 'uninitialized' },
    { ...consent, basicUsageStatsEnabled: true }, { ...consent, localSemanticEnabled: true }]) {
    assert.throws(() => verifyDisabledPreferences(state, updates));
  }
  for (const state of [null, {}, { ...updates, auto_install: true }, { ...updates, auto_check: true }]) {
    assert.throws(() => verifyDisabledPreferences(consent, state));
  }
});

test('定时备份须有本地新归档，停用后无请求，启用后只有一次与本地一致的上传', () => {
  const { verifyScheduledBackup } = require('./scheduled-backup-probe.cjs');
  const bytes = Buffer.from('synthetic');
  const name = 'cockpit_auto_backup_config_20270102_030000.zip';
  const at = '2027-01-02T03:00:00Z';
  const disabled = { enabled: false, name, bytes, lastBackup: at, methods: [] };
  const enabled = { ...disabled, enabled: true, methods: ['PROPFIND', 'PUT'], remote: bytes, lastUpload: at, uploaded: name };
  verifyScheduledBackup(disabled);
  verifyScheduledBackup(enabled);
  for (const invalid of [
    { ...disabled, name: null }, { ...disabled, lastBackup: null }, { ...disabled, bytes: Buffer.alloc(0) },
    { ...disabled, methods: ['PROPFIND'] }, { ...disabled, lastUpload: at }, { ...disabled, remote: bytes },
    { ...enabled, methods: ['PUT', 'PUT'] }, { ...enabled, uploaded: 'old.zip' },
    { ...enabled, remote: Buffer.from('different') }, { ...enabled, lastUpload: null },
  ]) assert.throws(() => verifyScheduledBackup(invalid));
});
