import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ChevronRight,
  Plus,
  Puzzle,
  RefreshCw,
  ShieldCheck,
  Users,
} from 'lucide-react';
import type { Page } from '../types/navigation';
import { PLATFORM_PAGE_MAP, type PlatformId } from '../types/platform';
import { getPlatformLabel } from '../utils/platformMeta';
import { useVaultAccounts, useVaultProviders } from '../services/songsongVaultService';
import { useExtensionCoverage } from '../services/extensionCoverageService';
import { useAccountPrivacyStore } from '../stores/useAccountPrivacyStore';
import { useAgentTreeStore } from '../stores/useAgentTreeStore';
import {
  applyTelemetryHardening,
  deployAntiprobeRules,
  getGlobalProxyConfig,
  isTauriRuntime,
  scanPrivacyAudit,
  type PrivacyAuditReport,
} from '../services/privacyShieldService';
import {
  getAmbientState,
  subscribeAmbient,
  type AmbientState,
} from '../services/songsongAmbient';
import { SongsongMascot } from '../components/mascot/SongsongMascot';
import {
  emitMascotBusy,
  emitMascotFeedback,
  emitMascotIdle,
} from '../components/mascot/mascotStore';
import { requestOpenVaultAddModal } from './SongsongAccountVaultPage';
import {
  buildWorkbenchModel,
  type WorkbenchActionTarget,
} from './workbenchModel';
import './SongsongHomePage.css';

interface SongsongHomePageProps {
  onNavigate: (page: Page) => void;
}

