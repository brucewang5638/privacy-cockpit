import type { ClaudeClient } from '../../types/claude';
import { invoke } from '@tauri-apps/api/core';
import { openUrl } from '@tauri-apps/plugin-opener';
import type { PlatformId } from '../../types/platform';
import { isTauriRuntime } from '../privacyShieldService';
import {
  cancelOAuthLogin,
  completeOAuthLogin,
  prepareOAuthUrl,
  submitOAuthCallbackUrl,
} from '../accountService';
import {
  openClaudeCliLogin,
  getClaudeCliLoginStatus,
  importClaudeCliFromLocal,
  claudeDesktopLoginCancel,
  claudeDesktopLoginComplete,
  claudeDesktopLoginStart,
} from '../claudeService';
import {
  cancelCodebuddyCnOAuthLogin,
  completeCodebuddyCnOAuthLogin,
  startCodebuddyCnOAuthLogin,
} from '../codebuddyCnService';
import {
  cancelCodebuddyOAuthLogin,
  completeCodebuddyOAuthLogin,
  startCodebuddyOAuthLogin,
} from '../codebuddyService';
import {
  cancelCodexOAuthLogin,
  completeCodexOAuthLogin,
  openCodexOAuthIncognitoWindow,
  startCodexOAuthLogin,
  submitCodexOAuthCallbackUrl,
} from '../codexService';
import {
  cancelCursorOAuthLogin,
  completeCursorOAuthLogin,
  startCursorOAuthLogin,
} from '../cursorService';
import {
  cancelGitHubCopilotOAuthLogin,
  completeGitHubCopilotOAuthLogin,
  startGitHubCopilotOAuthLogin,
} from '../githubCopilotService';
import {
  cancelGrokOAuthLogin,
  completeGrokOAuthLogin,
  startGrokOAuthLogin,
} from '../grokService';
import {
  cancelKiroOAuthLogin,
  completeKiroOAuthLogin,
  startKiroOAuthLogin,
  submitKiroOAuthCallbackUrl,
} from '../kiroService';
import {
  qoderOauthLoginCancel,
  qoderOauthLoginComplete,
  qoderOauthLoginStart,
} from '../qoderService';
import {
  traeOauthLoginCancel,
  traeOauthLoginComplete,
  traeOauthLoginStart,
  traeOauthSubmitCallbackUrl,
} from '../traeService';
import * as workbuddyAiService from '../workbuddyAiService';
import {
  cancelWorkbuddyOAuthLogin,
  completeWorkbuddyOAuthLogin,
  startWorkbuddyOAuthLogin,
} from '../workbuddyService';
import {
  cancelZcodeOAuthLogin,
  completeZcodeOAuthLogin,
  startZcodeOAuthLogin,
  submitZcodeOAuthCallbackUrl,
} from '../zcodeService';
import {
  zedOauthLoginCancel,
  zedOauthLoginComplete,
  zedOauthLoginStart,
  zedOauthSubmitCallbackUrl,
} from '../zedService';
import { displayError } from '../../utils/displayError';

export const OAUTH_PLATFORMS: Array<{ id: PlatformId; label: string }> = [
  { id: 'codex', label: 'Codex (OpenAI)' },
  { id: 'antigravity', label: 'Antigravity' },
  { id: 'claude_manager', label: 'Claude' },
  { id: 'github-copilot', label: 'GitHub Copilot' },
  { id: 'cursor', label: 'Cursor' },
  { id: 'kiro', label: 'Kiro' },
  { id: 'zed', label: 'Zed' },
  { id: 'qoder', label: 'Qoder' },
  { id: 'trae', label: 'Trae' },
  { id: 'trae_cn', label: 'Trae CN' },
  { id: 'codebuddy', label: 'CodeBuddy' },
  { id: 'codebuddy_cn', label: 'CodeBuddy CN' },
  { id: 'workbuddy', label: 'WorkBuddy' },
  { id: 'workbuddy_ai', label: 'WorkBuddy AI' },
  { id: 'zcode', label: 'ZCode' },
  { id: 'grok', label: 'Grok' },
];

