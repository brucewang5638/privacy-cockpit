import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { loadHookModule } from '../../../tests/helpers/reactHookHarness';

function createOAuthServiceHarness(tauri = true, codeLoggedIn = true) {
  const calls: string[] = [];
  const openedUrls: string[] = [];
  const storage = new Map<string, string>();
  const emptyService = {};
  const harness = loadHookModule(new URL('./vaultOAuthService.ts', import.meta.url), {
    '@tauri-apps/api/core': {
      invoke: async (cmd: string, args?: Record<string, unknown>) => {
        calls.push(`invoke:${cmd}:${String(args?.authUrl ?? '')}`);
        if (typeof args?.authUrl === 'string') {
          openedUrls.push(args.authUrl);
        }
      },
    },
    '@tauri-apps/plugin-opener': {
      openUrl: async (url: string) => {
        openedUrls.push(url);
        calls.push(`openUrl:${url}`);
      },
    },
    '../privacyShieldService': {
      isTauriRuntime: () => tauri,
    },
    '../codexService': {
      startCodexOAuthLogin: async (proxyUrl?: string, reauthAccountId?: string) => {
        calls.push(`codex:start:${String(proxyUrl)}:${String(reauthAccountId)}`);
        return { loginId: 'cx-1', authUrl: 'https://auth.openai.example/login' };
      },
      completeCodexOAuthLogin: async (id: string, reauthAccountId?: string | null) => {
        calls.push(`codex:complete:${id}:${String(reauthAccountId)}`);
        return { email: 'codex-user@example.test' };
      },
      openCodexOAuthIncognitoWindow: async (url: string) => {
        openedUrls.push(url);
        calls.push(`codex:incognitoWindow:${url}`);
      },
      submitCodexOAuthCallbackUrl: async (id: string, url: string) => {
        calls.push(`codex:submit:${id}:${url}`);
      },
      cancelCodexOAuthLogin: async (id: string, source?: string) => {
        calls.push(`codex:cancel:${id}:${source}`);
      },
    },
    '../accountService': {
      prepareOAuthUrl: async (flowId: string, accountId: string | undefined, mode: string) => {
        calls.push(`agy:prepare:${flowId}:${String(accountId)}:${mode}`);
        return 'https://accounts.google.example/o/oauth2/auth';
      },
      completeOAuthLogin: async (flowId: string, _update?: unknown, expectedEmail?: string) => {
        calls.push(`agy:complete:${flowId}:${String(expectedEmail)}`);
        return { email: 'agy@example.test' };
      },
      submitOAuthCallbackUrl: async (flowId: string, url: string) => {
        calls.push(`agy:submit:${flowId}:${url}`);
      },
      cancelOAuthLogin: async (flowId: string) => {
        calls.push(`agy:cancel:${flowId}`);
      },
    },
    '../claudeService': {
      openClaudeCliLogin: async () => { calls.push('code:open'); },
      getClaudeCliLoginStatus: async () => { calls.push('code:status'); return codeLoggedIn; },
      importClaudeCliFromLocal: async () => { calls.push('code:import'); return { id: 'code', email: 'code@example.test' }; },
      claudeDesktopLoginStart: async () => {
        calls.push('claude:start');
        return { loginId: 'cl-1', userDataDir: '/tmp/claude', expiresIn: 1800, intervalSeconds: 2 };
      },
      claudeDesktopLoginComplete: async (id: string) => {
        calls.push(`claude:complete:${id}`);
        return { email: 'claude@example.test' };
      },
      claudeDesktopLoginCancel: async (id: string) => {
        calls.push(`claude:cancel:${id}`);
      },
    },
    '../githubCopilotService': {
      startGitHubCopilotOAuthLogin: async () => {
        calls.push('gh:start');
        return {
          loginId: 'gh-1',
          userCode: 'ABCD-1234',
          verificationUri: 'https://github.example/login/device',
          expiresIn: 900,
          intervalSeconds: 5,
        };
      },
      completeGitHubCopilotOAuthLogin: async (id: string) => {
        calls.push(`gh:complete:${id}`);
        return { login: 'octocat' };
      },
      cancelGitHubCopilotOAuthLogin: async (id: string) => {
        calls.push(`gh:cancel:${id}`);
      },
    },
    '../codebuddyCnService': emptyService,
    '../codebuddyService': emptyService,
    '../cursorService': emptyService,
    '../grokService': emptyService,
    '../kiroService': emptyService,
    '../qoderService': emptyService,
    '../traeService': emptyService,
    '../workbuddyAiService': emptyService,
    '../workbuddyService': emptyService,
    '../zcodeService': emptyService,
    '../zedService': emptyService,
  }, {
    localStorage: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => { storage.set(k, v); },
    },
  });
  return { svc: harness.exports, calls, openedUrls };
}

