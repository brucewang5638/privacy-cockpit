import assert from 'node:assert/strict';
import test from 'node:test';
import { loadHookModule } from '../../../tests/helpers/reactHookHarness';

test('vaultWarmupService picks short random prompts and dispatches Antigravity & Codex warmups', async () => {
  const calls: Array<{ cmd: string; args?: Record<string, unknown> }> = [];
  const { exports: warmup } = loadHookModule(
    new URL('./vaultWarmupService.ts', import.meta.url),
    {
      '@tauri-apps/api/core': {
        invoke: async (cmd: string, args?: Record<string, unknown>) => {
          calls.push({ cmd, args });
          if (cmd === 'fetch_available_models') return [{ id: 'gemini-3-flash' }];
          return { ok: true };
        },
      },
      '../codexWakeupService': {
        testCodexWakeup: async (ids: string[], _runId: string, prompt: string) => {
          calls.push({ cmd: 'testCodexWakeup', args: { ids, prompt } });
          return {
            records: ids.map((account_id) => ({ account_id, success: true })),
          };
        },
      },
    },
  );

  assert.equal(warmup.supportsVaultWarmup('antigravity'), true);
  assert.equal(warmup.supportsVaultWarmup('antigravity_ide'), true);
  assert.equal(warmup.supportsVaultWarmup('codex'), true);
  assert.equal(warmup.supportsVaultWarmup('cursor'), false);

  for (const prompt of warmup.WARMUP_PROMPTS) {
    assert.ok(prompt.length > 0 && prompt.length <= 60, `prompt should be concise: ${prompt}`);
  }
  assert.equal(warmup.pickRandomWarmupPrompt(() => 0), warmup.WARMUP_PROMPTS[0]);

  const summary = await warmup.warmupVaultAccounts([
    { id: 'agy-1', platformId: 'antigravity', label: 'a@g.com' },
    { id: 'cx-1', platformId: 'codex', label: 'c@o.com' },
    { id: 'cur-1', platformId: 'cursor', label: 'u@c.com' },
  ]);

  assert.equal(summary.total, 3);
  assert.equal(summary.succeeded, 2);
  assert.equal(summary.failed, 0);
  assert.equal(summary.unsupported, 1);
  assert.ok(calls.some((c) => c.cmd === 'wakeup_ensure_runtime_ready'));
  assert.ok(calls.some((c) => c.cmd === 'trigger_wakeup' && c.args?.accountId === 'agy-1' && c.args?.model === 'gemini-3-flash'));
  assert.ok(calls.some((c) => c.cmd === 'testCodexWakeup' && (c.args?.ids as string[])[0] === 'cx-1'));
});

test('vaultClientRestartService routes restart commands per platform', async () => {
  const invoked: Array<{ cmd: string; args?: Record<string, unknown> }> = [];
  const { exports: restart } = loadHookModule(
    new URL('./vaultClientRestartService.ts', import.meta.url),
    {
      '@tauri-apps/api/core': {
        invoke: async (cmd: string, args?: Record<string, unknown>) => {
          invoked.push({ cmd, args });
        },
      },
    },
  );

  assert.equal(restart.supportsClientRestart('antigravity'), true);
  assert.equal(restart.supportsClientRestart('codex'), true);
  assert.equal(restart.supportsClientRestart('unknown_tool'), false);

  await restart.restartPlatformClient('antigravity');
  await restart.restartPlatformClient('antigravity_ide');
  await restart.restartPlatformClient('codex');
  await restart.restartPlatformClient('claude_manager');
  await restart.restartPlatformClient('zed');

  assert.deepEqual(
    invoked.map((x) => `${x.cmd}:${x.args?.runtimeTarget ?? x.args?.instanceId ?? ''}`),
    [
      'antigravity_launch_current:legacy',
      'antigravity_launch_current:ide',
      'codex_start_instance:__default__',
      'claude_start_instance:__default__',
      'zed_restart_default_session:',
    ],
  );
  assert.equal(restart.supportsClientRestart('qoder_cn'), false);
  await restart.restartPlatformClient('trae_cn');
  assert.equal(invoked[invoked.length - 1]?.args?.platformId, 'trae_cn');
  await assert.rejects(() => restart.restartPlatformClient('unknown_tool'), /暂不支持一键重启/);
});
