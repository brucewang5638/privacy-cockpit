import { useEffect, useMemo, useRef, useState } from 'react';
import type { PlatformId } from '../../types/platform';
import type { AccountAuthStatus, VaultMigrationReport } from '../../services/vault/vaultTypes';
import { buildReportFromItems } from '../../services/vault/vaultImport';
import type { ClaudeClient } from '../../types/claude';
import { claudeLabel } from '../../services/vault/accountIdentity';
import { displayError } from '../../utils/displayError';
import { maskAccountLabel } from '../../utils/privacy';
import {
  ClaudeReauthMismatch,
  OAUTH_BROWSER_MODE_CHANGED_EVENT,
  cancelVaultOAuthSession,
  completeVaultOAuthSession,
  getGlobalOAuthBrowserMode,
  getOAuthPlatformLabel,
  getOAuthPlatformsForScope,
  normalizeOAuthPlatformId,
  startVaultOAuthSession,
  submitVaultOAuthCallback,
  type OAuthBrowserMode,
  type VaultOAuthSession,
} from '../../services/vault/vaultOAuthService';

export interface VaultOAuthReauthTarget {
  claudeClient?: ClaudeClient;
  accountId: string;
  platformId: PlatformId;
  label: string;
  email?: string;
  authStatus: AccountAuthStatus;
  validationUrl?: string;
}

function resolveDefaultOAuthPlatform(
  scopeAgent: PlatformId | 'all',
  fallbackPlatform: PlatformId,
): PlatformId {
  const options = getOAuthPlatformsForScope(scopeAgent);
  if (scopeAgent !== 'all' && options.length > 0) {
    return options[0].id;
  }
  const normalizedFallback = normalizeOAuthPlatformId(fallbackPlatform);
  if (options.some((item) => item.id === normalizedFallback)) {
    return normalizedFallback;
  }
  return options[0]?.id ?? 'codex';
}

function isAntigravityUnifiedCliMissingError(err: unknown): boolean {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  return (
    raw.includes('ANTIGRAVITY_UNIFIED_CLI_REQUIRED') ||
    raw.includes('ANTIGRAVITY_UNIFIED_CLI_OUTDATED')
  );
}

interface LoginOptions {
  scopeAgent: PlatformId | 'all';
  platformId: PlatformId;
  reauthTarget: VaultOAuthReauthTarget | null;
  setBusy: (busy: boolean) => void;
  setError: (error: string | null) => void;
  onAfterImport: () => Promise<void>;
  onComplete: (report: VaultMigrationReport) => void;
}

