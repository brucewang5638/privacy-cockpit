import { useEffect, useRef, useState } from 'react';
import { Upload } from 'lucide-react';
import type { PlatformId } from '../../types/platform';
import { displayError } from '../../utils/displayError';
import { buildReportFromItems } from '../../services/vault/vaultImport';
import type { VaultMigrationReport } from '../../services/vault/vaultTypes';

const JSON_PLATFORMS: Array<{ id: PlatformId; label: string }> = [
  { id: 'codex', label: 'Codex' },
  { id: 'antigravity', label: 'Antigravity' },
  { id: 'claude_manager', label: 'Claude' },
  { id: 'cursor', label: 'Cursor' },
  { id: 'github-copilot', label: 'GitHub Copilot' },
  { id: 'windsurf', label: 'Windsurf' },
  { id: 'kiro', label: 'Kiro' },
  { id: 'zed', label: 'Zed' },
  { id: 'trae', label: 'Trae' },
  { id: 'trae_cn', label: 'Trae CN' },
  { id: 'codebuddy', label: 'CodeBuddy' },
  { id: 'codebuddy_cn', label: 'CodeBuddy CN' },
  { id: 'qoder', label: 'Qoder' },
  { id: 'qoder_cn', label: 'Qoder CN' },
  { id: 'workbuddy', label: 'WorkBuddy' },
  { id: 'workbuddy_ai', label: 'WorkBuddy AI' },
  { id: 'minimaxcode', label: 'MiniMax Code' },
  { id: 'zcode', label: 'ZCode' },
  { id: 't3code', label: 'T3Code' },
  { id: 'grok', label: 'Grok' },
];

export interface JsonDraft {
  platform: PlatformId;
  content: string;
  fileName: string;
}

interface JsonProps {
  scopeAgent: PlatformId | 'all';
  draft: JsonDraft;
  onChange: (next: JsonDraft) => void;
  onImportJson: (platform: PlatformId, content: string) => Promise<number>;
  onAfterImport: () => Promise<void>;
  onComplete: (result: VaultMigrationReport) => void;
  onBack: () => void;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  setError: (error: string | null) => void;
}

export function VaultJsonStep({
  scopeAgent, draft, onChange, onImportJson, onAfterImport, onComplete, onBack,
  busy, setBusy, setError,
}: JsonProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const readId = useRef(0);
  const [reading, setReading] = useState(false);
  useEffect(() => () => { readId.current += 1; }, []);

  // 先读完再同时替换文件名和内容，避免慢文件覆盖后选的文件或粘贴的新内容。
  const handleJsonFilePick = async (file: File | undefined) => {
    if (!file) return;
    const id = ++readId.current;
    setReading(true);
    setError(null);
    try {
      const content = await file.text();
      if (id === readId.current) onChange({ ...draft, content, fileName: file.name });
    } catch (error) {
      if (id === readId.current) setError(displayError(error));
    } finally {
      if (id === readId.current) setReading(false);
    }
  };

  const handleDirectJson = async () => {
    const id = ++readId.current;
    setBusy(true);
    setError(null);
    try {
      const targetPid = scopeAgent === 'all' ? draft.platform : scopeAgent;
      const count = await onImportJson(targetPid, draft.content);
      if (id === readId.current) onChange({ ...draft, content: '', fileName: '' });
      // 已完成的写入始终刷新账号库，关闭后不再改动下一次打开的向导。
      await onAfterImport();
      if (id !== readId.current) return;
      onComplete(buildReportFromItems('json', [
        {
          id: 'json',
          kind: 'account',
          platformId: targetPid,
          name: `${targetPid} JSON`,
          status: 'succeeded',
          message: `已导入 ${count} 个账号。`,
        },
      ]));
    } catch (err) {
      if (id === readId.current) setError(displayError(err));
    } finally {
      if (id === readId.current) setBusy(false);
    }
  };

  return (
    <>
      <div className="ss-mig-json-top">
        {scopeAgent === 'all' && (
          <label className="ss-vault-field" style={{ flex: 1 }}>
            <span>目标平台</span>
            <select
              className="dt-input"
              disabled={busy || reading}
              value={draft.platform}
              onChange={(e) => onChange({ ...draft, platform: e.target.value as PlatformId })}
            >
              {JSON_PLATFORMS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </label>
        )}
        <div className="ss-mig-file-btn-wrap">
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,.txt"
            style={{ display: 'none' }}
            onChange={(e) => {
              void handleJsonFilePick(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            className="dt-btn"
            disabled={busy}
            onClick={() => fileInputRef.current?.click()}
          >
            <Upload size={12} /> 选择 .json 文件
          </button>
          {draft.fileName && <span className="ss-vault-help">{draft.fileName}</span>}
        </div>
      </div>
      <label className="ss-vault-field">
        <span>粘贴批量 JSON 内容</span>
        <textarea
          className="dt-input dt-input-mono"
          rows={6}
          value={draft.content}
          disabled={busy}
          onChange={(e) => {
            readId.current += 1;
            setReading(false);
            onChange({ ...draft, content: e.target.value, fileName: '' });
          }}
          placeholder="[ { ... }, { ... } ]"
        />
      </label>
      <div className="dt-modal-foot">
        <button type="button" className="dt-btn" onClick={onBack}>
          返回
        </button>
        <button
          type="button"
          className="dt-btn-primary"
          disabled={busy || reading || !draft.content.trim()}
          onClick={() => void handleDirectJson()}
        >
          {busy ? '导入中…' : '开始批量导入'}
        </button>
      </div>
    </>
  );
}
