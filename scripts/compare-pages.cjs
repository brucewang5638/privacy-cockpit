// 两份生产构建在同一浏览器、不同本地来源中运行，不接触用户配置或桌面 IPC。
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');

const pages = ['dashboard', 'overview', 'privacy-shield', 'extensions-hub', 'data-manager', 'usage-forecast', 'settings'];
const mime = {
  '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.json': 'application/json', '.woff2': 'font/woff2', '.png': 'image/png',
};

async function serve(directory) {
  const root = fs.realpathSync(directory);
  const server = http.createServer((req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      const file = fs.realpathSync(path.resolve(root, '.' + decodeURIComponent(url.pathname)));
      if (!file.startsWith(root + path.sep) || !fs.statSync(file).isFile()) throw Error('Invalid asset');
      res.setHeader('Content-Type', mime[path.extname(file)] || 'application/octet-stream');
      res.setHeader('Content-Security-Policy', "connect-src 'self'; img-src 'self' data: blob:; font-src 'self' data:");
      res.end(fs.readFileSync(file));
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  return server;
}

async function connect(browser, profile) {
  let failure;
  browser.on('error', error => { failure = error; });
  let target;
  for (let i = 0; i < 80 && !target; i++) {
    if (failure) throw failure;
    await delay(125);
    try {
      const port = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0].trim();
      const tabs = await (await fetch('http://127.0.0.1:' + port + '/json')).json();
      target = tabs.find(tab => tab.type === 'page');
    } catch { /* 浏览器尚未就绪 */ }
  }
  if (!target) throw Error('无法启动浏览器，请将 COCKPIT_BROWSER 设为 Chromium 可执行文件路径');
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  let id = 0;
  const pending = new Map();
  socket.addEventListener('message', event => {
    const msg = JSON.parse(event.data);
    const task = pending.get(msg.id);
    if (!task) return;
    pending.delete(msg.id);
    clearTimeout(task.timer);
    if (msg.error) task.reject(Error(msg.error.message));
    else task.resolve(msg.result);
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error(method + ' 超时')), 15000);
    pending.set(++id, { resolve, reject, timer });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async expression => {
    const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw Error(result.exceptionDetails.text);
    return result.result.value;
  };
  return { send, evaluate, socket };
}

// 用空浏览器配置验证首屏真实交互。只用内置合成样本，不访问剪贴板或桌面 IPC。
async function checkOfflineFirstUse({ send, evaluate }) {
  const waitFor = async (condition, reason) => {
    for (let i = 0; i < 60; i++) {
      if (await evaluate(condition)) return;
      await delay(100);
    }
    const active = await evaluate("document.activeElement?.tagName + ' ' + document.activeElement?.className");
    throw Error(reason + '，当前焦点 ' + active);
  };
  const network = offline => send('Network.emulateNetworkConditions', {
    offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1,
  });
  const entry = "document.querySelector('.ss-wb-quick-card[aria-expanded]')";
  const input = "document.querySelector('.pst-textarea')";
  const buttons = await evaluate("[...document.querySelectorAll('.ss-wb-quick-title')].map(x => x.textContent)");
  if (buttons.join('|') !== '检查要发给 AI 的文字|检查项目|添加账号') throw Error('首页三项入口不完整');
  await send('Network.enable');
  await network(true);
  try {
    await evaluate(entry + '.focus()');
    for (const type of ['keyDown', 'keyUp']) {
      await send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: type === 'keyDown' ? '\r' : '' });
    }
    await waitFor(input + ' && document.activeElement === ' + input, '离线键盘打开后焦点未进入粘贴区');
    await evaluate("[...document.querySelectorAll('button')].find(b => b.textContent.includes('试用示例')).click()");
    await waitFor("document.querySelector('.pst-finding-card button')?.textContent.includes('行')", '示例未显示逐行建议');
    const size = await evaluate(input + '.value.length');
    await evaluate("document.querySelector('.pst-finding-card button').click()");
    await waitFor(input + '.value.length < ' + size, '未能逐行删除示例内容');
    await evaluate("document.querySelector('button[aria-label=\"收起粘贴检查\"]').click()");
    await waitFor('!' + input + ' && document.activeElement === ' + entry, '收起后焦点未返回检查入口');
    console.log('无账号首屏、断网检查示例、按行删改和焦点返回通过');
  } finally {
    await network(false);
    await send('Network.disable');
  }
}

