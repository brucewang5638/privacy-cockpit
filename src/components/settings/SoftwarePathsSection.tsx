import { useEffect, useState } from 'react';
import { isTauriRuntime } from '../../services/privacyShieldService';
import {
  readSoftwarePaths, saveSoftwarePaths, softwarePathFields,
  type SoftwarePathKey, type SoftwarePaths,
} from '../../services/softwarePaths';
import { displayError } from '../../utils/displayError';

type Notice = { text: string; error?: boolean };

export function SoftwarePathsSection({ onNotice }: { onNotice: (notice: Notice) => void }) {
  const [saved, setSaved] = useState<SoftwarePaths>({});
  const [edits, setEdits] = useState<SoftwarePaths>({});
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let active = true;
    void readSoftwarePaths().then(paths => {
      // 初次读取可能晚于编辑甚至保存，已提交的字段优先于旧快照。
      if (active) setSaved(current => ({ ...paths, ...current }));
    }).catch(error => {
      if (active) onNotice({ text: '读取软件路径失败：' + displayError(error), error: true });
    });
    return () => { active = false; };
  }, [onNotice]);

  function edit(key: SoftwarePathKey, value: string) {
    setEdits(current => ({ ...current, [key]: value }));
  }

  async function handleSavePaths() {
    if (!isTauriRuntime()) {
      onNotice({ text: '请在桌面端保存软件路径。' });
      return;
    }
    setSaving(true);
    try {
      await saveSoftwarePaths(edits);
      setSaved(current => ({ ...current, ...edits }));
      setEdits({});
      onNotice({ text: '软件路径已保存。' });
    } catch (error) {
      onNotice({ text: '保存失败：' + displayError(error), error: true });
    } finally {
      setSaving(false);
    }
  }

  return (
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
        {softwarePathFields.map((field) => (
          <div className="dt-row" key={field.key}>
            <div className="dt-row-info">
              <span className="dt-row-label">{field.label}</span>
            </div>
            <input
              type="text"
              className="dt-input dt-input-mono ss-set-path-input"
              value={edits[field.key] ?? saved[field.key] ?? ''}
              placeholder="留空自动识别"
              aria-label={field.label}
              disabled={saving}
              onChange={(event) => edit(field.key, event.currentTarget.value)}
            />
          </div>
        ))}
        <div className="dt-row dt-row-note">
          <span>通常会自动找到软件。切换账号时找不到软件，再填写安装路径。</span>
        </div>
      </div>
    </section>
  );
}
