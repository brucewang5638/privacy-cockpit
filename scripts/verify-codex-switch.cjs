// 在一次性目录调用两个真实可执行文件。仅向回环测试服务发送合成请求，不触及真实模型或用户会话。
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync, execFile } = require('node:child_process');
const http = require('node:http');
const assert = require('node:assert/strict');

const [cockpit, codex] = process.argv.slice(2).map(file => fs.realpathSync(file));
if (!cockpit || !codex) throw Error('请传入 cockpit-cli 和 codex 两个可执行文件路径。');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-codex-switch-'));
const home = path.join(root, 'codex');
const data = path.join(root, 'store');
const env = { HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', NO_PROXY: '127.0.0.1',
  HOME: root, USERPROFILE: root, LOCALAPPDATA: root, APPDATA: root,
  TMP: root, TEMP: root, TMPDIR: root, XDG_CONFIG_HOME: root, XDG_DATA_HOME: root,
  CODEX_HOME: home, COCKPIT_TOOLS_DATA_DIR: data, PATH: process.env.PATH,
  SystemRoot: process.env.SystemRoot, COMSPEC: process.env.COMSPEC };
function run(file, args) {
  const result = spawnSync(file, args, { cwd: root, env, timeout: 15000, windowsHide: true, encoding: 'utf8' });
  if (result.error || result.signal || result.status === null) throw Error('客户端没有完成操作。');
  return result;
}
async function checkRequest(id) {
  let matches = 0;
  let unexpected = false;
  const server = http.createServer((req, res) => {
    req.resume();
    if (req.method === 'POST' && req.url === '/v1/responses') {
      // 只累计命中次数，不保留请求头、请求正文或令牌。
      if (req.headers.authorization === 'Bearer sk-synthetic-testing-only-' + id) matches++;
      else unexpected = true;
    }
    res.writeHead(400, { 'Content-Type': 'application/json', Connection: 'close' });
    res.end(JSON.stringify({error:{message:'synthetic stop',type:'invalid_request_error'}}));
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  try {
    const endpoint = 'http://127.0.0.1:' + server.address().port + '/v1';
    const args = ['exec', '--ignore-user-config', '--ignore-rules', '--ephemeral', '--skip-git-repo-check',
      '--sandbox', 'read-only', '-m', 'synthetic-local',
      '-c', 'cli_auth_credentials_store="file"', '-c', 'model_provider="local_probe"',
      '-c', 'model_providers.local_probe.name="Local Probe"',
      '-c', 'model_providers.local_probe.base_url="' + endpoint + '"',
      '-c', 'model_providers.local_probe.wire_api="responses"',
      '-c', 'model_providers.local_probe.requires_openai_auth=true',
      '-c', 'model_providers.local_probe.request_max_retries=0',
      '-c', 'model_providers.local_probe.stream_max_retries=0',
      '-c', 'analytics.enabled=false', '-c', 'check_for_update_on_startup=false', 'Local synthetic probe'];
    const code = await new Promise(resolve => {
      const child = execFile(codex, args, { cwd: root, env: { ...env, OPENAI_BASE_URL: endpoint },
        windowsHide: true, timeout: 25000 }, error => resolve(error?.code));
      child.stdin.end();
    });
    assert.ok(matches > 0 && !unexpected, '未收到预期合成账号的请求，客户端退出码 ' + code);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}
async function main() {
  try {
    fs.mkdirSync(home);
    fs.mkdirSync(path.join(data, 'codex_accounts'), {recursive: true});
    const marker = path.join(home, 'sessions', 'preserve.txt');
    fs.mkdirSync(path.dirname(marker));
    fs.writeFileSync(marker, 'unchanged');
    // 用大小写不同的同一邮箱覆盖歧义选择，同时验证明确 ID 仍能准确切换。
    const identities = ['alpha', 'beta'].map(id => ({
      id, email: id === 'alpha' ? 'Team@example.invalid' : 'team@example.invalid', created_at: 1, last_used: 1,
    }));
    for (const row of identities) {
      fs.writeFileSync(path.join(data, 'codex_accounts', row.id + '.json'), JSON.stringify({
        ...row, auth_mode: 'apikey', api_provider_mode: 'custom', api_provider_id: 'fixture',
        api_provider_name: 'Fixture', api_base_url: 'https://example.invalid/v1',
        openai_api_key: 'sk-synthetic-testing-only-' + row.id, tokens: { access_token: '', id_token: '' },
      }));
    }
    fs.writeFileSync(path.join(data, 'codex_accounts.json'), JSON.stringify({
      version: '1.0', detail_schema_version: 2, accounts: identities,
    }));
    const status = () => run(codex, ['-c', 'cli_auth_credentials_store="file"', 'login', 'status']);
    assert.notEqual(status().status, 0, '隔离目录初始状态不应登录');
    const authFile = path.join(home, 'auth.json');
    async function switchAndCheck(id) {
      const switched = run(cockpit, ['--json', 'switch', 'codex', id]);
      assert.equal(switched.status, 0, '工作台切号失败');
      const auth = JSON.parse(fs.readFileSync(authFile, 'utf8'));
      assert.equal(auth.OPENAI_API_KEY === 'sk-synthetic-testing-only-' + id, true, '目标凭据不一致');
      const client = status();
      assert.equal(client.status, 0, 'Codex CLI 未识别本机授权');
      assert.ok(/API key/i.test(client.stdout + client.stderr), '客户端未识别 API Key 类型');
      await checkRequest(id);
      assert.equal(fs.readFileSync(marker, 'utf8'), 'unchanged');
      console.log('PASS', id, '本机文件、CLI 登录类型及下一次回环请求均匹配，会话标记保留');
    }
    await switchAndCheck('alpha');
    await switchAndCheck('beta');
    const before = fs.readFileSync(authFile);
    const ambiguous = run(cockpit, ['--json', 'switch', 'codex', 'TEAM@example.invalid']);
    assert.notEqual(ambiguous.status, 0, '同邮箱不能自动选中第一条账号');
    assert.match(ambiguous.stderr, /more than one account/i);
    assert.ok(before.equals(fs.readFileSync(authFile)), '歧义选择不应改写当前授权');
    assert.equal(status().status, 0);
    await checkRequest('beta');
    assert.equal(fs.readFileSync(marker, 'utf8'), 'unchanged');
    console.log('PASS 同邮箱选择已拒绝，下一次请求仍属于明确选中的 beta');
    await switchAndCheck('alpha');
    // 只移走一次性用户的合成授权。工作台仍记录 A，客户端已无法登录，重选 A 必须重新写入。
    fs.renameSync(authFile, authFile + '.missing');
    assert.notEqual(status().status, 0, '缺少授权文件时客户端仍报告已登录');
    await switchAndCheck('alpha');
    console.log('PASS 丢失本地授权后重选原账号恢复');
    assert.notEqual(run(cockpit, ['--json', 'switch', 'codex', 'missing']).status, 0);
    assert.equal(JSON.parse(fs.readFileSync(authFile, 'utf8')).OPENAI_API_KEY ===
      'sk-synthetic-testing-only-alpha', true);
    // 磁盘未变仍不足以确认客户端会继续使用原账号，再验证一次实际请求。
    assert.equal(status().status, 0);
    await checkRequest('alpha');
    assert.equal(fs.readFileSync(marker, 'utf8'), 'unchanged');
    console.log('PASS 无效目标后原账号的授权状态、后续请求与会话标记保持不变');
  } finally {
    if (path.dirname(root) === path.resolve(os.tmpdir()) && path.basename(root).startsWith('cockpit-codex-switch-')) {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
