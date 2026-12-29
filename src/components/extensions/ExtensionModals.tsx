import { useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  Bookmark,
  ExternalLink,
  Eye,
  EyeOff,
  FolderOpen,
  FolderSymlink,
  Loader2,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { open } from '@tauri-apps/plugin-dialog';
import { openUrl } from '@tauri-apps/plugin-opener';
import type { McpServerSpec } from '../../types/clientExtensions';
import * as api from '../../services/clientExtensionsService';
import { renderPlatformIcon } from '../../utils/platformMeta';
import type { PlatformId } from '../../types/platform';
import {
  buildPlan,
  expandImpact,
  isActive,
  type Column,
  type Kind,
  type Row,
  type Target,
} from '../client-extensions/matrix';
import { targetName } from '../client-extensions/Elements';
import {
  buildSpec,
  editValues,
  parseMcpJson,
  type FormValues,
} from '../client-extensions/mcpForm';
import { repoName } from '../client-extensions/SkillImport';
import type { Save } from '../client-extensions/useInventory';
import { COCKPIT_LIBRARY_SOURCE } from '../../types/clientExtensions';
import {
  cleanDisplayPath,
  getTargetSpecSummary,
  isSourceOnlyPlatform,
  resolveAgentPlatformId,
} from './extensionsModel';

const SAVED_REPOS_KEY = 'cockpit.extensions.skillRepos';

function readFavoriteRepos(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(SAVED_REPOS_KEY) ?? 'null');
    if (Array.isArray(raw)) {
      return raw.filter((r) => typeof r === 'string' && repoName(r) === r);
    }
  } catch {
    // Fallback to starter repos without fetching.
  }
  return ['anthropics/skills', 'vercel-labs/agent-skills'];
}

