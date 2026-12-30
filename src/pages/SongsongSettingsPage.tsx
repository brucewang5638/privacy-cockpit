import { displayError } from '../utils/displayError';
import { useCallback, useEffect, useRef, useState } from 'react';
import { SettingsRecovery } from '../components/privacy/SettingsRecovery';
import { getVersion } from '@tauri-apps/api/app';
import { invoke } from '@tauri-apps/api/core';
import { open as openDialog, save as saveDialog } from '@tauri-apps/plugin-dialog';
import { Download, FolderOpen, RefreshCw, ScrollText, Sparkles, Trash2, Upload, X } from 'lucide-react';
import type { UpdateAction } from '../types/updater';
import { changeLanguage, getCurrentLanguage } from '../i18n';
import {
  OAUTH_BROWSER_MODE_CHANGED_EVENT,
  getGlobalOAuthBrowserMode,
  setGlobalOAuthBrowserMode,
  type OAuthBrowserMode,
} from '../services/vault/vaultOAuthService';
import {
  getMascotPerchEnabled,
  getMascotQuiet,
  setMascotPerchEnabled,
  setMascotQuiet,
} from '../components/mascot/mascotStore';
import {
  AUTO_WARMUP_CHANGED_EVENT,
  getAutoWarmupEnabled,
  getLastAutoWarmupRun,
  setAutoWarmupEnabled,
} from '../services/vault/vaultAutoWarmupService';
import {
  exportFullEnvironmentBackup,
  importFullEnvironmentBackup,
  inspectFullEnvironmentBackup,
  type FullEnvironmentBackupPreview,
} from '../services/fullEnvironmentBackupService';
import { isTauriRuntime } from '../services/privacyShieldService';
import {
  cleanSelfAppTargets,
  clearAcpCache,
  deleteOrphanInstances,
  formatBytes,
  getDataDirectorySettings,
  openAgentDataPath,
  openSelfDataFolder,
  scanAcpCache,
  scanOrphanInstances,
  scanSelfAppStorage,
  setDataDirectory,
  type AgentStorageEntry,
  type DataDirectorySettings,
} from '../services/dataManagerService';
import {
  inspectLocalStorageUsage,
  useSelfPrivacyStore,
  type RetentionDays,
} from '../stores/useSelfPrivacyStore';
import { usePrivacyAuditStore } from '../stores/usePrivacyAuditStore';
import { Eli5Tip } from '../components/common/Eli5Tip';
import './SongsongSettingsPage.css';

interface SongsongSettingsPageProps {
  onOpenLogViewer: () => void;
  updateAction?: UpdateAction;
  onOpenUpdateModal?: () => void;
}

interface UpdateSettingsState {
  auto_check: boolean;
  auto_install: boolean;
  remind_on_update: boolean;
  skipped_version: string;
}

const DEFAULT_UPDATE_SETTINGS: UpdateSettingsState = {
  auto_check: true,
  auto_install: true,
  remind_on_update: true,
  skipped_version: '',
};

interface GeneralPathsConfig {
  codex_app_path: string;
  claude_app_path: string;
  cursor_app_path: string;
  antigravity_app_path: string;
  windsurf_app_path: string;
  language?: string;
  theme?: string;
  [key: string]: unknown;
}

const DEFAULT_PATHS: GeneralPathsConfig = {
  codex_app_path: '',
  claude_app_path: '',
  cursor_app_path: '',
  antigravity_app_path: '',
  windsurf_app_path: '',
};

const PATH_FIELDS: Array<{ key: keyof GeneralPathsConfig; label: string; placeholder: string }> = [
  { key: 'codex_app_path', label: 'Codex 程序路径', placeholder: '留空自动识别' },
  { key: 'claude_app_path', label: 'Claude 程序路径', placeholder: '留空自动识别' },
  { key: 'cursor_app_path', label: 'Cursor 程序路径', placeholder: '留空自动识别' },
  { key: 'antigravity_app_path', label: 'Antigravity 程序路径', placeholder: '留空自动识别' },
  { key: 'windsurf_app_path', label: 'Windsurf 程序路径', placeholder: '留空自动识别' },
];

