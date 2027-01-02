// 仅在 client_prompt_hooks.rs 创建的临时用户内运行，显式禁用工具与会话持久化。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { once } = require('node:events');
const { execFile } = require('node:child_process');

const { root, env, cli, expectedCommands, localProvider, checkNotice, verifyPolicy } = require('./client-hook-probe.cjs');
const home = path.join(root, 'claude');
const settings = JSON.parse(fs.readFileSync(path.join(home, 'settings.json'), 'utf8'));
assert.deepEqual(settings.hooks.UserPromptSubmit.flatMap(group => group.hooks.map(h => h.command)), expectedCommands);

Object.assign(env, {
  CLAUDE_CONFIG_DIR: home, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1',
  ANTHROPIC_API_KEY: 'synthetic-local-only', CLAUDE_CODE_MAX_RETRIES: '0',
});
const { receiver, begin, check } = localProvider('/v1/messages');
async function submit(text, expected) {
  begin(text);
  const args = ['--print', '--no-session-persistence', '--output-format', 'stream-json', '--verbose',
    '--include-hook-events', '--tools', '', '--strict-mcp-config', '--setting-sources', 'user',
    '--permission-mode', 'dontAsk', '--model', 'claude-sonnet-4-6', text];
  const result = await new Promise(resolve => {
    const child = execFile(cli, args, { env, windowsHide: true, timeout: 50000 }, (error, stdout) => {
      resolve({ timedOut: error?.killed, stdout });
    });
    child.stdin.end();
  });
  assert.ok(!result.timedOut);
  const events = result.stdout.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  const response = events.filter(e => e.subtype === 'hook_response' && e.hook_event === 'UserPromptSubmit');
  assert.equal(response.length, expectedCommands.length);
  const managed = response.find(e => e.exit_code === 2) ?? response[0];
  assert.equal(response.filter(e => e.exit_code === 2).length, expected === 'blocked' ? 1 : 0);
  assert.ok(response.every(e => e.exit_code === 0 || e === managed));
  const notices = events.filter(e => e.subtype === 'informational');
  const info = notices.map(e => e.content).join(' ');
  // 客户端进程退出码与 Hook 结果独立，拒绝把网络失败当作拦截。
  if (expected === 'blocked') {
    assert.equal(managed.exit_code, 2);
    const outcome = notices.find(e => e.prompt_submit_outcome)?.prompt_submit_outcome;
    assert.equal(outcome?.kind, 'blocked_by_hook');
    checkNotice(outcome.reason, expected);
    checkNotice(managed.stderr, expected);
    checkNotice(info, expected);
  } else {
    assert.equal(response[0].exit_code, 0);
    if (expected === 'warn') checkNotice(info, expected);
    else assert.equal(response[0].stdout, '');
  }
  check(expected);
}

async function main() {
  receiver.listen(0, '127.0.0.1');
  await once(receiver, 'listening');
  try {
    env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:' + receiver.address().port;
    await verifyPolicy(submit);
  } finally { receiver.close(); }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
