// 真实客户端共用同一组规则和合成输入。只统计本机接收结果，不保留请求正文或请求头。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const root = process.cwd();
assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
assert.match(path.basename(root), /^cockpit-hook-[\w-]+$/);
const [cli, command, phase] = process.argv.slice(2);
assert.ok([undefined, 'coexist', 'restored'].includes(phase));
const other = 'powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' +
  path.join(root, 'counter.ps1') + '" "' +
  path.join(root, 'test hooks', 'dlp-pre-send-hook.ps1') + '"';
const expectedCommands = !phase ? [command] : phase === 'coexist' ? [other, command] : [other];
assert.ok(command && path.isAbsolute(cli));

const env = {
  HOME: root, USERPROFILE: root, LOCALAPPDATA: root, APPDATA: root,
  TMP: root, TEMP: root, TMPDIR: root, XDG_CONFIG_HOME: root, XDG_DATA_HOME: root,
  SystemRoot: process.env.SystemRoot, COMSPEC: process.env.COMSPEC, PATH: process.env.PATH,
  HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', NO_PROXY: '127.0.0.1',
};

function localProvider(endpoint) {
  let input, count, unchanged, notice, invalid;
  function begin(text) {
    input = text;
    count = 0;
    unchanged = true;
    notice = invalid = false;
  }
  const receiver = http.createServer(async (req, res) => {
    try {
      req.setEncoding('utf8');
      let body = '';
      for await (const chunk of req) body += chunk;
      if (req.method === 'POST' && req.url.split('?')[0] === endpoint) {
        count++;
        const data = JSON.parse(body);
        const messages = data.input ?? data.messages;
        const texts = messages.filter(msg => msg.role === 'user').flatMap(({ content }) =>
          Array.isArray(content) ? content.map(block => block.text) : [content]);
        unchanged &&= texts.includes(input);
        notice ||= body.includes('Songsong DLP');
      }
    } catch { invalid = true; }
    // 到达服务就结束，不返回模型输出，也不允许工具调用。
    res.writeHead(400, { 'Content-Type': 'application/json', Connection: 'close' });
    res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'synthetic stop' } }));
  });
  function check(expected) {
    assert.equal(invalid, false);
    if (expected === 'blocked') assert.equal(count, 0);
    else {
      assert.ok(count > 0 && unchanged, '缺少包含未改动原文的模型请求');
      assert.equal(notice, false, '模型请求不应附带本地提醒');
    }
    console.log('PASS', expected, 'requests:', count);
  }
  return { receiver, begin, check };
}

function checkNotice(text, expected) {
  if (expected === 'warn') assert.match(text, /仅提醒.*未修改原文.*第 2 行.*personal_pii/s);
  else assert.match(text, /env_secret.*第 2 行.*删掉 API_KEY/s);
  assert.ok(!text.includes('sample@example.invalid') && !text.includes('synthetic-only'));
}

const sensitive = 'fixture error\nAPI_KEY=synthetic-only';
async function verifyPolicy(submit) {
  if (phase) {
    // 先核对原处理器确实执行一次。移除松松后，再用相同合成输入核对请求能抵达回环服务。
    const marker = path.join(root, 'ran');
    fs.rmSync(marker, { force: true });
    await submit('fixture error', 'normal');
    assert.equal(fs.readFileSync(marker, 'utf8'), '1');
    await submit(sensitive, phase === 'coexist' ? 'blocked' : 'restored');
    if (phase === 'restored') assert.equal(fs.readFileSync(marker, 'utf8'), '11');
    console.log('PASS existing hook', phase);
    return;
  }
  await submit('fixture error', 'normal');
  await submit(sensitive, 'blocked');
  await submit('fixture error\nsample@example.invalid', 'warn');
  const policy = path.join(root, 'test hooks', 'dlp-policy.json');
  const original = fs.readFileSync(policy);
  try {
    fs.copyFileSync(path.join(root, 'allow.json'), policy);
    await submit(sensitive, 'allowlisted');
    await submit(sensitive + '-different', 'blocked');
    fs.copyFileSync(path.join(root, 'off.json'), policy);
    await submit(sensitive + '-different', 'off');
  } finally {
    fs.writeFileSync(policy, original);
  }
  await submit(sensitive, 'blocked');
}

module.exports = { root, env, cli, command, phase, expectedCommands, localProvider, sensitive, checkNotice, verifyPolicy };