export type OAuthBrowserMode = 'incognito_browser' | 'incognito_window' | 'default_browser';

export const OAUTH_BROWSER_MODE_STORAGE_KEY = 'songsong.oauth_browser_mode';
export const OAUTH_BROWSER_MODE_CHANGED_EVENT = 'songsong:oauth-browser-mode-changed';

const VALID_BROWSER_MODES = new Set<OAuthBrowserMode>([
  'incognito_browser',
  'incognito_window',
  'default_browser',
]);

let memoryBrowserMode: OAuthBrowserMode = 'default_browser';

export function getGlobalOAuthBrowserMode(): OAuthBrowserMode {
  try {
    const raw = globalThis.localStorage?.getItem(OAUTH_BROWSER_MODE_STORAGE_KEY);
    if (raw && VALID_BROWSER_MODES.has(raw as OAuthBrowserMode)) {
      return raw as OAuthBrowserMode;
    }
  } catch {
    // ignore storage failures
  }
  return memoryBrowserMode;
}

export function setGlobalOAuthBrowserMode(mode: OAuthBrowserMode): void {
  const safeMode: OAuthBrowserMode = VALID_BROWSER_MODES.has(mode)
    ? mode
    : 'default_browser';
  memoryBrowserMode = safeMode;
  try {
    globalThis.localStorage?.setItem(OAUTH_BROWSER_MODE_STORAGE_KEY, safeMode);
  } catch {
    // ignore storage failures
  }
  try {
    if (typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') {
      window.dispatchEvent(new CustomEvent(OAUTH_BROWSER_MODE_CHANGED_EVENT, { detail: safeMode }));
    }
  } catch {
    // ignore dispatch failures
  }
}

export class ClaudeReauthMismatch extends Error {}

export interface VaultOAuthSession {
  claudeClient?: ClaudeClient;
  platformId: PlatformId;
  loginId: string;
  accountId?: string;
  expectedEmail?: string;
  authUrl?: string;
  userCode?: string;
  callbackUrl?: string;
  browserMode?: OAuthBrowserMode;
  completionMode: 'auto_wait' | 'manual_confirm';
  supportsManualCallback: boolean;
  manualInputKind?: 'auth_code' | 'callback_url';
  antigravityMode?: 'unified' | 'legacy';
  instruction: string;
  browserOpenError?: string;
}

export function normalizeOAuthPlatformId(pid: PlatformId): PlatformId {
  if (pid === 'antigravity_ide') return 'antigravity';
  return pid;
}

export function getOAuthPlatformsForScope(
  scope: PlatformId | 'all',
): Array<{ id: PlatformId; label: string }> {
  if (scope === 'all') return OAUTH_PLATFORMS;
  const normalized = normalizeOAuthPlatformId(scope);
  return OAUTH_PLATFORMS.filter((item) => item.id === normalized);
}

export function supportsVaultOAuth(scope: PlatformId | 'all'): boolean {
  return getOAuthPlatformsForScope(scope).length > 0;
}

export function getOAuthPlatformLabel(pid: PlatformId): string {
  const normalized = normalizeOAuthPlatformId(pid);
  return OAUTH_PLATFORMS.find((item) => item.id === normalized)?.label ?? normalized;
}

function extractAccountLabel(result: unknown, fallback: string): string {
  if (result && typeof result === 'object') {
    const rec = result as Record<string, unknown>;
    for (const key of ['email', 'login', 'username', 'accountName', 'account_name', 'name', 'id']) {
      const value = rec[key];
      if (typeof value === 'string' && value.trim()) {
        return value.trim();
      }
    }
  }
  return fallback;
}

