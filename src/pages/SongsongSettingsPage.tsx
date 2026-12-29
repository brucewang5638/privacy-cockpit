import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { BookOpen, Download, ScrollText, Trash2, Upload, X } from 'lucide-react';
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
}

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
}: SongsongSettingsPageProps) {
  const [config, setConfig] = useState<GeneralPathsConfig>(DEFAULT_PATHS);
  const [lang, setLang] = useState<'zh-cn' | 'en'>(() =>
    getCurrentLanguage().startsWith('zh') ? 'zh-cn' : 'en',
  );
  const [quiet, setQuiet] = useState<boolean>(getMascotQuiet);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);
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

        {/* Section 3: Config Export & About */}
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
              <span className="dt-tag">v1.7.1 精简版</span>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
