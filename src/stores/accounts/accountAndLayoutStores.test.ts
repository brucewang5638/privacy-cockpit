import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import { loadHookModule } from '../../../tests/helpers/reactHookHarness';

function loadStoreModuleWithEnv(file: URL, imports: Record<string, unknown>, globals: Record<string, unknown> = {}) {
  const source = readFileSync(file, 'utf8').split('import.meta.env').join('({ VITE_COCKPIT_TOOLS_PROFILE: "" })');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports: Record<string, any> = {};
  const req = createRequire(file);
  vm.runInNewContext(compiled, {
    exports,
    setTimeout,
    clearTimeout,
    ...globals,
    require(name: string) {
      if (name in imports) return imports[name];
      return req(name);
    },
  });
  return exports;
}

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value); },
    removeItem: (key: string) => { map.delete(key); },
  };
}

test('useCodexAccountStore hydrates display-only cache and resolves live account for editing', async (t) => {
  const storage = createMemoryStorage();
  const win = new EventTarget();
  const previousWindow = (globalThis as { window?: unknown }).window;
  const previousStorage = (globalThis as { localStorage?: unknown }).localStorage;
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true, writable: true });
  t.after(() => {
    Object.defineProperty(globalThis, 'window', { value: previousWindow, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'localStorage', { value: previousStorage, configurable: true, writable: true });
  });

  const cached = {
    id: 'cx-1',
    email: 'cx@example.invalid',
    auth_mode: 'oauth',
    tokens: { access_token: 'secret-access', refresh_token: 'secret-refresh', id_token: 'secret-id' },
    created_at: 1,
    last_used: 1,
  };
  storage.setItem('agtools.codex.accounts.cache', JSON.stringify([cached]));

  const fetched = { ...cached, tokens: { access_token: 'live-at', refresh_token: 'live-rt', id_token: 'live-id' } };
  const exports = loadStoreModuleWithEnv(new URL('./useCodexAccountStore.ts', import.meta.url), {
    '../../services/codexService': {
      getCodexAccount: async (id: string) => (id === 'cx-1' ? fetched : null),
    },
    '../../services/codexAccountGroupService': { removeAccountIdsFromAllCodexGroups: async () => {} },
    '../../utils/accountSyncEvents': { emitAccountsChanged: () => {}, emitCurrentAccountChanged: () => {} },
    '../../utils/providerAccountDisplayCache': { replaceLegacyAccountDisplayCache: () => {} },
  }, { window: win, localStorage: storage });

  const state = exports.useCodexAccountStore.getState();
  assert.equal(state.accounts.length, 1);
  assert.equal(state.accounts[0].tokens.access_token, '');

  const live = await exports.readCodexAccountForEditing(state.accounts[0]);
  assert.equal(live.tokens.access_token, 'live-at');
  assert.equal(exports.useCodexAccountStore.getState().accounts[0].tokens.access_token, 'live-at');
});

test('useClaudeAccountStore and useTraeAccountStore wire provider factories to their services', async (t) => {
  const storage = createMemoryStorage();
  const previousStorage = (globalThis as { localStorage?: unknown }).localStorage;
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true, writable: true });
  t.after(() => {
    Object.defineProperty(globalThis, 'localStorage', { value: previousStorage, configurable: true, writable: true });
  });

  const capturedConfigs: Array<{ cacheKey: string; platformId?: string }> = [];
  const factoryStub = {
    createProviderAccountStore: (
      cacheKey: string,
      _service: unknown,
      _adapters: unknown,
      options?: { platformId?: string },
    ) => {
      capturedConfigs.push({ cacheKey, platformId: options?.platformId });
      return { cacheKey, platformId: options?.platformId };
    },
  };

  loadHookModule(new URL('./useClaudeAccountStore.ts', import.meta.url), {
    './createProviderAccountStore': factoryStub,
    '../../services/claudeService': {},
    '../../services/providerCurrentAccountService': { getProviderCurrentAccountId: async () => null },
  }, { localStorage: storage });

  loadHookModule(new URL('./useTraeAccountStore.ts', import.meta.url), {
    './createProviderAccountStore': factoryStub,
    '../../services/traeService': {},
  }, { localStorage: storage });

  assert.deepEqual(capturedConfigs, [
    { cacheKey: 'agtools.claude.accounts.cache.v2', platformId: 'claude_manager' },
    { cacheKey: 'agtools.trae.accounts.cache', platformId: 'trae' },
  ]);
});

test('usePlatformLayoutStore toggles hidden/tray/api-relay state and resets layout cleanly', (t) => {
  const win = Object.assign(new EventTarget(), {
    setTimeout: () => 0,
    clearTimeout: () => {},
  });
  const previousWindow = (globalThis as { window?: unknown }).window;
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
  t.after(() => {
    Object.defineProperty(globalThis, 'window', { value: previousWindow, configurable: true, writable: true });
  });

  const persisted: unknown[] = [];
  const mod = loadHookModule(new URL('../shell/usePlatformLayoutStore.ts', import.meta.url), {
    '@tauri-apps/api/core': { invoke: async () => {} },
    '../../utils/uiPreferences': {
      readPlatformLayout: () => null,
      persistPlatformLayout: (next: unknown) => { persisted.push(next); },
    },
  }, { window: win });

  const store = mod.exports.usePlatformLayoutStore;
  const initialCount = store.getState().orderedPlatformIds.length;
  assert.ok(initialCount > 0);

  store.getState().setHiddenPlatform('cursor', true);
  assert.equal(store.getState().hiddenPlatformIds.includes('cursor'), true);
  store.getState().setHiddenPlatform('cursor', false);
  assert.equal(store.getState().hiddenPlatformIds.includes('cursor'), false);

  store.getState().setApiRelaySidebarVisible(false);
  assert.equal(store.getState().apiRelaySidebarVisible, false);

  store.getState().resetPlatformLayout();
  assert.equal(store.getState().apiRelaySidebarVisible, true);
  assert.deepEqual(JSON.parse(JSON.stringify(store.getState().hiddenPlatformIds)), []);
  assert.ok(persisted.length >= 3);
});
