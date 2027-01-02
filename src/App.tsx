import './App.css';
import { useExternalImport } from './app/navigation/useExternalImport';
import { useWindowPreferences } from './app/windows/useWindowPreferences';
import { AppPathRecovery } from './app/windows/AppPathRecovery';
import { useAppUpdates } from './app/updates/useAppUpdates';
import { useBackgroundTasks } from './app/shell/useBackgroundTasks';
import { useAccountEvents } from './app/shell/useAccountEvents';
import { useQuotaAlerts } from './app/shell/useQuotaAlerts';
import { AppBackground } from './components/AppBackground';
import { SongsongShell } from './components/shell/SongsongShell';
import { SongsongHomePage } from './pages/SongsongHomePage';
import { CodexPathRecoveryDialog } from './components/codex/CodexPathRecoveryDialog';
import { subscribeTauriEvent } from './utils/tauriEventListener';
import { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { VisibleBootPage } from './components/BootReadyMarker';
import { GlobalModal } from './components/GlobalModal';
import { AntigravityRecoveryDialog } from './components/antigravity/AntigravityRecoveryDialog';
import { WindowsOperationDialog } from './components/WindowsOperationDialog';
import { CodexSwitchProgressModal } from './components/CodexSwitchProgressModal';
import { CodexCliDaemonNotice } from './components/CodexCliDaemonNotice';
import { isPageSupportedInRemoteEnvironment, LOCAL_ENVIRONMENT_ID, useRemoteEnvironmentStore } from './stores/shell/useRemoteEnvironmentStore';
import type { LogViewerMode } from './components/LogViewerModal';
import { useMainWindowNavigation } from './hooks/useMainWindowNavigation';
import { type Page } from './types/navigation';
import { type PlatformId } from './types/platform';
import { useAgentTreeStore } from './stores/shell/useAgentTreeStore';
import { resolveAntigravityStartupTarget, setAntigravityRuntimeTarget } from './utils/antigravityRuntimeTarget';
import { emitActivePlatformFocus, resolvePlatformIdFromPage } from './utils/accountSyncEvents';
import { ClientInitializationStatus } from './components/ClientInitializationStatus';
import { ACTIVE_PAGE_STORAGE_KEY, isVaultPage, normalizeStartupPagePreference, normalizeStoredActivePage } from './app/navigation/pageRouting';

const SongsongAccountVaultPage = lazy(() =>
  import('./pages/SongsongAccountVaultPage').then((module) => ({ default: module.SongsongAccountVaultPage })),
);
const PrivacyShieldPage = lazy(() =>
  import('./pages/PrivacyShieldPage').then((module) => ({ default: module.PrivacyShieldPage })),
);
const ExtensionsHubPage = lazy(() =>
  import('./pages/ExtensionsHubPage').then((module) => ({ default: module.ExtensionsHubPage })),
);
const DataManagerPage = lazy(() =>
  import('./pages/DataManagerPage').then((module) => ({ default: module.DataManagerPage })),
);
const AgentProfileInsightsPage = lazy(() =>
  import('./pages/AgentProfileInsightsPage').then((module) => ({
    default: module.AgentProfileInsightsPage,
  })),
);
const SongsongSettingsPage = lazy(() =>
  import('./pages/SongsongSettingsPage').then((module) => ({
    default: module.SongsongSettingsPage,
  })),
);
const PlatformLayoutModal = lazy(() =>
  import('./components/PlatformLayoutModal').then((module) => ({
    default: module.PlatformLayoutModal,
  })),
);
const CloseConfirmDialog = lazy(() =>
  import('./components/CloseConfirmDialog').then((module) => ({ default: module.CloseConfirmDialog })),
);
const LogViewerModal = lazy(() =>
  import('./components/LogViewerModal').then((module) => ({ default: module.LogViewerModal })),
);

function MainApp() {
  const { t, i18n } = useTranslation();
  const selectedAgent = useAgentTreeStore((state) => state.selectedAgent);

  const [page, setCurrentPage] = useState<Page>(() => {
    try {
      const saved = normalizeStoredActivePage(localStorage.getItem(ACTIVE_PAGE_STORAGE_KEY));
      if (saved) {
        return saved;
      }
      localStorage.removeItem(ACTIVE_PAGE_STORAGE_KEY);
    } catch {}
    return 'dashboard';
  });
  const applyStartupPreference = useCallback((preference?: string) => {
    const preferred = normalizeStartupPagePreference(preference);
    const antigravityTarget = resolveAntigravityStartupTarget(preference);
    if (antigravityTarget) setAntigravityRuntimeTarget(antigravityTarget);
    if (preferred !== 'last') setCurrentPage(preferred);
  }, []);
  const showPage = useCallback((target: Page) => {
    setCurrentPage(normalizeStoredActivePage(target) ?? 'dashboard');
  }, []);
  const setPage = useMainWindowNavigation(showPage, applyStartupPreference);
  useEffect(() => {
    try {
      const normalized = normalizeStoredActivePage(page);
      if (normalized) {
        localStorage.setItem(ACTIVE_PAGE_STORAGE_KEY, normalized);
      } else {
        localStorage.removeItem(ACTIVE_PAGE_STORAGE_KEY);
        setCurrentPage('dashboard');
      }
    } catch (e) {
      console.warn('Failed to save active page to localStorage:', e);
    }
  }, [page]);

  // 主窗口切到某平台页（如 Grok）时，同步悬浮窗/菜单栏当前平台，避免一直停在默认 antigravity
  useEffect(() => {
    const platformId = resolvePlatformIdFromPage(page);
    if (!platformId) {
      return;
    }
    void emitActivePlatformFocus({
      platformId,
      page,
      reason: 'main-window-page',
    });
  }, [page]);
  const [closeDialogTrayVisible, setCloseDialogTrayVisible] = useState<boolean | null>(null);
  const [logViewerMode, setLogViewerMode] = useState<LogViewerMode>('closed');
  const [showPlatformLayoutModal, setShowPlatformLayoutModal] = useState(false);
  const [platformLayoutRequestedGroupId, setPlatformLayoutRequestedGroupId] = useState<string | null>(null);

  const { updateAction, updateRemindersEnabled, handleQuickUpdateActionClick, notifications } = useAppUpdates();
  useBackgroundTasks();
  useWindowPreferences();
  useAccountEvents();
  useExternalImport(setPage);
  const quotaSettings = useQuotaAlerts(setPage);

  // 监听窗口关闭请求事件
  useEffect(() => {
    return subscribeTauriEvent<boolean>('window:close_requested', ({ payload }) => {
      setCloseDialogTrayVisible(payload);
    });
  }, []);
  useEffect(() => {
    const handleRequestNavigate = (e: Event) => {
      const custom = e as CustomEvent<Page>;
      if (custom.detail) {
        setPage(custom.detail);
      }
    };
    window.addEventListener('app-request-navigate', handleRequestNavigate as EventListener);
    return () => {
      window.removeEventListener('app-request-navigate', handleRequestNavigate as EventListener);
    };
  }, [setPage]);

  useEffect(() => {
    const handleOpenPlatformLayout = (e: Event) => {
      const custom = e as CustomEvent<{ groupId?: string | null }>;
      const groupId =
        custom.detail && typeof custom.detail.groupId === 'string' && custom.detail.groupId.trim()
          ? custom.detail.groupId.trim()
          : null;
      setPlatformLayoutRequestedGroupId(groupId);
      setShowPlatformLayoutModal(true);
    };

    window.addEventListener('app-open-platform-layout', handleOpenPlatformLayout as EventListener);
    return () => {
      window.removeEventListener('app-open-platform-layout', handleOpenPlatformLayout as EventListener);
    };
  }, []);
  const suspenseFallback = (
    <div className="loading-state">
      {t('common.loading', '加载中...')}
    </div>
  );

  const activeEnvironmentId = useRemoteEnvironmentStore((state) => state.activeEnvironmentId);
  const fetchRemoteEnvironments = useRemoteEnvironmentStore((state) => state.fetchEnvironments);

  useEffect(() => {
    void fetchRemoteEnvironments();
  }, [fetchRemoteEnvironments]);

  useEffect(() => {
    if (
      activeEnvironmentId !== LOCAL_ENVIRONMENT_ID &&
      !isPageSupportedInRemoteEnvironment(page)
    ) {
      setPage('codex');
    }
  }, [activeEnvironmentId, page, setPage]);

  return (
    <div
      dir={i18n.dir()}
      className="ss-app-root"
    >
      <AppBackground />
      <ClientInitializationStatus />
      {notifications}
      <GlobalModal />
      {quotaSettings}
      <CodexSwitchProgressModal />
      <CodexCliDaemonNotice />
      <WindowsOperationDialog />
      <AntigravityRecoveryDialog />

      {/* 关闭确认对话框 */}
      {closeDialogTrayVisible !== null && (
        <Suspense fallback={null}>
          <CloseConfirmDialog trayVisible={closeDialogTrayVisible} onClose={() => setCloseDialogTrayVisible(null)} />
        </Suspense>
      )}

      <AppPathRecovery />
      <Suspense fallback={null}>
        {showPlatformLayoutModal && (
          <PlatformLayoutModal
            open={showPlatformLayoutModal}
            requestedEditGroupId={platformLayoutRequestedGroupId}
            onClose={() => {
              setShowPlatformLayoutModal(false);
              setPlatformLayoutRequestedGroupId(null);
            }}
          />
        )}
        {logViewerMode !== 'closed' && (
          <LogViewerModal mode={logViewerMode} onModeChange={setLogViewerMode} />
        )}
      </Suspense>
      <SongsongShell
        page={page}
        setPage={setPage}
        onOpenLogViewer={() => setLogViewerMode('expanded')}
        updateAction={updateAction}
        updateRemindersEnabled={updateRemindersEnabled}
        onOpenUpdateModal={handleQuickUpdateActionClick}
      >
        {/* overview 现在是合并后的账号总览页面 */}
        <Suspense fallback={suspenseFallback}>
          <VisibleBootPage when={page === 'dashboard'}>
            <SongsongHomePage
              onNavigate={setPage}
            />
          </VisibleBootPage>
          <VisibleBootPage when={isVaultPage(page)}>
            <SongsongAccountVaultPage
              platformId={
                page === 'overview'
                  ? selectedAgent === 'antigravity' || selectedAgent === 'antigravity_ide'
                    ? selectedAgent
                    : 'all'
                  : (resolvePlatformIdFromPage(page) as PlatformId | null) ??
                    (selectedAgent !== 'all' ? selectedAgent : 'all')
              }
              onNavigate={setPage}
            />
          </VisibleBootPage>
          <VisibleBootPage when={page === 'privacy-shield'} motion>
            <PrivacyShieldPage />
          </VisibleBootPage>
          <VisibleBootPage when={page === 'extensions-hub'} motion>
            <ExtensionsHubPage />
          </VisibleBootPage>
          <VisibleBootPage when={page === 'data-manager'} motion>
            <DataManagerPage />
          </VisibleBootPage>
          <VisibleBootPage when={page === 'usage-forecast'} motion>
            <AgentProfileInsightsPage onNavigate={setPage} />
          </VisibleBootPage>
          <VisibleBootPage when={page === 'mcp-manager'} motion>
            <ExtensionsHubPage initialKind="mcp" />
          </VisibleBootPage>
          <VisibleBootPage when={page === 'skills-manager'} motion>
            <ExtensionsHubPage initialKind="skills" />
          </VisibleBootPage>
          <VisibleBootPage when={page === 'settings'}>
            <SongsongSettingsPage
              onOpenLogViewer={() => setLogViewerMode('expanded')}
              updateAction={updateAction}
              onOpenUpdateModal={handleQuickUpdateActionClick}
            />
          </VisibleBootPage>
        </Suspense>
      </SongsongShell>
    </div>
  );
}

function App() {
  return <>
    <MainApp />
    <CodexPathRecoveryDialog />
  </>;
}

export default App;
