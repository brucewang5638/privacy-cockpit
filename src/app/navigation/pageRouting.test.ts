import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildExternalImportDedupeKey,
  getQuotaAlertPlatformLabel,
  getQuotaAlertQuickSettingsType,
  getQuotaAlertTargetPage,
  isClaudeWindowsAppLaunchTarget,
  isTraePlatformApp,
  isVaultPage,
  RENDERABLE_PAGE_VALUES,
  isVersionLowerThan,
  normalizeQuotaAlertPlatform,
  normalizeStartupPagePreference,
  normalizeStoredActivePage,
  parseVersionParts,
} from './pageRouting';

test('normalizeStoredActivePage and normalizeStartupPagePreference accept only renderable pages', () => {
  assert.equal(normalizeStoredActivePage(null), null);
  assert.equal(normalizeStoredActivePage('   '), null);
  assert.equal(normalizeStoredActivePage('codex'), 'codex');
  assert.equal(normalizeStoredActivePage('non-existent-page'), null);

  assert.equal(normalizeStartupPagePreference(undefined), 'last');
  assert.equal(normalizeStartupPagePreference('LAST'), 'last');
  assert.equal(normalizeStartupPagePreference('privacy-shield'), 'privacy-shield');
  assert.equal(normalizeStartupPagePreference('unknown-route'), 'last');
});

test('parseVersionParts and isVersionLowerThan compare semver strings numerically', () => {
  assert.deepEqual(parseVersionParts('v0.1.2-beta.1'), [0, 1, 2, 1]);
  assert.deepEqual(parseVersionParts(''), []);
  assert.equal(isVersionLowerThan('0.1.1', '0.1.2'), true);
  assert.equal(isVersionLowerThan('0.1.2', '0.1.2'), false);
  assert.equal(isVersionLowerThan('0.1.10', '0.1.2'), false);
  assert.equal(isVersionLowerThan('invalid', '0.1.2'), false);
});

test('buildExternalImportDedupeKey includes all identifying URL and token fields', () => {
  const base = {
    providerId: 'openai',
    page: 'codex',
    token: 'tok-synthetic',
    importUrl: 'https://example.invalid/import',
    apiBaseUrl: 'https://example.invalid/v1',
    minAppVersion: '0.1.2',
    rawUrl: 'cockpit://import?a=1',
  };
  assert.equal(buildExternalImportDedupeKey(base), buildExternalImportDedupeKey({ ...base }));
  assert.notEqual(
    buildExternalImportDedupeKey(base),
    buildExternalImportDedupeKey({ ...base, token: 'tok-other' }),
  );
  assert.notEqual(
    buildExternalImportDedupeKey(base),
    buildExternalImportDedupeKey({ ...base, apiBaseUrl: 'https://other.invalid/v1' }),
  );
});

test('quota alert platform normalization and route/label/quick-settings mapping stay consistent', () => {
  for (const platform of ['claude', 'claude-cli', 'claude_manager', 'claude_code', 'claude_desktop']) {
    assert.equal(normalizeQuotaAlertPlatform(platform), 'claude');
    assert.equal(getQuotaAlertTargetPage(normalizeQuotaAlertPlatform(platform)), 'claude');
  }
  assert.equal(normalizeQuotaAlertPlatform('trae-solo-cn'), 'trae');
  assert.equal(normalizeQuotaAlertPlatform('workbuddy_ai'), 'workbuddy_ai');
  assert.equal(normalizeQuotaAlertPlatform('unknown'), 'antigravity');

  assert.equal(getQuotaAlertTargetPage('github_copilot'), 'github-copilot');
  assert.equal(getQuotaAlertTargetPage('codebuddy_cn'), 'codebuddy-cn');
  assert.equal(getQuotaAlertTargetPage('antigravity'), 'overview');
  assert.equal(getQuotaAlertQuickSettingsType('claude'), 'claude');
  assert.equal(getQuotaAlertQuickSettingsType('trae-solo-cn'), 'trae_solo_cn');
  assert.equal(getQuotaAlertQuickSettingsType('unknown'), null);
  assert.equal(getQuotaAlertQuickSettingsType('antigravity'), 'antigravity');

  const t = (_key: string, fallback: string) => fallback;
  assert.equal(getQuotaAlertPlatformLabel('windsurf', t), 'Devin');
  assert.equal(getQuotaAlertPlatformLabel('codex', t), 'Codex');

  assert.equal(isClaudeWindowsAppLaunchTarget('shell:AppsFolder\\Claude_123!App'), true);
  assert.equal(isClaudeWindowsAppLaunchTarget('C:\\Program Files\\Claude.exe'), false);
  assert.equal(isTraePlatformApp('trae_solo_cn'), true);
  assert.equal(isTraePlatformApp('cursor'), false);
});

test('旧启动入口映射到实际可见的页面，平台入口均能打开账号库', () => {
  assert.equal(normalizeStoredActivePage('codex-api-service'), 'codex');
  assert.equal(normalizeStartupPagePreference('antigravity-usage'), 'usage-forecast');
  assert.equal(normalizeStoredActivePage('manual'), null);
  const pages = RENDERABLE_PAGE_VALUES.filter(page => !isVaultPage(page));
  assert.deepEqual(pages, [
    'dashboard', 'privacy-shield', 'extensions-hub', 'data-manager', 'usage-forecast',
    'mcp-manager', 'skills-manager', 'settings',
  ]);
  for (const page of ['overview', 'claude-cli', 'codex', 'trae-cn'] as const) {
    assert.ok(isVaultPage(page));
  }
});
