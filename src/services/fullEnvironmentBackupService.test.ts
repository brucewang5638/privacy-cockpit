import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyPrivacyCockpitExtras,
  inspectFullEnvironmentBackup,
} from './fullEnvironmentBackupService';
import { getGlobalOAuthBrowserMode } from './vault/vaultOAuthService';
import { getAutoWarmupEnabled } from './vault/vaultAutoWarmupService';
import { getMascotPerchEnabled, getMascotQuiet } from '../components/mascot/mascotStore';
import { useAccountPrivacyStore } from '../stores/useAccountPrivacyStore';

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
      config: { language: 'zh-cn' },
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
