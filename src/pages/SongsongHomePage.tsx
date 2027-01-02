import { maskAccountLabel } from '../utils/privacy';
import { displayError } from '../utils/displayError';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import {
  ChevronRight,
  FolderOpen,
  Plus,
  Puzzle,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Users,
} from 'lucide-react';
import type { Page } from '../types/navigation';
import { PLATFORM_PAGE_MAP, type PlatformId } from '../types/platform';
import { getPlatformLabel } from '../utils/platformMeta';
import { useVaultAccounts, useVaultProviders } from '../services/songsongVaultService';
import { useExtensionCoverage } from '../services/extensionCoverageService';
import { usePrivacyOverview } from '../stores/privacy/usePrivacyOverviewStore';
import { useAgentTreeStore } from '../stores/shell/useAgentTreeStore';
import { useSelfPrivacyStore } from '../stores/privacy/useSelfPrivacyStore';
import { useReturnTaskStore } from '../stores/shell/useReturnTaskStore';
import { isTauriRuntime } from '../services/privacyShieldService';
import { SongsongMascot } from '../components/mascot/SongsongMascot';
import type { MascotQuickActionId } from '../components/mascot/mascotContext';
import { PreSendTextChecker } from '../components/privacy/PreSendTextChecker';
import {
  DEFAULT_DLP_ACTIONS,
  normalizeLegacyDlpAction,
  type DlpAction,
  type DlpCategoryId,
} from '../services/privacyDlpService';
import {
  emitMascotBusy,
  emitMascotFeedback,
  emitMascotIdle,
} from '../components/mascot/mascotStore';
import { requestOpenVaultAddModal } from '../app/navigation/vaultAddRequest';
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
  const [starting, setStarting] = useState(true);
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);
  const checkerButton = useRef<HTMLButtonElement>(null);
  const [textCheckerOpen, setTextCheckerOpen] = useState(false);

  const accountsApi = useVaultAccounts('all');
  const providersApi = useVaultProviders('all');
  const extensionCoverage = useExtensionCoverage();
  const { privacy, checking, refresh: refreshOverview } = usePrivacyOverview(accountsApi.items);
  const loading = starting || checking;
  const setSelectedAgent = useAgentTreeStore((s) => s.setSelectedAgent);
  const dlpCategoryActions = useSelfPrivacyStore((s) => s.dlpCategoryActions);
  const setReturnTask = useReturnTaskStore((s) => s.setReturnTask);

  const resolvedDlpActions = useMemo<Record<DlpCategoryId, DlpAction>>(() => {
    const out = { ...DEFAULT_DLP_ACTIONS };
    if (dlpCategoryActions) {
      for (const key of Object.keys(out) as DlpCategoryId[]) {
        if (dlpCategoryActions[key]) {
          out[key] = normalizeLegacyDlpAction(dlpCategoryActions[key]);
        }
      }
    }
    return out;
  }, [dlpCategoryActions]);


  const loadSnapshot = useCallback(async (withFeedback = false) => {
    if (withFeedback) setNotice(null);
    if (withFeedback) emitMascotBusy('正在重新检查隐私防护…');
    try {
      const report = await refreshOverview(undefined, !withFeedback);
      if (withFeedback && !report) emitMascotIdle();
      if (withFeedback && report) {
        emitMascotFeedback(
          isTauriRuntime() ? 'nod' : 'attention',
          isTauriRuntime()
            ? '隐私防护检查已更新。'
            : '请在桌面应用中查看本机状态。',
        );
      }
    } catch (err) {
      setNotice({ text: `检查失败：${displayError(err)}`, error: true });
      if (withFeedback) emitMascotIdle();
    } finally {
      setStarting(false);
    }
  }, [refreshOverview]);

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
        // 与账号中心统一默认脱敏规则，防止共享屏幕时工作台直接暴露完整邮箱或账号。
        accounts: accountsApi.items.map((item) => ({
          ...item,
          label: maskAccountLabel(item.label),
        })),
        activeAccountStates: accountsApi.activeStates,
        providersCount: providersApi.providers.length,
        privacy,
        extensionCoverage,
        platformLabel: labelForPlatform,
      }),
    [
      accountsApi.activeStates,
      accountsApi.items,
      extensionCoverage,
      labelForPlatform,
      loading,
      privacy,
      providersApi.providers.length,
      tauriLive,
    ],
  );

  const handleOpenProtectPreview = () => {
    try {
      sessionStorage.setItem('songsong.privacy_open_preview', '1');
    } catch {}
    setReturnTask({
      targetPage: 'dashboard',
      label: '工作台',
      contextHint: '查看或应用防护改动后，可随时回到工作台继续。',
    });
    onNavigate('privacy-shield');
  };

  const handleOpenPrivacyRulesFromChecker = () => {
    try {
      sessionStorage.setItem('songsong.privacy_open_tab', 'redact');
    } catch {}
    setReturnTask({
      targetPage: 'dashboard',
      label: '工作台',
      contextHint: '配完客户端自动拦截规则后，可随时回到工作台继续。',
    });
    onNavigate('privacy-shield');
  };

  const handleOpenProject = async () => {
    if (!isTauriRuntime()) {
      setReturnTask({
        targetPage: 'dashboard',
        label: '工作台',
        contextHint: '输入项目目录检查后，可随时回到工作台继续。',
      });
      onNavigate('privacy-shield');
      return;
    }
    try {
      const picked = await openDialog({
        directory: true,
        multiple: false,
        title: '选择要检查的项目目录',
      });
      if (typeof picked === 'string' && picked.trim()) {
        setNotice(null);
        const report = await refreshOverview(picked.trim());
        if (!report) return;
        if (!report.backendConnected || !report.workspace.workspaceSelected) {
          setNotice({ text: '未能读取项目，请确认桌面应用已连接并重新选择目录。', error: true });
          return;
        }
        setNotice({ text: `已按项目目录更新检查：${report.workspace.workspacePath}` });
      }
    } catch (err) {
      setNotice({ text: `打开项目目录失败：${displayError(err)}`, error: true });
    }
  };

  const executeAction = (target: WorkbenchActionTarget) => {
    if (target.kind === 'add_account') {
      setReturnTask({
        targetPage: 'dashboard',
        label: '工作台',
        contextHint: '添加账号后，可随时回到工作台继续。',
      });
      requestOpenVaultAddModal();
      onNavigate('overview');
      return;
    }
    if (target.kind === 'one_click_protect') {
      handleOpenProtectPreview();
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

  const handleWorkbenchMascotAction = (actionId: MascotQuickActionId) => {
    if (actionId === 'check_text') {
      setTextCheckerOpen(true);
    } else if (actionId === 'rescan') {
      void loadSnapshot(true);
    } else if (actionId === 'open_accounts') {
      onNavigate('overview');
    } else if (actionId === 'add_account') {
      executeAction({ kind: 'add_account' });
    } else if (actionId === 'open_privacy' || actionId === 'open_leak_help') {
      onNavigate('privacy-shield');
    } else if (actionId === 'open_settings') {
      onNavigate('settings');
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

  const busy = loading;

  return (
    <div className="dt-page">
      <header className="dt-toolbar">
        <div className="dt-toolbar-left">
          <h1 className="dt-toolbar-title">工作台</h1>
          <span className="dt-toolbar-sep" aria-hidden="true" />
          {!tauriLive && <span className="dt-tag">预览模式</span>}
          {model.lastCheckedText && (
            <span className="ss-wb-checked-time">隐私检查 {model.lastCheckedText}</span>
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
            <span>{model.primaryAction.label}</span>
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

        {/* Fact-driven workbench companion (136px resting on ledge; animates & greets on click) */}
        <section className="dt-group ss-wb-companion">
          <SongsongMascot
            variant="workbench"
            page="dashboard"
            size={136}
            statusHint={model.squirrelMessage}
            onQuickAction={handleWorkbenchMascotAction}
          />
          {model.activeAccountSummary && (
            <div className="ss-wb-active-line">{model.activeAccountSummary}</div>
          )}
        </section>

        {/* Zero-friction 3-entry value strip (Principle 01 & Principle 02) */}
        <section className="dt-section" aria-label="直接开始">
          <div className="dt-section-head">
            <h2 className="dt-section-label">直接开始</h2>
          </div>
          <div className="ss-wb-quick-grid">
            <button
              type="button"
              className={`dt-group ss-wb-quick-card${textCheckerOpen ? ' is-active' : ''}`}
              ref={checkerButton}
              aria-expanded={textCheckerOpen}
              onClick={() => setTextCheckerOpen((v) => !v)}
            >
              <span className="ss-wb-quick-icon" aria-hidden="true">
                <ShieldAlert size={16} />
              </span>
              <span className="ss-wb-quick-copy">
                <span className="ss-wb-quick-title">检查要发给 AI 的文字</span>
                <span className="ss-wb-quick-sub">粘贴报错信息，查找可能泄露的密码</span>
              </span>
            </button>
            <button
              type="button"
              className="dt-group ss-wb-quick-card"
              onClick={() => void handleOpenProject()}
            >
              <span className="ss-wb-quick-icon" aria-hidden="true">
                <FolderOpen size={16} />
              </span>
              <span className="ss-wb-quick-copy">
                <span className="ss-wb-quick-title">检查项目</span>
                <span className="ss-wb-quick-sub">检查项目里的敏感文件与插件权限</span>
              </span>
            </button>
            <button
              type="button"
              className="dt-group ss-wb-quick-card"
              onClick={() => executeAction({ kind: 'add_account' })}
            >
              <span className="ss-wb-quick-icon" aria-hidden="true">
                <Users size={16} />
              </span>
              <span className="ss-wb-quick-copy">
                <span className="ss-wb-quick-title">添加账号</span>
                <span className="ss-wb-quick-sub">可先体验其他功能，稍后再添加</span>
              </span>
            </button>
          </div>
        </section>

        {textCheckerOpen && (
          <PreSendTextChecker
            compact
            actions={resolvedDlpActions}
            onOpenPrivacyRules={handleOpenPrivacyRulesFromChecker}
            onClose={() => {
              setTextCheckerOpen(false);
              checkerButton.current?.focus();
            }}
          />
        )}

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