async function checkPrivacyOverview({ send, evaluate }, width) {
  const names = await evaluate("[...document.querySelectorAll('.ps-scenario-card-title')].map(x=>x.textContent)");
  if (names.join('|') !== '发送内容|文件与插件|数据上报|网络连接') throw Error('隐私概览场景不符 ' + names.join('|'));
  const click = async selector => {
    await evaluate('document.querySelector(' + JSON.stringify(selector) + ').click()');
    await delay(150);
  };
  await click('.ps-scenario-card:nth-child(2)');
  const narrow = width <= 1180;
  const mode = await evaluate("({grid:!!document.querySelector('.ps-scenario-grid')?.offsetWidth, back:!!document.querySelector('.ps-drawer-back')?.offsetWidth, drawer:!!document.querySelector('.ps-scenario-drawer')?.offsetWidth})");
  if (!mode.drawer || mode.grid === narrow || mode.back !== narrow) throw Error('文件详情布局不符 ' + width);
  for (const id of ['mcp', 'files']) {
    const selector = '.ps-drawer-body [data-detail="' + id + '"]';
    await click(selector);
    if (!await evaluate('document.querySelector(' + JSON.stringify(selector) + ').ariaPressed === "true"')) throw Error('无法查看 ' + id);
  }
  await click(narrow ? '.ps-drawer-back' : '.ps-drawer-close');
  if (!await evaluate("!document.querySelector('.ps-scenario-drawer') && document.activeElement === document.querySelector('.ps-scenario-card:nth-child(2)')")) throw Error('关闭后未回到文件与插件');
  if (narrow) {
    await click('.ps-recovery-link');
    for (let i = 0; i < 60; i++) {
      if (await evaluate("[...document.querySelectorAll('button[aria-pressed=true]')].some(el=>el.textContent==='备份与恢复')")) return;
      await delay(100);
    }
    throw Error('操作记录入口未打开恢复页');
  }
}

