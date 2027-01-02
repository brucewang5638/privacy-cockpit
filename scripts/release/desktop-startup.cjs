// 仅在全新托管系统上运行正式入口。凭据、窗口文字、个人文件和原始服务记录都不输出。
const assert = require('node:assert/strict');
const { spawn, spawnSync, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { download, requireHosted } = require('./desktop-install-evidence.cjs');
const { createDmgMounts } = require('./dmg-mounts.cjs');

const { withScheduledBackupProbe } = require('./scheduled-backup-probe.cjs');
const win = process.platform === 'win32';
const run = (file, args) => execFileSync(file, args, { timeout: 30000, encoding: 'utf8' }).trim();
const ps = script => run('pwsh', ['-NoProfile', '-NonInteractive', '-Command', "$ErrorActionPreference='Stop';" + script]);
const read = file => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;

function verifyService({ pid, port, enabled, preferred = port }, record, sockets) {
  // 只检查投影字段。不要在断言失败时打印完整记录，其中包含会话鉴权信息。
  assert.equal(Boolean(record), enabled, '启动状态文件不符');
  assert.ok(!sockets.some(s => s.port === 18081), '默认网页报告不应监听');
  // 覆盖应用允许的 100 个插件端口，不能漏掉停用后遗留的备用端口。
  const bound = sockets.filter(s => s.port >= preferred && s.port < preferred + 100);
  assert.equal(bound.length, Number(enabled), '服务端口未按配置启停');
  if (enabled) {
    assert.equal(record.pid, pid);
    assert.equal(record.ws_port, port);
    assert.equal(bound[0].port, port);
    assert.equal(bound[0].address, '127.0.0.1');
  }
}

function verifyDisabledPreferences(consent, updates) {
  assert.equal(consent?.consentState, 'configured');
  assert.equal(consent?.basicUsageStatsEnabled, false);
  assert.equal(consent?.localSemanticEnabled, false);
  assert.equal(updates?.auto_check, false);
  assert.equal(updates?.auto_install, false);
}

async function until(probe, message, seconds = 50) {
  const stop = Date.now() + seconds * 1000;
  do {
    const result = await probe();
    if (result) return result;
    await delay(450);
  } while (Date.now() < stop);
  throw Error(message);
}

function prepare(temp) {
  const root = fs.mkdtempSync(path.join(temp, 'ordinary-'));
  const meta = download(root, 'current', process.env.CANDIDATE);
  const prefix = path.join(root, 'current', 'Privacy.Cockpit_' + meta.version);
  let exe;
  if (win) {
    const folder = path.join(root, 'app');
    fs.mkdirSync(folder);
    run('tar', ['-xf', prefix + '_x64-portable.zip', '-C', folder]);
    exe = path.join(folder, path.basename(prefix) + '_x64-portable', 'privacy-cockpit.exe');
  } else {
    const mounts = createDmgMounts();
    mounts.installExitHandlers();
    const mount = mounts.attach(fs.mkdtempSync(path.join(root, 'mnt-')), prefix +
      (process.arch === 'arm64' ? '_aarch64.dmg' : '_x64.dmg'), { readOnly: true });
    const dest = path.join(root, 'Privacy Cockpit.app');
    try { run('ditto', [path.join(mount.mountPoint, 'Privacy Cockpit.app'), dest]); }
    finally { mounts.detach(mount); }
    const binary = run('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleExecutable', path.join(dest, 'Contents/Info.plist')]);
    assert.equal(path.basename(binary), binary);
    exe = path.join(dest, 'Contents/MacOS', binary);
  }
  fs.accessSync(exe, fs.constants.X_OK);
  fs.writeFileSync(path.join(root, 'binary'), exe, { flag: 'wx' });
  fs.appendFileSync(process.env.GITHUB_ENV, 'STARTUP_ROOT=' + root + '\n');
}

function observe(pid, temp) {
  if (win) {
    const state = JSON.parse(ps('$p=Get-Process -Id ' + pid + ';' +
      '$s=@(Get-NetTCPConnection -State Listen -OwningProcess $p.Id -ErrorAction SilentlyContinue |' +
      ' ForEach-Object {@{address=$_.LocalAddress;port=[int]$_.LocalPort}});' +
      '@{windows=[int]($p.MainWindowHandle -ne 0);sockets=$s;rss=$p.WorkingSet64}|ConvertTo-Json -Compress'));
    return state;
  }
  const windows = Number(run(path.join(temp, 'window-probe'), [String(pid), 'count']));
  const rss = Number(run('ps', ['-o', 'rss=', '-p', String(pid)])) * 1024;
  const report = spawnSync('/usr/sbin/lsof', ['-nP', '-a', '-p', String(pid), '-iTCP', '-sTCP:LISTEN', '-Fn'],
    { encoding: 'utf8', timeout: 10000 });
  assert.ok(report.status === 0 || (report.status === 1 && !report.stderr));
  const sockets = [...report.stdout.matchAll(/^n(.+):(\d+)$/gm)].map(m => ({ address: m[1], port: +m[2] }));
  return { windows, rss, sockets };
}

async function reserve() {
  const server = net.createServer(socket => socket.destroy());
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server;
}