export async function openVaultOAuthUrl(
  authUrl: string,
  mode: OAuthBrowserMode = getGlobalOAuthBrowserMode(),
  options?: { platformId?: PlatformId; title?: string },
): Promise<void> {
  const pid = options?.platformId ? normalizeOAuthPlatformId(options.platformId) : undefined;
  if (mode === 'incognito_browser') {
    await invoke('oauth_open_incognito_browser', { authUrl });
    return;
  }
  if (mode === 'incognito_window') {
    if (pid === 'codex') {
      await openCodexOAuthIncognitoWindow(authUrl);
      return;
    }
    const title = options?.title ?? (pid ? `${getOAuthPlatformLabel(pid)} 登录` : 'OAuth 登录');
    await invoke('oauth_open_incognito_window', { authUrl, title });
    return;
  }
  await openUrl(authUrl);
}

export async function reopenVaultOAuthUrl(
  authUrl: string,
  mode?: OAuthBrowserMode,
  options?: { platformId?: PlatformId; title?: string },
): Promise<void> {
  await openVaultOAuthUrl(authUrl, mode ?? getGlobalOAuthBrowserMode(), options);
}

export async function startVaultOAuthSession(
  platformId: PlatformId,
  options?: {
    claudeClient?: ClaudeClient;
    antigravityMode?: 'unified' | 'legacy';
    accountId?: string;
    expectedEmail?: string;
    browserMode?: OAuthBrowserMode;
  },
): Promise<VaultOAuthSession> {
  if (!isTauriRuntime()) {
    throw new Error('当前为浏览器预览环境，请在桌面端发起官方 OAuth 登录。');
  }
  const pid = normalizeOAuthPlatformId(platformId);
  const label = getOAuthPlatformLabel(pid);
  const targetAccountId = options?.accountId?.trim() || undefined;
  const expectedEmail = options?.expectedEmail?.trim() || undefined;
  let session: VaultOAuthSession;

  switch (pid) {
    case 'codex': {
      const started = await startCodexOAuthLogin(undefined, targetAccountId);
      session = {
        platformId: pid,
        loginId: started.loginId,
        accountId: targetAccountId,
        expectedEmail,
        authUrl: started.authUrl,
        completionMode: 'auto_wait',
        supportsManualCallback: true,
        manualInputKind: 'callback_url',
        instruction: `已打开浏览器，正在等待 ${label} 授权回调…`,
      };
      break;
    }
    case 'antigravity': {
      const mode = options?.antigravityMode ?? 'unified';
      const flowId = globalThis.crypto.randomUUID();
      const authUrl = await prepareOAuthUrl(flowId, targetAccountId, mode);
      session = {
        platformId: pid,
        loginId: flowId,
        accountId: targetAccountId,
        expectedEmail,
        authUrl,
        completionMode: 'auto_wait',
        supportsManualCallback: true,
        manualInputKind: 'auth_code',
        antigravityMode: mode,
        instruction: '请在浏览器登录 Google 账号后，复制页面显示的授权码（以 4/ 开头）粘贴到下方完成授权。',
      };
      break;
    }
    case 'claude_manager': {
      if (targetAccountId && !options?.claudeClient) throw new Error('请先核对目标账号所属的 Claude 客户端。');
      if (options?.claudeClient === 'claude_code') {
        await openClaudeCliLogin();
        // CLI 登录由用户在终端内完成，不创建或取消 Desktop 登录任务。
        return {
          platformId: pid, claudeClient: 'claude_code', accountId: targetAccountId, loginId: '',
          completionMode: 'manual_confirm', supportsManualCallback: false,
          instruction: '请在终端完成 Claude Code 登录，核对当前账号后再导入。关闭此窗口不会撤销终端登录。',
        };
      }
      const started = await claudeDesktopLoginStart();
      return {
        claudeClient: 'claude_desktop', accountId: targetAccountId,
        platformId: pid,
        loginId: started.loginId,
        completionMode: 'manual_confirm',
        supportsManualCallback: false,
        instruction: '已在独立窗口打开 Claude Desktop 登录页。登录完成后点击下方「我已完成登录，导入账号」。',
      };
    }
    case 'github-copilot': {
      const started = await startGitHubCopilotOAuthLogin();
      session = {
        platformId: pid,
        loginId: started.loginId,
        authUrl: started.verificationUriComplete || started.verificationUri,
        userCode: started.userCode || undefined,
        completionMode: 'auto_wait',
        supportsManualCallback: false,
        instruction: `请在浏览器输入设备码并完成 ${label} 授权…`,
      };
      break;
    }
    case 'grok': {
      const started = await startGrokOAuthLogin();
      session = {
        platformId: pid,
        loginId: started.loginId,
        authUrl: started.verificationUriComplete || started.verificationUri,
        userCode: started.userCode || undefined,
        completionMode: 'auto_wait',
        supportsManualCallback: false,
        instruction: `请在浏览器输入设备码并完成 ${label} 授权…`,
      };
      break;
    }
    case 'cursor': {
      const started = await startCursorOAuthLogin();
      session = {
        platformId: pid,
        loginId: started.loginId,
        authUrl: started.verificationUri,
        completionMode: 'auto_wait',
        supportsManualCallback: false,
        instruction: `已打开浏览器，正在等待 ${label} 授权完成…`,
      };
      break;
    }
    case 'kiro': {
      const started = await startKiroOAuthLogin({ method: 'social' });
      session = {
        platformId: pid,
        loginId: started.loginId,
        authUrl: started.verificationUriComplete || started.verificationUri,
        userCode: started.userCode || undefined,
        callbackUrl: started.callbackUrl || undefined,
        completionMode: 'auto_wait',
        supportsManualCallback: true,
        manualInputKind: 'callback_url',
        instruction: `已打开浏览器，正在等待 ${label} 授权完成…`,
      };
      break;
    }
    case 'zed': {
      const started = await zedOauthLoginStart();
      session = {
        platformId: pid,
        loginId: started.loginId,
        authUrl: started.verificationUri,
        callbackUrl: started.callbackUrl || undefined,
        completionMode: 'auto_wait',
        supportsManualCallback: true,
        manualInputKind: 'callback_url',
        instruction: `已打开浏览器，正在等待 ${label} 授权完成…`,
      };
      break;
    }
    case 'trae':
    case 'trae_cn': {
      const started = await traeOauthLoginStart(pid);
      session = {
        platformId: pid,
        loginId: started.loginId,
        authUrl: started.verificationUri,
        callbackUrl: started.callbackUrl || undefined,
        completionMode: 'auto_wait',
        supportsManualCallback: true,
        manualInputKind: 'callback_url',
        instruction: `已打开浏览器，正在等待 ${label} 授权完成…`,
      };
      break;
    }
    case 'qoder': {
      const started = await qoderOauthLoginStart();
      session = {
        platformId: pid,
        loginId: started.loginId,
        authUrl: started.verificationUri,
        callbackUrl: started.callbackUrl || undefined,
        completionMode: 'auto_wait',
        supportsManualCallback: false,
        instruction: `已打开浏览器，正在等待 ${label} 授权完成…`,
      };
      break;
    }
    case 'codebuddy': {
      const started = await startCodebuddyOAuthLogin();
      session = {
        platformId: pid,
        loginId: started.loginId,
        authUrl: started.verificationUriComplete || started.verificationUri,
        completionMode: 'auto_wait',
        supportsManualCallback: false,
        instruction: `已打开浏览器，正在等待 ${label} 授权完成…`,
      };
      break;
    }
    case 'codebuddy_cn': {
      const started = await startCodebuddyCnOAuthLogin();
      session = {
        platformId: pid,
        loginId: started.loginId,
        authUrl: started.verificationUriComplete || started.verificationUri,
        completionMode: 'auto_wait',
        supportsManualCallback: false,
        instruction: `已打开浏览器，正在等待 ${label} 授权完成…`,
      };
      break;
    }
    case 'workbuddy': {
      const started = await startWorkbuddyOAuthLogin();
      session = {
        platformId: pid,
        loginId: started.loginId,
        authUrl: started.verificationUriComplete || started.verificationUri,
        completionMode: 'auto_wait',
        supportsManualCallback: false,
        instruction: `已打开浏览器，正在等待 ${label} 授权完成…`,
      };
      break;
    }
    case 'workbuddy_ai': {
      const started = await workbuddyAiService.startLogin();
      session = {
        platformId: pid,
        loginId: started.loginId,
        authUrl: started.verificationUriComplete || started.verificationUri,
        completionMode: 'auto_wait',
        supportsManualCallback: false,
        instruction: `已打开浏览器，正在等待 ${label} 授权完成…`,
      };
      break;
    }
    case 'zcode': {
      const started = await startZcodeOAuthLogin('zai');
      session = {
        platformId: pid,
        loginId: started.loginId,
        authUrl: started.verificationUri,
        callbackUrl: started.callbackUrl || undefined,
        completionMode: 'auto_wait',
        supportsManualCallback: true,
        manualInputKind: 'callback_url',
        instruction: `已打开浏览器，正在等待 ${label} 授权完成…`,
      };
      break;
    }
    default:
      throw new Error(`${label} 暂不支持在此窗口发起浏览器 OAuth 登录。`);
  }

  const activeBrowserMode = options?.browserMode ?? getGlobalOAuthBrowserMode();
  session.accountId = session.accountId ?? targetAccountId;
  session.expectedEmail = session.expectedEmail ?? expectedEmail;
  session.browserMode = activeBrowserMode;

  if (session.authUrl) {
    try {
      await openVaultOAuthUrl(session.authUrl, activeBrowserMode, {
        platformId: pid,
        title: `${label} 登录`,
      });
    } catch (err) {
      session.browserOpenError =
        activeBrowserMode === 'incognito_browser'
          ? `未能自动打开系统无痕浏览器（${displayError(err)}），可改用内置无痕窗口或复制授权链接打开。`
          : activeBrowserMode === 'incognito_window'
            ? `未能自动打开内置无痕窗口（${displayError(err)}），可改用系统无痕浏览器或复制授权链接打开。`
            : `未能自动打开浏览器（${displayError(err)}），请点击下方按钮重新打开或复制授权链接。`;
    }
  }
  return session;
}

