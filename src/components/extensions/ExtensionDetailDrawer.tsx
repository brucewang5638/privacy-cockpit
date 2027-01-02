import { displayError } from '../../utils/displayError';
import { useEffect, useMemo, useState } from 'react';
import {
  BookOpen,
  Check,
  Copy,
  Edit3,
  Eye,
  EyeOff,
  FolderOpen,
  FolderSymlink,
  Globe2,
  Pin,
  PlugZap,
  Plus,
  Power,
  Send,
  ShieldAlert,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { writeText } from '@tauri-apps/plugin-clipboard-manager';
import type { McpServerSpec, SkillDetail } from '../../types/clientExtensions';
import { COCKPIT_LIBRARY_SOURCE } from '../../types/clientExtensions';
import * as api from '../../services/clientExtensionsService';
import { openAgentDataPath } from '../../services/dataManagerService';
import { renderPlatformIcon } from '../../utils/platformMeta';
import type { PlatformId } from '../../types/platform';
import {
  buildPlan,
  isActive,
  unknownServer,
  type Column,
  type Kind,
  type Row,
  type Target,
} from '../client-extensions/matrix';
import { targetPath } from '../client-extensions/Elements';
import type { Save } from '../client-extensions/useInventory';
import { useCapabilityMetaStore } from '../../stores/extensions/useCapabilityMetaStore';
import {
  CAPABILITY_CATEGORIES,
  type CapabilityCategoryId,
} from './capabilityCatalog';
import {
  cleanDisplayPath,
  explainMcpVariantDiff,
  formatTargetLabel,
  getBuiltinSourceLabel,
  getTargetSpecSummary,
  isSensitiveKeyName,
  isSourceOnlyPlatform,
  parentDirOf,
  resolveAgentPlatformId,
  type CapabilityItem,
} from './extensionsModel';

const SCRIPT_FILE_RE = /\.(sh|ps1|bat|cmd|py|js|mjs|cjs|ts)$/i;

interface ExtensionDetailDrawerProps {
  item: CapabilityItem | null;
  targets: Target[];
  columns: Column[];
  scopedAgentId?: string;
  scopedAgentLabel?: string;
  busy: boolean;
  saveKind: (kind: Kind, run: Parameters<Save>[0], inDialog?: boolean) => Promise<boolean>;
  onClose: () => void;
  onEditMcp: (editor: {
    name?: string;
    spec?: McpServerSpec;
    targetId?: string;
    create: boolean;
  }) => void;
  onRequestRemove: (kind: Kind, row: Row, site: Target | null) => void;
  onOpenDeploy: (items: CapabilityItem[], replace?: boolean, source?: string) => void;
  onJumpAgent?: (platformId: string) => void;
  onNotice?: (text: string, error?: boolean) => void;
}

export function ExtensionDetailDrawer({
  item,
  targets,
  columns,
  scopedAgentId,
  scopedAgentLabel,
  busy,
  saveKind,
  onClose,
  onEditMcp,
  onRequestRemove,
  onOpenDeploy,
  onJumpAgent,
  onNotice,
}: ExtensionDetailDrawerProps) {
  const [showSecrets, setShowSecrets] = useState(false);
  const [showPaths, setShowPaths] = useState(false);
  const [showDoc, setShowDoc] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [skillDetail, setSkillDetail] = useState<SkillDetail | null>(null);
  const [docLoading, setDocLoading] = useState(false);
  const [docError, setDocError] = useState('');
  const [copiedDoc, setCopiedDoc] = useState(false);
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const [editingMeta, setEditingMeta] = useState(false);

  const metaByUid = useCapabilityMetaStore((s) => s.metaByUid);
  const setAnnotation = useCapabilityMetaStore((s) => s.setAnnotation);
  const clearAnnotation = useCapabilityMetaStore((s) => s.clearAnnotation);
  const togglePin = useCapabilityMetaStore((s) => s.togglePin);

  const [draftName, setDraftName] = useState('');
  const [draftSummary, setDraftSummary] = useState('');
  const [draftPrompt, setDraftPrompt] = useState('');
  const [draftTags, setDraftTags] = useState('');
  const [draftCats, setDraftCats] = useState<CapabilityCategoryId[]>([]);

  useEffect(() => {
    setShowSecrets(false);
    setShowPaths(false);
    setShowDoc(false);
    setShowAdvanced(false);
    setSkillDetail(null);
    setDocError('');
    setCopiedDoc(false);
    setCopiedPrompt(false);
    setEditingMeta(false);
  }, [item?.uid]);

  useEffect(() => {
    if (!item || !showDoc || item.kind !== 'skills') return;
    if (skillDetail && skillDetail.skillId === item.row.id) return;
    let live = true;
    setDocLoading(true);
    setDocError('');
    const row = item.row;
    const sourceTarget =
      'skillId' in row.entry && row.entry.inLibrary
        ? COCKPIT_LIBRARY_SOURCE
        : 'skillId' in row.entry
          ? row.entry.canonicalSourceTargetId
          : null;
    api
      .getSkillDetail(
        row.id,
        row.entry.isBuiltin && sourceTarget === COCKPIT_LIBRARY_SOURCE
          ? null
          : sourceTarget,
      )
      .then((res) => {
        if (live) setSkillDetail(res);
      })
      .catch((err) => {
        if (live) setDocError(displayError(err));
      })
      .finally(() => {
        if (live) setDocLoading(false);
      });
    return () => {
      live = false;
    };
  }, [item, showDoc, skillDetail]);

  const scriptFiles = useMemo(
    () => (skillDetail?.files ?? []).filter((f) => SCRIPT_FILE_RE.test(f)),
    [skillDetail],
  );

  if (!item) return null;

  const { kind, row, mcpPreview: preview, usageGuide, status } = item;
  const isMcp = kind === 'mcp';
  const mcpEntry = 'serverId' in row.entry ? row.entry : null;
  const spec = mcpEntry?.canonicalSpec ?? null;
  const envEntries = spec ? Object.entries(spec.env ?? {}) : [];
  const headerEntries = spec ? Object.entries(spec.headers ?? {}) : [];
  const hasSensitiveKeys = [...envEntries, ...headerEntries].some(([k]) =>
    isSensitiveKeyName(k),
  );
  const targetDisplay = (t: Target) => formatTargetLabel(t, columns);

  const relevantTargets = targets
    .filter(
      (t) =>
        !isSourceOnlyPlatform(t.platformKey) &&
        (isMcp ? t.supportsMcp : t.supportsSkills) &&
        (row.sites.has(t.targetId) || t.detected || Boolean(t.readError)),
    )
    .sort((a, b) => {
      const aPlacement = row.sites.get(a.targetId);
      const bPlacement = row.sites.get(b.targetId);
      const aRank = isActive(aPlacement) ? 0 : aPlacement ? 1 : 2;
      const bRank = isActive(bPlacement) ? 0 : bPlacement ? 1 : 2;
      if (aRank !== bRank) return aRank - bRank;
      return targetDisplay(a).localeCompare(targetDisplay(b));
    });

  // Partition shared vs independent skill installations so we render ONE neutral shared entry
  const sharedSkillTargets = !isMcp
    ? relevantTargets.filter((t) => {
        const p = row.sites.get(t.targetId);
        return Boolean(p && 'skillPath' in p && (p.isSharedLink || p.inheritedFrom));
      })
    : [];
  const groupSharedCard = !isMcp && sharedSkillTargets.length >= 2;
  const sharedTargetIds = new Set(groupSharedCard ? sharedSkillTargets.map((t) => t.targetId) : []);
  const listedTargets = groupSharedCard
    ? relevantTargets.filter((t) => !sharedTargetIds.has(t.targetId))
    : relevantTargets;

  const sharedOwnerTarget = groupSharedCard
    ? (() => {
        const first = sharedSkillTargets[0];
        const p = row.sites.get(first.targetId);
        const inherited = p && 'skillPath' in p ? p.inheritedFrom : null;
        return (inherited ? targets.find((x) => x.targetId === inherited) : null) ?? first;
      })()
    : null;
  const sharedPathStr = groupSharedCard
    ? (() => {
        const first = sharedSkillTargets[0];
        const p = row.sites.get(first.targetId);
        return p && 'skillPath' in p ? p.skillPath : targetPath(first, 'skills');
      })()
    : '';

  const startEditMeta = () => {
    const existing = metaByUid[item.uid];
    // Pre-fill active values so the user never sees blank fields and wonders what will be overwritten
    setDraftName(existing?.customName ?? item.displayTitle);
    setDraftSummary(existing?.customSummary ?? item.summary);
    setDraftPrompt(existing?.customPrompt ?? usageGuide.samplePrompt);
    setDraftTags((existing?.customTags ?? item.tags).join('、'));
    setDraftCats(existing?.customCategories ?? item.categories);
    setEditingMeta(true);
  };

  const handleSaveMeta = () => {
    const existing = metaByUid[item.uid];
    const parsedTags = draftTags
      .split(/[,，、\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const defaultTitle = item.zhTitle && existing?.customName ? existing.customName : item.displayTitle;
    const sameName = draftName.trim() === defaultTitle && !existing?.customName;
    const sameSummary = draftSummary.trim() === item.summary && !existing?.customSummary;
    const samePrompt = draftPrompt.trim() === usageGuide.samplePrompt && !existing?.customPrompt;

    setAnnotation(item.uid, {
      customName: sameName ? undefined : draftName.trim() || undefined,
      customSummary: sameSummary ? undefined : draftSummary.trim() || undefined,
      customPrompt: samePrompt ? undefined : draftPrompt.trim() || undefined,
      customTags:
        !existing?.customTags && parsedTags.join('|') === item.tags.join('|')
          ? undefined
          : parsedTags.length > 0
            ? parsedTags
            : undefined,
      customCategories:
        !existing?.customCategories &&
        draftCats.join('|') === item.categories.join('|')
          ? undefined
          : draftCats.length > 0
            ? draftCats
            : undefined,
    });
    setEditingMeta(false);
    onNotice?.('已保存到本机说明，不会修改第三方原始文件。');
  };

  const handleResetMeta = () => {
    clearAnnotation(item.uid);
    setEditingMeta(false);
    onNotice?.('已恢复默认推荐说明。');
  };

  const toggleDraftCat = (id: CapabilityCategoryId) => {
    setDraftCats((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const copyString = async (text: string, mode: 'prompt' | 'doc') => {
    try {
      await writeText(text);
    } catch {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        try {
          await navigator.clipboard.writeText(text);
        } catch (err) {
          onNotice?.(`复制失败：${displayError(err)}`, true);
          return;
        }
      } else {
        onNotice?.('当前环境无法访问剪贴板，请手动选中文本复制。', true);
        return;
      }
    }
    if (mode === 'prompt') {
      setCopiedPrompt(true);
      window.setTimeout(() => setCopiedPrompt(false), 2200);
      onNotice?.('已复制示例，请粘贴到目标 AI 工具内使用。');
    } else {
      setCopiedDoc(true);
      window.setTimeout(() => setCopiedDoc(false), 1800);
    }
  };

  const handleOpenPath = async (rawPath: string | null | undefined) => {
    const dir = parentDirOf(rawPath);
    if (!dir) return;
    try {
      await openAgentDataPath(dir);
    } catch (err) {
      onNotice?.(`无法打开目录：${displayError(err)}`, true);
    }
  };

  const handleSaveToLibrary = () => {
    const firstSource = row.entry.placements[0]?.targetId;
    if (isMcp && spec) {
      void saveKind('mcp', () => api.saveMcpLibrary({ serverId: row.id, spec, create: true }));
    } else if (!isMcp && firstSource) {
      void saveKind('skills', () => api.importSkill(row.id, firstSource));
    }
  };

  const handleQuickEnable = async (site: Target) => {
    const plan = buildPlan([row], [site], new Map(), false);
    if (plan.shared.length || plan.missing.length || plan.unavailable) {
      onOpenDeploy([item], false);
      return;
    }
    await saveKind(kind, () => (isMcp ? api.syncMcp(plan.mcp) : api.syncSkill(plan.skills)));
  };

  const HeaderIcon = row.entry.isBuiltin
    ? PlugZap
    : spec?.transport === 'stdio'
      ? Terminal
      : spec
        ? Globe2
        : BookOpen;

  const statusToneClass =
    status.tone === 'safe'
      ? 'is-safe'
      : status.tone === 'info'
        ? 'is-info'
        : status.tone === 'warn'
          ? 'is-warn'
          : status.tone === 'err'
            ? 'is-err'
            : 'is-muted';

  // Prefer concrete configured client name(s) over family label (e.g. "Claude Code" instead of "Claude")
  const scopedConfiguredClientNames =
    scopedAgentId && scopedAgentId !== 'all'
      ? relevantTargets
          .filter(
            (t) =>
              resolveAgentPlatformId(t.platformKey) === resolveAgentPlatformId(scopedAgentId) &&
              isActive(row.sites.get(t.targetId)),
          )
          .map((t) => targetDisplay(t))
      : [];
  const confirmScopeLabel =
    scopedConfiguredClientNames.length > 0
      ? scopedConfiguredClientNames.join('、')
      : scopedAgentLabel || '目标 AI 工具';

  const verificationSteps = usageGuide.verificationSteps ?? [
    '确认本机启动程序、端口或远程授权已就绪。',
    `先确认 ${confirmScopeLabel} 已加载这个服务，再试下方的请求。`,
  ];

  return (
    <div
      className="dt-modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside
        className="dt-drawer-panel is-wide ex-drawer"
        role="dialog"
        aria-modal="true"
        aria-label={`${item.displayTitle} 详情`}
      >
        <header className="dt-drawer-head">
          <div className="ex-drawer-title-wrap">
            <span className="ex-item-icon is-drawer">
              <HeaderIcon size={16} />
            </span>
            <div className="ex-drawer-heading">
              <div className="ex-title-line">
                <strong>{item.displayTitle}</strong>
                {item.zhTitle && item.zhTitle !== item.rawName && (
                  <span className="ex-raw-name">{item.rawName}</span>
                )}
              </div>
              <div className="ex-badges">
                <span className="dt-tag">{isMcp ? 'MCP 服务' : '技能'}</span>
                {preview && <span className="dt-tag">{preview.badge}</span>}
                <span className={`ex-pill ${statusToneClass}`}>{status.label}</span>
                {row.entry.isBuiltin && (
                  <span className="dt-tag">{getBuiltinSourceLabel(row, targets)}</span>
                )}
                {!row.entry.isBuiltin && row.entry.inLibrary && (
                  <span className="dt-tag">本机库</span>
                )}
              </div>
            </div>
          </div>
          <div className="ex-inline-actions">
            <button
              type="button"
              className={`dt-btn-ghost dt-btn-icon${item.pinned ? ' is-pinned' : ''}`}
              title={item.pinned ? '取消置顶' : '置顶此条目'}
              aria-label={item.pinned ? '取消置顶' : '置顶此条目'}
              onClick={() => togglePin(item.uid)}
            >
              <Pin size={14} />
            </button>
            <button
              type="button"
              className="dt-btn-ghost dt-btn-icon"
              aria-label="关闭详情"
              onClick={onClose}
            >
              <X size={15} />
            </button>
          </div>
        </header>

        <div className="dt-drawer-body">
          {/* Inline annotation editor when toggled */}
          {editingMeta ? (
            <section className="dt-section">
              <div className="dt-section-head">
                <h2 className="dt-section-label">补充或修改本机说明</h2>
                <button
                  type="button"
                  className="dt-btn-ghost"
                  onClick={() => setEditingMeta(false)}
                >
                  取消编辑
                </button>
              </div>
              <div className="dt-group ex-meta-editor">
                <div className="dt-row dt-row-stack">
                  <div className="ex-evidence-text">
                    {item.hasUserAnnotation
                      ? '留空或点「恢复默认」可用回推荐说明。'
                      : '已填入推荐内容。只改名称会保留原来的示例。'}
                  </div>
                  <label className="ex-field">
                    <span>中文显示名（仅影响本机，不修改原始文件）</span>
                    <input
                      type="text"
                      className="dt-input ex-input"
                      value={draftName}
                      onChange={(e) => setDraftName(e.target.value)}
                    />
                  </label>
                  <label className="ex-field">
                    <span>一句话用途</span>
                    <input
                      type="text"
                      className="dt-input ex-input"
                      value={draftSummary}
                      onChange={(e) => setDraftSummary(e.target.value)}
                    />
                  </label>
                  <label className="ex-field">
                    <span>常用示例提问</span>
                    <textarea
                      className="dt-textarea ex-textarea"
                      rows={3}
                      value={draftPrompt}
                      onChange={(e) => setDraftPrompt(e.target.value)}
                    />
                  </label>
                  <label className="ex-field">
                    <span>用途标签（空格或逗号分隔）</span>
                    <input
                      type="text"
                      className="dt-input ex-input"
                      value={draftTags}
                      onChange={(e) => setDraftTags(e.target.value)}
                    />
                  </label>
                  <div className="ex-field">
                    <span>用途分类</span>
                    <div className="ex-cat-picks">
                      {CAPABILITY_CATEGORIES.map((cat) => {
                        const active = draftCats.includes(cat.id);
                        return (
                          <button
                            key={cat.id}
                            type="button"
                            className={`ex-cat-chip${active ? ' is-active' : ''}`}
                            onClick={() => toggleDraftCat(cat.id)}
                          >
                            {cat.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <div className="ex-inline-actions" style={{ justifyContent: 'flex-end' }}>
                    {item.hasUserAnnotation && (
                      <button
                        type="button"
                        className="dt-btn-ghost"
                        onClick={handleResetMeta}
                      >
                        恢复默认
                      </button>
                    )}
                    <button
                      type="button"
                      className="dt-btn-primary"
                      onClick={handleSaveMeta}
                    >
                      保存本机说明
                    </button>
                  </div>
                </div>
              </div>
            </section>
          ) : isMcp ? (
            /* ==================== MCP FIRST HALF: Availability & Verification FIRST ==================== */
            <section className="dt-section">
              <div className="dt-section-head">
                <h2 className="dt-section-label">可用状态与验证步骤</h2>
                <button
                  type="button"
                  className="dt-btn-ghost"
                  onClick={startEditMeta}
                >
                  <Edit3 size={12} />
                  <span>{item.hasUserAnnotation ? '修改用途' : '补充用途'}</span>
                </button>
              </div>

              <div
                className={`ex-alert-card ${
                  status.tone === 'err'
                    ? 'is-err'
                    : status.tone === 'warn'
                      ? 'is-warn'
                      : 'is-info'
                }`}
              >
                <ShieldAlert size={16} style={{ flexShrink: 0, marginTop: 2 }} />
                <div className="ex-alert-body">
                  <strong>
                    {status.needsAttention
                      ? status.label
                      : `还需在 ${confirmScopeLabel} 里确认能否调用`}
                  </strong>
                  <p>
                    {status.reason
                      ? status.reason
                      : '已读到设置。能否连接、AI 是否已加载，还需检查。'}
                  </p>
                  <ol className="ex-step-list">
                    {verificationSteps.map((step) => (
                      <li key={step}>{step}</li>
                    ))}
                  </ol>
                </div>
              </div>

              <div className="dt-group" style={{ marginTop: 10 }}>
                <div className="dt-row dt-row-stack">
                  <p className="ex-usage-summary">{item.summary}</p>
                  <p className="ex-usage-summary">
                    复制请求不会改变插件权限。只想让插件读取一张表时，请先在客户端核对可读范围。无法限制到单个文件时，请勿授权整个目录，可改用脱敏副本。
                  </p>
                  <div className="ex-prompt-head">
                    <span className="dt-row-label">
                      请求只读操作的示例
                      {usageGuide.isGenericPrompt && (
                        <span className="dt-tag" style={{ marginLeft: 6 }}>
                          通用模板
                        </span>
                      )}
                    </span>
                    <button
                      type="button"
                      className="dt-btn-primary"
                      onClick={() => void copyString(usageGuide.samplePrompt, 'prompt')}
                    >
                      {copiedPrompt ? <Check size={12} /> : <Copy size={12} />}
                      <span>{copiedPrompt ? '已复制' : '复制试用请求'}</span>
                    </button>
                  </div>
                  <blockquote className="ex-prompt-box">{usageGuide.samplePrompt}</blockquote>
                  <span className="dt-row-desc">
                    预期结果：{usageGuide.expectedOutput}
                  </span>
                </div>
              </div>
            </section>
          ) : (
            /* ==================== SKILL FIRST HALF: Usage & Copyable Example FIRST ==================== */
            <section className="dt-section">
              <div className="dt-section-head">
                <h2 className="dt-section-label">怎么用</h2>
                <button
                  type="button"
                  className="dt-btn-ghost"
                  onClick={startEditMeta}
                >
                  <Edit3 size={12} />
                  <span>{item.hasUserAnnotation ? '修改用途' : '补充用途'}</span>
                </button>
              </div>

              <div className="dt-group">
                <div className="dt-row dt-row-stack">
                  <p className="ex-usage-summary">{item.summary}</p>
                  <span className="dt-row-label">适合什么时候用</span>
                  <ul className="ex-usage-list">
                    {usageGuide.whenToUse.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                  <span className="dt-row-label" style={{ marginTop: 4 }}>
                    准备好这些材料
                  </span>
                  <ul className="ex-usage-list">
                    {usageGuide.requiredInputs.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                  {usageGuide.localOnlyNote && (
                    <div className="ex-local-note">{usageGuide.localOnlyNote}</div>
                  )}
                </div>

                <div className="dt-row dt-row-stack">
                  <div className="ex-prompt-head">
                    <span className="dt-row-label">
                      可以直接这样对 AI 说
                      {usageGuide.isGenericPrompt && (
                        <span className="dt-tag" style={{ marginLeft: 6 }}>
                          通用模板
                        </span>
                      )}
                    </span>
                    <button
                      type="button"
                      className="dt-btn-primary"
                      onClick={() => void copyString(usageGuide.samplePrompt, 'prompt')}
                    >
                      {copiedPrompt ? <Check size={12} /> : <Copy size={12} />}
                      <span>{copiedPrompt ? '已复制' : '复制示例'}</span>
                    </button>
                  </div>
                  <blockquote className="ex-prompt-box">{usageGuide.samplePrompt}</blockquote>
                  <span className="dt-row-desc">
                    预期结果：{usageGuide.expectedOutput}
                  </span>
                </div>

                <div className="dt-row ex-action-row" style={{ justifyContent: 'space-between' }}>
                  <button
                    type="button"
                    className="dt-btn"
                    onClick={() => setShowDoc((v) => !v)}
                  >
                    <BookOpen size={13} />
                    <span>{showDoc ? '收起原文 SKILL.md' : '查看原文 SKILL.md'}</span>
                  </button>
                  {!row.entry.inLibrary && !row.entry.isBuiltin && (
                    <button
                      type="button"
                      className="dt-btn"
                      disabled={busy}
                      onClick={handleSaveToLibrary}
                    >
                      <Plus size={12} />
                      <span>保存到本机库</span>
                    </button>
                  )}
                </div>

                {showDoc && (
                  <div className="dt-row dt-row-stack">
                    <div className="ex-doc-box">
                      {docLoading && <span className="dt-row-desc">正在读取 SKILL.md…</span>}
                      {docError && <span className="ex-error-text">{docError}</span>}
                      {skillDetail && (
                        <>
                          <div className="ex-doc-head">
                            <strong>
                              SKILL.md · {skillDetail.files.length} 个文件
                              {scriptFiles.length > 0 && `（含 ${scriptFiles.length} 个脚本）`}
                            </strong>
                            <button
                              type="button"
                              className="dt-btn-ghost"
                              onClick={() => void copyString(skillDetail.skillMdContent, 'doc')}
                            >
                              <Copy size={12} />
                              <span>{copiedDoc ? '已复制' : '复制全文'}</span>
                            </button>
                          </div>
                          {scriptFiles.length > 0 && (
                            <span className="ex-evidence-text">
                              检测到脚本文件：{scriptFiles.slice(0, 5).join('、')}
                              {scriptFiles.length > 5 ? ` 等 ${scriptFiles.length} 个` : ''}
                            </span>
                          )}
                          <pre className="ex-doc-pre">{skillDetail.skillMdContent}</pre>
                        </>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </section>
          )}

          {/* Bottom Half: Per-Agent Status & Maintenance */}
          <section className="dt-section">
            <div className="dt-section-head">
              <h2 className="dt-section-label">
                在各 AI 工具中的状态（{relevantTargets.length}）
              </h2>
              <button
                type="button"
                className="dt-btn-ghost"
                onClick={() => setShowPaths((v) => !v)}
              >
                {showPaths ? <EyeOff size={12} /> : <Eye size={12} />}
                <span>{showPaths ? '隐藏路径' : '显示路径'}</span>
              </button>
            </div>
            <div className="dt-group">
              {/* Single neutral card for shared skill directories */}
              {groupSharedCard && sharedOwnerTarget && (
                <div className="dt-row ex-shared-card">
                  <div className="dt-row-info">
                    <div className="ex-title-line">
                      <FolderSymlink size={14} style={{ color: 'var(--dt-accent)', flexShrink: 0 }} />
                      <strong className="dt-row-label">
                        {sharedSkillTargets.length} 个客户端共用一份技能
                      </strong>
                    </div>
                    <span className="ex-installed-clients" aria-label="共享客户端">
                      {sharedSkillTargets.map((t) => {
                        const display = targetDisplay(t);
                        const pid = resolveAgentPlatformId(t.platformKey) as PlatformId;
                        return (
                          <span role="img" key={t.targetId} title={display} aria-label={display}>
                            {renderPlatformIcon(pid, 14) || display.slice(0, 1)}
                          </span>
                        );
                      })}
                    </span>
                    {showPaths && sharedPathStr && (
                      <span className="dt-row-mono" title={cleanDisplayPath(sharedPathStr)}>
                        {cleanDisplayPath(sharedPathStr)}
                      </span>
                    )}
                  </div>
                  <div className="dt-row-control">
                    {sharedPathStr && (
                      <button
                        type="button"
                        className="dt-btn-ghost dt-btn-icon"
                        title="打开共享目录"
                        onClick={() => void handleOpenPath(sharedPathStr)}
                      >
                        <FolderOpen size={13} />
                      </button>
                    )}
                    <button
                      type="button"
                      className="dt-btn"
                      disabled={busy}
                      onClick={() => onRequestRemove(kind, row, sharedOwnerTarget)}
                    >
                      管理共享来源
                    </button>
                  </div>
                </div>
              )}

              {listedTargets.length === 0 && !groupSharedCard ? (
                <div className="dt-row dt-row-note">
                  <span>暂未检测到支持该能力的本地 AI 工具。</span>
                </div>
              ) : (
                listedTargets.map((site) => {
                  const placement = row.sites.get(site.targetId);
                  const active = isActive(placement);
                  const locked = isMcp ? site.mcpReadOnly : site.skillsReadOnly;
                  const unknown = Boolean(site.readError || unknownServer(placement));
                  const rawPathStr =
                    placement && 'skillPath' in placement
                      ? placement.skillPath
                      : targetPath(site, kind);
                  const displayPath = cleanDisplayPath(rawPathStr);
                  const normalizedId = resolveAgentPlatformId(site.platformKey);
                  const label = targetDisplay(site);
                  const isShared =
                    !isMcp &&
                    Boolean(
                      placement &&
                        'skillPath' in placement &&
                        (placement.isSharedLink || placement.inheritedFrom),
                    );
                  const inherited =
                    placement && 'skillPath' in placement ? placement.inheritedFrom : null;
                  const variant = Boolean(placement && !placement.matchesCanonical);
                  const diffInfo =
                    isMcp && variant && spec && placement && 'spec' in placement
                      ? explainMcpVariantDiff(spec, placement.spec)
                      : null;

                  return (
                    <div
                      key={site.targetId}
                      className={`dt-row ex-target-row${!active ? ' is-inactive' : ''}`}
                    >
                      <div className="ex-target-left">
                        <span className="ex-target-icon">
                          {renderPlatformIcon(normalizedId as PlatformId, 16)}
                        </span>
                        <div className="dt-row-info">
                          <div className="ex-title-line">
                            <button
                              type="button"
                              className="ex-link-btn"
                              onClick={() => onJumpAgent?.(normalizedId)}
                            >
                              {label}
                            </button>
                            {active ? (
                              <span className={`ex-pill ${isMcp ? 'is-info' : 'is-safe'}`}>
                                {isMcp ? '已配置 · 未验证' : isShared ? '已安装 · 共享' : '已安装'}
                              </span>
                            ) : (
                              <span className="ex-pill is-muted">
                                {isMcp ? (placement ? '已停用' : '未配置') : '未安装'}
                              </span>
                            )}
                            {locked && <span className="dt-tag">只读</span>}
                            {diffInfo && !diffInfo.trivialPathOnly && (
                              <span className="ex-pill is-warn">配置不同</span>
                            )}
                            {unknown && <span className="ex-pill is-err">配置异常</span>}
                          </div>
                          {diffInfo && (
                            <span className="ex-diff-reason">差异说明：{diffInfo.summary}</span>
                          )}
                          {(showPaths || site.readError) && (
                            <span className="dt-row-mono" title={site.readError || displayPath}>
                              {site.readError || displayPath || '—'}
                            </span>
                          )}
                          {isMcp && item.hasMeaningfulDiff && placement && (
                            <span
                              className="dt-row-desc ex-mono"
                              title={cleanDisplayPath(getTargetSpecSummary(row, site.targetId))}
                            >
                              实际配置：{cleanDisplayPath(getTargetSpecSummary(row, site.targetId)) || '—'}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="dt-row-control">
                        {isMcp && item.hasMeaningfulDiff && placement && (
                          <button
                            type="button"
                            className="dt-btn"
                            title={`以 ${label} 的配置为准替换其他目标`}
                            disabled={busy}
                            onClick={() => onOpenDeploy([item], true, site.targetId)}
                          >
                            以此为准
                          </button>
                        )}
                        {rawPathStr && (
                          <button
                            type="button"
                            className="dt-btn-ghost dt-btn-icon"
                            title="打开所在目录"
                            onClick={() => void handleOpenPath(rawPathStr)}
                          >
                            <FolderOpen size={13} />
                          </button>
                        )}

                        {isMcp && placement && 'enabled' in placement && !unknown ? (
                          <>
                            {locked ? (
                              placement.enabled ? (
                                <span className="ex-pill is-info">已配置</span>
                              ) : (
                                <span className="dt-row-desc">已停用</span>
                              )
                            ) : placement.enabled ? (
                              <button
                                type="button"
                                className="dt-btn dt-danger"
                                aria-label={`关闭 ${label} · ${item.displayTitle}`}
                                disabled={busy}
                                onClick={() => {
                                  void saveKind('mcp', () =>
                                    api.toggleMcp({
                                      serverId: row.id,
                                      targetId: site.targetId,
                                      enabled: false,
                                    }),
                                  );
                                }}
                              >
                                <Power size={12} />
                                <span>关闭</span>
                              </button>
                            ) : (
                              <button
                                type="button"
                                className="dt-btn-primary"
                                aria-label={`开启 ${label} · ${item.displayTitle}`}
                                disabled={busy}
                                onClick={() => {
                                  void saveKind('mcp', () =>
                                    api.toggleMcp({
                                      serverId: row.id,
                                      targetId: site.targetId,
                                      enabled: true,
                                    }),
                                  );
                                }}
                              >
                                <Plus size={12} />
                                <span>开启</span>
                              </button>
                            )}
                            {!locked && (
                              <>
                                <button
                                  type="button"
                                  className="dt-btn-ghost dt-btn-icon"
                                  title="编辑此工具专属配置"
                                  disabled={busy}
                                  onClick={() =>
                                    onEditMcp({
                                      name: row.id,
                                      spec: placement.spec,
                                      targetId: site.targetId,
                                      create: false,
                                    })
                                  }
                                >
                                  <Edit3 size={12} />
                                </button>
                                <button
                                  type="button"
                                  className="dt-btn-ghost dt-btn-icon"
                                  title={`从 ${label} 移除`}
                                  disabled={busy}
                                  onClick={() => onRequestRemove(kind, row, site)}
                                >
                                  <Trash2 size={12} />
                                </button>
                              </>
                            )}
                          </>
                        ) : !isMcp && placement ? (
                          !locked ? (
                            <button
                              type="button"
                              className={
                                isShared
                                  ? 'dt-btn'
                                  : 'dt-btn dt-danger'
                              }
                              disabled={busy}
                              onClick={() =>
                                onRequestRemove(
                                  kind,
                                  row,
                                  inherited
                                    ? targets.find((x) => x.targetId === inherited) ?? site
                                    : site,
                                )
                              }
                            >
                              {!isShared && <Trash2 size={12} />}
                              <span>{isShared ? '管理共享来源' : '移除'}</span>
                            </button>
                          ) : (
                            <span className="ex-pill is-safe">
                              <Check size={11} /> 已装
                            </span>
                          )
                        ) : !locked && !unknown ? (
                          <button
                            type="button"
                            className="dt-btn-primary"
                            disabled={busy}
                            onClick={() => void handleQuickEnable(site)}
                          >
                            <Plus size={12} />
                            <span>{isMcp ? '开启' : '安装'}</span>
                          </button>
                        ) : (
                          <span className="dt-row-desc">{active ? '已启用' : '—'}</span>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </section>

          {/* Collapsible MCP Technical Config */}
          {isMcp && spec && (
            <section className="dt-section">
              <div className="dt-section-head">
                <h2 className="dt-section-label">连接配置与环境变量</h2>
                <button
                  type="button"
                  className="dt-btn-ghost"
                  onClick={() => setShowAdvanced((v) => !v)}
                >
                  <span>{showAdvanced ? '收起配置详情' : '展开配置详情'}</span>
                </button>
              </div>
              {showAdvanced && (
                <div className="dt-group">
                  <div className="dt-row dt-row-stack">
                    <div className="ex-prompt-head">
                      <span className="dt-row-label">
                        {preview?.kind === 'local_cmd'
                          ? '本机启动命令（不直接联网）'
                          : preview?.kind === 'local_http'
                            ? '本机端口（只访问本机）'
                            : '联网服务地址（会向外部域名发请求）'}
                      </span>
                      {hasSensitiveKeys && (
                        <button
                          type="button"
                          className="dt-btn-ghost"
                          onClick={() => setShowSecrets((v) => !v)}
                        >
                          {showSecrets ? <EyeOff size={12} /> : <Eye size={12} />}
                          <span>{showSecrets ? '隐藏密钥值' : '显示密钥值'}</span>
                        </button>
                      )}
                    </div>
                    <code className="ex-code-block">
                      {spec.transport === 'stdio'
                        ? [spec.command, ...spec.args].filter(Boolean).join(' ') || '—'
                        : spec.url || '—'}
                    </code>
                    {spec.cwd && (
                      <span className="dt-row-desc">工作目录：{cleanDisplayPath(spec.cwd)}</span>
                    )}
                    {spec.bearerTokenEnvVar && (
                      <span className="dt-row-desc">认证环境变量：{spec.bearerTokenEnvVar}</span>
                    )}
                  </div>

                  {(envEntries.length > 0 || headerEntries.length > 0) && (
                    <div className="dt-row dt-row-stack">
                      <span className="dt-row-label">
                        环境变量 / 请求头（共 {envEntries.length + headerEntries.length} 项）
                      </span>
                      <div className="ex-kv-list">
                        {[...envEntries, ...headerEntries].map(([k, v]) => {
                          const sensitive = isSensitiveKeyName(k);
                          return (
                            <div key={k} className="ex-kv-row">
                              <span className="ex-kv-key">
                                {k}
                                {sensitive && (
                                  <span className="dt-tag" style={{ marginLeft: 5 }}>
                                    密钥
                                  </span>
                                )}
                              </span>
                              <span className="ex-kv-val">
                                {sensitive && !showSecrets ? '••••••••' : v}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {!row.entry.isBuiltin && (
                    <div className="dt-row ex-action-row">
                      <div className="ex-inline-actions">
                        <button
                          type="button"
                          className="dt-btn"
                          disabled={busy}
                          onClick={() => onEditMcp({ name: row.id, spec, create: false })}
                        >
                          <Edit3 size={12} />
                          <span>编辑标准配置</span>
                        </button>
                        {!row.entry.inLibrary && (
                          <button
                            type="button"
                            className="dt-btn"
                            disabled={busy}
                            onClick={handleSaveToLibrary}
                          >
                            <Plus size={12} />
                            <span>保存到本机库</span>
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </section>
          )}
        </div>

        <footer className="dt-drawer-foot" style={{ justifyContent: 'space-between' }}>
          <div>
            {row.entry.inLibrary && !row.entry.isBuiltin && (
              <button
                type="button"
                className="dt-btn dt-danger"
                disabled={busy}
                onClick={() => onRequestRemove(kind, row, null)}
              >
                <Trash2 size={13} />
                <span>从本机库删除</span>
              </button>
            )}
          </div>
          <button
            type="button"
            className="dt-btn-primary"
            disabled={busy}
            onClick={() => onOpenDeploy([item], item.hasMeaningfulDiff)}
          >
            <Send size={12} />
            <span>{item.hasMeaningfulDiff ? '查看差异并同步' : '同步到其他工具'}</span>
          </button>
        </footer>
      </aside>
    </div>
  );
}