export function SongsongHomePage({ onNavigate }: SongsongHomePageProps) {
  const { t } = useTranslation();
  const [ambient, setAmbient] = useState<AmbientState>(getAmbientState);
  const [report, setReport] = useState<PrivacyAuditReport | null>(null);
  const [proxyEnabled, setProxyEnabled] = useState(false);
  const [proxyUrl, setProxyUrl] = useState('');
  const [loading, setLoading] = useState(true);
  const [protecting, setProtecting] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);

  const accountsApi = useVaultAccounts('all');
  const providersApi = useVaultProviders('all');
  const extensionCoverage = useExtensionCoverage();
  const privacyProfiles = useAccountPrivacyStore((s) => s.profiles);
  const setSelectedAgent = useAgentTreeStore((s) => s.setSelectedAgent);

  useEffect(() => subscribeAmbient(setAmbient), []);

  const loadSnapshot = useCallback(async (withFeedback = false) => {
    setLoading(true);
    if (withFeedback) emitMascotBusy('正在检查账号与隐私状态…');
    try {
      const [audit, proxyCfg] = await Promise.all([
        scanPrivacyAudit(),
        getGlobalProxyConfig(),
      ]);
      setReport(audit);
      setProxyEnabled(proxyCfg.enabled);
      setProxyUrl(proxyCfg.url);
      if (withFeedback) {
        emitMascotFeedback(
          audit.backendConnected ? 'nod' : 'attention',
          audit.backendConnected
            ? '状态已更新。'
            : '当前为浏览器预览，桌面端才会读取真实状态。',
        );
      }
    } catch (err) {
      setNotice({ text: `检查失败：${String(err)}`, error: true });
      if (withFeedback) emitMascotIdle();
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSnapshot(false);
  }, [loadSnapshot]);

  const tauriLive = isTauriRuntime();
  const labelForPlatform = useCallback(
    (pid: PlatformId) => getPlatformLabel(pid, t),
    [t],
  );

  const model = useMemo(
    () =>
      buildWorkbenchModel({
        tauriLive,
        loading,
        accounts: accountsApi.items,
        providersCount: providersApi.providers.length,
        report,
        proxyEnabled,
        proxyUrl,
        privacyProfiles,
        extensionCoverage,
        platformLabel: labelForPlatform,
      }),
    [
      accountsApi.items,
      extensionCoverage,
      labelForPlatform,
      loading,
      privacyProfiles,
      providersApi.providers.length,
      proxyEnabled,
      proxyUrl,
      report,
      tauriLive,
    ],
  );

  const handleOneClickProtect = async () => {
    setProtecting(true);
    emitMascotBusy('正在关闭数据收集并部署防探测规则…');
    const doneSteps: string[] = [];
    const errors: string[] = [];
    try {
      if (!model.telemetryDone) {
        try {
          await applyTelemetryHardening();
          doneSteps.push('已关闭官方数据收集');
        } catch (err) {
          errors.push(`关闭数据收集失败：${String(err)}`);
        }
      }
      if (!model.rulesDone) {
        try {
          await deployAntiprobeRules(report?.workspace.workspacePath ?? '');
          doneSteps.push('已部署防探测规则');
        } catch (err) {
          errors.push(`部署防探测规则失败：${String(err)}`);
        }
      }
      await loadSnapshot(false);
      if (errors.length > 0) {
        setNotice({ text: [...doneSteps, ...errors].join('；'), error: true });
        emitMascotFeedback('attention', '部分防护未完成，可进入「隐私防护」查看详情。');
      } else {
        setNotice({ text: `${doneSteps.join('，')}。原配置已自动备份。` });
        emitMascotFeedback('success', '一键防护已完成。');
      }
    } finally {
      setProtecting(false);
    }
  };

  const executeAction = (target: WorkbenchActionTarget) => {
    if (target.kind === 'add_account') {
      requestOpenVaultAddModal();
      onNavigate('overview');
      return;
    }
    if (target.kind === 'one_click_protect') {
      void handleOneClickProtect();
      return;
    }
    if (target.kind === 'open_platform') {
      setSelectedAgent(target.platformId);
      onNavigate(PLATFORM_PAGE_MAP[target.platformId]);
      return;
    }
    if (target.kind === 'navigate') {
      onNavigate(target.page);
      return;
    }
    void loadSnapshot(true);
  };

  const handlePrimaryButton = () => {
    const act = model.primaryAction;
    if (act.kind === 'add_account') {
      executeAction({ kind: 'add_account' });
    } else if (act.kind === 'one_click_protect') {
      executeAction({ kind: 'one_click_protect' });
    } else if (act.kind === 'open_privacy') {
      executeAction({ kind: 'navigate', page: 'privacy-shield' });
    } else if (act.kind === 'switch_account' && act.platformId) {
      executeAction({ kind: 'open_platform', platformId: act.platformId });
    } else {
      executeAction({ kind: 'refresh' });
    }
  };

  const renderCardIcon = (id: 'accounts' | 'privacy' | 'extensions') => {
    if (id === 'accounts') return <Users size={14} aria-hidden="true" />;
    if (id === 'privacy') return <ShieldCheck size={14} aria-hidden="true" />;
    return <Puzzle size={14} aria-hidden="true" />;
  };

  const renderPrimaryIcon = () => {
    if (model.primaryAction.kind === 'add_account') return <Plus size={13} aria-hidden="true" />;
    if (model.primaryAction.kind === 'one_click_protect' || model.primaryAction.kind === 'open_privacy') {
      return <ShieldCheck size={13} aria-hidden="true" />;
    }
    if (model.primaryAction.kind === 'switch_account') return <Users size={13} aria-hidden="true" />;
    return <RefreshCw size={13} className={loading ? 'spin' : undefined} aria-hidden="true" />;
  };

  const busy = protecting || loading;

  return (
    <div className="dt-page">
      <header className="dt-toolbar">
        <div className="dt-toolbar-left">
          <h1 className="dt-toolbar-title">工作台</h1>
          <span className="dt-toolbar-sep" aria-hidden="true" />
          <span className="dt-status">
            <span className="dt-dot" style={{ background: ambient.dotColor, opacity: 1 }} />
            <span>{ambient.shortLabel}</span>
          </span>
          {!tauriLive && <span className="dt-tag">预览模式</span>}
          {model.lastCheckedText && (
            <span className="ss-wb-checked-time">上次检查 {model.lastCheckedText}</span>
          )}
        </div>
        <div className="dt-toolbar-right">
          <button
            type="button"
            className={
              model.primaryAction.emphasis === 'primary' ? 'dt-btn-primary' : 'dt-btn'
            }
            disabled={busy}
            onClick={handlePrimaryButton}
          >
            {renderPrimaryIcon()}
            <span>{protecting ? '处理中…' : model.primaryAction.label}</span>
          </button>
        </div>
      </header>

      <div className="dt-body">
        {notice && (
          <div className={`dt-notice${notice.error ? ' is-error' : ''}`} role="status">
            <span>{notice.text}</span>
            <button type="button" className="dt-btn-ghost" onClick={() => setNotice(null)}>
              关闭
            </button>
          </div>
        )}

        {/* Layer 1: Fact-driven squirrel + single quiet toggle + optional current account line */}
        <section className="dt-group ss-wb-companion">
          <SongsongMascot
            variant="workbench"
            size={108}
            statusHint={model.squirrelMessage}
          />
          {model.activeAccountSummary && (
            <div className="ss-wb-active-line">{model.activeAccountSummary}</div>
          )}
        </section>

        {/* Layer 2: Exception-first attention list (completely hidden when healthy!) */}
        {model.attentions.length > 0 && (
          <section className="dt-section" aria-label="需要你关注">
            <div className="dt-section-head">
              <h2 className="dt-section-label">
                需要你关注 ({model.totalAttentionCount})
              </h2>
            </div>
            <div className="dt-group">
              {model.attentions.map((item) => (
                <div className="dt-row" key={item.id}>
                  <div className="dt-row-info">
                    <span className="dt-row-label ss-wb-att-title">
                      <span
                        className={`ss-wb-sev-dot is-${item.severity}`}
                        aria-hidden="true"
                      />
                      <span>{item.title}</span>
                    </span>
                    {item.detail && (
                      <span className="dt-row-mono">{item.detail}</span>
                    )}
                  </div>
                  <div className="dt-row-control">
                    <button
                      type="button"
                      className="dt-btn"
                      disabled={protecting && item.action.kind === 'one_click_protect'}
                      onClick={() => executeAction(item.action)}
                    >
                      {item.actionLabel}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Layer 3: 3 Glanceable real-state cards (whole card clickable, zero nested buttons) */}
        <section className="dt-section" aria-label="我的工作环境">
          <div className="dt-section-head">
            <h2 className="dt-section-label">我的工作环境</h2>
          </div>
          <div className="ss-wb-overview-grid">
            {model.cards.map((card) => (
              <button
                key={card.id}
                type="button"
                className="dt-group ss-wb-card"
                onClick={() => onNavigate(card.targetPage)}
              >
                <div className="ss-wb-card-head">
                  <span className="ss-wb-card-title">
                    {renderCardIcon(card.id)}
                    <span>{card.title}</span>
                  </span>
                  <ChevronRight size={14} className="ss-wb-card-arrow" aria-hidden="true" />
                </div>
                <div className="ss-wb-card-value">
                  <span className="dt-status" data-state={card.tone}>
                    <span className="dt-dot" aria-hidden="true" />
                    <span>{card.value}</span>
                  </span>
                </div>
                <div className="ss-wb-card-sub">{card.sub}</div>
              </button>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
