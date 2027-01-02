// 由 codex_prompt_hook.rs 提供独占的临时目录和刚生成的产品 Hook。
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');

const { root, env, cli, phase, expectedCommands, localProvider, sensitive, checkNotice, verifyPolicy } = require('./client-hook-probe.cjs');
const home = path.join(root, 'codex');
const hooks = path.join(home, 'hooks.json');
const config = path.join(home, 'config.toml');
env.CODEX_HOME = home;
env.OPENAI_API_KEY = 'synthetic-local-only';
const { receiver, begin, check } = localProvider('/v1/responses');

async function scenario(reviewed) {
  const child = spawn(cli, ['app-server'], { env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  const lines = readline.createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const deadline = setTimeout(() => child.kill(), 90000);
  const send = message => child.stdin.write(JSON.stringify(message) + '\n');
  let id = 0;
  const runs = [];
  async function receive(until) {
    for (;;) {
      const line = await lines.next();
      assert.ok(!line.done, 'Codex 提前退出或超时');
      const message = JSON.parse(line.value);
      if (message.error) throw Error('Codex RPC failed: ' + message.error.code);
      if (message.method === 'hook/completed') runs.push(message.params.run);
      if (until(message)) return message;
    }
  }
  async function call(method, params) {
    send({ id: ++id, method, params });
    return (await receive(message => message.id === id)).result;
  }
  try {
    await call('initialize', { clientInfo: { name: 'cockpit_test', version: '1' },
      capabilities: { experimentalApi: true } });
    send({ method: 'initialized' });
    const { data: [list] } = await call('hooks/list', { cwds: [root] });
    assert.equal(list.errors.length, 0);
    assert.deepEqual(list.hooks.map(h => h.command), expectedCommands);
    for (const hook of list.hooks) {
      assert.equal(hook.eventName, 'userPromptSubmit');
      assert.equal(hook.sourcePath, hooks);
      assert.equal(hook.trustStatus, reviewed ? 'trusted' : 'untrusted');
    }
    async function submit(text, expected) {
      runs.length = 0;
      begin(text);
      const { thread } = await call('thread/start', { cwd: root, sandbox: 'read-only', ephemeral: true,
        model: 'synthetic-local', modelProvider: 'local_probe' });
      await call('turn/start', { threadId: thread.id, input: [{ type: 'text', text }] });
      await receive(message => message.method === 'turn/completed' && message.params.threadId === thread.id);
      // 无请求也可能是启动失败。必须同时核对客户端完成事件、规则、行号和本地接收结果。
      assert.equal(runs.length, reviewed ? expectedCommands.length : 0);
      const run = runs.find(item => item.status === 'blocked') ?? runs[0];
      assert.ok(runs.every(item => item.eventName === 'userPromptSubmit' &&
        (item.status === 'completed' || item === run)));
      if (expected === 'blocked') {
        assert.equal(run.status, 'blocked');
        const feedback = run.entries.find(entry => entry.kind === 'feedback')?.text ?? '';
        checkNotice(feedback, expected);
      } else {
        if (reviewed) assert.equal(run.status, 'completed');
        if (expected === 'warn') {
          const warning = run.entries.find(entry => entry.kind === 'warning')?.text ?? '';
          checkNotice(warning, expected);
        } else if (reviewed) assert.equal(run.entries.length, 0);
      }
      check(expected);
    }
    if (!reviewed) {
      await submit(sensitive, 'untrusted');
      return list.hooks;
    }
    await verifyPolicy(submit);
  } finally {
    clearTimeout(deadline);
    child.stdin.end();
    if (child.exitCode === null && !child.signalCode) {
      const exit = once(child, 'exit');
      child.kill();
      await exit;
    }
  }
}

async function main() {
  receiver.listen(0, '127.0.0.1');
  await once(receiver, 'listening');
  try {
    const endpoint = 'http://127.0.0.1:' + receiver.address().port + '/v1';
    env.OPENAI_BASE_URL = endpoint;
    fs.writeFileSync(config, [
      'cli_auth_credentials_store = "file"', 'check_for_update_on_startup = false',
      'analytics.enabled = false', 'model_provider = "local_probe"',
      '[model_providers.local_probe]', 'name = "Local Probe"', 'wire_api = "responses"',
      'base_url = "' + endpoint + '"', 'requires_openai_auth = true',
      'request_max_retries = 0', 'stream_max_retries = 0', '',
    ].join('\n'), { flag: phase === 'restored' ? 'w' : 'wx' });
    const observed = await scenario(false);
    // 仅对 Rust 临时目录中命令、数量、来源和顺序逐一核实的处理器登记测试信任。
    for (const hook of observed) {
      fs.appendFileSync(config, '\n[hooks.state.' + JSON.stringify(hook.key) + ']\ntrusted_hash = ' +
        JSON.stringify(hook.currentHash) + '\n');
    }
    await scenario(true);
  } finally {
    receiver.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
