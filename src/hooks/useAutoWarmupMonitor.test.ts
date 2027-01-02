import test from 'node:test';
import assert from 'node:assert/strict';
import { loadHookModule } from '../../tests/helpers/reactHookHarness';

test('预热开关管理定时器，结果事件不重排，关闭再开启会使旧批次失效', async () => {
  const timers = new Map<number, () => void>();
  let changed: (() => void) | undefined;
  let enabled = false;
  let serial = 0;
  const schedule = (handler: () => void) => {
    timers.set(++serial, handler);
    return serial;
  };
  const passes: Array<() => boolean> = [];
  const store = { getState: () => ({ accounts: [{}], currentAccount: null }) };
  const hook = loadHookModule(new URL('./useAutoWarmupMonitor.ts', import.meta.url), {
    '../services/privacyShieldService': { isTauriRuntime: () => true },
    '../stores/accounts/useAccountStore': { useAccountStore: store },
    '../stores/accounts/useCodexAccountStore': { useCodexAccountStore: store },
    '../services/vault/platformAdapters': {
      adaptAntigravityAccount: () => ({}), adaptCodexAccount: () => ({}),
    },
    '../services/vault/vaultAutoWarmupService': {
      AUTO_WARMUP_CHANGED_EVENT: 'changed',
      getAutoWarmupEnabled: () => enabled,
      runAutoWarmupPass: async (_items: unknown[], deps: { shouldContinue: () => boolean }) => {
        passes.push(deps.shouldContinue);
      },
    },
  }, {
    window: {
      setTimeout: schedule, setInterval: schedule,
      clearInterval: (id: number) => timers.delete(id),
      clearTimeout: (id: number) => timers.delete(id),
      addEventListener: (_: string, fn: () => void) => { changed = fn; },
      removeEventListener: () => { changed = undefined; },
    },
  });
  hook.render(() => hook.exports.useAutoWarmupMonitor());
  assert.equal(timers.size, 0);
  enabled = true;
  changed!();
  assert.equal(timers.size, 2);
  timers.get(1)!();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(passes[0](), true);
  changed!();
  assert.equal(serial, 2);
  enabled = false;
  changed!();
  assert.equal(timers.size, 0);
  enabled = true;
  changed!();
  assert.equal(passes[0](), false);
  timers.get(3)!();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(passes[1](), true);
  hook.unmount();
  assert.equal(passes[1](), false);
  assert.equal(timers.size, 0);
  assert.equal(changed, undefined);
});
