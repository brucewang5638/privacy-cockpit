import { Check, Copy, ExternalLink, RefreshCw } from 'lucide-react';
import type { PlatformId } from '../../types/platform';
import { maskAccountLabel } from '../../utils/privacy';
import { displayError } from '../../utils/displayError';
import { reopenVaultOAuthUrl, supportsVaultOAuth } from '../../services/vault/vaultOAuthService';
import { ClaudeLoginTarget } from './ClaudeLoginTarget';
import type { useVaultOAuthLogin, VaultOAuthReauthTarget } from './useVaultOAuthLogin';

interface LoginProps {
  login: ReturnType<typeof useVaultOAuthLogin>;
  reauthTarget: VaultOAuthReauthTarget | null;
  scopeAgent: PlatformId | 'all';
  busy: boolean;
  setError: (error: string | null) => void;
  onBack: () => void;
}

export function VaultLoginStep({ login, reauthTarget, scopeAgent, busy, setError, onBack }: LoginProps) {
  const isTargetedReauth = Boolean(reauthTarget);
  const {
    activeOAuthPlatformId, activeOAuthPlatformLabel, loginClient, oauthPlatform, availableOAuthPlatforms,
    oauthSession, oauthWaiting, oauthBrowserMode, oauthCallbackInput, oauthCallbackBusy,
    oauthCopiedKey, oauthOfferLegacyAgy, setOauthCallbackInput, setClaudeClient, setOauthPlatform,
    handleOAuthLaunch, handleOAuthManualConfirm, handleOAuthCallbackSubmit, handleCopyOAuthValue,
    cancelActiveOAuth,
  } = login;
  return (
    <>
      {reauthTarget ? (
        <div className="ss-mig-oauth-panel">
          <p className="ss-vault-help" style={{ margin: 0 }}>
            目标账号：<strong>{maskAccountLabel(reauthTarget.email || reauthTarget.label)}</strong>
            （{activeOAuthPlatformLabel}）。请核对邮箱和工作区。选错账号可能会添加另一个账号。
          </p>
          {reauthTarget.validationUrl && (
            <div className="ss-mig-oauth-actions">
              <button
                type="button"
                className="dt-btn"
                onClick={() => {
                  void reopenVaultOAuthUrl(reauthTarget.validationUrl!, oauthBrowserMode, {
                    platformId: reauthTarget.platformId,
                    title: '网页验证',
                  }).catch((err) => {
                    setError(displayError(err));
                  });
                }}
              >
                <ExternalLink size={12} aria-hidden="true" />
                <span>打开 Google 网页验证</span>
              </button>
            </div>
          )}
        </div>
      ) : activeOAuthPlatformId !== 'claude_manager' && (
        <p className="ss-vault-help">
          建议优先从本机已登录客户端导入，添加新账号时可使用浏览器登录。
        </p>
      )}
      {!isTargetedReauth && scopeAgent === 'all' && (
        <label className="ss-vault-field">
          <span>目标平台</span>
          <select
            className="dt-input"
            value={oauthPlatform}
            disabled={busy || Boolean(oauthSession)}
            onChange={(e) => {
              void cancelActiveOAuth();
              setError(null);
              setOauthPlatform(e.target.value as PlatformId);
            }}
          >
            {availableOAuthPlatforms.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </label>
      )}

      {activeOAuthPlatformId === 'claude_manager' && loginClient && (
        <ClaudeLoginTarget client={loginClient} reauthorizing={isTargetedReauth}
          locked={busy || Boolean(oauthSession)}
          onChange={client => { setError(null); setClaudeClient(client); }} />
      )}

      {oauthOfferLegacyAgy && activeOAuthPlatformId === 'antigravity' && !oauthSession && (
        <div className="ss-mig-oauth-fallback-row">
          <span>官方统一登录需要安装较新版本的 agy CLI。</span>
          <button
            type="button"
            className="dt-btn"
            disabled={busy}
            onClick={() => void handleOAuthLaunch('legacy')}
          >
            改用旧版 OAuth 登录
          </button>
        </div>
      )}

      {oauthSession && (
        <div className="ss-mig-oauth-panel">
          <div className="ss-mig-oauth-status">
            {oauthWaiting && oauthSession.manualInputKind !== 'auth_code' && (
              <RefreshCw size={13} className="spin" aria-hidden="true" />
            )}
            <span>{oauthSession.instruction}</span>
          </div>

          {oauthSession.browserOpenError && (
            <div className="dt-notice">{oauthSession.browserOpenError}</div>
          )}

          {oauthSession.userCode && (
            <div className="ss-mig-oauth-code">
              <span className="ss-mig-oauth-code-val">{oauthSession.userCode}</span>
              <button
                type="button"
                className="dt-btn"
                onClick={() => void handleCopyOAuthValue('code', oauthSession.userCode!)}
              >
                {oauthCopiedKey === 'code' ? <Check size={12} /> : <Copy size={12} />}
                <span>{oauthCopiedKey === 'code' ? '已复制' : '复制验证码'}</span>
              </button>
            </div>
          )}

          {oauthSession.authUrl && (
            <>
              <div className="ss-mig-oauth-actions">
                <button
                  type="button"
                  className="dt-btn"
                  onClick={() => {
                    void reopenVaultOAuthUrl(oauthSession.authUrl!, oauthBrowserMode, {
                      platformId: oauthSession.platformId,
                      title: `${activeOAuthPlatformLabel} 登录`,
                    }).catch((err) => {
                      setError(displayError(err));
                    });
                  }}
                >
                  <ExternalLink size={12} aria-hidden="true" />
                  <span>重新打开浏览器</span>
                </button>
                <button
                  type="button"
                  className="dt-btn"
                  onClick={() => void handleCopyOAuthValue('url', oauthSession.authUrl!)}
                >
                  {oauthCopiedKey === 'url' ? <Check size={12} /> : <Copy size={12} />}
                  <span>{oauthCopiedKey === 'url' ? '已复制' : '复制授权链接'}</span>
                </button>
              </div>
              <span className="ss-vault-help">
                如需使用无痕窗口登录，点击「复制授权链接」后自行粘贴到无痕窗口打开即可。
              </span>
            </>
          )}

          {oauthSession.supportsManualCallback && (
            <div className="ss-mig-oauth-callback">
              <span className="ss-vault-help">
                {oauthSession.manualInputKind === 'auth_code'
                  ? '粘贴 Google 授权码：'
                  : '浏览器未自动回跳？可粘贴地址栏中的完整回调链接：'}
              </span>
              <div className="ss-mig-oauth-callback-row">
                <input
                  type="text"
                  className="dt-input dt-input-mono"
                  value={oauthCallbackInput}
                  onChange={(e) => setOauthCallbackInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
                    e.preventDefault();
                    if (!oauthCallbackBusy && oauthCallbackInput.trim()) {
                      void handleOAuthCallbackSubmit();
                    }
                  }}
                  placeholder={
                    oauthSession.manualInputKind === 'auth_code'
                      ? '粘贴浏览器里显示的授权码（如 4/0A...）'
                      : oauthSession.callbackUrl || 'http://127.0.0.1:...'
                  }
                />
                <button
                  type="button"
                  className={
                    oauthSession.manualInputKind === 'auth_code'
                      ? 'dt-btn-primary'
                      : 'dt-btn'
                  }
                  disabled={oauthCallbackBusy || !oauthCallbackInput.trim()}
                  onClick={() => void handleOAuthCallbackSubmit()}
                >
                  {oauthSession.manualInputKind === 'auth_code'
                    ? oauthCallbackBusy
                      ? '验证授权码中…'
                      : '确认授权'
                    : oauthCallbackBusy
                      ? '提交中…'
                      : '提交回调'}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      <div className="dt-modal-foot">
        {oauthSession ? (
          <>
            <button
              type="button"
              className="dt-btn"
              onClick={() => {
                void cancelActiveOAuth();
                setError(null);
              }}
            >
              取消登录
            </button>
            {oauthSession.completionMode === 'manual_confirm' && (
              <button
                type="button"
                className="dt-btn-primary"
                disabled={busy}
                onClick={() => void handleOAuthManualConfirm()}
              >
                {busy ? '正在导入…' : '我已完成登录，导入账号'}
              </button>
            )}
          </>
        ) : (
          <>
            <button
              type="button"
              className="dt-btn"
              onClick={onBack}
            >
              {isTargetedReauth ? '关闭' : '返回'}
            </button>
            <button
              type="button"
              className="dt-btn-primary"
              disabled={busy || !supportsVaultOAuth(activeOAuthPlatformId) || (activeOAuthPlatformId === 'claude_manager' && !loginClient)}
              onClick={() => void handleOAuthLaunch('unified')}
            >
              {busy
                ? '发起中…'
                : activeOAuthPlatformId === 'claude_manager'
                  ? loginClient === 'claude_code' ? '打开 Claude Code 终端登录' : '打开 Claude Desktop 登录窗口'
                  : reauthTarget
                    ? `打开浏览器授权 ${activeOAuthPlatformLabel}`
                    : `打开浏览器登录 ${activeOAuthPlatformLabel}`}
            </button>
          </>
        )}
      </div>
    </>
  );
}
