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

const win = process.platform === 'win32';
const run = (file, args) => execFileSync(file, args, { timeout: 30000, encoding: 'utf8' }).trim();
const ps = script => run('pwsh', ['-NoProfile', '-NonInteractive', '-Command', "$ErrorActionPreference='Stop';" + script]);
const localPage = url => /^https?:\/\/tauri\.localhost(?:\/|$)/.test(url);
const read = file => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;

function verifyService({ pid, port, enabled }, record, sockets) {
  // 只检查投影字段。不要在断言失败时打印完整记录，其中包含会话鉴权信息。
  assert.equal(Boolean(record), enabled, '启动状态文件不符');
  assert.ok(!sockets.some(s => s.port === 18081), '默认网页报告不应监听');
  const bound = sockets.filter(s => s.port === port);
  assert.equal(bound.length, Number(enabled), '服务端口未按配置启停');
  if (enabled) {
    assert.equal(record.pid, pid);
    assert.equal(record.ws_port, port);
    assert.equal(bound[0].address, '127.0.0.1');
  }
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

async function windowsPage(folder, temp) {
  // WebView2 自行分配端口。只读本轮独立目录的就绪文件，不扫描其他应用的监听端口。
  const { chromium } = require(path.join(temp, 'browser-driver/node_modules/playwright-core'));
  const file = await until(() => [path.join(folder, 'EBWebView', 'DevToolsActivePort'),
    path.join(folder, 'DevToolsActivePort')].find(name => fs.existsSync(name)), 'WebView2 未生成就绪文件', 18);
  const [port, target] = fs.readFileSync(file, 'utf8').trim().split(/\r?\n/);
  assert.match(port, /^\d+$/);
  assert.match(target, /^\/devtools\/browser\/[a-z0-9-]+$/i);
  const browser = await chromium.connectOverCDP('ws://127.0.0.1:' + port + target, { timeout: 10000 });
  const page = await until(() => browser.contexts().flatMap(context => context.pages()).find(tab => localPage(tab.url())),
    '未找到本机桌面入口', 20);
  page.setDefaultTimeout(8000);
  return page;
}

async function walkthrough(page) {
  const cards = page.locator('.ss-wb-quick-card');
  await cards.first().waitFor({ state: 'visible', timeout: 30000 });
  assert.equal(await cards.count(), 3);
  for (const index of [0, 1, 2]) assert.ok(await cards.nth(index).isEnabled());
  const text = cards.first();
  await text.focus();
  await page.keyboard.press('Enter');
  const input = page.locator('.pst-textarea');
  await input.waitFor({ state: 'visible' });
  await page.getByRole('button', { name: '试用示例' }).click({ timeout: 6000 });
  const findings = page.locator('.pst-finding-card');
  await until(async () => (await findings.count()) === 2, '示例未显示两条建议', 10);
  await findings.first().getByRole('button').click();
  await until(async () => (await findings.count()) === 1, '逐条修改未生效', 10);
  await findings.first().getByRole('button').click();
  await page.locator('.pst-verdict.is-clean').waitFor({ state: 'visible', timeout: 10000 });
  assert.ok((await input.inputValue()).includes('ECONNREFUSED'));
  assert.ok(!(await input.inputValue()).includes('SYNTHETIC'));
  await page.getByRole('button', { name: '收起粘贴检查' }).click();
  await until(() => text.evaluate(button => button === document.activeElement), '收起后焦点丢失', 4);
  console.log('PASS three actions, keyboard, sample, 2 -> 1 -> 0, retained context and focus');
  await page.locator('.ss-rail-bottom button').first().click();
  const consent = page.getByRole('switch', { name: '允许松松在本地统计与分析' });
  await consent.waitFor({ state: 'visible' });
  assert.equal(await consent.getAttribute('aria-checked'), 'false');
  console.log('PASS sample used before consent, local analytics off');
}

async function exercise(temp) {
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
        external_network_enabled: false, report_enabled: false, close_behavior: 'quit' }));
    }
    if (win && phase === 'fresh') {
      // 仅预置关闭窗口后退出，避免驱动不可用时卡在确认框，其他项目均使用应用默认值。
      fs.writeFileSync(config, JSON.stringify({ close_behavior: 'quit' }), { flag: 'wx' });
    }
    const env = { ...process.env, PRIVACY_COCKPIT_DATA_DIR: data,
      PRIVACY_COCKPIT_VAULT_DIR: path.join(root, 'vault') };
    assert.ok(!env.GH_TOKEN && !env.GITHUB_TOKEN);
    if (win && phase === 'fresh') {
      env.WEBVIEW2_USER_DATA_FOLDER = path.join(root, 'webview');
      env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--remote-debugging-port=0';
    }
    const start = Date.now();
    const child = spawn(exe, [], { cwd: root, env, stdio: 'ignore' });
    const finished = once(child, 'exit');
    const pid = child.pid;
    assert.ok(pid);
    const alive = () => assert.ok(child.exitCode === null && !child.signalCode, '桌面提前退出');
    try {
      const initial = await until(() => {
        alive();
        const state = observe(pid, temp);
        return state.windows && state;
      }, '未发现可见的主窗口');
      const first = Date.now() - start;
      console.log('WINDOW', phase, first, 'ms, main process RSS', Math.round(initial.rss / 1048576), 'MiB');
      let page;
      if (win && phase === 'fresh') {
        try { page = await windowsPage(env.WEBVIEW2_USER_DATA_FOLDER, temp); }
        catch (error) {
          console.log('FAIL browser', error.message.split('\\n')[0].slice(0, 100),
            'alive', child.exitCode === null, 'profile', fs.existsSync(env.WEBVIEW2_USER_DATA_FOLDER),
            'views with driver flag', ps("@(Get-CimInstance Win32_Process -Filter \"Name='msedgewebview2.exe'\" | Where-Object CommandLine -Match 'remote-debugging-port').Count"));
          failures.push('WebView2');
        }
      }
      if (page && phase === 'fresh') {
        try { await walkthrough(page); }
        catch (error) {
          failures.push('首次体验');
          console.log('FAIL first-use', error.message.split('\n')[0].slice(0, 128),
            'cards', await page.locator('.ss-wb-quick-card').count(),
            'dialogs', await page.locator('[role=dialog]').count());
        }
      }
      await delay(5000);
      alive();
      const current = observe(pid, temp);
      const record = read(status);
      const port = occupied ? record?.ws_port : preferred;
      if (occupied) assert.ok(port > preferred && port < preferred + 100);
      verifyService({ pid, port, enabled }, record, current.sockets);
      assert.ok(!fs.existsSync(path.join(data, 'account_usage_attribution.json')), '空库出现用量归因文件');
      console.log('PASS', phase, 'service state, default report off, no attribution file, window count', current.windows);
      if (win) {
        assert.equal(ps('(Get-Process -Id ' + pid + ').CloseMainWindow()'), 'True');

      } else run(path.join(temp, 'window-probe'), [String(pid), 'quit']);
      await until(() => child.exitCode !== null || child.signalCode, '正常退出超时', 30);
      assert.equal(child.exitCode, 0);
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
    exercise(temp).catch(error => { console.error(error.message.split('\n')[0], error.stack.split('\n')[1]); process.exit(1); });
  }
}
module.exports = { verifyService, localPage };