async function exercise(temp, dav) {
  const root = fs.realpathSync(process.env.STARTUP_ROOT);
  assert.equal(path.dirname(root), temp);
  assert.match(path.basename(root), /^ordinary-[\w-]+$/);
  const exe = fs.realpathSync(fs.readFileSync(path.join(root, 'binary'), 'utf8'));
  assert.ok(exe.startsWith(root + path.sep));
  const data = path.join(root, 'empty-profile');
  fs.mkdirSync(data);
  const config = path.join(data, 'config.json');
  const status = path.join(data, 'server.json');
  const stale = [];
  const failures = [];
  for (const phase of ['fresh', 'disabled', 'occupied']) {
    const enabled = phase !== 'disabled';
    const occupied = phase === 'occupied' ? await reserve() : null;
    const preferred = occupied?.address().port ?? 19528;
    if (phase !== 'fresh') {
      fs.writeFileSync(config, JSON.stringify({ ...read(config), ws_enabled: enabled, ws_port: preferred,
        ...dav.settings(phase === 'occupied'), report_enabled: false, close_behavior: 'quit' }));
    }
    const env = { ...process.env, PRIVACY_COCKPIT_DATA_DIR: data,
      PRIVACY_COCKPIT_VAULT_DIR: path.join(root, 'vault') };
    assert.ok(!env.GH_TOKEN && !env.GITHUB_TOKEN);
    const start = Date.now();
    const child = spawn(exe, [], { cwd: root, env, stdio: 'ignore' });
    const finished = once(child, 'exit');
    const pid = child.pid;
    assert.ok(pid);
    const nativeUI = (...args) => spawnSync('pwsh', ['-NoProfile', '-STA', '-NonInteractive', '-File',
      path.join(__dirname, 'first-use-windows.ps1'), '-AppPid', String(pid), '-ProfileRoot', root, ...args],
      { timeout: 120000, stdio: 'inherit' }).status;
    const alive = () => assert.ok(child.exitCode === null && !child.signalCode, '桌面提前退出');
    try {
      const initial = await until(() => {
        alive();
        const state = observe(pid, temp);
        return state.windows && state;
      }, '未发现可见的主窗口');
      const first = Date.now() - start;
      console.log('WINDOW', phase, first, 'ms, main process RSS', Math.round(initial.rss / 1048576), 'MiB');
      if (win && phase === 'fresh') {
        if (nativeUI() !== 0) failures.push('首次使用');
      }
      await delay(5000);
      alive();
      const current = observe(pid, temp);
      const record = read(status);
      const port = occupied ? record?.ws_port : preferred;
      if (occupied) assert.ok(port > preferred && port < preferred + 100);
      verifyService({ pid, port, enabled, preferred }, record, current.sockets);
      assert.ok(!fs.existsSync(path.join(data, 'account_usage_attribution.json')), '空库出现用量归因文件');
      console.log('PASS', phase, 'service state, default report off, no attribution file, window count', current.windows);
      // 关闭后跨过后台任务的五分钟启动延迟。只查状态、进程和文件，不把静态设置当作断网证据。
      const checkPreferences = () => {
        if (win) verifyDisabledPreferences(
          read(path.join(root, 'vault/privacy_consent.json')), read(path.join(root, 'vault/update_settings.json')));
      };
      checkPreferences();
      if (phase === 'disabled' && process.env.IDLE_PROBE === '1') {
        const idleStart = Date.now();
        for (const minute of [1, 5, 10]) {
          await delay(Math.max(0, idleStart + minute * 60000 - Date.now()));
          alive();
          const next = observe(pid, temp);
          assert.ok(next.windows > 0);
          verifyService({ pid, port, enabled, preferred }, read(status), next.sockets);
          checkPreferences();
          assert.ok(!fs.existsSync(path.join(data, 'account_usage_attribution.json')));
          console.log('PASS idle minute', minute, 'main RSS MiB', Math.round(next.rss / 1048576));
        }
      }
      if (phase === 'occupied') {
        // 再次启动后启用回环 WebDAV，等待正式的五分钟调度器，不直接调用上传接口。
        await until(() => {
          alive();
          return read(config)?.webdav_sync_last_upload_at;
        }, '启用外联后未发现定时上传记录', 420);
      }
      if (win) {
        if (phase === 'fresh') assert.equal(nativeUI('-Quit'), 0);
        else assert.equal(ps('(Get-Process -Id ' + pid + ').CloseMainWindow()'), 'True');
      } else run(path.join(temp, 'window-probe'), [String(pid), 'quit']);
      await until(() => child.exitCode !== null || child.signalCode, '正常退出超时', 30);
      assert.equal(child.exitCode, 0);
      if (phase !== 'fresh') dav.verify(phase === 'occupied', read(config));
      checkPreferences();
      console.log('EXIT status retained', fs.existsSync(status));
      if (fs.existsSync(status)) stale.push(phase);
      // 同一端口可再次独占绑定，才能证明实际释放。
      const check = net.createServer();
      check.listen(port, '127.0.0.1');
      await once(check, 'listening');
      await new Promise(resolve => check.close(resolve));
      console.log('PASS graceful exit and port released', phase);
    } finally {
      occupied?.close();
      if (child.exitCode === null && !child.signalCode) child.kill();
      await finished;
    }
  }
  assert.deepEqual(stale, [], '退出后仍有插件服务状态文件 ' + stale.join(','));
  assert.deepEqual(failures, []);
}

if (require.main === module) {
  requireHosted();
  const temp = fs.realpathSync(process.env.RUNNER_TEMP);
  assert.ok(['win32', 'darwin'].includes(process.platform));
  if (process.argv[2] === 'prepare') prepare(temp);
  else {
    assert.equal(process.argv[2], 'exercise');
    withScheduledBackupProbe(temp, dav => exercise(temp, dav)).catch(error => { console.error(error.message.split('\n')[0], error.stack.split('\n')[1]); process.exit(1); });
  }
}
module.exports = { verifyService, verifyDisabledPreferences };
