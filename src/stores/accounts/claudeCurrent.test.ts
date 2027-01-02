import assert from 'node:assert/strict';
import test from 'node:test';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';

test('Claude 独立回读两个本机身份，过滤错端 ID，写入目标随切号传给 Rust', async t => {
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {} });
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true, value: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
  });
  t.after(() => {
    clearMocks();
    Reflect.deleteProperty(globalThis, 'window');
    Reflect.deleteProperty(globalThis, 'localStorage');
  });
  const { useClaudeAccountStore: store, readClaudeCurrentIds } = await import('./useClaudeAccountStore');
  const selected: Record<string, string | null> = { claude_code: 'code', claude_desktop: null };
  const switches: unknown[] = [];
  const unsupported: string[] = [];
  let encrypted = false;
  let wrongTarget = false;
  mockIPC((command, payload) => {
    if (command === 'plugin:event|emit') return;
    if (command === 'list_claude_accounts') return [
      { id: 'code', auth_mode: 'oauth', email: 'same@example.test' },
      { id: 'desk', auth_mode: 'desktop_oauth', email: 'same@example.test' },
    ];
    if (command === 'switch_claude_account') { switches.push(payload); return ''; }
    if (command === 'get_platform_active_account_state') {
      const { platformId } = payload as { platformId: string };
      const accountId = selected[platformId];
      return {
        platformId: wrongTarget ? 'claude_manager' : platformId,
        selectedAccountId: platformId === 'claude_code' ? 'code' : 'desk',
        localConfig: { status: encrypted ? 'unsupported' : accountId ? 'confirmed' : 'signed_out', accountId },
        runtimeClient: { status: 'not_checked' },
      };
    }
    unsupported.push(command);
    throw new Error(command);
  });
  const api = store.getState();
  await api.fetchAccounts();
  assert.equal(store.getState().currentAccountId, 'code');
  selected.claude_desktop = 'desk';
  await api.switchAccount('desk', 'claude_desktop');
  assert.deepEqual(switches, [{ accountId: 'desk', expectedClient: 'claude_desktop' }]);
  assert.equal(store.getState().currentAccountId, null);
  assert.deepEqual(await readClaudeCurrentIds(store.getState().accounts), ['code', 'desk']);
  encrypted = true;
  assert.deepEqual(await readClaudeCurrentIds(store.getState().accounts), []);
  encrypted = false;
  wrongTarget = true;
  assert.equal(await api.fetchCurrentAccountId(), null);
  wrongTarget = false;
  selected.claude_code = 'desk';
  assert.equal(await api.fetchCurrentAccountId(), 'desk');
  selected.claude_desktop = 'code';
  assert.equal(await api.fetchCurrentAccountId(), null);
  assert.deepEqual(unsupported, []);
});