function ModalShell({
  title,
  wide,
  busy,
  error,
  onClose,
  footer,
  children,
}: {
  title: string;
  wide?: boolean;
  busy?: boolean;
  error?: string;
  onClose: () => void;
  footer?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div
      className="ss-vault-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div
        className={`ss-vault-modal${wide ? ' ex-modal-wide' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <header className="ss-vault-modal-head">
          <strong>{title}</strong>
          <button
            type="button"
            className="dt-btn-ghost dt-btn-icon"
            aria-label="关闭"
            disabled={busy}
            onClick={onClose}
          >
            <X size={14} />
          </button>
        </header>
        <div className="ss-vault-modal-body ex-modal-body">
          {error && (
            <div className="dt-notice is-error" role="alert">
              <span>{error}</span>
            </div>
          )}
          {children}
        </div>
        {footer && <footer className="ex-modal-foot">{footer}</footer>}
      </div>
    </div>
  );
}

/* ==================== 1. Native MCP Editor Modal ==================== */

export interface McpEditorState {
  name?: string;
  spec?: McpServerSpec;
  targetId?: string;
  create: boolean;
}

export function NativeMcpEditorModal({
  editor,
  targets,
  columns,
  busy,
  error,
  clearError,
  save,
  onClose,
}: {
  editor: McpEditorState;
  targets: Target[];
  columns: Column[];
  busy: boolean;
  error: string;
  clearError: () => void;
  save: Save;
  onClose: () => void;
}) {
  const [mode, setMode] = useState<'form' | 'json'>('form');
  const [name, setName] = useState(editor.name ?? '');
  const [fields, setFields] = useState<FormValues>(() => editValues(editor.spec));
  const [showSecrets, setShowSecrets] = useState(!editor.spec);
  const [jsonText, setJsonText] = useState('');
  const [localError, setLocalError] = useState('');
  const [targetIds, setTargetIds] = useState<string[]>([]);
  const [created, setCreated] = useState(false);

  const isLocal = fields.transport === 'stdio';
  const writableTargets = targets.filter(
    (t) =>
      t.supportsMcp &&
      !t.mcpReadOnly &&
      !isSourceOnlyPlatform(t.platformKey) &&
      (t.detected || Boolean(t.readError)),
  );
  const editingTarget = targets.find((t) => t.targetId === editor.targetId);

  const patch = (next: Partial<FormValues>) => {
    setLocalError('');
    clearError();
    setFields((prev) => ({ ...prev, ...next }));
  };

  const toggleTarget = (id: string) => {
    setTargetIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const handleSubmit = async () => {
    setLocalError('');
    clearError();

    if (mode === 'json') {
      const parsed = parseMcpJson(jsonText);
      if (!parsed) {
        setLocalError('JSON 格式无法识别，请输入包含单个服务定义的 mcpServers 对象。');
        return;
      }
      setName(parsed.name || name);
      setFields(editValues(parsed.spec));
      setMode('form');
      setShowSecrets(false);
      return;
    }

    const serverId = name.trim();
    if (!serverId) {
      setLocalError('请输入服务名称（Server ID）。');
      return;
    }
    const spec = buildSpec(fields, editor.spec);
    if (typeof spec === 'string') {
      setLocalError(
        spec === 'command'
          ? 'STDIO 模式必须填写启动命令（command）。'
          : spec === 'url'
            ? 'HTTP/SSE 模式必须填写服务地址（URL）。'
            : '环境变量或请求头格式错误，请按 KEY=VALUE 每行一条填写。',
      );
      return;
    }

    const ok = await save(async () => {
      if (editor.targetId) {
        return api.syncMcp([{ serverId, spec, targetIds: [editor.targetId] }]);
      }
      const res = await api.saveMcpLibrary({
        serverId,
        spec,
        create: editor.create && !created,
      });
      setCreated(true);
      return targetIds.length > 0
        ? api.syncMcp([
            { serverId, spec, fromLibrary: true, targetIds, enableOnly: true },
          ])
        : res;
    }, true);
    if (ok) onClose();
  };

  const title = editor.targetId
    ? `编辑 ${editingTarget ? targetName(editingTarget, columns) : ''} · ${editor.name}`
    : editor.name
      ? `编辑 MCP 服务 · ${editor.name}`
      : '添加 MCP 服务';

  return (
    <ModalShell
      title={title}
      wide
      busy={busy}
      error={localError || error}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="dt-btn" disabled={busy} onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="dt-btn-primary"
            disabled={busy}
            onClick={() => void handleSubmit()}
          >
            {busy
              ? '保存中…'
              : mode === 'json'
                ? '解析到表单'
                : editor.targetId
                  ? '保存配置'
                  : targetIds.length > 0
                    ? `保存并启用到 ${targetIds.length} 个 Agent`
                    : '保存到本地库'}
          </button>
        </>
      }
    >
      {!editor.name && !created && (
        <div className="dt-segmented" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'form'}
            className={`dt-seg-btn${mode === 'form' ? ' is-active' : ''}`}
            onClick={() => {
              setLocalError('');
              setMode('form');
            }}
          >
            表单配置
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'json'}
            className={`dt-seg-btn${mode === 'json' ? ' is-active' : ''}`}
            onClick={() => {
              setLocalError('');
              setMode('json');
            }}
          >
            粘贴 JSON 导入
          </button>
        </div>
      )}

      {mode === 'json' ? (
        <label className="ex-field">
          <span>粘贴 mcpServers JSON 片段</span>
          <textarea
            className="ex-textarea ex-mono"
            rows={10}
            spellCheck={false}
            value={jsonText}
            placeholder={'{\n  "mcpServers": {\n    "context7": { "url": "https://mcp.context7.com/mcp" }\n  }\n}'}
            onChange={(e) => {
              setLocalError('');
              setJsonText(e.target.value);
            }}
          />
        </label>
      ) : (
        <div className="ex-form-stack">
          <div className="ex-form-grid">
            <label className="ex-field">
              <span>服务名称（Server ID）</span>
              <input
                type="text"
                className="ex-input"
                disabled={Boolean(editor.name || created)}
                value={name}
                placeholder="例如 github / filesystem"
                onChange={(e) => {
                  setLocalError('');
                  setName(e.target.value);
                }}
              />
            </label>

            <div className="ex-field">
              <span>传输协议</span>
              <div className="dt-segmented">
                {(['stdio', 'http', 'sse'] as const).map((tr) => (
                  <button
                    key={tr}
                    type="button"
                    className={`dt-seg-btn${fields.transport === tr ? ' is-active' : ''}`}
                    onClick={() => patch({ transport: tr })}
                  >
                    {tr.toUpperCase()}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="ex-form-subhead">
            <span>{isLocal ? '本地进程参数（STDIO）' : '远程服务参数（HTTP/SSE）'}</span>
            <button
              type="button"
              className="dt-btn-ghost ex-mini-btn"
              onClick={() => setShowSecrets((v) => !v)}
            >
              {showSecrets ? <EyeOff size={12} /> : <Eye size={12} />}
              <span>{showSecrets ? '隐藏敏感值' : '显示敏感值'}</span>
            </button>
          </div>

          {isLocal ? (
            <>
              <div className="ex-form-grid">
                <label className="ex-field">
                  <span>启动命令（Command）</span>
                  <input
                    type="text"
                    className="ex-input ex-mono"
                    value={fields.command}
                    placeholder="npx / uvx / node"
                    onChange={(e) => patch({ command: e.target.value })}
                  />
                </label>
                <label className="ex-field">
                  <span>工作目录（可选）</span>
                  <input
                    type="text"
                    className="ex-input ex-mono"
                    value={fields.cwd}
                    placeholder="留空默认当前目录"
                    onChange={(e) => patch({ cwd: e.target.value })}
                  />
                </label>
              </div>
              <label className="ex-field">
                <span>启动参数（Args，每行一个）</span>
                <textarea
                  className="ex-textarea ex-mono"
                  rows={2}
                  value={fields.args}
                  placeholder={'-y\n@modelcontextprotocol/server-filesystem'}
                  onChange={(e) => patch({ args: e.target.value })}
                />
              </label>
              <label className="ex-field">
                <span>环境变量（KEY=VALUE，每行一条）</span>
                <textarea
                  className="ex-textarea ex-mono"
                  rows={3}
                  readOnly={!showSecrets && Boolean(fields.env)}
                  value={!showSecrets && fields.env ? '••••••••' : fields.env}
                  placeholder="API_KEY=your_key"
                  onChange={(e) => patch({ env: e.target.value })}
                />
              </label>
            </>
          ) : (
            <>
              <label className="ex-field">
                <span>服务 URL</span>
                <input
                  type="text"
                  className="ex-input ex-mono"
                  value={fields.url}
                  placeholder="https://example.com/mcp"
                  onChange={(e) => patch({ url: e.target.value })}
                />
              </label>
              <label className="ex-field">
                <span>Bearer Token 环境变量名（可选）</span>
                <input
                  type="text"
                  className="ex-input ex-mono"
                  value={fields.bearerTokenEnvVar}
                  placeholder="例如 GITHUB_TOKEN"
                  onChange={(e) => patch({ bearerTokenEnvVar: e.target.value })}
                />
              </label>
              <label className="ex-field">
                <span>请求头 Headers（KEY=VALUE，每行一条）</span>
                <textarea
                  className="ex-textarea ex-mono"
                  rows={3}
                  readOnly={!showSecrets && Boolean(fields.headers)}
                  value={!showSecrets && fields.headers ? '••••••••' : fields.headers}
                  placeholder="Authorization=Bearer ..."
                  onChange={(e) => patch({ headers: e.target.value })}
                />
              </label>
            </>
          )}

          {!editor.targetId && !editor.name && writableTargets.length > 0 && (
            <div className="ex-field">
              <span>保存后同时启用到以下 Agent（可选）</span>
              <div className="ex-check-grid">
                {writableTargets.map((site) => {
                  const checked = targetIds.includes(site.targetId);
                  return (
                    <label key={site.targetId} className="ex-check-chip">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleTarget(site.targetId)}
                      />
                      {renderPlatformIcon(resolveAgentPlatformId(site.platformKey) as PlatformId, 14)}
                      <span>{targetName(site, columns)}</span>
                    </label>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </ModalShell>
  );
}

/* ==================== 2. Native Skill Import Modal ==================== */

export function NativeSkillImportModal({
  busy,
  error,
  clearError,
  save,
  onClose,
}: {
  busy: boolean;
  error: string;
  clearError: () => void;
  save: Save;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<'local' | 'market' | 'repos'>('local');
  const [query, setQuery] = useState('');
  const [repos, setRepos] = useState<string[]>(readFavoriteRepos);
  const [results, setResults] = useState<api.RemoteSkill[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [localMsg, setLocalMsg] = useState('');
  const seqRef = useRef(0);

  const isRepo = tab === 'repos';

  const reset = () => {
    setLocalMsg('');
    clearError();
  };

  const clearResults = () => {
    reset();
    seqRef.current += 1;
    setResults(null);
    setLoading(false);
  };

  const pickLocal = async (folder: boolean) => {
    reset();
    try {
      const picked = await open({
        multiple: false,
        directory: folder,
        filters: folder ? undefined : [{ name: 'ZIP 技能包', extensions: ['zip'] }],
      });
      if (typeof picked === 'string') {
        const ok = await save(() => api.importSkillPath(picked), true);
        if (ok) onClose();
      }
    } catch (err) {
      setLocalMsg(String(err));
    }
  };

  const persistRepos = (next: string[]) => {
    reset();
    try {
      localStorage.setItem(SAVED_REPOS_KEY, JSON.stringify(next));
      setRepos(next);
    } catch (err) {
      setLocalMsg(String(err));
    }
  };

  const runSearch = async (raw: string) => {
    clearResults();
    const val = isRepo ? repoName(raw) : raw.trim();
    if (!val) {
      setLocalMsg(
        isRepo ? '请输入有效的 GitHub 仓库（owner/repo）。' : '请输入技能关键词。',
      );
      return;
    }
    const id = seqRef.current;
    setLoading(true);
    try {
      const list = await api.searchSkills(val, isRepo);
      if (seqRef.current === id) setResults(list);
    } catch (err) {
      if (seqRef.current === id) setLocalMsg(String(err));
    } finally {
      if (seqRef.current === id) setLoading(false);
    }
  };

  const normalizedRepo = repoName(query);

  return (
    <ModalShell
      title="添加 Skills 技能"
      wide
      busy={busy || loading}
      error={localMsg || error}
      onClose={onClose}
    >
      <div className="dt-segmented" role="tablist">
        {(
          [
            ['local', '本地导入'],
            ['market', '技能市场'],
            ['repos', 'GitHub 仓库'],
          ] as const
        ).map(([k, lbl]) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={tab === k}
            className={`dt-seg-btn${tab === k ? ' is-active' : ''}`}
            disabled={busy}
            onClick={() => {
              clearResults();
              setTab(k);
              setQuery('');
            }}
          >
            {lbl}
          </button>
        ))}
      </div>

      {tab === 'local' ? (
        <div className="ex-local-import">
          <p className="dt-row-desc">
            从本机目录或 ZIP 压缩包导入包含 <code>SKILL.md</code> 的技能到公共库，再按需同步到其他工具。
          </p>
          <div className="ex-inline-actions">
            <button
              type="button"
              className="dt-btn"
              disabled={busy}
              onClick={() => void pickLocal(true)}
            >
              <FolderOpen size={14} />
              <span>选择技能文件夹</span>
            </button>
            <button
              type="button"
              className="dt-btn"
              disabled={busy}
              onClick={() => void pickLocal(false)}
            >
              <Archive size={14} />
              <span>选择 ZIP 压缩包</span>
            </button>
          </div>
        </div>
      ) : (
        <div className="ex-form-stack">
          <form
            className="ex-search-form"
            onSubmit={(e) => {
              e.preventDefault();
              void runSearch(query);
            }}
          >
            <input
              type="search"
              className="ex-input"
              value={query}
              placeholder={isRepo ? '例如 anthropics/skills' : '搜索 skills.sh 关键词…'}
              onChange={(e) => {
                clearResults();
                setQuery(e.target.value);
              }}
            />
            {isRepo && (
              <button
                type="button"
                className="dt-btn dt-btn-icon"
                title="收藏仓库"
                disabled={!normalizedRepo || repos.includes(normalizedRepo) || busy}
                onClick={() => persistRepos([...repos, normalizedRepo])}
              >
                <Bookmark size={14} />
              </button>
            )}
            <button type="submit" className="dt-btn-primary" disabled={loading || busy}>
              {loading ? <Loader2 size={13} className="ex-spin" /> : <Search size={13} />}
              <span>{isRepo ? '读取仓库' : '搜索'}</span>
            </button>
          </form>

          {isRepo && (
            <div className="ex-repo-chips">
              {repos.map((r) => (
                <span key={r} className="ex-repo-chip">
                  <button
                    type="button"
                    className="ex-link-btn"
                    disabled={busy}
                    onClick={() => {
                      setQuery(r);
                      void runSearch(r);
                    }}
                  >
                    {r}
                  </button>
                  <button
                    type="button"
                    className="dt-btn-ghost dt-btn-icon ex-chip-x"
                    title="移除收藏"
                    disabled={busy}
                    onClick={() => persistRepos(repos.filter((x) => x !== r))}
                  >
                    <X size={11} />
                  </button>
                </span>
              ))}
            </div>
          )}

          {results && (
            <div className="dt-group ex-remote-list">
              {results.length === 0 ? (
                <div className="dt-row dt-row-note">
                  <span>未找到匹配的技能。</span>
                </div>
              ) : (
                results.map((sk) => (
                  <div
                    key={`${sk.source}-${sk.folder ?? sk.name}`}
                    className="dt-row ex-remote-row"
                  >
                    <div className="dt-row-info">
                      <span className="dt-row-label">{sk.name}</span>
                      <span className="dt-row-mono">{sk.source}{sk.folder ? ` / ${sk.folder}` : ''}</span>
                    </div>
                    <div className="dt-row-control">
                      <button
                        type="button"
                        className="dt-btn-ghost dt-btn-icon"
                        title="在浏览器打开来源"
                        onClick={() =>
                          void openUrl(`https://github.com/${sk.source}`).catch(() => {})
                        }
                      >
                        <ExternalLink size={12} />
                      </button>
                      <button
                        type="button"
                        className="dt-btn ex-mini-btn"
                        disabled={busy}
                        onClick={() => {
                          void save(() => api.installRemoteSkill(sk), true).then((ok) => {
                            if (ok) onClose();
                          });
                        }}
                      >
                        导入
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      )}
    </ModalShell>
  );
}