test('OAUTH_PLATFORMS exposes all 16 supported platforms and normalizes antigravity_ide', () => {
  const { svc } = createOAuthServiceHarness();
  assert.equal(svc.OAUTH_PLATFORMS.length, 16);
  assert.equal(svc.normalizeOAuthPlatformId('antigravity_ide'), 'antigravity');
  assert.equal(svc.normalizeOAuthPlatformId('codex'), 'codex');
  assert.equal(svc.supportsVaultOAuth('all'), true);
  assert.equal(svc.supportsVaultOAuth('antigravity_ide'), true);
  assert.equal(svc.supportsVaultOAuth('unknown_platform'), false);
  assert.deepEqual(
    Array.from(svc.getOAuthPlatformsForScope('antigravity_ide'), (p: { id: string }) => p.id),
    ['antigravity'],
  );
});

test('non-Tauri runtime rejects OAuth start cleanly', async () => {
  const { svc, calls } = createOAuthServiceHarness(false);
  await assert.rejects(() => svc.startVaultOAuthSession('codex'), /桌面端/);
  assert.deepEqual(calls, []);
});

test('codex, antigravity, claude_manager, and github-copilot run full OAuth lifecycle', async () => {
  const { svc, calls, openedUrls } = createOAuthServiceHarness(true);

  const cx = await svc.startVaultOAuthSession('codex');
  assert.equal(cx.completionMode, 'auto_wait');
  assert.equal(cx.supportsManualCallback, true);
  assert.equal(cx.manualInputKind, 'callback_url');
  await svc.submitVaultOAuthCallback(cx, ' http://127.0.0.1:1455/cb?code=1 ');
  assert.equal((await svc.completeVaultOAuthSession(cx)).label, 'codex-user@example.test');
  await svc.cancelVaultOAuthSession(cx);

  const agy = await svc.startVaultOAuthSession('antigravity_ide', { antigravityMode: 'legacy' });
  assert.equal(agy.platformId, 'antigravity');
  assert.equal(agy.antigravityMode, 'legacy');
  assert.equal(agy.supportsManualCallback, true);
  assert.equal(agy.manualInputKind, 'auth_code');
  await svc.submitVaultOAuthCallback(agy, '4/0Abco6UksaPH7kmn0dwc');
  assert.equal((await svc.completeVaultOAuthSession(agy)).label, 'agy@example.test');
  await svc.cancelVaultOAuthSession(agy);

  const claude = await svc.startVaultOAuthSession('claude_manager');
  assert.equal(claude.completionMode, 'manual_confirm');
  assert.equal(claude.supportsManualCallback, false);
  assert.equal(claude.authUrl, undefined);
  assert.equal((await svc.completeVaultOAuthSession(claude)).label, 'claude@example.test');
  await svc.cancelVaultOAuthSession(claude);

  const gh = await svc.startVaultOAuthSession('github-copilot');
  assert.equal(gh.userCode, 'ABCD-1234');
  assert.equal(gh.completionMode, 'auto_wait');
  assert.equal(gh.supportsManualCallback, false);
  assert.equal((await svc.completeVaultOAuthSession(gh)).label, 'octocat');
  await svc.cancelVaultOAuthSession(gh);

  assert.deepEqual(openedUrls, [
    'https://auth.openai.example/login',
    'https://accounts.google.example/o/oauth2/auth',
    'https://github.example/login/device',
  ]);
  assert.ok(calls.includes('codex:submit:cx-1:http://127.0.0.1:1455/cb?code=1'));
  assert.ok(calls.includes('codex:cancel:cx-1:modal_closed'));
  assert.ok(calls.some((c) => c.endsWith(':undefined:legacy')));
  assert.ok(calls.includes('claude:complete:cl-1'));
  assert.ok(calls.includes('gh:cancel:gh-1'));
});

