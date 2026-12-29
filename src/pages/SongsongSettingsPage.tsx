import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { BookOpen, Download, ScrollText, Upload, X } from 'lucide-react';
import { changeLanguage, getCurrentLanguage } from '../i18n';
import { getMascotQuiet, setMascotQuiet } from '../components/mascot/mascotStore';
import { getGlobalProxyConfig, isTauriRuntime } from '../services/privacyShieldService';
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

        {/* Section 2: Optional Software Paths */}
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