export async function completeVaultOAuthSession(
  session: VaultOAuthSession,
): Promise<{ label: string }> {
  const pid = normalizeOAuthPlatformId(session.platformId);
  const fallback = getOAuthPlatformLabel(pid);
  let account: unknown;

  switch (pid) {
    case 'codex':
      account = await completeCodexOAuthLogin(session.loginId, session.accountId ?? null);
      break;
    case 'antigravity':
      account = await completeOAuthLogin(session.loginId, undefined, session.expectedEmail);
      break;
    case 'claude_manager':
      if (session.claudeClient === 'claude_code') {
        if (!await getClaudeCliLoginStatus()) throw new Error('尚未确认 Claude Code 已登录，请在终端完成登录后重试。');
        account = await importClaudeCliFromLocal();
      } else {
        account = await claudeDesktopLoginComplete(session.loginId);
      }
      if (session.accountId && (account as { id?: string })?.id !== session.accountId) {
        throw new ClaudeReauthMismatch('已导入的账号与目标账号不同，原账号的授权尚未确认。请核对账号和工作区。');
      }
      break;
    case 'github-copilot':
      account = await completeGitHubCopilotOAuthLogin(session.loginId);
      break;
    case 'grok':
      account = await completeGrokOAuthLogin(session.loginId, session.accountId ?? null);
      break;
    case 'cursor':
      account = await completeCursorOAuthLogin(session.loginId);
      break;
    case 'kiro':
      account = await completeKiroOAuthLogin(session.loginId);
      break;
    case 'zed':
      account = await zedOauthLoginComplete(session.loginId);
      break;
    case 'trae':
    case 'trae_cn':
      account = await traeOauthLoginComplete(session.loginId, pid);
      break;
    case 'qoder':
      account = await qoderOauthLoginComplete(session.loginId);
      break;
    case 'codebuddy':
      account = await completeCodebuddyOAuthLogin(session.loginId);
      break;
    case 'codebuddy_cn':
      account = await completeCodebuddyCnOAuthLogin(session.loginId);
      break;
    case 'workbuddy':
      account = await completeWorkbuddyOAuthLogin(session.loginId, session.accountId);
      break;
    case 'workbuddy_ai':
      account = await workbuddyAiService.completeLogin(session.loginId);
      break;
    case 'zcode':
      account = await completeZcodeOAuthLogin(session.loginId);
      break;
    default:
      throw new Error(`${fallback} 暂不支持在此窗口完成 OAuth 登录。`);
  }

  return { label: extractAccountLabel(account, fallback) };
}

