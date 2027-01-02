// 只在托管机的隔离用户下运行真实定时任务。只核对合成备份及请求计数。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createInterface } = require('node:readline');
const { requireHosted } = require('./desktop-install-evidence.cjs');

function verifyScheduledBackup({ enabled, name, bytes, lastBackup, methods, remote, lastUpload, uploaded }) {
  assert.match(name, /^cockpit_auto_backup_config_[^/\\]+\.zip$/);
  assert.ok(bytes?.length > 0 && Number.isFinite(Date.parse(lastBackup)), '未确认本轮本地备份');
  if (!enabled) {
    assert.ok(!methods.length && !remote && !lastUpload && !uploaded, '关闭外联后仍有 WebDAV 活动');
    return;
  }
  assert.equal(methods.filter(method => method === 'PUT').length, 1);
  assert.ok(uploaded === name && Number.isFinite(Date.parse(lastUpload)), '上传记录不符');
  assert.ok(remote && bytes.equals(remote), '远端归档与本地不一致');
}

async function withScheduledBackupProbe(temp, run) {
  requireHosted();
  const root = fs.mkdtempSync(path.join(temp, 'cockpit-delivery-'));
  fs.writeFileSync(path.join(root, 'fixture-only'), '');
  const log = path.join(root, 'scheduled-methods');
  fs.writeFileSync(log, '');
  const server = spawn('python', ['-B', '-u', path.join(__dirname, '../fixtures/loopback-webdav.py')], {
    cwd: root, stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true,
  });
  const closed = once(server, 'close');
  const timer = setTimeout(() => server.kill(), 20000);
  try {
    const lines = createInterface({ input: server.stdout });
    const [port] = await Promise.race([once(lines, 'line'), closed]);
    clearTimeout(timer);
    lines.close();
    assert.match(port, /^\d+$/);
    const remote = path.join(root, 'dav', 'scheduled');
    fs.mkdirSync(remote);
    const localDir = enabled => path.join(root, enabled ? 'enabled' : 'disabled');
    await run({
      settings(enabled) {
        return {
          auto_backup_enabled: true, auto_backup_include_config: true, auto_backup_include_accounts: false,
          auto_backup_last_backup_at: null, backup_directory: localDir(enabled),
          external_network_enabled: enabled, webdav_allowed_domains: '127.0.0.1', webdav_sync_enabled: true,
          webdav_sync_url: 'http://127.0.0.1:' + port + '/', webdav_sync_remote_dir: 'scheduled',
          webdav_sync_username: 'fixture', webdav_sync_password: 'test-only',
          webdav_sync_last_upload_at: null, webdav_sync_last_upload_file_name: null,
        };
      },
      verify(enabled, config) {
        // 两次重启共用服务端和计数文件。关闭期间必须确实执行了本地定时任务。
        assert.equal(server.exitCode, null);
        assert.equal(server.signalCode, null);
        const dir = localDir(enabled);
        const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter(name => name.endsWith('.zip')) : [];
        assert.equal(files.length, 1, '本轮定时备份 ZIP 数量不符');
        const [name] = files;
        const names = fs.readdirSync(remote);
        assert.equal(names.length, Number(enabled), '服务端文件数不符');
        const requests = fs.readFileSync(log, 'ascii').split(/\s+/).filter(Boolean);
        verifyScheduledBackup({
          enabled, name, bytes: fs.readFileSync(path.join(dir, name)), methods: requests,
          lastBackup: config.auto_backup_last_backup_at, lastUpload: config.webdav_sync_last_upload_at,
          uploaded: config.webdav_sync_last_upload_file_name,
          remote: names.includes(name) ? fs.readFileSync(path.join(remote, name)) : undefined,
        });
        console.log('PASS scheduled backup, external network', enabled, 'local ZIP 1, remote ZIP', names.length,
          'requests', requests.length);
      },
    });
  } finally {
    clearTimeout(timer);
    server.kill();
    await closed;
  }
}

module.exports = { withScheduledBackupProbe, verifyScheduledBackup };
