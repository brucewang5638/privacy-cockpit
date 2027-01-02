import { importDataTransferJson } from './dataTransferService';
import assert from 'node:assert/strict';
import test from 'node:test';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import {
  applyPrivacyCockpitExtras,
  importFullEnvironmentBackup,
  inspectFullEnvironmentBackup,
} from './fullEnvironmentBackupService';
import { getGlobalOAuthBrowserMode } from './vault/vaultOAuthService';
import { getAutoWarmupEnabled } from './vault/vaultAutoWarmupService';
import { getMascotPerchEnabled, getMascotQuiet } from '../components/mascot/mascotStore';
import { useAccountPrivacyStore } from '../stores/privacy/useAccountPrivacyStore';

const base = {
  user_config: { auto_switch_selected_account_refs: [], codex_auto_switch_selected_account_refs: [] },
  group_settings: { groupMappings: {}, groupNames: {}, groupOrder: [] },
  account_groups: [], codex_account_groups: [], codex_model_providers: [],
  instance_stores: {}, current_account_refresh_minutes: {},
  antigravity_wakeup: { enabled: false, tasks: [] },
  codex_wakeup: { enabled: false, tasks: [], model_presets: [] },
};

test('inspectFullEnvironmentBackup recognizes full bundles, account bundles, legacy settings, and rejects invalid JSON', () => {
  const full = inspectFullEnvironmentBackup(
    JSON.stringify({
      schema: 'cockpit-tools.data-transfer',
      version: 1,
      exported_at: '2026-12-30T10:00:00.000Z',
      sections: { accounts: true, config: true },
      accounts: {
        platforms: {
          codex: [{ id: 'c1' }, { id: 'c2' }],
          antigravity: { accounts: [{ id: 'a1' }] },
        },
      },
      config: base,
      privacy_cockpit_extras: {
        autoWarmupEnabled: true,
      },
    }),
  );
  assert.equal(full.valid, true);
  assert.equal(full.accountCount, 3);
  assert.equal(full.platformCount, 2);
  assert.equal(full.hasConfig, true);
  assert.equal(full.hasPrivacyExtras, true);
  assert.equal(full.formatLabel, '全部配置与账号备份');

  const legacyAccounts = inspectFullEnvironmentBackup(
    JSON.stringify({
      platforms: {
        codex: [{ id: 'c1' }],
      },
    }),
  );
  assert.equal(legacyAccounts.accountCount, 1);
  assert.equal(legacyAccounts.hasConfig, false);
  assert.equal(legacyAccounts.formatLabel, '多平台账号备份');

  const legacySettings = inspectFullEnvironmentBackup(
    JSON.stringify({ paths: { codex_app_path: '' } }),
  );
  assert.equal(legacySettings.hasConfig, true);
  assert.equal(legacySettings.formatLabel, '旧版设置文件');

  assert.throws(() => inspectFullEnvironmentBackup('not json'), /JSON/);
  assert.throws(() => inspectFullEnvironmentBackup('{"foo": 1}'), /未识别/);
});

test('本机与 WebDAV 预览按受管备份的实际平台结构统计，忽略空平台和过期数量', () => {
  const accounts = {
    platforms: {
      codex: { account_count: 0, exported_data: [{ id: 'a' }, { id: 'b' }] },
      claude_manager: { account_count: 1, exported_data: { accounts: [{ id: 'c' }] } },
      cursor: { account_count: 0, exported_data: [] },
      kiro: { data: [{ id: 'd' }] },
      zed: { account_count: 2, exported_data: { records: [{}, {}] } },
    },
  };
  for (const file of [accounts, {
    schema: 'cockpit-tools.data-transfer', version: 1, sections: { accounts: true, config: false }, accounts,
  }]) {
    const preview = inspectFullEnvironmentBackup(JSON.stringify(file));
    assert.equal(preview.accountCount, 6);
    assert.equal(preview.platformCount, 4);
    assert.equal(preview.hasConfig, false);
  }
});

