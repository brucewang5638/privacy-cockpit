import { useEffect, useRef, useState } from 'react';
import { getVersion } from '@tauri-apps/api/app';
import { invoke } from '@tauri-apps/api/core';
import { BookOpen, Download, RefreshCw, ScrollText, Sparkles, Trash2, Upload, X } from 'lucide-react';
import type { UpdateAction } from '../types/updater';
import { changeLanguage, getCurrentLanguage } from '../i18n';
import { getMascotQuiet, setMascotQuiet } from '../components/mascot/mascotStore';
import { getGlobalProxyConfig, isTauriRuntime } from '../services/privacyShieldService';
import {
  inspectLocalStorageUsage,
  useSelfPrivacyStore,
  type RetentionDays,
} from '../stores/useSelfPrivacyStore';
import { usePrivacyAuditStore } from '../stores/usePrivacyAuditStore';
import { Eli5Tip } from '../components/common/Eli5Tip';
import './SongsongSettingsPage.css';

interface SongsongSettingsPageProps {
  onOpenGuide: () => void;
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
  onOpenGuide,
  onOpenLogViewer,
  updateAction,
  onOpenUpdateModal,
}: SongsongSettingsPageProps) {
  const [config, setConfig] = useState<GeneralPathsConfig>(DEFAULT_PATHS);
  const [lang, setLang] = useState<'zh-cn' | 'en'>(() =>
    getCurrentLanguage().startsWith('zh') ? 'zh-cn' : 'en',
  );
  const [quiet, setQuiet] = useState<boolean>(getMascotQuiet);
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
      summary: '仅导出偏好开关，不含任何密钥或原文。',
    });
    setNotice({ text: '已导出隐私偏好配置（不含密钥或聊天原文）。' });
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
      setNotice({ text: `更新设置保存失败：${String(err)}`, error: true });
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
      setNotice({ text: `保存失败：${String(err)}`, error: true });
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
    setNotice({ text: next ? '松松已进入安静模式（只响应点击与操作反馈）。' : '松松已恢复轻量互动。' });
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
          ? `保存失败，本次会话已先为你强制暂停本地统计：${res.error ?? '未知错误'}`
          : `开启失败，已保持关闭：${res.error ?? '未知错误'}`,
        error: true,
      });
      return;
    }
    addEvent({
      module: 'self',
      action: next ? '一键解锁对象刻画（开启本地统计与分析）' : '关闭本地统计与分析',
      resultStatus: 'configured',
      summary: next ? '已仅在本机开启统计与语义分析，不上传云端。' : '已立即停止所有本地采集与分析。',
    });
    setNotice({
      text: next ? '已开启本地统计与分析，「对象刻画」已完全解锁。' : '已关闭本地统计与分析，停止所有读取。',
    });
  };

  const handleExportConfig = async () => {
    try {
      const proxy = await getGlobalProxyConfig().catch(() => null);
      let ambient: unknown = null;
      try {
        const raw = window.localStorage.getItem('songsong.ambient.v1');
        if (raw) ambient = JSON.parse(raw);
      } catch {}
      const payload = {
        app: '松松工作台',
        exportedAt: new Date().toISOString(),
        language: lang,
        mascotQuiet: quiet,
        ambient,
        paths: {
          codex_app_path: config.codex_app_path,
          claude_app_path: config.claude_app_path,
          cursor_app_path: config.cursor_app_path,
          antigravity_app_path: config.antigravity_app_path,
          windsurf_app_path: config.windsurf_app_path,
        },
        proxy,
      };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `songsong-config-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setNotice({ text: '已导出 JSON 配置文件。' });
    } catch (err) {
      setNotice({ text: `导出失败：${String(err)}`, error: true });
    }
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as {
        language?: string;
        mascotQuiet?: boolean;
        paths?: Partial<GeneralPathsConfig>;
      };
      if (parsed.paths && typeof parsed.paths === 'object') {
        setConfig((prev) => ({ ...prev, ...parsed.paths }));
      }
      if (typeof parsed.mascotQuiet === 'boolean') {
        setQuiet(parsed.mascotQuiet);
        setMascotQuiet(parsed.mascotQuiet);
      }
      if (parsed.language === 'zh-cn' || parsed.language === 'en') {
        setLang(parsed.language);
        await changeLanguage(parsed.language);
      }
      setNotice({ text: '配置已导入并生效。' });
    } catch {
      setNotice({ text: '导入失败：请确认是有效的 JSON 配置文件。', error: true });
    }
  };

  return (
    <div className="dt-page">
      <header className="dt-toolbar">
        <div className="dt-toolbar-left">
          <h1 className="dt-toolbar-title">设置</h1>
          <Eli5Tip text="已砍掉多余的外观、WebSocket 和同步项：外观直接点右上角「四季 · 昼夜」切换，代理只在「隐私防护」填一个地址。" />
        </div>
        <div className="dt-toolbar-right">
          <button type="button" className="dt-btn" onClick={onOpenGuide}>
            <BookOpen size={13} />
            <span>查看使用指南</span>
          </button>
        </div>
      </header>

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
                <span className="dt-row-desc">仅保留中英双语，软件启动更轻更快。</span>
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
                <span className="dt-row-label">松松安静模式</span>
                <span className="dt-row-desc">开启后关闭平时小动作，仅在你点击或体检时回应。</span>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={quiet}
                aria-label="切换松松安静模式"
                className="dt-switch"
                onClick={handleToggleQuiet}
              />
            </div>

            <div className="dt-row dt-row-note">
              <span>外观主题无需在此设置——直接点击右上角「四季 · 昼夜」切换春夏秋冬与护眼夜色。</span>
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
                <span className="dt-row-label">允许松松在本地统计与分析（解锁对象刻画）</span>
                <span className="dt-row-desc">
                  默认关闭，绝不上传任何数据到云端。开启后只在本机读取会话记录，一次性解锁「对象刻画」全部功能；关闭后立即停止采集。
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
                  自定义供应商 API Key 与代理账号密码通过 Windows 系统加密（DPAPI）隔离保存，不以明文落盘。
                </span>
              </div>
              <span className="ps-badge is-safe">系统加密</span>
            </div>

            <div className="dt-row">
              <div className="dt-row-info">
                <span className="dt-row-label">本地统计保留天数</span>
                <span className="dt-row-desc">限定操作摘要和本地统计的保留窗口。</span>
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
                <span className="dt-row-desc">可刷新查看占用大小、导出隐私偏好配置或清理画像缓存。</span>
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
              <span>通常全部留空自动识别，只有切号提示“找不到软件”时才需要手动填入安装路径。</span>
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
                <span className="dt-row-desc">启动时及每小时检查一次 Privacy Cockpit 官方 Release。</span>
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
                <span className="dt-row-desc">发现新版本时自动在后台静默下载安装包，下载完成后一键重启更新。</span>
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
                <span className="dt-row-desc">识别到可更新版本后立即弹出更新提示与更新日志，关闭后后台继续下载。</span>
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

        {/* Section 5: Config Export & About */}
        <section className="dt-section">
          <div className="dt-section-head">
            <h2 className="dt-section-label">备份与关于</h2>
          </div>
          <div className="dt-group">
            <div className="dt-row">
              <div className="dt-row-info">
                <span className="dt-row-label">导出 / 导入配置</span>
                <span className="dt-row-desc">一键保存为本地 JSON 文件，换电脑直接导入恢复。</span>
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
                  onClick={() => fileInputRef.current?.click()}
                >
                  <Upload size={13} />
                  <span>导入配置</span>
                </button>
                <button
                  type="button"
                  className="dt-btn-primary"
                  onClick={() => void handleExportConfig()}
                >
                  <Download size={13} />
                  <span>导出配置</span>
                </button>
              </div>
            </div>

            <div className="dt-row">
              <div className="dt-row-info">
                <span className="dt-row-label">运行日志</span>
                <span className="dt-row-desc">遇到问题时打开查看最近操作记录。</span>
              </div>
              <button type="button" className="dt-btn" onClick={onOpenLogViewer}>
                <ScrollText size={13} />
                <span>打开日志</span>
              </button>
            </div>

            <div className="dt-row">
              <div className="dt-row-info">
                <span className="dt-row-label">关于松松工作台</span>
                <span className="dt-row-desc">纯本地桌面客户端 · 绝不篡改 Windows MachineGuid 或物理网卡 MAC。</span>
              </div>
              <span className="dt-tag">v{appVersion} 精简版</span>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