// 同一入口可以选择不同客户端。每一轮授权独立，旧回调不得覆盖下一轮的结果。
export function useVaultOAuthLogin({
  scopeAgent, platformId, reauthTarget, setBusy, setError, onAfterImport, onComplete,
}: LoginOptions) {
  const [claudeClient, setClaudeClient] = useState<ClaudeClient>('claude_desktop');
  const [oauthPlatform, setOauthPlatform] = useState<PlatformId>(() =>
    reauthTarget
      ? normalizeOAuthPlatformId(reauthTarget.platformId)
      : resolveDefaultOAuthPlatform(scopeAgent, platformId),
  );
  const [oauthSession, setOauthSession] = useState<VaultOAuthSession | null>(null);
  const [oauthWaiting, setOauthWaiting] = useState(false);
  const [oauthCallbackInput, setOauthCallbackInput] = useState('');
  const [oauthCallbackBusy, setOauthCallbackBusy] = useState(false);
  const [oauthCopiedKey, setOauthCopiedKey] = useState<'code' | 'url' | null>(null);
  const [oauthOfferLegacyAgy, setOauthOfferLegacyAgy] = useState(false);
  const [oauthBrowserMode, setOauthBrowserMode] = useState<OAuthBrowserMode>(() =>
    getGlobalOAuthBrowserMode(),
  );
  const oauthSessionRef = useRef<VaultOAuthSession | null>(null);
  const activeOAuthRunRef = useRef(0);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const sync = () => setOauthBrowserMode(getGlobalOAuthBrowserMode());
    window.addEventListener(OAUTH_BROWSER_MODE_CHANGED_EVENT, sync);
    return () => window.removeEventListener(OAUTH_BROWSER_MODE_CHANGED_EVENT, sync);
  }, []);

  const availableOAuthPlatforms = useMemo(
    () => getOAuthPlatformsForScope(scopeAgent),
    [scopeAgent],
  );

  const activeOAuthPlatformId = reauthTarget
    ? normalizeOAuthPlatformId(reauthTarget.platformId)
    : scopeAgent === 'all'
      ? oauthPlatform
      : availableOAuthPlatforms[0]?.id ?? normalizeOAuthPlatformId(platformId);
  const loginClient = reauthTarget ? reauthTarget.claudeClient : claudeClient;
  const activeOAuthPlatformLabel = activeOAuthPlatformId === 'claude_manager' && loginClient
    ? claudeLabel(loginClient) : getOAuthPlatformLabel(activeOAuthPlatformId);

  const cancelActiveOAuth = async () => {
    activeOAuthRunRef.current += 1;
    clearTimeout(copyTimerRef.current);
    setOauthCopiedKey(null);
    setOauthOfferLegacyAgy(false);
    setBusy(false);
    const current = oauthSessionRef.current;
    oauthSessionRef.current = null;
    setOauthSession(null);
    setOauthWaiting(false);
    setOauthCallbackInput('');
    setOauthCallbackBusy(false);
    if (current) {
      await cancelVaultOAuthSession(current);
    }
  };

  useEffect(() => {
    return () => {
      clearTimeout(copyTimerRef.current);
      const current = oauthSessionRef.current;
      oauthSessionRef.current = null;
      activeOAuthRunRef.current += 1;
      if (current) {
        void cancelVaultOAuthSession(current);
      }
    };
  }, []);

  function resetLogin() {
    void cancelActiveOAuth();
    setClaudeClient('claude_desktop');
    setOauthPlatform(reauthTarget
      ? normalizeOAuthPlatformId(reauthTarget.platformId)
      : resolveDefaultOAuthPlatform(scopeAgent, platformId));
  }

  const handleCopyOAuthValue = async (key: 'code' | 'url', value: string) => {
    const runId = activeOAuthRunRef.current;
    try {
      await navigator.clipboard.writeText(value);
      if (activeOAuthRunRef.current !== runId) return;
      setOauthCopiedKey(key);
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setOauthCopiedKey(null), 1800);
    } catch {
      if (activeOAuthRunRef.current !== runId) return;
      setError('未能复制到剪贴板，请手动选中复制。');
    }
  };

  const handleOAuthCompleteSuccess = async (pid: PlatformId, accountLabel: string) => {
    oauthSessionRef.current = null;
    setOauthSession(null);
    setOauthWaiting(false);
    setOauthCallbackInput('');
    setOauthOfferLegacyAgy(false);
    const runId = activeOAuthRunRef.current;
    const report = buildReportFromItems('oauth', [
      {
        id: pid,
        kind: 'account',
        platformId: pid,
        name: maskAccountLabel(accountLabel),
        status: 'succeeded',
        message: pid === 'claude_manager'
          ? `已导入 ${activeOAuthPlatformLabel} 账号。`
          : `已通过浏览器 OAuth 登录并导入 ${getOAuthPlatformLabel(pid)} 账号。`,
      },
    ]);    await onAfterImport().catch(() => {});
    if (activeOAuthRunRef.current === runId) onComplete(report);
  };

  const handleOAuthLaunch = async (antigravityMode: 'unified' | 'legacy' = 'unified') => {
    const runId = activeOAuthRunRef.current + 1;
    await cancelActiveOAuth();
    if (activeOAuthRunRef.current !== runId) return;
    setBusy(true);
    setError(null);
    setOauthOfferLegacyAgy(false);
    setOauthCopiedKey(null);
    try {
      const session = await startVaultOAuthSession(activeOAuthPlatformId, {
        antigravityMode,
        claudeClient: loginClient,
        accountId: reauthTarget?.accountId,
        expectedEmail: reauthTarget?.email,
        browserMode: oauthBrowserMode,
      });
      if (activeOAuthRunRef.current !== runId) {
        await cancelVaultOAuthSession(session);
        return;
      }
      oauthSessionRef.current = session;
      setOauthSession(session);
      setBusy(false);

      if (session.completionMode === 'auto_wait') {
        setOauthWaiting(true);
        void completeVaultOAuthSession(session)
          .then(async (done) => {
            if (activeOAuthRunRef.current !== runId) return;
            await handleOAuthCompleteSuccess(session.platformId, done.label);
          })
          .catch((err) => {
            if (activeOAuthRunRef.current !== runId) return;
            oauthSessionRef.current = null;
            setOauthSession(null);
            setOauthWaiting(false);
            const raw = err instanceof Error ? err.message : String(err ?? '');
            if (raw.includes('ANTIGRAVITY_OAUTH_ACCOUNT_MISMATCH')) {
              setError('浏览器中登录的 Google 账号与目标账号不一致，请切换为目标邮箱后重试。');
            } else {
              setError(displayError(err));
            }
          });
      }
    } catch (err) {
      if (activeOAuthRunRef.current !== runId) return;
      setBusy(false);
      setOauthWaiting(false);
      if (
        activeOAuthPlatformId === 'antigravity' &&
        antigravityMode === 'unified' &&
        isAntigravityUnifiedCliMissingError(err)
      ) {
        setOauthOfferLegacyAgy(true);
        setError('当前未检测到可用的 agy CLI（统一登录依赖官方 CLI），可改用旧版 OAuth 登录继续。');
      } else {
        setError(displayError(err));
      }
    }
  };

  const handleOAuthManualConfirm = async () => {
    const session = oauthSessionRef.current;
    if (!session) return;
    const runId = activeOAuthRunRef.current;
    setBusy(true);
    setError(null);
    try {
      const done = await completeVaultOAuthSession(session);
      if (activeOAuthRunRef.current !== runId) return;
      await handleOAuthCompleteSuccess(session.platformId, done.label);
    } catch (err) {
      if (activeOAuthRunRef.current !== runId) return;
      if (err instanceof ClaudeReauthMismatch) {
        oauthSessionRef.current = null;
        setOauthSession(null);
        await onAfterImport().catch(() => {});
        if (activeOAuthRunRef.current !== runId) return;
      }
      setError(displayError(err));
    } finally {
      if (activeOAuthRunRef.current === runId) {
        setBusy(false);
      }
    }
  };

  const handleOAuthCallbackSubmit = async () => {
    const session = oauthSessionRef.current;
    if (!session || !oauthCallbackInput.trim()) return;
    const runId = activeOAuthRunRef.current;
    setOauthCallbackBusy(true);
    setError(null);
    try {
      await submitVaultOAuthCallback(session, oauthCallbackInput);
      if (activeOAuthRunRef.current === runId) setOauthCallbackInput('');
    } catch (err) {
      if (activeOAuthRunRef.current === runId) setError(displayError(err));
    } finally {
      if (activeOAuthRunRef.current === runId) setOauthCallbackBusy(false);
    }
  };

  return {
    activeOAuthPlatformId, activeOAuthPlatformLabel, loginClient, oauthPlatform, availableOAuthPlatforms,
    oauthSession, oauthWaiting, oauthBrowserMode, oauthCallbackInput, oauthCallbackBusy,
    oauthCopiedKey, oauthOfferLegacyAgy, setOauthCallbackInput, setClaudeClient, setOauthPlatform,
    handleOAuthLaunch, handleOAuthManualConfirm, handleOAuthCallbackSubmit, handleCopyOAuthValue,
    cancelActiveOAuth, resetLogin,
  };
}
