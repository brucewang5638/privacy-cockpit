import assert from 'node:assert/strict';
import test from 'node:test';
import { loadHookModule } from '../../tests/helpers/reactHookHarness';
import {
  calculateGroupQuota,
  calculateOverallQuota,
  DEFAULT_GROUP_SETTINGS,
  getDisplayGroups,
} from './groupService';

test('groupService returns immutable fixed display groups and calculates quota averages', async () => {
  const groups = await getDisplayGroups();
  assert.ok(groups.length >= 3);
  const firstId = groups[0].id;
  groups[0].models.push('mutated-model');
  const reloaded = await getDisplayGroups();
  assert.equal(reloaded[0].id, firstId);
  assert.equal(reloaded[0].models.includes('mutated-model'), false);

  const settings = {
    ...DEFAULT_GROUP_SETTINGS,
    groupMappings: { 'm-1': 'g1', 'm-2': 'g1', 'm-3': 'g2' },
  };
  assert.equal(calculateGroupQuota('missing', { 'm-1': 50 }, settings), null);
  assert.equal(calculateGroupQuota('g1', { 'm-1': 40, 'm-2': 71 }, settings), 56);
  assert.equal(calculateGroupQuota('g2', { 'm-1': 40 }, settings), null);
  assert.equal(calculateOverallQuota({}), 0);
  assert.equal(calculateOverallQuota({ a: 20, b: 81 }), 51);
});

test('workbuddyService deduplicates in-flight credit requests and surfaces quota errors', async () => {
  const calls: Array<{ cmd: string; args?: Record<string, unknown> }> = [];
  let resolveCredit!: (value: { items: Record<string, unknown>[]; hasMore: boolean }) => void;
  const mod = loadHookModule(new URL('./workbuddyService.ts', import.meta.url), {
    './accountExport': { accountExporter: () => async () => ({}) },
    './providerJsonImport': { invokeProviderJsonImport: async () => [] },
    '../i18n': { default: { t: (key: string) => key }, t: (key: string) => key },
    '../utils/workbuddyAuth': { isWorkbuddyAuthError: (err: unknown) => String(err) === 'WB_AUTH' },
    '@tauri-apps/api/core': {
      invoke: (cmd: string, args?: Record<string, unknown>) => {
        calls.push({ cmd, args });
        if (cmd === 'get_workbuddy_credit_packages') {
          return new Promise((resolve) => { resolveCredit = resolve; });
        }
        if (cmd === 'refresh_workbuddy_token') {
          return Promise.resolve({ id: args?.accountId, quota_query_last_error: 'QUOTA_DOWN' });
        }
        return Promise.resolve([]);
      },
    },
  });

  const p1 = mod.exports.getWorkbuddyCreditPackages('acc-1', ['pkg'], false, 1, 'en');
  const p2 = mod.exports.getWorkbuddyCreditPackages('acc-1', ['pkg'], false, 1, 'en');
  assert.equal(p1, p2);
  assert.equal(calls.filter((c) => c.cmd === 'get_workbuddy_credit_packages').length, 1);
  resolveCredit({ items: [], hasMore: false });
  assert.deepEqual(JSON.parse(JSON.stringify(await p1)), { items: [], hasMore: false });

  await assert.rejects(() => mod.exports.refreshWorkbuddyToken('acc-1'), /QUOTA_DOWN/);
  assert.throws(() => mod.exports.workbuddyAuthError('WB_AUTH'), /common\.shared\.quota\.authExpired/);
  assert.throws(
    () => mod.exports.workbuddyAuthError('WORKBUDDY_REAUTH_ACCOUNT_MISMATCH'),
    /common\.shared\.oauth\.reauthorizationAccountMismatch/,
  );
});

test('claudeService normalizes login start payloads, storage bytes, and JSON import errors', async () => {
  const calls: Array<{ cmd: string; args?: Record<string, unknown> }> = [];
  const mod = loadHookModule(new URL('./claudeService.ts', import.meta.url), {
    './accountExport': { accountExporter: () => async () => ({}) },
    './claudeProfileErrors': { withClaudeProfileErrors: (fn: () => Promise<unknown>) => fn() },
    '../utils/cliLaunchPath': { withCliLaunchPath: (_app: string, fn: () => Promise<unknown>) => fn() },
    '@tauri-apps/api/core': {
      invoke: async (cmd: string, args?: Record<string, unknown>) => {
        calls.push({ cmd, args });
        if (cmd === 'claude_desktop_login_start') {
          return { login_id: 'login-1', user_data_dir: 'C:/tmp/u', expires_in: 0, interval_seconds: 5 };
        }
        if (cmd === 'claude_get_desktop_login_component_storage') {
          return { size_bytes: 2048 };
        }
        if (cmd === 'import_claude_from_json') {
          return { imported: [], failed: [{ index: 0, error: 'INVALID_JSON_ENTRY' }] };
        }
        return undefined;
      },
    },
  });

  const started = await mod.exports.claudeDesktopLoginStart('prog-1');
  assert.deepEqual(JSON.parse(JSON.stringify(started)), {
    loginId: 'login-1',
    userDataDir: 'C:/tmp/u',
    expiresIn: 1800,
    intervalSeconds: 5,
  });
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0])), { cmd: 'claude_desktop_login_start', args: { progressId: 'prog-1' } });
  assert.deepEqual(JSON.parse(JSON.stringify(await mod.exports.getClaudeDesktopLoginComponentStorage())), { sizeBytes: 2048 });
  await assert.rejects(() => mod.exports.importClaudeFromJson('[]'), /INVALID_JSON_ENTRY/);

  await mod.exports.updateClaudeAccountNote('acc-1', '   ');
  assert.deepEqual(JSON.parse(JSON.stringify(calls[calls.length - 1])), {
    cmd: 'update_claude_account_note',
    args: { accountId: 'acc-1', note: null },
  });
});