test('applyPrivacyCockpitExtras restores privacy profiles, oauth mode, warmup toggle, and mascot prefs', async () => {
  const storage = new Map<string, string>();
  const origWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window: unknown }).window = {
    localStorage: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => void storage.set(k, v),
      removeItem: (k: string) => void storage.delete(k),
    },
    dispatchEvent: () => true,
  };

  try {
    const ok = await applyPrivacyCockpitExtras({
      oauthBrowserMode: 'incognito_browser',
      autoWarmupEnabled: true,
      mascot: { quiet: true, perchEnabled: false },
      ambient: { season: 'spring' },
      accountPrivacyProfiles: {
        'codex:c1': {
          accountKey: 'codex:c1',
          platformId: 'codex',
          accountId: 'c1',
          accountLabel: 'c1@test.com',
          networkPolicy: 'dedicated_egress',
          useCustomProxy: true,
          proxyUrl: 'http://127.0.0.1:7890',
          telemetryBlocked: true,
          updatedAt: 1,
        },
      },
    });
    assert.equal(ok, true);
    assert.equal(getGlobalOAuthBrowserMode(), 'incognito_browser');
    assert.equal(getAutoWarmupEnabled(), true);
    assert.equal(getMascotQuiet(), true);
    assert.equal(getMascotPerchEnabled(), false);
    assert.equal(storage.get('songsong.ambient.v1'), '{"season":"spring"}');
    assert.equal(
      useAccountPrivacyStore.getState().profiles['codex:c1']?.proxyUrl,
      'http://127.0.0.1:7890',
    );
  } finally {
    (globalThis as { window?: unknown }).window = origWindow;
  }
});

test('环境备份与旧版路径恢复共用字段白名单，部分失败留下不含路径的警告', async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {} });
  const calls: unknown[] = [];
  const paths = { codex_app_path: '', cursor_app_path: 'D:/private/example', theme: 'dark', show_tray_icon: false };
  try {
    mockIPC((command, payload) => {
      calls.push([command, payload]);
      if (calls.length > 1) throw new Error('D:/private/example');
    });
    const restored = await importFullEnvironmentBackup(JSON.stringify({ paths }));
    assert.equal(restored.restoredConfig, true);
    const warnings: string[] = [];
    await applyPrivacyCockpitExtras({ generalPaths: paths }, warnings);
    const expected = ['patch_general_config', { updates: { codex_app_path: '', cursor_app_path: 'D:/private/example' } }];
    assert.deepEqual(calls, [expected, expected]);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /软件路径未恢复/);
    assert.doesNotMatch(warnings[0], /private/);
  } finally {
    clearMocks();
    if (original) Object.defineProperty(globalThis, 'window', original);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});

test('完整恢复遇到代理掩码或写入失败时保留本机配置，报告部分失败且不泄露地址', async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {} });
  const calls: string[] = [];
  try {
    mockIPC(command => {
      if (command === 'privacy_list_account_egress_policies') return [];
      calls.push(command);
      throw new Error('private-address');
    });
    for (const [id, proxyUrl] of [['masked', 'https://••••:••••@masked.invalid'], ['failed', 'http://private-address:123']]) {
      const warnings: string[] = [];
      const key = 'codex:' + id;
      await applyPrivacyCockpitExtras({ accountPrivacyProfiles: {
        [key]: { accountKey: key, accountId: id, accountLabel: 'demo', platformId: 'codex', networkPolicy: 'standard',
          useCustomProxy: true, proxyUrl, telemetryBlocked: false, updatedAt: 1 },
      } }, warnings);
      assert.match(warnings.join(), /代理|网络/);
      assert.doesNotMatch(warnings.join(), /private-address|masked.invalid/);
      assert.equal(useAccountPrivacyStore.getState().profiles[key], undefined);
    }
    assert.deepEqual(calls, ['privacy_save_account_egress_policy']);
  } finally {
    clearMocks();
    if (original) Object.defineProperty(globalThis, 'window', original);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});

