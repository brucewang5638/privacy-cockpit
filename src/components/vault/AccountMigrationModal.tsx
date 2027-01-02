import { useEffect, useState } from 'react';
import { ChevronLeft, Radar, RefreshCw, X } from 'lucide-react';
import { useDialogControls } from '../../hooks/useDialogControls';
import { VaultDiscoveryStep } from './VaultDiscoveryStep';
import { useVaultDiscovery } from './useVaultDiscovery';
import { VaultJsonStep, type JsonDraft } from './VaultJsonStep';
import { VaultLoginStep } from './VaultLoginStep';
import { useVaultOAuthLogin, type VaultOAuthReauthTarget } from './useVaultOAuthLogin';
import { VaultImportReport } from './VaultImportReport';
import { maskAccountLabel } from '../../utils/privacy';
import type { PlatformId } from '../../types/platform';
import type { ExistingAccountRef, ExistingProviderRef } from '../../services/vault/vaultMigrationService';
import type { VaultScanTabKey } from '../../services/vault/vaultScanHelpers';
import type { DiscoveredToolSource, VaultMigrationReport } from '../../services/vault/vaultTypes';

export type { VaultOAuthReauthTarget } from './useVaultOAuthLogin';

type WizardStep = 'discover' | 'manual' | 'report';
type ManualSourceKind = 'json' | 'oauth';

interface AccountMigrationModalProps {
  open: boolean;
  scopeAgent: PlatformId | 'all';
  platformId: PlatformId;
  platformTitle: string;
  discoveredTools: DiscoveredToolSource[];
  existingProviders: ExistingProviderRef[];
  existingAccounts: ExistingAccountRef[];
  initialTab?: VaultScanTabKey;
  reauthTarget?: VaultOAuthReauthTarget | null;
  onClose: () => void;
  onImportLocal: (platformId: PlatformId) => Promise<string>;
  onImportExtension?: () => Promise<number>;
  onImportJson: (platformId: PlatformId, jsonText: string) => Promise<number>;
  onAfterImport: () => Promise<void>;
}

