import assert from 'node:assert/strict';
import test from 'node:test';
import { compareCurrentAccountFirst } from './currentAccountSort';
import {
  defaultQoderClient,
  getQoderRegion,
  isQoderClientAvailable,
  qoderRegionLabel,
} from './qoderRegion';
import { acpRuntimeIssue, acpRuntimeMembers, configureAcpRuntime } from './acpRuntime';
import { loadHookModule } from '../../tests/helpers/reactHookHarness';
import type { QoderAccount } from '../types/qoder';

test('compareCurrentAccountFirst pins only the matching current account id', () => {
  assert.equal(compareCurrentAccountFirst('a', 'b', 'a'), -1);
  assert.equal(compareCurrentAccountFirst('a', 'b', 'b'), 1);
  assert.equal(compareCurrentAccountFirst('a', 'a', 'a'), 0);
  assert.equal(compareCurrentAccountFirst('a', 'b', 'c'), 0);
  assert.equal(compareCurrentAccountFirst('a', 'b', '   '), 0);
  assert.equal(compareCurrentAccountFirst('a', 'b', null), 0);
});

test('qoderRegion resolves client availability, defaults, plan marker fallback, and labels', () => {
  assert.equal(isQoderClientAvailable('global', 'ide', true, false), true);
  assert.equal(isQoderClientAvailable('cn', 'ide', true, false), false);
  assert.equal(isQoderClientAvailable('cn', 'ide', false, true), true);
  assert.equal(isQoderClientAvailable('cn', 'desktop', false, false), false);
  assert.equal(isQoderClientAvailable('cn', 'cli', false, false), true);

  assert.equal(defaultQoderClient('global', false, false), 'ide');
  assert.equal(defaultQoderClient('cn', true, false), 'desktop');
  assert.equal(defaultQoderClient('cn', false, true), 'desktop');
  assert.equal(defaultQoderClient('cn', false, false), 'cli');

  assert.equal(getQoderRegion({} as QoderAccount), 'global');
  assert.equal(
    getQoderRegion({ auth_user_info_raw: { login_source: 'qoder_cn' } } as unknown as QoderAccount),
    'cn',
  );
  assert.equal(
    getQoderRegion({ auth_user_plan_raw: { login_source: 'qoder_cn' } } as unknown as QoderAccount),
    'cn',
  );

  const t = ((_key: string, fallback: string) => fallback) as never;
  assert.equal(qoderRegionLabel('cn', t), 'Qoder CN · 国内版');
  assert.equal(qoderRegionLabel('global', t), 'Qoder · 国际版');
});

test('acpRuntimeIssue, acpRuntimeMembers, and configureAcpRuntime handle both platforms', (t) => {
  assert.equal(acpRuntimeIssue('Error: workbuddy_cli_unavailable'), 'workbuddy');
  assert.equal(acpRuntimeIssue('workbuddy_delegate_unsupported'), 'workbuddy');
  assert.equal(acpRuntimeIssue('antigravity_acp_cli_missing'), 'antigravity');
  assert.equal(acpRuntimeIssue('antigravity_acp_http_required'), 'antigravity');
  assert.equal(acpRuntimeIssue('other_error'), undefined);

  assert.deepEqual(
    acpRuntimeMembers(
      ['workbuddy-oauth:1', 'workbuddy-oauth:2', 'antigravity-oauth:3', 'plain'],
      ['workbuddy-oauth:2'],
    ),
    ['workbuddy', 'antigravity'],
  );
  assert.deepEqual(
    acpRuntimeMembers(['workbuddy-oauth:1'], ['workbuddy-oauth:1']),
    [],
  );

  const previousWindow = (globalThis as { window?: unknown }).window;
  const target = new EventTarget();
  const events: Array<{ type: string; detail: unknown }> = [];
  target.addEventListener('app-path-missing', (event) => {
    events.push({ type: event.type, detail: (event as CustomEvent).detail });
  });
  Object.defineProperty(globalThis, 'window', { value: target, configurable: true, writable: true });
  t.after(() => {
    Object.defineProperty(globalThis, 'window', { value: previousWindow, configurable: true, writable: true });
  });

  configureAcpRuntime('workbuddy');
  configureAcpRuntime('antigravity');
  assert.deepEqual(events, [
    { type: 'app-path-missing', detail: { app: 'workbuddy', retry: { kind: 'configure' }, acpRuntime: 'workbuddy' } },
    { type: 'app-path-missing', detail: { app: 'antigravity_cli', retry: { kind: 'configure' }, acpRuntime: 'antigravity' } },
  ]);
});