async function capture({ send, evaluate }, port, current) {
  const frames = new Map();
  const titles = new Set();
  for (const page of pages) {
    const url = 'http://127.0.0.1:' + port + '/index.html?route=' + page + '#' + page;
    await send('Page.navigate', { url });
    let ready = false;
    for (let i = 0; i < 80 && !ready; i++) {
      await delay(150);
      ready = await evaluate('location.href === "' + url + '" && !!document.querySelector(".ss-shell")').catch(() => false);
    }
    if (!ready) throw Error(page + ' 加载超时');
    await delay(450);
    // 通过壳层事件导航，不能只依靠哈希值判定实际页面。
    await evaluate("window.dispatchEvent(new CustomEvent('app-request-navigate',{detail:'" + page + "'}))");
    await delay(1500);
    const title = await evaluate("(async()=>{const s=document.createElement('style');s.textContent='*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}';document.head.append(s);await document.fonts.ready;return document.querySelector('.dt-page .dt-toolbar-title')?.innerText})()");
    if (!title || titles.has(title) || await evaluate("localStorage.getItem('agtools.active_page')") !== page) {
      throw Error(page + ' 未显示预期页面，实际标题为 ' + title);
    }
    titles.add(title);
    for (const [width, height] of [[1280, 800], [900, 600]]) {
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
      await delay(450);
      const { data } = await send('Page.captureScreenshot', { format: 'png' });
      frames.set(page + '-' + width, Buffer.from(data, 'base64'));
    }
    // 截图后再做交互，以免抽屉滚动影响另一宽度的基线。
    if (current && page === 'privacy-shield') {
      for (const [width, height] of [[1280, 800], [900, 600]]) {
        await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
        await checkPrivacyOverview({ send, evaluate }, width);
      }
      console.log('隐私四卡、宽窄屏详情、文件与插件切换、焦点和恢复入口通过');
    }
    if (page === 'dashboard') {
      await checkOfflineFirstUse({ send, evaluate });
      // 在账号页尚未挂载时点击，验证按需加载没有丢掉首次添加账号的请求。
      await evaluate("[...document.querySelectorAll('.ss-wb-quick-title')].find(x => x.textContent === '添加账号')?.closest('button')?.click()");
      const modal = 'document.querySelectorAll(\'[role="dialog"][aria-label="添加账号"]\')';
      let opened = false;
      for (let i = 0; i < 60 && !opened; i++) {
        await delay(100);
        opened = await evaluate(modal + '.length === 1');
      }
      if (!opened) throw Error('首页点击添加账号后，未显示唯一的添加账号弹窗');
      if (current) {
        // 旧版只验证点击关闭，新版还要真实派发按键，确认焦点不会跳到后台页面。
        const press = async (key, windowsVirtualKeyCode) => {
          for (const type of ['keyDown', 'keyUp']) {
            await send('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode });
          }
          await delay(120);
        };
        await delay(300);
        if (!await evaluate(modal + '[0].contains(document.activeElement)')) throw Error('添加账号时焦点没有进入向导');
        await press('Tab', 9);
        if (!await evaluate(modal + '[0].contains(document.activeElement)')) throw Error('Tab 离开了账号向导');
        await press('Escape', 27);
      } else {
        await evaluate(modal + '[0].querySelector(\'button[aria-label="关闭"]\').click()');
      }
      await delay(500);
      if (await evaluate(modal + '.length')) throw Error('关闭添加账号后弹窗仍然存在');
      console.log('首页首次打开添加账号并关闭成功');
    }
  }
  return frames;
}

async function main() {
  const dirs = process.argv.slice(2);
  if (dirs.length !== 2 || dirs.some(dir => !fs.existsSync(path.join(dir, 'index.html')))) {
    throw Error('用法为 npm run test:pages -- <基线构建目录> <当前构建目录>');
  }
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-pages-'));
  const browser = spawn(process.env.COCKPIT_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', [
    '--headless=new', '--disable-gpu', '--no-first-run', '--disable-background-networking',
    '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank',
  ], { windowsHide: true, stdio: 'ignore' });
  const servers = [];
  let connection;
  try {
    connection = await connect(browser, profile);
    await connection.send('Page.addScriptToEvaluateOnNewDocument', {
      source: "localStorage.setItem('agtools.active_page',location.hash.slice(1))",
    });
    const snapshots = [];
    for (const dir of dirs) {
      const server = await serve(dir);
      servers.push(server);
      snapshots.push(await capture(connection, server.address().port, snapshots.length === 1));
    }
    const [before, after] = snapshots;
    let output;
    for (const [key, original] of before) {
      const identical = original.equals(after.get(key));
      console.log(key, identical ? '一致' : '有差异');
      if (identical) continue;
      output ??= fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-diff-'));
      fs.writeFileSync(path.join(output, key + '-before.png'), original);
      fs.writeFileSync(path.join(output, key + '-after.png'), after.get(key));
    }
    if (output) throw Error('需要复核截图，文件保存在 ' + output);
  } finally {
    // Windows 上先通知浏览器释放配置文件句柄，再清理本次生成的临时目录。
    if (connection) {
      await connection.send('Browser.close').catch(() => {});
      connection.socket.close();
    }
    for (const server of servers) server.close();
    await delay(500);
    if (browser.exitCode === null) browser.kill();
    if (path.dirname(profile) === path.resolve(os.tmpdir()) && path.basename(profile).startsWith('cockpit-pages-')) {
      await fs.promises.rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 });
    }
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