export function AccountMigrationModal({
  open,
  scopeAgent,
  platformId,
  platformTitle,
  discoveredTools,
  existingProviders,
  existingAccounts,
  initialTab = 'all',
  reauthTarget = null,
  onClose,
  onImportLocal,
  onImportExtension,
  onImportJson,
  onAfterImport,
}: AccountMigrationModalProps) {
  const isTargetedReauth = Boolean(reauthTarget);
  const [step, setStep] = useState<WizardStep>(() => (reauthTarget ? 'manual' : 'discover'));
  const [manualSource, setManualSource] = useState<ManualSourceKind>(() =>
    reauthTarget ? 'oauth' : 'json',
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 返回扫描页时保留草稿，在关闭向导或更换平台后清空。
  const [jsonDraft, setJsonDraft] = useState<JsonDraft>({ platform: platformId, content: '', fileName: '' });

  const [report, setReport] = useState<VaultMigrationReport | null>(null);

  const showReport = (result: VaultMigrationReport) => {
    setReport(result);
    setStep('report');
  };
  const login = useVaultOAuthLogin({
    scopeAgent, platformId, reauthTarget, setBusy, setError, onAfterImport,
    onComplete: showReport,
  });
  const { cancelActiveOAuth, activeOAuthPlatformLabel } = login;

  const scan = useVaultDiscovery({
    scopeAgent, initialTab, existingAccounts, existingProviders, discoveredTools, setError, setBusy,
    showReport, onAfterImport, onImportLocal, onImportExtension,
  });

  useEffect(() => {
    scan.invalidate();
    setJsonDraft({ platform: platformId, content: '', fileName: '' });
    if (!open) {
      void cancelActiveOAuth();
      return;
    }
    setError(null);
    setReport(null);
    login.resetLogin();
    // 定向重新授权只打开目标客户端，跳过本机扫描。
    if (reauthTarget) {
      setStep('manual');
      setManualSource('oauth');
      return;
    }
    setStep('discover');
    scan.resetScan();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialTab, scopeAgent, platformId, reauthTarget?.accountId, reauthTarget?.platformId, reauthTarget?.claudeClient]);

  const handleCloseModal = () => {
    void cancelActiveOAuth();
    onClose();
  };

  // Esc 仅关闭空闲发现页。导入中、授权流程和已有草稿均需用户显式选择返回或关闭。
  const dialog = useDialogControls(
    open, handleCloseModal,
    step === 'discover' && !busy && !scan.ccCustomLoading && !scan.ccFilePath && !jsonDraft.content,
  );

  if (!open) return null;

  const openManualSource = (next: ManualSourceKind) => {
    void cancelActiveOAuth();
    setManualSource(next);
    setError(null);
    setStep('manual');
  };

  const handleBackToDiscover = () => {
    void cancelActiveOAuth();
    setError(null);
    setStep('discover');
  };

  const scopedTitle = scopeAgent === 'all' ? '全部平台' : platformTitle;

  return (
    <div
      className="dt-modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) handleCloseModal();
      }}
    >
      <div
        className="dt-modal is-lg ss-mig-modal"
        {...dialog}
        aria-label="添加账号"
      >
        <div className="dt-modal-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {step !== 'discover' && !isTargetedReauth ? (
              <button
                type="button"
                className="dt-btn-ghost"
                onClick={handleBackToDiscover}
                aria-label="返回"
              >
                <ChevronLeft size={14} aria-hidden="true" />
                <span>返回</span>
              </button>
            ) : (
              <Radar size={15} aria-hidden="true" />
            )}
            <strong>
              {isTargetedReauth && step !== 'report'
                ? `${reauthTarget?.authStatus === 'pending_oauth' ? '授权登录' : '重新授权'} · ${maskAccountLabel(reauthTarget?.label)}`
                : step === 'discover'
                  ? `添加账号 · ${scopedTitle}`
                  : step === 'report'
                    ? '导入结果'
                    : manualSource === 'json'
                      ? `JSON 批量导入 · ${scopedTitle}`
                      : `授权登录 · ${activeOAuthPlatformLabel}`}
            </strong>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            {step === 'discover' && (
              <button
                type="button"
                className="dt-btn"
                disabled={scan.scanning || busy}
                onClick={() => void scan.runUnifiedScan()}
              >
                <RefreshCw size={11} className={scan.scanning ? 'spin' : undefined} />
                <span>{scan.scanning ? '扫描中…' : '重新扫描'}</span>
              </button>
            )}
            <button type="button" className="dt-btn-ghost dt-btn-icon" onClick={handleCloseModal} aria-label="关闭">
              <X size={14} />
            </button>
          </div>
        </div>

        <div className="dt-modal-body">
          {error && <div className="dt-notice is-error">{error}</div>}

          {step === 'discover' && (
            <VaultDiscoveryStep
              scan={scan}
              scopeAgent={scopeAgent}
              platformTitle={platformTitle}
              busy={busy}
              openManualSource={openManualSource}
              handleCloseModal={handleCloseModal}
            />
          )}

          {step === 'manual' && (
            <div className="ss-vault-form">
              {manualSource === 'oauth' && (
                <VaultLoginStep
                  login={login}
                  reauthTarget={reauthTarget}
                  scopeAgent={scopeAgent}
                  busy={busy}
                  setError={setError}
                  onBack={isTargetedReauth ? handleCloseModal : handleBackToDiscover}
                />
              )}

              {manualSource === 'json' && (
                <VaultJsonStep
                  scopeAgent={scopeAgent}
                  draft={jsonDraft}
                  onChange={setJsonDraft}
                  onImportJson={onImportJson}
                  onAfterImport={onAfterImport}
                  onComplete={showReport}
                  onBack={handleBackToDiscover}
                  busy={busy}
                  setBusy={setBusy}
                  setError={setError}
                />
              )}
            </div>
          )}

          {step === 'report' && report && (
            <VaultImportReport report={report} onClose={handleCloseModal}
              onContinue={isTargetedReauth ? undefined : handleBackToDiscover} />
          )}
        </div>
      </div>
    </div>
  );
}
