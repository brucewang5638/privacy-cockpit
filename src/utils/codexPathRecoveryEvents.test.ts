import assert from 'node:assert/strict';
import test from 'node:test';
import { loadHookModule } from '../../tests/helpers/reactHookHarness';

function recovery() {
  const calls: unknown[] = [];
  const actions: Array<() => Promise<void>> = [];
  const { exports } = loadHookModule(new URL('./codexPathRecoveryEvents.ts', import.meta.url), {
    '@tauri-apps/api/core': {
      async invoke(command: string, args: object) { calls.push([command, { ...args }]); },
    },
    './codexLaunchCancellation': { isCodexLaunchCancelled: () => false },
    '../stores/accounts/useCodexPathRecoveryStore': {
      isCodexPathRecoveryManaged: () => false,
      async requestCodexPathRecovery(resume: () => Promise<void>, options: { withoutDesktop?: () => Promise<void> }) {
        actions.push(resume);
        if (options.withoutDesktop) actions.push(options.withoutDesktop);
      },
    },
  });
  return { recover: exports.recoverLegacyCodexPath, calls, actions };
}

test('过期的中转站恢复事件和任意命令都不能打开重试或触发 IPC', () => {
  const { recover, actions } = recovery();
  for (const command of ['codex_local_access_activate', 'unknown_command']) {
    recover({ kind: 'codexCommand', command, args: {} });
  }
  assert.equal(actions.length, 0);
});

test('切号恢复保留账号和启动模式，仅切号时明确关闭客户端启动', async () => {
  const { recover, actions, calls } = recovery();
  const args = { accountId: 'a', launchMode: 'cli', launchAfterSwitch: true };
  recover({ kind: 'codexCommand', command: 'switch_codex_account', args });
  for (const action of actions) await action();
  assert.deepEqual(calls, [
    ['switch_codex_account', { ...args, pathRecoveryManaged: true }],
    ['switch_codex_account', { ...args, pathRecoveryManaged: true, launchAfterSwitch: false }],
  ]);
});