test('无代理的独立出口也要持久化，复读不符不沿用旧机器的验证证据', async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const storage = new Map<string, string>();
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {
    localStorage: { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => storage.set(k, v) },
  } });
  let saved: Record<string, unknown> | undefined;
  let stale = true;
  try {
    mockIPC((command, payload) => {
      if (command === 'privacy_list_account_egress_policies') return !saved ? [] :
        [{...saved, networkPolicy: stale ? 'standard' : 'dedicated_egress'}];
      if (command === 'privacy_save_account_egress_policy') {
        saved = { ...(payload as {input: object}).input, hasCredentials: false, proxyHostUrl: '' };
        return saved;
      }
      throw Error('unexpected command');
    });
    const key = 'codex:verify';
    const profile = { accountKey: key, accountId: 'verify', accountLabel: 'demo', platformId: 'codex' as const,
      networkPolicy: 'dedicated_egress' as const, useCustomProxy: false, proxyUrl: '', telemetryBlocked: false,
      updatedAt: 1, lastTestedIp: '192.0.2.2', clientConnectionVerified: true };
    for (const mismatch of [true, false]) {
      stale = mismatch;
      const warnings: string[] = [];
      const complete = await applyPrivacyCockpitExtras({ accountPrivacyProfiles: { [key]: profile } }, warnings);
      assert.equal(complete, !mismatch);
      assert.equal(warnings.length, mismatch ? 1 : 0);
      const after = useAccountPrivacyStore.getState().profiles[key];
      if (mismatch) assert.equal(after, undefined);
      else {
        assert.equal(after.networkPolicy, 'dedicated_egress');
        assert.equal(after.telemetryBlocked, false);
        assert.equal(after.clientConnectionVerified, false);
        assert.equal(after.lastTestedIp, undefined);
      }
    }
  } finally {
    clearMocks();
    if (original) Object.defineProperty(globalThis, 'window', original);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});

test('完整备份只向导入成功的目标账号恢复设置，跳过失败或同邮箱不同组织', async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const storage = new Map<string, string>();
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {
    localStorage: { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => storage.set(k, v) },
  } });
  const rows = ['a', 'b', 'c'].map(id => ({id, email: 'duplicate@example.invalid', organization_id: 'org-' + id}));
  const profiles = Object.fromEntries(rows.map(row => ['codex:' + row.id, {
    platformId: 'codex', accountId: row.id, networkPolicy: 'standard', useCustomProxy: false, proxyUrl: '',
  }]));
  const written: {accountId: string}[] = [];
  try {
    mockIPC((command, payload) => {
      if (command === 'import_codex_from_json') return [{ ...rows[0], id: 'dest-a' }, { ...rows[1], organization_id: 'other' }];
      if (command === 'privacy_list_account_egress_policies') return written;
      if (command === 'privacy_save_account_egress_policy') {
        const record = { ...(payload as {input: {accountId: string}}).input, proxyHostUrl: '', hasCredentials: false };
        written.push(record);
        return record;
      }
      throw Error('unexpected');
    });
    const outcome = await importFullEnvironmentBackup(JSON.stringify({
      schema: 'cockpit-tools.data-transfer', version: 1, sections: {accounts:true, config:false},
      accounts: {schema:'cockpit-tools.account-transfer', version:1, platforms:{codex: rows}},
      privacy_cockpit_extras: {accountPrivacyProfiles:profiles},
    }));
    assert.deepEqual(written.map(row => row.accountId), ['dest-a']);
    assert.equal(outcome.importedAccountCount, 2);
    assert.equal(outcome.restoredPrivacyExtras, false);
    assert.match(outcome.warnings.join(), /预计 3.*实际导入 2/);
    assert.doesNotMatch(JSON.stringify(outcome), /example.invalid/);
  } finally {
    clearMocks();
    if (original) Object.defineProperty(globalThis, 'window', original);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});