/* ==================== 3. Native Deploy Modal ==================== */

export function NativeDeployModal({
  kind,
  rows,
  initialTargetIds = [],
  replace = false,
  sourceTargetId,
  targets,
  columns,
  busy,
  error,
  save,
  onClose,
  onApplied,
}: {
  kind: Kind;
  rows: Row[];
  initialTargetIds?: string[];
  replace?: boolean;
  sourceTargetId?: string;
  targets: Target[];
  columns: Column[];
  busy: boolean;
  error: string;
  save: Save;
  onClose: () => void;
  onApplied?: () => void;
}) {
  const isMcp = kind === 'mcp';
  const writableTargets = targets.filter(
    (t) =>
      (isMcp ? t.supportsMcp && !t.mcpReadOnly : t.supportsSkills && !t.skillsReadOnly) &&
      !isSourceOnlyPlatform(t.platformKey) &&
      (t.detected || Boolean(t.readError)),
  );
  const alreadyInstalledIds = new Set<string>();
  const alreadyCounts = new Map<string, number>();
  for (const site of writableTargets) {
    const count = rows.filter((r) => isActive(r.sites.get(site.targetId))).length;
    alreadyCounts.set(site.targetId, count);
    if (!replace && rows.length > 0 && count === rows.length) {
      alreadyInstalledIds.add(site.targetId);
    }
  }
  const selectableTargets = writableTargets.filter(
    (t) => !alreadyInstalledIds.has(t.targetId),
  );

  const singleRow = rows.length === 1 ? rows[0] : null;
  const sourceCandidates =
    replace && isMcp && singleRow
      ? [
          ...(singleRow.entry.inLibrary
            ? [{ id: COCKPIT_LIBRARY_SOURCE, label: '公共库标准配置', summary: '' }]
            : []),
          ...singleRow.entry.placements.map((p) => {
            const site = targets.find((x) => x.targetId === p.targetId);
            return {
              id: p.targetId,
              label: site ? targetName(site, columns) : p.targetId,
              summary: cleanDisplayPath(getTargetSpecSummary(singleRow, p.targetId)),
            };
          }),
        ]
      : [];
  const [selectedSource, setSelectedSource] = useState<string>(
    () => sourceTargetId || sourceCandidates[0]?.id || '',
  );
  const [selected, setSelected] = useState<string[]>(() => {
    const base =
      initialTargetIds.length > 0
        ? initialTargetIds
        : replace && singleRow
          ? singleRow.entry.placements
              .map((p) => p.targetId)
              .filter((id) => id !== (sourceTargetId || sourceCandidates[0]?.id))
          : [];
    return base.filter((id) => !alreadyInstalledIds.has(id));
  });

  const destTargets = selectableTargets.filter((t) => selected.includes(t.targetId));
  const choices = new Map<string, string>();
  if (singleRow && selectedSource) choices.set(singleRow.id, selectedSource);
  const plan = buildPlan(rows, destTargets, choices, replace);

  const toggle = (id: string) => {
    if (alreadyInstalledIds.has(id)) return;
    setSelected((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const apply = async () => {
    if (plan.changes === 0) return;
    const ok = await save(async () => {
      if (isMcp) return api.syncMcp(plan.mcp);
      return api.syncSkill(plan.skills);
    }, true);
    if (ok) {
      onApplied?.();
      onClose();
    }
  };

  return (
    <ModalShell
      title={`${replace ? '统一同步' : '同步'} ${rows.length} 项${isMcp ? ' MCP 服务' : '技能'}到其他工具`}
      wide
      busy={busy}
      error={error}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="dt-btn" disabled={busy} onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="dt-btn-primary"
            disabled={busy || selected.length === 0 || plan.changes === 0}
            onClick={() => void apply()}
          >
            {busy ? '正在同步…' : `同步到 ${selected.length} 个工具`}
          </button>
        </>
      }
    >
      {sourceCandidates.length > 1 && (
        <div className="ex-field">
          <span>以哪个配置为准（将覆盖下方勾选的工具）</span>
          <div className="ex-source-list">
            {sourceCandidates.map((cand) => (
              <label key={cand.id} className="ex-source-opt">
                <input
                  type="radio"
                  name="deploySource"
                  checked={selectedSource === cand.id}
                  onChange={() => setSelectedSource(cand.id)}
                />
                <div className="dt-row-info">
                  <span className="dt-row-label">{cand.label}</span>
                  {cand.summary && <span className="dt-row-mono">{cand.summary}</span>}
                </div>
              </label>
            ))}
          </div>
        </div>
      )}

      <div className="ex-form-subhead">
        <span>选择目标 AI 工具（仅列出本机已安装且可写入）</span>
        <div className="ex-inline-actions">
          <button
            type="button"
            className="dt-btn-ghost ex-mini-btn"
            disabled={selectableTargets.length === 0}
            onClick={() => setSelected(selectableTargets.map((t) => t.targetId))}
          >
            全选
          </button>
          <button
            type="button"
            className="dt-btn-ghost ex-mini-btn"
            disabled={selected.length === 0}
            onClick={() => setSelected([])}
          >
            清空
          </button>
        </div>
      </div>

      <div className="ex-check-grid">
        {writableTargets.map((site) => {
          const allAlreadyInstalled = alreadyInstalledIds.has(site.targetId);
          const alreadyCount = alreadyCounts.get(site.targetId) ?? 0;
          const partiallyInstalled =
            !replace &&
            rows.length > 1 &&
            alreadyCount > 0 &&
            alreadyCount < rows.length;
          const checked = allAlreadyInstalled || selected.includes(site.targetId);
          return (
            <label
              key={site.targetId}
              className={`ex-check-chip${allAlreadyInstalled ? ' is-already' : ''}`}
            >
              <input
                type="checkbox"
                checked={checked}
                disabled={allAlreadyInstalled}
                onChange={() => toggle(site.targetId)}
              />
              {renderPlatformIcon(resolveAgentPlatformId(site.platformKey) as PlatformId, 14)}
              <span>{targetName(site, columns)}</span>
              {allAlreadyInstalled && (
                <span className="dt-tag">{isMcp ? '已启用' : '已安装'}</span>
              )}
              {partiallyInstalled && (
                <span className="dt-tag">
                  已装 {alreadyCount}/{rows.length}
                </span>
              )}
            </label>
          );
        })}
      </div>

      {writableTargets.length === 0 && (
        <div className="dt-row dt-row-note">
          <span>未检测到可写入的目标客户端。</span>
        </div>
      )}

      {writableTargets.length > 0 && selectableTargets.length === 0 && (
        <div className="dt-row dt-row-note">
          <span>
            所有可写入的 AI 工具均已{isMcp ? '启用' : '安装'}该{isMcp ? '服务' : '技能'}。
          </span>
        </div>
      )}

      {plan.shared.length > 0 && (
        <div className="dm-warn-box">
          <FolderSymlink size={14} />
          <span>
            共享目录提示：此操作会同步影响{' '}
            {plan.shared.map((t) => targetName(t, columns)).join('、')}。
          </span>
        </div>
      )}
    </ModalShell>
  );
}

/* ==================== 4. Native Remove Confirm Modal ==================== */

export function NativeRemoveConfirmModal({
  kind,
  row,
  site,
  targets,
  columns,
  busy,
  error,
  save,
  onClose,
}: {
  kind: Kind;
  row: Row;
  site: Target | null;
  targets: Target[];
  columns: Column[];
  busy: boolean;
  error: string;
  save: Save;
  onClose: () => void;
}) {
  const isMcp = kind === 'mcp';
  const impacted = site ? expandImpact(site, targets, kind) : [];
  const label = site ? targetName(site, columns) : '本地统一库';

  const confirm = async () => {
    const ok = await save(async () => {
      if (!site) {
        return isMcp
          ? api.removeMcpLibrary(row.id)
          : api.removeSkillLibrary(row.id);
      }
      const ids = impacted.map((t) => t.targetId);
      return isMcp
        ? api.removeMcp({ serverId: row.id, targetIds: ids })
        : api.removeSkill({ skillId: row.id, targetIds: ids });
    }, true);
    if (ok) onClose();
  };

  return (
    <ModalShell
      title={site ? `从 ${label} 移除「${row.title}」` : `从本地库删除「${row.title}」`}
      busy={busy}
      error={error}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="dt-btn" disabled={busy} onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="dt-btn-primary ex-danger-solid"
            disabled={busy}
            onClick={() => void confirm()}
          >
            <Trash2 size={13} />
            <span>{busy ? '处理中…' : site ? '确认移除' : '确认删除'}</span>
          </button>
        </>
      }
    >
      <p className="ex-desc-text">
        {site
          ? `将从 ${label} 移除该${isMcp ? ' MCP 服务配置' : '技能目录'}；本地统一库和其他 Agent 的配置不受影响。`
          : `将从本地统一库删除该${isMcp ? ' MCP 服务定义' : '技能副本'}，已同步到各个 AI 工具的现有配置不会被自动删除。`}
      </p>
      {impacted.length > 1 && (
        <div className="dm-warn-box">
          <AlertTriangle size={14} />
          <span>
            共享目录提示：移除后会同步影响{' '}
            {impacted.map((t) => targetName(t, columns)).join('、')}。
          </span>
        </div>
      )}
    </ModalShell>
  );
}