test('localTimeZone caches host offset and falls back safely when backend fails', async () => {
  const ok = loadHookModule(new URL('./localTimeZone.ts', import.meta.url), {
    '@tauri-apps/api/core': { invoke: async () => 480 },
  });
  await ok.exports.initLocalTimeZone();
  assert.equal(ok.exports.getLocalOffsetMinutes(), 480);

  const failed = loadHookModule(new URL('./localTimeZone.ts', import.meta.url), {
    '@tauri-apps/api/core': { invoke: async () => { throw new Error('offline'); } },
  });
  await failed.exports.initLocalTimeZone();
  assert.equal(failed.exports.getLocalOffsetMinutes(), -new Date().getTimezoneOffset());
});

test('accountsOverviewFilterPersistence normalizes scopes, clears values durably, and parses arrays', async () => {
  const store = new Map<string, string>();
  const committed = new Map<string, string>();
  const writes: Array<[string, string, boolean]> = [];
  const mod = loadHookModule(new URL('./accountsOverviewFilterPersistence.ts', import.meta.url), {
    './durableUiSettings': {
      readDurableUiSetting: (key: string) => store.get(key) ?? null,
      readCommittedDurableUiSetting: (key: string) => committed.get(key) ?? null,
      previewDurableUiSetting: (key: string, value: string) => { store.set(key, value); },
      saveDurableUiSetting: async (key: string, value: string, immediate: boolean) => {
        writes.push([key, value, immediate]);
        store.set(key, value);
        committed.set(key, value);
      },
    },
  });

  const api = mod.exports;
  assert.equal(api.normalizeAccountsOverviewScope('  My Scope! '), 'my_scope_');
  assert.equal(api.normalizeAccountsOverviewScope('   '), 'default');
  assert.equal(api.resolveAccountsOverviewScopeFromQuickSettingsType('github_copilot'), 'githubcopilot');
  assert.equal(api.resolveAccountsOverviewScopeFromQuickSettingsType('Custom-One'), 'custom_one');
  assert.equal(api.resolveAccountSortMode('custom', '0', 'quota'), 'quota');
  assert.equal(api.resolveAccountSortMode('email', '1', 'quota'), 'custom');

  assert.equal(api.readAccountsOverviewFilterPersistenceEnabled('codex'), true);
  api.setAccountsOverviewFilterPersistenceEnabled('codex', false);
  assert.equal(api.readAccountsOverviewFilterPersistenceEnabled('codex'), false);
  assert.equal(api.isAccountsOverviewFilterPersistenceDisabledOnDisk('codex'), false);

  await api.saveAccountsOverviewFilterField('codex', 'tags', [' work ', '', 42, 'prod']);
  assert.deepEqual(JSON.parse(JSON.stringify(api.readAccountsOverviewFilterStringArray('codex', 'tags'))), ['work', 'prod']);
  assert.equal(writes[0][2], true);

  api.removeAccountsOverviewFilterField('codex', 'tags');
  await Promise.resolve();
  assert.equal(api.readRawAccountsOverviewFilterField('codex', 'tags'), null);
  assert.equal(store.get('agtools.codex.accounts_overview_filters.tags'), 'null');

  store.set('agtools.codex.accounts_overview_filters.bad', '{invalid-json');
  assert.deepEqual(JSON.parse(JSON.stringify(api.readAccountsOverviewFilterField('codex', 'bad', { ok: true }))), { ok: true });
});