export async function submitVaultOAuthCallback(
  session: VaultOAuthSession,
  callbackUrl: string,
): Promise<void> {
  const trimmed = callbackUrl.trim();
  if (!trimmed) {
    throw new Error(
      session.manualInputKind === 'auth_code'
        ? '请粘贴 Google 授权码。'
        : '请粘贴完整的回调链接。',
    );
  }
  const pid = normalizeOAuthPlatformId(session.platformId);
  switch (pid) {
    case 'codex':
      await submitCodexOAuthCallbackUrl(session.loginId, trimmed);
      return;
    case 'antigravity':
      await submitOAuthCallbackUrl(session.loginId, trimmed);
      return;
    case 'kiro':
      await submitKiroOAuthCallbackUrl(session.loginId, trimmed);
      return;
    case 'zed':
      await zedOauthSubmitCallbackUrl(session.loginId, trimmed);
      return;
    case 'trae':
    case 'trae_cn':
      await traeOauthSubmitCallbackUrl(session.loginId, trimmed, pid);
      return;
    case 'zcode':
      await submitZcodeOAuthCallbackUrl(session.loginId, trimmed);
      return;
    default:
      throw new Error('当前平台不支持手动粘贴回调链接。');
  }
}

export async function cancelVaultOAuthSession(session: VaultOAuthSession): Promise<void> {
  const pid = normalizeOAuthPlatformId(session.platformId);
  try {
    switch (pid) {
      case 'codex':
        await cancelCodexOAuthLogin(session.loginId, 'modal_closed');
        break;
      case 'antigravity':
        await cancelOAuthLogin(session.loginId);
        break;
      case 'claude_manager':
        if (session.claudeClient !== 'claude_code') await claudeDesktopLoginCancel(session.loginId);
        break;
      case 'github-copilot':
        await cancelGitHubCopilotOAuthLogin(session.loginId);
        break;
      case 'grok':
        await cancelGrokOAuthLogin(session.loginId);
        break;
      case 'cursor':
        await cancelCursorOAuthLogin(session.loginId);
        break;
      case 'kiro':
        await cancelKiroOAuthLogin(session.loginId);
        break;
      case 'zed':
        await zedOauthLoginCancel(session.loginId);
        break;
      case 'trae':
      case 'trae_cn':
        await traeOauthLoginCancel(session.loginId, pid);
        break;
      case 'qoder':
        await qoderOauthLoginCancel(session.loginId);
        break;
      case 'codebuddy':
        await cancelCodebuddyOAuthLogin(session.loginId);
        break;
      case 'codebuddy_cn':
        await cancelCodebuddyCnOAuthLogin(session.loginId);
        break;
      case 'workbuddy':
        await cancelWorkbuddyOAuthLogin(session.loginId);
        break;
      case 'workbuddy_ai':
        await workbuddyAiService.cancelLogin(session.loginId);
        break;
      case 'zcode':
        await cancelZcodeOAuthLogin(session.loginId);
        break;
      default:
        break;
    }
  } catch {
    // 忽略已结束或已取消的会话清理错误
  }
}