export function SongsongSettingsPage({
  onOpenLogViewer,
  updateAction,
  onOpenUpdateModal,
}: SongsongSettingsPageProps) {
  const [recovery, setRecovery] = useState(() => sessionStorage.getItem('songsong.settings.recovery') === '1');
  useEffect(() => { sessionStorage.removeItem('songsong.settings.recovery'); }, []);
  const [autoWarmupOn, setAutoWarmupOn] = useState<boolean>(getAutoWarmupEnabled);
  const [lastWarmupRun, setLastWarmupRun] = useState(() => getLastAutoWarmupRun());
  const [backupBusy, setBackupBusy] = useState(false);
  const [pendingImport, setPendingImport] = useState<{
    json: string;
    fileName: string;
    preview: FullEnvironmentBackupPreview;
  } | null>(null);
  useEffect(() => {
    const syncWarmup = () => {
      setAutoWarmupOn(getAutoWarmupEnabled());
      setLastWarmupRun(getLastAutoWarmupRun());
    };
    window.addEventListener(AUTO_WARMUP_CHANGED_EVENT, syncWarmup);
    return () => window.removeEventListener(AUTO_WARMUP_CHANGED_EVENT, syncWarmup);
  }, []);
  useEffect(() => {
    try {
      if (window.sessionStorage.getItem('songsong.settings.focus') === 'backup') {
        window.sessionStorage.removeItem('songsong.settings.focus');
        setRecovery(false);
        window.setTimeout(() => {
          document.getElementById('settings-full-backup-section')?.scrollIntoView({
            behavior: 'smooth',
            block: 'start',
          });
        }, 80);
      }
    } catch {
      // Ignore storage errors.
    }
  }, []);
  const [config, setConfig] = useState<GeneralPathsConfig>(DEFAULT_PATHS);
  const [lang, setLang] = useState<'zh-cn' | 'en'>(() =>
    getCurrentLanguage().startsWith('zh') ? 'zh-cn' : 'en',
  );
  const [quiet, setQuiet] = useState<boolean>(getMascotQuiet);
  const [perchEnabled, setPerchEnabled] = useState<boolean>(getMascotPerchEnabled);
  const [oauthBrowserMode, setOauthBrowserMode] = useState<OAuthBrowserMode>(() =>
    getGlobalOAuthBrowserMode(),
  );

  useEffect(() => {
    const sync = () => setOauthBrowserMode(getGlobalOAuthBrowserMode());
    window.addEventListener(OAUTH_BROWSER_MODE_CHANGED_EVENT, sync);
    return () => window.removeEventListener(OAUTH_BROWSER_MODE_CHANGED_EVENT, sync);
  }, []);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);
  const [appVersion, setAppVersion] = useState('0.1.0');
  const [updateSettings, setUpdateSettings] = useState<UpdateSettingsState>(DEFAULT_UPDATE_SETTINGS);
  const [updateSaving, setUpdateSaving] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateCheckStatus, setUpdateCheckStatus] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const basicUsageStatsEnabled = useSelfPrivacyStore((s) => s.basicUsageStatsEnabled);
  const localSemanticAnalysisEnabled = useSelfPrivacyStore((s) => s.localSemanticAnalysisEnabled);
  const consentSyncing = useSelfPrivacyStore((s) => s.consentSyncing);
  const consentError = useSelfPrivacyStore((s) => s.consentError);
  const consentState = useSelfPrivacyStore((s) => s.consentState);
  const hydrateConsentFromBackend = useSelfPrivacyStore((s) => s.hydrateConsentFromBackend);
  const setUnifiedLocalAnalytics = useSelfPrivacyStore((s) => s.setUnifiedLocalAnalytics);
  const retentionDays = useSelfPrivacyStore((s) => s.retentionDays);
  const setPref = useSelfPrivacyStore((s) => s.setPref);
  const clearLocalProfilingData = useSelfPrivacyStore((s) => s.clearLocalProfilingData);
  const exportPrivacySettingsJson = useSelfPrivacyStore((s) => s.exportPrivacySettingsJson);
  const addEvent = usePrivacyAuditStore((s) => s.addEvent);
  const localAnalyticsUnlocked = basicUsageStatsEnabled && localSemanticAnalysisEnabled;
  const [storageInfo, setStorageInfo] = useState(inspectLocalStorageUsage);
  const inTauri = isTauriRuntime();

  // Privacy Cockpit (self) data directory, disk usage, and maintenance state
  const [dataDirSettings, setDataDirSettings] = useState<DataDirectorySettings | null>(null);
  const [dataDirBusy, setDataDirBusy] = useState(false);
  const [selfStorage, setSelfStorage] = useState<AgentStorageEntry | null>(null);
  const [selfStorageLoading, setSelfStorageLoading] = useState(false);
  const [selfCleaning, setSelfCleaning] = useState(false);
  const [confirmSelfClean, setConfirmSelfClean] = useState(false);
  const [orphanInfo, setOrphanInfo] = useState<{ count: number; bytes: number; paths: string[] } | null>(null);
  const [acpInfo, setAcpInfo] = useState<{ previewId: string; bytes: number } | null>(null);
  const [specialBusy, setSpecialBusy] = useState(false);

  const loadSelfStorage = useCallback(async () => {
    if (!inTauri) return;
    setSelfStorageLoading(true);
    try {
      const entry = await scanSelfAppStorage();
      setSelfStorage(entry);
    } catch (err) {
      setNotice({ text: `扫描自身占用失败：${displayError(err)}`, error: true });
    } finally {
      setSelfStorageLoading(false);
    }
  }, [inTauri]);

  useEffect(() => {
    if (!inTauri) return;
    void getDataDirectorySettings()
      .then((res) => {
        if (res) setDataDirSettings(res);
      })
      .catch(() => {});
    void loadSelfStorage();
  }, [inTauri, loadSelfStorage]);

  const handleOpenSelfDir = async () => {
    try {
      await openSelfDataFolder();
    } catch (err) {
      setNotice({ text: `无法打开目录：${displayError(err)}`, error: true });
    }
  };

  const handleOpenPath = async (targetPath: string) => {
    try {
      await openAgentDataPath(targetPath);
    } catch (err) {
      setNotice({ text: `无法打开目录：${displayError(err)}`, error: true });
    }
  };

  const handleChangeDataDir = async () => {
    setDataDirBusy(true);
    try {
      const picked = await openDialog({
        directory: true,
        multiple: false,
        title: '选择隐私工作台数据目录',
      });
      if (!picked || Array.isArray(picked)) return;
      const updated = await setDataDirectory(picked);
      setDataDirSettings(updated);
      setNotice({
        text: updated.restartRequired
          ? '重启后使用新目录，原数据留在原处。'
          : '数据目录已保存。',
      });
    } catch (err) {
      setNotice({ text: `更改数据目录失败：${displayError(err)}`, error: true });
    } finally {
      setDataDirBusy(false);
    }
  };

  const handleResetDataDir = async () => {
    setDataDirBusy(true);
    try {
      const updated = await setDataDirectory(null);
      setDataDirSettings(updated);
      setNotice({
        text: updated.restartRequired
          ? '重启后恢复默认数据目录。'
          : '已恢复默认数据目录。',
      });
    } catch (err) {
      setNotice({ text: `恢复默认目录失败：${displayError(err)}`, error: true });
    } finally {
      setDataDirBusy(false);
    }
  };

  const selfSafeTargets = (selfStorage?.cleanableTargets ?? []).filter((t) => t.safeByDefault);
  const selfSafeBytes = selfSafeTargets.reduce((sum, t) => sum + t.bytes, 0);

  const handleCleanSelfCache = async () => {
    if (selfSafeTargets.length === 0) return;
    setSelfCleaning(true);
    try {
      const report = await cleanSelfAppTargets(selfSafeTargets.map((t) => t.id));
      setConfirmSelfClean(false);
      setNotice({
        text: `已将 ${report.deletedFiles} 个缓存文件移入回收站（共 ${formatBytes(report.freedBytes)}${
          report.skippedLocked > 0 ? `，跳过 ${report.skippedLocked} 个正在使用或受保护的文件` : ''
        }）。`,
      });
      addEvent({
        module: 'self',
        action: '清理隐私工作台自身缓存',
        resultStatus: 'configured',
        summary: `已将 ${report.deletedFiles} 个文件（${formatBytes(report.freedBytes)}）移入回收站。`,
      });
      await loadSelfStorage();
    } catch (err) {
      setNotice({ text: `清理缓存失败：${displayError(err)}`, error: true });
    } finally {
      setSelfCleaning(false);
    }
  };

  const handleScanSpecial = async (kind: 'orphan' | 'acp') => {
    setSpecialBusy(true);
    try {
      if (kind === 'orphan') {
        const res = await scanOrphanInstances();
        const dirs = res?.dirs ?? [];
        setOrphanInfo({
          count: dirs.length,
          bytes: res?.totalBytes ?? dirs.reduce((s, d) => s + (d.bytes ?? 0), 0),
          paths: dirs.map((d) => d.path),
        });
      } else {
        const res = await scanAcpCache();
        setAcpInfo({ previewId: res?.previewId ?? '', bytes: res?.totalBytes ?? 0 });
      }
    } catch (err) {
      setNotice({ text: `扫描失败：${displayError(err)}`, error: true });
    } finally {
      setSpecialBusy(false);
    }
  };

  const handleCleanSpecial = async (kind: 'orphan' | 'acp') => {
    setSpecialBusy(true);
    try {
      if (kind === 'orphan' && orphanInfo?.paths.length) {
        await deleteOrphanInstances(orphanInfo.paths);
        setOrphanInfo(null);
        setNotice({ text: '已清理孤儿实例目录。' });
      } else if (kind === 'acp' && acpInfo?.previewId) {
        await clearAcpCache(acpInfo.previewId, false);
        setAcpInfo(null);
        setNotice({ text: '已清理 ACP 代理缓存。' });
      }
      await loadSelfStorage();
    } catch (err) {
      setNotice({ text: `清理失败：${displayError(err)}`, error: true });
    } finally {
      setSpecialBusy(false);
    }
  };

  const handleExportPrivacyPrefs = () => {
    const json = exportPrivacySettingsJson();
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `songsong-privacy-settings-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    addEvent({
      module: 'self',
      action: '导出隐私偏好配置',
      resultStatus: 'configured',
      summary: '只导出偏好设置，不含密钥或对话。',
    });
    setNotice({ text: '已导出隐私设置，不含密钥或对话。' });
  };

  const handleClearProfilingCache = () => {
    const removed = clearLocalProfilingData();
    setStorageInfo(inspectLocalStorageUsage());
    addEvent({
      module: 'self',
      action: '清除本地画像缓存',
      resultStatus: 'configured',
      summary: `已清理 ${removed} 项缓存记录。`,
    });
    setNotice({ text: `已清除 ${removed} 项本地画像缓存。` });
  };

  useEffect(() => {
    void hydrateConsentFromBackend();
  }, [hydrateConsentFromBackend]);

  useEffect(() => {
    void invoke<GeneralPathsConfig>('get_general_config')
      .then((res) => {
        if (res && typeof res === 'object') {
          setConfig({ ...DEFAULT_PATHS, ...res });
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    void getVersion()
      .then((v) => {
        if (v) setAppVersion(v);
      })
      .catch(() => {});
    void invoke<Partial<UpdateSettingsState>>('get_update_settings')
      .then((res) => {
        if (!res) return;
        setUpdateSettings({
          auto_check: res.auto_check ?? true,
          auto_install: res.auto_install ?? true,
          remind_on_update: res.remind_on_update ?? true,
          skipped_version: (res.skipped_version ?? '').trim(),
        });
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    const handleStarted = () => {
      setCheckingUpdate(true);
      setUpdateCheckStatus('正在检查更新…');
    };
    const handleFinished = (event: Event) => {
      setCheckingUpdate(false);
      const detail = (event as CustomEvent<{
        status?: 'has_update' | 'up_to_date' | 'failed';
        latestVersion?: string;
        error?: string;
      }>).detail;
      if (detail?.status === 'has_update' && detail.latestVersion) {
        setUpdateCheckStatus(`发现新版本 v${detail.latestVersion}`);
      } else if (detail?.status === 'up_to_date') {
        setUpdateCheckStatus('当前已是最新版本');
      } else if (detail?.status === 'failed') {
        setUpdateCheckStatus(detail.error ? `检查失败：${detail.error}` : '检查更新失败，请稍后重试');
      }
    };
    window.addEventListener('update-check-started', handleStarted as EventListener);
    window.addEventListener('update-check-finished', handleFinished as EventListener);
    return () => {
      window.removeEventListener('update-check-started', handleStarted as EventListener);
      window.removeEventListener('update-check-finished', handleFinished as EventListener);
    };
  }, []);

  const patchUpdatePref = async (patch: {
    autoCheck?: boolean;
    autoInstall?: boolean;
    remindOnUpdate?: boolean;
    skippedVersion?: string;
  }) => {
    setUpdateSaving(true);
    try {
      const updated = await invoke<UpdateSettingsState>('patch_update_settings', patch);
      setUpdateSettings({
        auto_check: updated.auto_check ?? true,
        auto_install: updated.auto_install ?? true,
        remind_on_update: updated.remind_on_update ?? true,
        skipped_version: (updated.skipped_version ?? '').trim(),
      });
      if (patch.remindOnUpdate !== undefined) {
        window.dispatchEvent(
          new CustomEvent('update-reminder-changed', {
            detail: { enabled: updated.remind_on_update },
          }),
        );
      }
    } catch (err) {
      setNotice({ text: `更新设置保存失败：${displayError(err)}`, error: true });
    } finally {
      setUpdateSaving(false);
    }
  };

  const handleManualCheckUpdate = () => {
    if (updateAction && (updateAction.state === 'ready' || updateAction.state === 'downloading')) {
      onOpenUpdateModal?.();
      return;
    }
    setCheckingUpdate(true);
    setUpdateCheckStatus('正在检查更新…');
    window.dispatchEvent(new CustomEvent('update-check-requested', { detail: { source: 'manual' } }));
  };

  const updateStatusLabel = (() => {
    if (updateAction?.state === 'ready') {
      return `v${updateAction.version ?? ''} 已就绪，可重启更新`;
    }
    if (updateAction?.state === 'downloading') {
      return `正在后台下载 v${updateAction.version ?? ''}（${Math.max(0, Math.min(100, Math.round(updateAction.progress)))}%）`;
    }
    if (updateAction?.state === 'installing' || updateAction?.state === 'authorizing') {
      return '正在安装更新…';
    }
    if (updateAction?.state === 'available' && updateAction.version) {
      return `发现新版本 v${updateAction.version}`;
    }
    return updateCheckStatus || `当前版本 v${appVersion}`;
  })();

  const handleSavePaths = async () => {
    setSaving(true);
    try {
      if (isTauriRuntime()) {
        await invoke('save_general_config', { config });
      }
      setNotice({ text: '软件路径已保存。' });
    } catch (err) {
      setNotice({ text: `保存失败：${displayError(err)}`, error: true });
    } finally {
      setSaving(false);
    }
  };

  const handleLangChange = async (next: 'zh-cn' | 'en') => {
    setLang(next);
    await changeLanguage(next);
    setNotice({ text: next === 'zh-cn' ? '已切换为简体中文。' : 'Switched to English.' });
  };

  const handleToggleQuiet = () => {
    const next = !quiet;
    setQuiet(next);
    setMascotQuiet(next);
    setNotice({ text: next ? '已开启安静模式。点击或操作时仍有回应。' : '操作完成后会显示提示。' });
  };

  const handleTogglePerch = () => {
    const next = !perchEnabled;
    setPerchEnabled(next);
    setMascotPerchEnabled(next);
    setNotice({
      text: next
        ? '已开启外沿伴随：常规窗口下松松趴在顶部外框，最大化时自动收进顶栏。'
        : '已将松松收进顶栏显示。',
    });
  };

  const handleToggleLocalAnalytics = async () => {
    const next = !localAnalyticsUnlocked;
    const res = await setUnifiedLocalAnalytics(next);
    if (!res.ok) {
      addEvent({
        module: 'self',
        action: `${next ? '开启' : '关闭'}本地统计与分析失败`,
        resultStatus: 'risk',
        summary: res.error ?? '保存授权失败。',
      });
      setNotice({
        text: !next
          ? `保存失败，已暂停本次使用的统计。${res.error ?? '未知错误'}`
          : `开启失败，已保持关闭：${res.error ?? '未知错误'}`,
        error: true,
      });
      return;
    }
    addEvent({
      module: 'self',
      action: next ? '开启本机统计' : '关闭本地统计与分析',
      resultStatus: 'configured',
      summary: next ? '已开启本机统计和分析，数据不会上传。' : '已停止本机统计和分析。',
    });
    setNotice({
      text: next ? '已开启统计。到「对象刻画」查看结果。' : '已关闭统计，停止读取记录。',
    });
  };

  const handleToggleAutoWarmup = () => {
    const next = !autoWarmupOn;
    setAutoWarmupEnabled(next);
    setAutoWarmupOn(next);
    setNotice({
      text: next
        ? '已开启自动预热：后台监看 5h/7天 额度重置或未启动周期，自动发送随机短问题触发计时。'
        : '已关闭后台自动预热。',
    });
  };

  const handleExportConfig = async () => {
    setBackupBusy(true);
    try {
      const result = await exportFullEnvironmentBackup();
      if (isTauriRuntime()) {
        const filePath = await saveDialog({
          defaultPath: result.filename,
          filters: [{ name: 'JSON', extensions: ['json'] }],
        });
        if (!filePath) return;
        await invoke('save_text_file', { path: filePath, content: result.json });
        setNotice({
          text: `已导出全部配置与 ${result.accountCount} 个账号（覆盖 ${result.platformCount} 个平台）。已保存至：${filePath}。请妥善保管（含登录凭据）。`,
        });
      } else {
        const blob = new Blob([result.json], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = result.filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        setNotice({
          text: `已导出全部配置与 ${result.accountCount} 个账号（覆盖 ${result.platformCount} 个平台）。`,
        });
      }
    } catch (err) {
      setNotice({ text: `导出失败：${displayError(err)}`, error: true });
    } finally {
      setBackupBusy(false);
    }
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const preview = inspectFullEnvironmentBackup(text);
      setPendingImport({ json: text, fileName: file.name, preview });
    } catch (err) {
      setPendingImport(null);
      setNotice({ text: `无法读取备份：${displayError(err)}`, error: true });
    }
  };

  const handleConfirmImport = async () => {
    if (!pendingImport) return;
    setBackupBusy(true);
    try {
      const result = await importFullEnvironmentBackup(pendingImport.json);
      setPendingImport(null);
      setNotice({
        text: `已恢复 ${result.importedAccountCount} 个账号` +
          (result.restoredConfig ? '与全部应用配置' : '') +
          (result.restoredPrivacyExtras ? '（含网络出口、指纹开关、自动预热与界面偏好）' : '') +
          '。各 AI 客户端的聊天上下文与会话不受影响。',
      });
    } catch (err) {
      setNotice({ text: `导入失败：${displayError(err)}`, error: true });
    } finally {
      setBackupBusy(false);
    }
  };

  return (
    <div className="dt-page">
      <header className="dt-toolbar">
        <div className="dt-toolbar-left">
          <h1 className="dt-toolbar-title">设置</h1>
          <Eli5Tip text="点右上角的主题按钮更换外观。代理地址在「隐私防护」里设置。" />
        </div>
        <div className="dt-segmented" role="group" aria-label="设置分类">
          <button type="button" className={'dt-seg-btn' + (!recovery ? ' is-active' : '')}
            aria-pressed={!recovery} onClick={() => setRecovery(false)}>常规</button>
          <button type="button" className={'dt-seg-btn' + (recovery ? ' is-active' : '')}
            aria-pressed={recovery} onClick={() => setRecovery(true)}>备份与恢复</button>
        </div>
      </header>
      {recovery ? <SettingsRecovery retentionDays={retentionDays} /> : (

      <div className="dt-body">
        {notice && (
          <div className={`dt-notice${notice.error ? ' is-error' : ''}`} role="status">
            <span>{notice.text}</span>
            <button
              type="button"
              className="dt-btn-ghost dt-btn-icon"
              onClick={() => setNotice(null)}
              aria-label="关闭提示"
            >
              <X size={13} />
            </button>
          </div>
        )}

        {/* Section 1: Language & Songsong */}
        <section className="dt-section">
          <div className="dt-section-head">
            <h2 className="dt-section-label">语言与松松助手</h2>
          </div>
          <div className="dt-group">
            <div className="dt-row">
              <div className="dt-row-info">
                <span className="dt-row-label">界面语言</span>
                <span className="dt-row-desc">选择界面使用的语言。</span>
              </div>
              <div className="dt-segmented" role="tablist" aria-label="界面语言">
                <button
                  type="button"
                  role="tab"
                  aria-selected={lang === 'zh-cn'}
                  className={`dt-seg-btn${lang === 'zh-cn' ? ' is-active' : ''}`}
                  onClick={() => void handleLangChange('zh-cn')}
                >
                  简体中文
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={lang === 'en'}
                  className={`dt-seg-btn${lang === 'en' ? ' is-active' : ''}`}
                  onClick={() => void handleLangChange('en')}
                >
                  English
                </button>
              </div>
            </div>

            <div className="dt-row">
              <div className="dt-row-info">
                <span className="dt-row-label">仅手动查看提示</span>
                <span className="dt-row-desc">打开后，点松松查看操作结果。</span>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={quiet}
                aria-label="切换仅手动查看提示"
                className="dt-switch"
                onClick={handleToggleQuiet}
              />
            </div>

            <div className="dt-row">
              <div className="dt-row-info">
                <span className="dt-row-label">松松趴在窗口外沿</span>
                <span className="dt-row-desc">
                  常规窗口下松松趴在顶部外框上；最大化或贴近屏幕顶部时自动收进顶栏。
                </span>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={perchEnabled}
                aria-label="切换松松趴在窗口外沿"
                className="dt-switch"
                onClick={handleTogglePerch}
              />
            </div>

            <div className="dt-row">
              <div className="dt-row-info">
                <span className="dt-row-label">账号自动预热（后台监看额度重置）</span>
                <span className="dt-row-desc">
                  开启后后台监看 Codex / Antigravity 的 5h 与 7 天重置周期，重置或未启动时自动发送随机短问题触发计时。手动预热在账号中心行末「···」内。
                  {lastWarmupRun?.timestampMs
                    ? ` 上次触发：${lastWarmupRun.count} 个账号。`
                    : ''}
                </span>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={autoWarmupOn}
                aria-label="切换账号自动预热"
                className="dt-switch"
                onClick={handleToggleAutoWarmup}
              />
            </div>

            <div className="dt-row dt-row-note">
              <span>点右上角的主题按钮，选择季节和时段。</span>
            </div>
          </div>
        </section>

        {/* Section 2: Self Privacy & Local Data */}
        <section className="dt-section">
          <div className="dt-section-head">
            <h2 className="dt-section-label">松松自身隐私与本地数据</h2>
          </div>
          <div className="dt-group">
            <div className="dt-row">
              <div className="dt-row-info">
                <span className="dt-row-label">允许在本机分析使用记录</span>
                <span className="dt-row-desc">
                  默认关闭。开启后，松松会读取会话记录，在「对象刻画」显示统计。数据留在本机，关闭后停止读取。
                </span>
              </div>
              <div className="dt-row-control">
                <span
                  className={`ps-badge ${
                    consentState === 'corrupt' ||
                    consentState === 'read_error' ||
                    consentState === 'session_paused'
                      ? 'is-warning'
                      : localAnalyticsUnlocked
                        ? 'is-safe'
                        : 'is-muted'
                  }`}
                >
                  {consentState === 'corrupt' ||
                  consentState === 'read_error' ||
                  consentState === 'session_paused'
                    ? '授权异常已暂停'
                    : localAnalyticsUnlocked
                      ? '已开启'
                      : '已关闭'}
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={localAnalyticsUnlocked}
                  aria-label="允许松松在本地统计与分析"
                  disabled={consentSyncing}
                  className="dt-switch"
                  onClick={() => void handleToggleLocalAnalytics()}
                />
              </div>
            </div>
            {consentError && (
              <div className="dt-row dt-row-note" role="alert">
                <span style={{ color: 'var(--dt-err, #e5484d)' }}>授权同步异常：{consentError}</span>
              </div>
            )}

            <div className="dt-row">
              <div className="dt-row-info">
                <span className="dt-row-label">凭据保护方式</span>
                <span className="dt-row-desc">
                  Windows 会加密保存供应商密钥和代理密码。
                </span>
              </div>
              <span className="ps-badge is-safe">系统加密</span>
            </div>

            <div className="dt-row">
              <div className="dt-row-info">
                <span className="dt-row-label">全局 OAuth 登录打开方式</span>
                <span className="dt-row-desc">
                  默认用系统浏览器打开；如需多号隔离 Cookie 可切为无痕或在弹窗复制链接。
                </span>
              </div>
              <div className="dt-segmented" role="group" aria-label="全局 OAuth 登录打开方式">
                {(
                  [
                    ['default_browser', '默认浏览器'],
                    ['incognito_browser', '系统无痕浏览器'],
                    ['incognito_window', '内置无痕窗口'],
                  ] as Array<[OAuthBrowserMode, string]>
                ).map(([mode, label]) => (
                  <button
                    key={mode}
                    type="button"
                    className={`dt-seg-btn${oauthBrowserMode === mode ? ' is-active' : ''}`}
                    onClick={() => {
                      setGlobalOAuthBrowserMode(mode);
                      setOauthBrowserMode(mode);
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="dt-row">
              <div className="dt-row-info">
                <span className="dt-row-label">本地统计保留天数</span>
                <span className="dt-row-desc">选择操作摘要和统计数据要保留多久。</span>
              </div>
              <div className="dt-segmented">
                {([7, 30, 90, 180] as RetentionDays[]).map((days) => (
                  <button
                    key={days}
                    type="button"
                    className={`dt-seg-btn${retentionDays === days ? ' is-active' : ''}`}
                    onClick={() => setPref('retentionDays', days)}
                  >
                    {days} 天
                  </button>
                ))}
              </div>
            </div>

            <div className="dt-row">
              <div className="dt-row-info">
                <span className="dt-row-label">
                  本地缓存管理（{(storageInfo.totalBytes / 1024).toFixed(1)} KB）
                </span>
                <span className="dt-row-desc">查看占用、导出隐私设置或清理统计缓存。</span>
              </div>
              <div className="dt-row-control" style={{ flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="dt-btn"
                  onClick={() => setStorageInfo(inspectLocalStorageUsage())}
                >
                  刷新容量
                </button>
                <button type="button" className="dt-btn" onClick={handleExportPrivacyPrefs}>
                  <Download size={12} />
                  <span>导出隐私偏好（不含密钥）</span>
                </button>
                <button type="button" className="dt-btn" onClick={handleClearProfilingCache}>
                  <Trash2 size={12} />
                  <span>清除画像缓存</span>
                </button>
              </div>
            </div>
          </div>
        </section>

        {/* Section 2.5: Privacy Cockpit (Self) Data & Storage */}
        <section className="dt-section">
          <div className="dt-section-head">
            <h2 className="dt-section-label">隐私工作台数据与存储</h2>
          </div>
          <div className="dt-group">
            <div className="dt-row">
              <div className="dt-row-info">
                <span className="dt-row-label">数据存储目录</span>
                <span className="dt-row-desc">
                  这里只存放松松的设置、账号和缓存。
                </span>
                {dataDirSettings?.currentPath && (
                  <code className="ss-set-path-mono">{dataDirSettings.currentPath}</code>
                )}
                {dataDirSettings?.environmentOverride && (
                  <span className="dt-row-desc">目录由环境变量指定。修改环境变量后请重启。</span>
                )}
                {dataDirSettings?.restartRequired && (
                  <span className="dt-row-desc">重启后使用新目录。</span>
                )}
                {dataDirSettings?.error && (
                  <span className="dt-row-desc" style={{ color: 'var(--dt-err, #e5484d)' }}>
                    {dataDirSettings.error}
                  </span>
                )}
              </div>
              <div className="dt-row-control" style={{ flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="dt-btn"
                  disabled={!inTauri}
                  onClick={() => void handleOpenSelfDir()}
                >
                  <FolderOpen size={12} />
                  <span>打开目录</span>
                </button>
                <button
                  type="button"
                  className="dt-btn"
                  disabled={!inTauri || dataDirBusy || Boolean(dataDirSettings?.environmentOverride)}
                  onClick={() => void handleChangeDataDir()}
                >
                  <span>更改目录</span>
                </button>
                {dataDirSettings?.configuredPath && !dataDirSettings.environmentOverride && (
                  <button
                    type="button"
                    className="dt-btn"
                    disabled={!inTauri || dataDirBusy}
                    onClick={() => void handleResetDataDir()}
                  >
                    <span>恢复默认</span>
                  </button>
                )}
              </div>
            </div>

            <div className="dt-row">
              <div className="dt-row-info">
                <span className="dt-row-label">
                  本地磁盘占用与安全清理
                  {selfStorage ? `（${formatBytes(selfStorage.sizes.total)}）` : ''}
                </span>
                <span className="dt-row-desc">
                  {!inTauri
                    ? '请在桌面应用中查看占用、清理缓存。'
                    : selfStorage
                      ? `可清理 ${formatBytes(selfSafeBytes)} · 受保护 ${formatBytes(selfStorage.sizes.core)}`
                      : selfStorageLoading
                        ? '正在扫描隐私工作台自身目录…'
                        : '点「刷新占用」查看松松占了多少空间。'}
                </span>
                {selfStorage && selfStorage.roots.length > 0 && (
                  <div className="ss-set-dir-chips">
                    {selfStorage.roots.map((dir) => (
                      <button
                        key={dir}
                        type="button"
                        className="dt-btn ss-set-dir-chip"
                        title={dir}
                        onClick={() => void handleOpenPath(dir)}
                      >
                        <FolderOpen size={11} />
                        <span>{dir}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <div className="dt-row-control" style={{ flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="dt-btn"
                  disabled={!inTauri || selfStorageLoading}
                  onClick={() => void loadSelfStorage()}
                >
                  <RefreshCw size={12} className={selfStorageLoading ? 'ss-update-spin' : undefined} />
                  <span>{selfStorageLoading ? '扫描中…' : '刷新占用'}</span>
                </button>
                <button
                  type="button"
                  className="dt-btn"
                  disabled={!inTauri || selfCleaning || selfSafeTargets.length === 0}
                  onClick={() => setConfirmSelfClean(true)}
                >
                  <Trash2 size={12} />
                  <span>
                    清理缓存（移入回收站）
                    {selfSafeBytes > 0 ? ` · ${formatBytes(selfSafeBytes)}` : ''}
                  </span>
                </button>
              </div>
            </div>

            {confirmSelfClean && selfSafeTargets.length > 0 && (
              <div className="dt-row ss-set-confirm-strip" role="alert">
                <span>
                  将 {selfSafeTargets.length} 个缓存、日志或临时目录（{formatBytes(selfSafeBytes)}）移入回收站。保留账号、授权记录和设置。
                </span>
                <div className="dt-row-control">
                  <button
                    type="button"
                    className="dt-btn"
                    disabled={selfCleaning}
                    onClick={() => setConfirmSelfClean(false)}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    className="dt-btn-primary"
                    disabled={selfCleaning}
                    onClick={() => void handleCleanSelfCache()}
                  >
                    {selfCleaning ? '清理中…' : '确认移入回收站'}
                  </button>
                </div>
              </div>
            )}

            <div className="dt-row">
              <div className="dt-row-info">
                <span className="dt-row-label">孤儿实例目录</span>
                <span className="dt-row-desc">
                  {orphanInfo
                    ? `检测到 ${orphanInfo.count} 个孤儿目录（${formatBytes(orphanInfo.bytes)}）`
                    : '清理删除账号或意外退出后留下的闲置目录。'}
                </span>
              </div>
              <div className="dt-row-control">
                <button
                  type="button"
                  className="dt-btn"
                  disabled={!inTauri || specialBusy}
                  onClick={() => void handleScanSpecial('orphan')}
                >
                  扫描
                </button>
                {orphanInfo && orphanInfo.count > 0 && (
                  <button
                    type="button"
                    className="dt-btn-primary"
                    disabled={!inTauri || specialBusy}
                    onClick={() => void handleCleanSpecial('orphan')}
                  >
                    清理
                  </button>
                )}
              </div>
            </div>

            <div className="dt-row">
              <div className="dt-row-info">
                <span className="dt-row-label">ACP 代理缓存</span>
                <span className="dt-row-desc">
                  {acpInfo
                    ? `检测到可清理 ACP 缓存 ${formatBytes(acpInfo.bytes)}`
                    : '清理当前会话没在用的 ACP 缓存。'}
                </span>
              </div>
              <div className="dt-row-control">
                <button
                  type="button"
                  className="dt-btn"
                  disabled={!inTauri || specialBusy}
                  onClick={() => void handleScanSpecial('acp')}
                >
                  扫描
                </button>
                {acpInfo && acpInfo.bytes > 0 && (
                  <button
                    type="button"
                    className="dt-btn-primary"
                    disabled={!inTauri || specialBusy}
                    onClick={() => void handleCleanSpecial('acp')}
                  >
                    清理
                  </button>
                )}
              </div>
            </div>
          </div>
        </section>

        {/* Section 3: Optional Software Paths */}
        <section className="dt-section">
          <div className="dt-section-head">
            <h2 className="dt-section-label">常用软件路径（可选）</h2>
            <button
              type="button"
              className="dt-btn-primary"
              disabled={saving}
              onClick={() => void handleSavePaths()}
            >
              {saving ? '保存中…' : '保存路径'}
            </button>
          </div>
          <div className="dt-group">
            {PATH_FIELDS.map((field) => (
              <div className="dt-row" key={String(field.key)}>
                <div className="dt-row-info">
                  <span className="dt-row-label">{field.label}</span>
                </div>
                <input
                  type="text"
                  className="dt-input dt-input-mono ss-set-path-input"
                  value={String(config[field.key] ?? '')}
                  placeholder={field.placeholder}
                  onChange={(e) =>
                    setConfig((prev) => ({ ...prev, [field.key]: e.target.value }))
                  }
                />
              </div>
            ))}
            <div className="dt-row dt-row-note">
              <span>通常会自动找到软件。切换账号时找不到软件，再填写安装路径。</span>
            </div>
          </div>
        </section>

        {/* Section 4: Software Updates */}
        <section className="dt-section">
          <div className="dt-section-head">
            <h2 className="dt-section-label">软件更新</h2>
          </div>
          <div className="dt-group">
            <div className="dt-row">
              <div className="dt-row-info">
                <span className="dt-row-label">版本检查</span>
                <span className="dt-row-desc">{updateStatusLabel}</span>
              </div>
              <div className="dt-row-control">
                {updateAction?.state === 'available' && onOpenUpdateModal && (
                  <button type="button" className="dt-btn" onClick={onOpenUpdateModal}>
                    <span>查看更新</span>
                  </button>
                )}
                <button
                  type="button"
                  className="dt-btn-primary"
                  disabled={checkingUpdate || updateAction?.state === 'installing'}
                  onClick={handleManualCheckUpdate}
                >
                  {updateAction?.state === 'ready' ? (
                    <Sparkles size={13} />
                  ) : (
                    <RefreshCw size={13} className={checkingUpdate || updateAction?.state === 'downloading' ? 'ss-update-spin' : undefined} />
                  )}
                  <span>
                    {updateAction?.state === 'ready'
                      ? '立即重启'
                      : updateAction?.state === 'downloading'
                        ? '查看进度'
                        : checkingUpdate
                          ? '检查中…'
                          : '检查更新'}
                  </span>
                </button>
              </div>
            </div>

            <div className="dt-row">
              <div className="dt-row-info">
                <span className="dt-row-label">自动检查更新</span>
                <span className="dt-row-desc">启动时检查更新，之后每小时检查一次。</span>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={updateSettings.auto_check}
                aria-label="自动检查更新"
                disabled={updateSaving}
                className="dt-switch"
                onClick={() => void patchUpdatePref({ autoCheck: !updateSettings.auto_check })}
              />
            </div>

            <div className="dt-row">
              <div className="dt-row-info">
                <span className="dt-row-label">后台默认自动下载更新</span>
                <span className="dt-row-desc">有新版本时自动下载。重启后更新。</span>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={updateSettings.auto_install}
                aria-label="后台默认自动下载更新"
                disabled={updateSaving}
                className="dt-switch"
                onClick={() => void patchUpdatePref({ autoInstall: !updateSettings.auto_install })}
              />
            </div>

            <div className="dt-row">
              <div className="dt-row-info">
                <span className="dt-row-label">发现新版本时弹窗提醒</span>
                <span className="dt-row-desc">有新版本时显示更新内容。关闭提示后仍会继续下载。</span>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={updateSettings.remind_on_update}
                aria-label="发现新版本时弹窗提醒"
                disabled={updateSaving}
                className="dt-switch"
                onClick={() => void patchUpdatePref({ remindOnUpdate: !updateSettings.remind_on_update })}
              />
            </div>

            {updateSettings.skipped_version && (
              <div className="dt-row">
                <div className="dt-row-info">
                  <span className="dt-row-label">已跳过版本</span>
                  <span className="dt-row-desc">当前已跳过 v{updateSettings.skipped_version} 的自动提醒。</span>
                </div>
                <button
                  type="button"
                  className="dt-btn"
                  disabled={updateSaving}
                  onClick={() => void patchUpdatePref({ skippedVersion: '' })}
                >
                  恢复提醒
                </button>
              </div>
            )}
          </div>
        </section>

        {/* Section 5: Full Environment Backup & About */}
        <section className="dt-section" id="settings-full-backup-section">
          <div className="dt-section-head">
            <h2 className="dt-section-label">全部配置与账号备份</h2>
          </div>
          <div className="dt-group">
            <div className="dt-row">
              <div className="dt-row-info">
                <span className="dt-row-label">导出 / 导入全部环境</span>
                <span className="dt-row-desc">
                  包含全部平台账号、网络出口与代理策略、设备指纹开关、自动预热与 OAuth 偏好、软件路径及主题设置；新环境安装后导入即可一键还原。不包含各 AI 客户端自身的聊天上下文与会话文件。备份含登录凭据，请妥善保管。
                </span>
              </div>
              <div className="dt-row-control">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="application/json,.json"
                  hidden
                  onChange={(e) => void handleImportFile(e)}
                />
                <button
                  type="button"
                  className="dt-btn"
                  disabled={backupBusy}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <Upload size={13} />
                  <span>导入备份</span>
                </button>
                <button
                  type="button"
                  className="dt-btn-primary"
                  disabled={backupBusy}
                  onClick={() => void handleExportConfig()}
                >
                  <Download size={13} />
                  <span>{backupBusy ? '处理中…' : '导出全部'}</span>
                </button>
              </div>
            </div>

            {pendingImport && (
              <div className="dt-row ss-set-confirm-strip" role="alert">
                <span>
                  即将导入「{pendingImport.fileName}」（{pendingImport.preview.formatLabel}：
                  {pendingImport.preview.accountCount > 0
                    ? `${pendingImport.preview.accountCount} 个账号 / ${pendingImport.preview.platformCount} 个平台`
                    : '0 个账号'}
                  {pendingImport.preview.hasConfig ? '、基础配置' : ''}
                  {pendingImport.preview.hasPrivacyExtras ? '、隐私与偏好策略' : ''}
                  ）。不会影响各 AI 客户端的聊天上下文与会话。
                </span>
                <div className="dt-row-control">
                  <button
                    type="button"
                    className="dt-btn"
                    disabled={backupBusy}
                    onClick={() => setPendingImport(null)}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    className="dt-btn-primary"
                    disabled={backupBusy}
                    onClick={() => void handleConfirmImport()}
                  >
                    {backupBusy ? '恢复中…' : '确认导入并恢复'}
                  </button>
                </div>
              </div>
            )}

            <div className="dt-row">
              <div className="dt-row-info">
                <span className="dt-row-label">运行日志</span>
                <span className="dt-row-desc">遇到问题时，查看最近的操作记录。</span>
              </div>
              <button type="button" className="dt-btn" onClick={onOpenLogViewer}>
                <ScrollText size={13} />
                <span>打开日志</span>
              </button>
            </div>

            <div className="dt-row">
              <div className="dt-row-info">
                <span className="dt-row-label">关于 Privacy Cockpit</span>
                <span className="dt-row-desc">松松不会修改电脑的设备编号或网卡地址。</span>
              </div>
              <span className="dt-tag">v{appVersion} 精简版</span>
            </div>
          </div>
        </section>
      </div>)}
    </div>
  );
}