function loadDiscoveryStep() {
  return loadHookModule(new URL('../../components/vault/VaultDiscoveryStep.tsx', import.meta.url), {
    './VaultCandidateList': loadCandidateList(),
  }).exports;
}

function loadCandidateList() {
  // 只替换图标资源和翻译，保留真实候选列表组件。
  return loadHookModule(new URL('../../components/vault/VaultCandidateList.tsx', import.meta.url), {
    'react-i18next': { useTranslation: () => ({ t: (k: string) => k }) },
    '../../utils/platformMeta': {
      getPlatformLabel: (id: string) => id,
      renderPlatformIcon: () => null,
    },
  }).exports;
}

test('AccountMigrationModal renders always-visible fallback bar outside scroll area with OAuth first and no API Key entry', () => {
  const { exports } = loadHookModule(
    new URL('../../components/vault/AccountMigrationModal.tsx', import.meta.url),
    {
      './VaultDiscoveryStep': loadDiscoveryStep(),
    },
  );

  const html = renderToStaticMarkup(
    createElement(exports.AccountMigrationModal, {
      open: true,
      scopeAgent: 'all',
      platformId: 'codex',
      platformTitle: '全部平台',
      discoveredTools: [],
      existingProviders: [],
      existingAccounts: [],
      onClose: () => {},
      onImportLocal: async () => '',
      onImportJson: async () => 0,
      onAfterImport: async () => {},
    }),
  );

  const scrollStart = html.indexOf('ss-mig-cat-scroll');
  const fallbackStart = html.indexOf('ss-mig-fallback-bar');
  assert.ok(scrollStart >= 0, 'scroll area should exist');
  assert.ok(fallbackStart > scrollStart, 'fallback bar must appear after scroll area');

  const fallbackHtml = html.slice(fallbackStart);
  assert.ok(!fallbackHtml.includes('ss-mig-cat-scroll'), 'fallback bar must not be inside scroll area');
  assert.ok(!html.includes('手动录入 API Key'), 'manual API Key entry must be removed');
  const oauthIdx = fallbackHtml.indexOf('浏览器 OAuth 登录');
  const jsonIdx = fallbackHtml.indexOf('JSON 批量导入');
  assert.ok(oauthIdx >= 0 && jsonIdx > oauthIdx, 'OAuth button must be highlighted first before JSON import');
});

test('targeted reauth passes accountId and expectedEmail for antigravity and codex', async () => {
  const { svc, calls } = createOAuthServiceHarness(true);
  const agy = await svc.startVaultOAuthSession('antigravity', {
    accountId: 'agy-acc-42',
    expectedEmail: 'target@gmail.com',
  });
  await svc.completeVaultOAuthSession(agy);
  assert.ok(calls.some((c) => c.includes(':agy-acc-42:unified')));
  assert.ok(calls.some((c) => c.startsWith('agy:complete:') && c.endsWith(':target@gmail.com')));

  const cx = await svc.startVaultOAuthSession('codex', {
    accountId: 'cx-acc-7',
    expectedEmail: 'cx@example.com',
  });
  await svc.completeVaultOAuthSession(cx);
  assert.ok(calls.includes('codex:start:undefined:cx-acc-7'));
  assert.ok(calls.includes('codex:complete:cx-1:cx-acc-7'));
});