test('完整恢复在任何账号或配置写入前拒绝缺段、损坏的分组、预热、布局和偏好', async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {} });
  const calls: string[] = [];
  const accounts = { schema: 'cockpit-tools.account-transfer', version: 1,
    platforms: { codex: [{ id: 'source', email: 'fixture@example.invalid' }] } };
  try {
    mockIPC(command => { calls.push(command); return []; });
    for (const config of [
      undefined, null, { ...base, group_settings: {} },
      { ...base, account_groups: [null] }, { ...base, codex_account_groups: {} },
      { ...base, platform_account_groups: { claude_manager: [{ accountRefs: false }] } },
      { ...base, instance_stores: { codex: {} } },
      { ...base, antigravity_wakeup: { enabled: true, tasks: {} } },
      { ...base, codex_wakeup: { enabled: true, tasks: [null] } },
      { ...base, ui_preferences: { 'agtools.codex_show_code_review_quota': 'bad' } },
      { ...base, codex_top_layout: { order: [42] } }, { ...base, verification_records: {} },
    ]) {
      const payload = JSON.stringify({
        schema: 'cockpit-tools.data-transfer', version: 1, sections: { accounts: true, config: true },
        accounts, config,
      });
      await assert.rejects(importFullEnvironmentBackup(payload), /配置|备份|invalid/);
      await assert.rejects(importDataTransferJson(payload, {
        includeAccounts: true, includeConfig: true,
      }), /配置|备份|invalid/);
      assert.deepEqual(calls, []);
      assert.throws(() => inspectFullEnvironmentBackup(payload), /配置|备份|invalid/);
    }
    assert.throws(() => inspectFullEnvironmentBackup(JSON.stringify({
      schema: 'cockpit-tools.data-transfer', version: 2, sections: { accounts: true, config: false }, accounts,
    })), /版本/);
  } finally {
    clearMocks();
    if (original) Object.defineProperty(globalThis, 'window', original);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});

test('单独恢复账号不解析未选择的损坏配置，也不写入任何应用配置', async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {} });
  const calls: string[] = [];
  const row = { id: 'a', email: 'a@example.invalid', auth_mode: 'api_key' };
  try {
    mockIPC(command => { calls.push(command); return { imported: [row], failed: [] }; });
    const report = await importDataTransferJson(JSON.stringify({
      schema: 'cockpit-tools.data-transfer', version: 1, sections: { accounts: true, config: true },
      accounts: { schema: 'cockpit-tools.account-transfer', version: 1, platforms: { claude_manager: [row] } },
      config: { ...base, codex_wakeup: null },
    }), { includeAccounts: true, includeConfig: false });
    assert.equal(report.imported_account_count, 1);
    assert.equal(report.config_result, null);
    assert.deepEqual(calls, ['import_claude_from_json']);
  } finally {
    clearMocks();
    if (original) Object.defineProperty(globalThis, 'window', original);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});

test('旧备份中的 WebDAV 目的地、凭据、历史和本机目录不会交给配置写入命令', async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {} });
  let applied: unknown;
  try {
    mockIPC((command, args) => {
      if (command === 'data_transfer_apply_user_config') {
        applied = (args as { config: unknown }).config;
        // 这里只核对 IPC 边界，后续真实磁盘恢复由隔离的 WebDAV 集成测试覆盖。
        throw new Error('fixture reached config write');
      }
      return [];
    });
    const payload = JSON.stringify({
      schema: 'cockpit-tools.data-transfer', version: 1, sections: { accounts: false, config: true },
      config: { ...base, user_config: {
        ...base.user_config, language: 'en', auto_backup_enabled: true, backup_directory: 'device-only',
        webdav_sync_enabled: true, webdav_sync_url: 'https://example.invalid/dav',
        webdav_sync_username: 'source', webdav_sync_password: 'fixture-only',
        webdav_sync_last_download_file_name: 'fixture.zip', webdav_sync_retention_days: 7,
      } },
    });
    await assert.rejects(importDataTransferJson(payload, {
      includeAccounts: false, includeConfig: true,
    }), /fixture reached config write/);
    assert.deepEqual(applied, {
      language: 'en', auto_backup_enabled: true,
      auto_switch_selected_account_ids: [], codex_auto_switch_selected_account_ids: [],
    });
  } finally {
    clearMocks();
    if (original) Object.defineProperty(globalThis, 'window', original);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});