test('AccountMigrationModal opens directly in targeted OAuth view when reauthTarget is provided', () => {
  const { exports } = loadHookModule(
    new URL('../../components/vault/AccountMigrationModal.tsx', import.meta.url),
    {
      './VaultDiscoveryStep': loadDiscoveryStep(),
    },
  );

  const html = renderToStaticMarkup(
    createElement(exports.AccountMigrationModal, {
      open: true,
      scopeAgent: 'antigravity',
      platformId: 'antigravity',
      platformTitle: 'Antigravity',
      discoveredTools: [],
      existingProviders: [],
      existingAccounts: [],
      reauthTarget: {
        accountId: 'agy-1',
        platformId: 'antigravity',
        label: 'brucewanggemini01@gmail.com',
        email: 'brucewanggemini01@gmail.com',
        authStatus: 'pending_oauth',
      },
      onClose: () => {},
      onImportLocal: async () => '',
      onImportJson: async () => 0,
      onAfterImport: async () => {},
    }),
  );

  assert.match(html, /授权登录 · br\*\*\*1@g\*\*\*l\.com/);
  assert.ok(!html.includes('brucewanggemini01@gmail.com'), 'reauth dialog must mask full email by default');
  assert.match(html, /打开浏览器授权 Antigravity/);
  assert.ok(!html.includes('ss-mig-cat-scroll'), 'must skip scan list in targeted reauth mode');
});

test('global OAuth browser mode defaults to default_browser and dispatches all three modes', async () => {
  const { svc, calls } = createOAuthServiceHarness(true);
  assert.equal(svc.getGlobalOAuthBrowserMode(), 'default_browser');

  await svc.openVaultOAuthUrl('https://github.example/login');
  assert.ok(calls.includes('openUrl:https://github.example/login'));

  svc.setGlobalOAuthBrowserMode('incognito_browser');
  assert.equal(svc.getGlobalOAuthBrowserMode(), 'incognito_browser');
  await svc.openVaultOAuthUrl('https://accounts.google.example/auth');
  assert.ok(calls.includes('invoke:oauth_open_incognito_browser:https://accounts.google.example/auth'));

  svc.setGlobalOAuthBrowserMode('incognito_window');
  assert.equal(svc.getGlobalOAuthBrowserMode(), 'incognito_window');
  await svc.openVaultOAuthUrl('https://auth.openai.example/login', undefined, { platformId: 'codex' });
  await svc.openVaultOAuthUrl('https://accounts.google.example/auth', undefined, { platformId: 'antigravity' });
  assert.ok(calls.includes('codex:incognitoWindow:https://auth.openai.example/login'));
  assert.ok(calls.includes('invoke:oauth_open_incognito_window:https://accounts.google.example/auth'));
});

test('Claude Code 仅在手动确认且官方 CLI 已登录后导入，取消不操作 Desktop', async () => {
  const { svc, calls } = createOAuthServiceHarness();
  const session = await svc.startVaultOAuthSession('claude_manager', { claudeClient: 'claude_code' });
  assert.deepEqual(calls, ['code:open']);
  assert.equal(session.completionMode, 'manual_confirm');
  assert.equal((await svc.completeVaultOAuthSession(session)).label, 'code@example.test');
  await svc.cancelVaultOAuthSession(session);
  assert.deepEqual(calls, ['code:open', 'code:status', 'code:import']);
  const pending = createOAuthServiceHarness(true, false);
  const waiting = await pending.svc.startVaultOAuthSession('claude_manager', { claudeClient: 'claude_code' });
  await assert.rejects(pending.svc.completeVaultOAuthSession(waiting), /Claude Code/);
  assert.deepEqual(pending.calls, ['code:open', 'code:status']);
});

test('Claude 重新授权选错账号时不报告原账号已恢复', async () => {
  const { svc } = createOAuthServiceHarness();
  const session = await svc.startVaultOAuthSession('claude_manager', {
    claudeClient: 'claude_code', accountId: 'different',
  });
  await assert.rejects(svc.completeVaultOAuthSession(session), /目标账号/);
});
