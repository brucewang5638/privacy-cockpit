import { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  Bookmark,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Circle,
  ExternalLink,
  Eye,
  EyeOff,
  FolderOpen,
  Info,
  Loader2,
  RotateCcw,
  Search,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { open } from '@tauri-apps/plugin-dialog';
import { openUrl } from '@tauri-apps/plugin-opener';
import type {
  McpServerSpec,
  McpSnapshot,
  SkillsSnapshot,
} from '../../types/clientExtensions';
import { COCKPIT_LIBRARY_SOURCE } from '../../types/clientExtensions';
import * as api from '../../services/clientExtensionsService';
import { renderPlatformIcon } from '../../utils/platformMeta';
import type { PlatformId } from '../../types/platform';
import {
  expandImpact,
  isActive,
  rowsFor,
  type Column,
  type Kind,
  type Row,
  type Target,
} from '../client-extensions/matrix';
import {
  buildSpec,
  editValues,
  parseMcpJson,
  type FormValues,
} from '../client-extensions/mcpForm';
import { repoName } from '../client-extensions/SkillImport';
import type { Save } from '../client-extensions/useInventory';
import {
  buildCapabilityTransferPlan,
  formatTargetLabel,
  isSourceOnlyPlatform,
  resolveAgentPlatformId,
  sanitizeMcpSpecForCopy,
  type CapabilityItem,
  type CapabilityTransferPlan,
  type TransferPreviewEntry,
} from './extensionsModel';
import {
  detectPostSnapshotModifications,
  fingerprintMcpSpec,
  saveSnapshot,
  verifyWrittenReadback,
  type CapabilitySnapshot,
  type SnapshotItemBefore,
} from './extensionSnapshots';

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

/* ==================== Shared 5-Bucket Summary & 4-Column Preview Table ==================== */

function summarizeDestinations(targets: Target[], columns: Column[]): string {
  if (targets.length === 0) return '目标工具';
  if (targets.length === 1) return formatTargetLabel(targets[0], columns);
  return `${targets.length} 个工具`;
}

function TransferPreviewTable({
  plan,
  selectedItemCount,
  destSummaryLabel,
  replaceUids,
  onToggleReplace,
}: {
  plan: CapabilityTransferPlan;
  selectedItemCount: number;
  destSummaryLabel: string;
  replaceUids: Set<string>;
  onToggleReplace: (uid: string) => void;
}) {
  if (plan.entries.length === 0) {
    return (
      <div className="dt-row dt-row-note">
        <span>请先选择至少一个条目和具体目标客户端。</span>
      </div>
    );
  }

  const badgeFor = (d: TransferPreviewEntry['disposition']) => {
    switch (d) {
      case 'will_add':
        return { cls: 'is-safe', text: '新增' };
      case 'will_replace':
        return { cls: 'is-warn', text: '替换' };
      case 'skip_shared':
        return { cls: 'is-muted', text: '已有' };
      case 'skip_existing':
        return { cls: 'is-muted', text: '已有' };
      case 'keep_target_diff':
        return { cls: 'is-warn', text: '保留差异' };
      case 'unsupported':
      default:
        return { cls: 'is-muted', text: '不支持' };
    }
  };

  return (
    <div className="ex-preview-wrap">
      <div className="ex-bucket-bar">
        <strong>已选 {selectedItemCount} 项能力</strong>
        <span className="ex-bucket-sep">|</span>
        <span>新增 {plan.addCount}</span>
        <span>替换 {plan.replaceCount}</span>
        <span>已有 {plan.skipCount}</span>
        <span>不支持 {plan.unsupportedCount}</span>
        <span>保留差异 {plan.keepDiffCount}</span>
      </div>

      {plan.strippedSecretSummary.length > 0 && (
        <div className="ex-local-note">
          <Info size={13} style={{ flexShrink: 0, marginTop: 1 }} />
          <span>
            不搬运密钥与授权：已自动剥离敏感环境变量/请求头（
            {plan.strippedSecretSummary.join('、')}），添加后请在目标工具内单独授权。
          </span>
        </div>
      )}

      <div className="ex-table-wrap">
        <table className="ex-preview-table">
          <thead>
            <tr>
              <th>选择的能力</th>
              <th>{destSummaryLabel} 当前情况</th>
              <th>本次处理</th>
              <th>添加后还要做什么</th>
            </tr>
          </thead>
          <tbody>
            {plan.entries.map((entry) => {
              const badge = badgeFor(entry.disposition);
              const showReplaceToggle =
                entry.canOptInReplace &&
                (entry.disposition === 'keep_target_diff' ||
                  entry.disposition === 'will_replace');
              const followUp = entry.needsAuthHint
                ? entry.needsAuthHint
                : entry.disposition === 'will_add'
                  ? entry.sharedImpactNames.length > 1
                    ? `写入共享目录（影响 ${entry.sharedImpactNames.join('、')}）`
                    : `在 ${entry.targetLabel} 确认已加载`
                  : entry.disposition === 'will_replace'
                    ? `确认替换后在 ${entry.targetLabel} 重载`
                    : entry.disposition === 'skip_shared'
                      ? '保持原样，不复制第二份'
                      : entry.disposition === 'skip_existing'
                        ? '保持原样'
                        : entry.disposition === 'keep_target_diff'
                          ? '默认不覆盖现有配置'
                          : '本次不会写入';
              return (
                <tr key={`${entry.uid}:${entry.targetId}`}>
                  <td>
                    <div className="ex-table-title">
                      <strong>{entry.title}</strong>
                      <span className="dt-tag">{entry.kind === 'mcp' ? 'MCP' : '技能'}</span>
                    </div>
                  </td>
                  <td>
                    <div>{entry.reason}</div>
                    {entry.diffSummary && (
                      <div className="ex-diff-reason">差异：{entry.diffSummary}</div>
                    )}
                  </td>
                  <td>
                    <span className={`ex-pill ${badge.cls}`}>{badge.text}</span>
                  </td>
                  <td>
                    <div className="ex-followup-cell">
                      <span>{followUp}</span>
                      {showReplaceToggle && (
                        <label className="ex-replace-opt">
                          <input
                            type="checkbox"
                            className="ex-checkbox"
                            checked={replaceUids.has(entry.uid)}
                            onChange={() => onToggleReplace(entry.uid)}
                          />
                          <span>用来源版本替换</span>
                        </label>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/* ==================== Shared Execution & Result View ==================== */

interface TransferExecutionItem {
  key: string;
  entry: TransferPreviewEntry;
  state: 'added' | 'replaced' | 'skipped' | 'failed';
  verifiedOnReadback?: boolean;
  errorMessage?: string;
}

interface TransferRunResult {
  destSummary: string;
  items: TransferExecutionItem[];
  snapshot: CapabilitySnapshot | null;
  authHints: string[];
  reloadTargets: string[];
}

async function executeTransferPlan(params: {
  label: string;
  destSummary: string;
  plan: CapabilityTransferPlan;
  allItems: CapabilityItem[];
  columns: Column[];
  saveKind: (kind: Kind, run: Parameters<Save>[0], inDialog?: boolean) => Promise<boolean>;
  onRefreshBoth: () => Promise<void>;
  onlyEntries?: TransferPreviewEntry[];
}): Promise<TransferRunResult> {
  const {
    label,
    destSummary,
    plan,
    allItems,
    saveKind,
    onRefreshBoth,
    onlyEntries,
  } = params;
  const itemByUid = new Map(allItems.map((i) => [i.uid, i]));

  const actionable = (onlyEntries ?? plan.entries).filter(
    (e) => e.disposition === 'will_add' || e.disposition === 'will_replace',
  );
  const skipped = onlyEntries
    ? []
    : plan.entries.filter(
        (e) => e.disposition !== 'will_add' && e.disposition !== 'will_replace',
      );

  const beforeItems: SnapshotItemBefore[] = actionable.map((e) => {
    const cap = itemByUid.get(e.uid);
    const placement = cap?.row.sites.get(e.targetId);
    if (e.kind === 'mcp') {
      const mcpPlacement = placement && 'spec' in placement ? placement : null;
      return {
        kind: 'mcp',
        entryId: e.entryId,
        targetId: e.targetId,
        targetLabel: e.targetLabel,
        existedBefore: Boolean(mcpPlacement),
        hadEnabledBefore: mcpPlacement?.enabled,
        sanitizedSpecBefore: mcpPlacement
          ? sanitizeMcpSpecForCopy(mcpPlacement.spec).spec
          : undefined,
      };
    }
    const skPlacement = placement && 'contentHash' in placement ? placement : null;
    return {
      kind: 'skills',
      entryId: e.entryId,
      targetId: e.targetId,
      targetLabel: e.targetLabel,
      existedBefore: Boolean(skPlacement),
      contentHashBefore: skPlacement?.contentHash,
    };
  });

  const results: TransferExecutionItem[] = skipped.map((entry) => ({
    key: `${entry.uid}:${entry.targetId}`,
    entry,
    state: 'skipped',
  }));
  const authHints = new Set<string>();
  const reloadTargetSet = new Set<string>();
  const postMcpMap = new Map<string, McpSnapshot>();
  const postSkillMap = new Map<string, SkillsSnapshot>();

  for (const entry of actionable) {
    const key = `${entry.uid}:${entry.targetId}`;
    const cap = itemByUid.get(entry.uid);
    if (!cap) {
      results.push({ key, entry, state: 'failed', errorMessage: '未找到源条目信息' });
      continue;
    }

    if (entry.kind === 'mcp') {
      const req = plan.mcpRequests.find(
        (r) =>
          r.serverId === entry.entryId &&
          r.targetIds.includes(entry.targetId) &&
          r.enableOnly === (entry.disposition === 'will_add'),
      );
      if (!req) {
        results.push({ key, entry, state: 'failed', errorMessage: '缺少写入请求' });
        continue;
      }
      let snapOut: McpSnapshot | null = null;
      const ok = await saveKind(
        'mcp',
        async () => {
          const res = await api.syncMcp([{ ...req, targetIds: [entry.targetId] }]);
          snapOut = res;
          return res;
        },
        true,
      );
      if (!ok) {
        const s = snapOut as McpSnapshot | null;
        const syncErr = s?.syncErrors?.find((x) => x.targetId === entry.targetId);
        results.push({
          key,
          entry,
          state: 'failed',
          errorMessage: syncErr?.message || '写入目标配置失败',
        });
      } else {
        let verifiedOnReadback = false;
        if (snapOut) {
          postMcpMap.set(entry.targetId, snapOut);
          const readbackRow = rowsFor(snapOut).find((r) => r.id === entry.entryId);
          verifiedOnReadback = verifyWrittenReadback({
            kind: 'mcp',
            targetId: entry.targetId,
            intendedMcpSpec: req.spec,
            readbackRow,
          });
        }
        reloadTargetSet.add(entry.targetLabel);
        if (entry.needsAuthHint) authHints.add(entry.needsAuthHint);
        results.push({
          key,
          entry,
          state: entry.disposition === 'will_replace' ? 'replaced' : 'added',
          verifiedOnReadback,
        });
      }
    } else {
      const req = plan.skillRequests.find(
        (r) => r.skillId === entry.entryId && r.targetIds.includes(entry.targetId),
      );
      if (!req) {
        results.push({ key, entry, state: 'failed', errorMessage: '缺少技能写入请求' });
        continue;
      }
      let snapOut: SkillsSnapshot | null = null;
      const ok = await saveKind(
        'skills',
        async () => {
          const res = await api.syncSkill([{ ...req, targetIds: [entry.targetId] }]);
          snapOut = res;
          return res;
        },
        true,
      );
      if (!ok) {
        const s = snapOut as SkillsSnapshot | null;
        const syncErr = s?.syncErrors?.find((x) => x.targetId === entry.targetId);
        results.push({
          key,
          entry,
          state: 'failed',
          errorMessage: syncErr?.message || '写入技能目录失败',
        });
      } else {
        let verifiedOnReadback = false;
        if (snapOut) {
          postSkillMap.set(entry.targetId, snapOut);
          const readbackRow = rowsFor(snapOut).find((r) => r.id === entry.entryId);
          const srcPlacement = entry.sourceId ? cap.row.sites.get(entry.sourceId) : undefined;
          const sourceSkillHash =
            srcPlacement && 'contentHash' in srcPlacement ? srcPlacement.contentHash : undefined;
          verifiedOnReadback = verifyWrittenReadback({
            kind: 'skills',
            targetId: entry.targetId,
            sourceSkillHash,
            readbackRow,
          });
        }
        reloadTargetSet.add(entry.targetLabel);
        results.push({ key, entry, state: 'added', verifiedOnReadback });
      }
    }
  }

  const enrichedBefore = beforeItems.map((b) => {
    if (b.kind === 'mcp') {
      const snap = postMcpMap.get(b.targetId);
      const row = snap ? rowsFor(snap).find((r) => r.id === b.entryId) : null;
      const p = row?.sites.get(b.targetId);
      return {
        ...b,
        postWriteFingerprint:
          p && 'spec' in p ? fingerprintMcpSpec(p.spec, p.enabled) : undefined,
      };
    }
    const snap = postSkillMap.get(b.targetId);
    const row = snap ? rowsFor(snap).find((r) => r.id === b.entryId) : null;
    const p = row?.sites.get(b.targetId);
    return {
      ...b,
      postWriteFingerprint:
        p && 'contentHash' in p ? p.contentHash : undefined,
    };
  });

  const succeededCount = results.filter(
    (r) => r.state === 'added' || r.state === 'replaced',
  ).length;
  let savedSnap: CapabilitySnapshot | null = null;
  if (succeededCount > 0) {
    savedSnap = {
      id: `snap-${Date.now()}`,
      createdAt: new Date().toISOString(),
      label: label || `跨工具添加（${succeededCount} 项）`,
      items: enrichedBefore.filter((b) =>
        results.some(
          (r) =>
            (r.state === 'added' || r.state === 'replaced') &&
            r.entry.entryId === b.entryId &&
            r.entry.targetId === b.targetId &&
            r.entry.kind === b.kind,
        ),
      ),
    };
    saveSnapshot(savedSnap);
  }

  await onRefreshBoth();
  return {
    destSummary,
    items: results,
    snapshot: savedSnap,
    authHints: [...authHints],
    reloadTargets: [...reloadTargetSet],
  };
}

function TransferResultView({
  result,
  allMcpRows,
  allSkillRows,
  busy,
  onRetryFailed,
  onRestoreSnapshot,
  onOpenUsage,
  onClose,
}: {
  result: TransferRunResult;
  allMcpRows: Row[];
  allSkillRows: Row[];
  busy: boolean;
  onRetryFailed: (entry: TransferPreviewEntry) => void;
  onRestoreSnapshot: (snapshot: CapabilitySnapshot) => void;
  onOpenUsage?: (uid: string) => void;
  onClose: () => void;
}) {
  const [restoreConfirm, setRestoreConfirm] = useState(false);

  const added = result.items.filter((i) => i.state === 'added' || i.state === 'replaced');
  const unverified = added.filter((i) => !i.verifiedOnReadback);
  const failed = result.items.filter((i) => i.state === 'failed');
  const skipped = result.items.filter((i) => i.state === 'skipped');

  const postMods = useMemo(
    () =>
      result.snapshot
        ? detectPostSnapshotModifications(result.snapshot, allMcpRows, allSkillRows)
        : [],
    [result.snapshot, allMcpRows, allSkillRows],
  );

  return (
    <div className="ex-form-stack">
      <div
        className={`ex-alert-card ${
          failed.length > 0 || unverified.length > 0
            ? 'is-warn'
            : added.length > 0
              ? 'is-safe'
              : 'is-info'
        }`}
      >
        {failed.length > 0 || unverified.length > 0 ? (
          <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
        ) : (
          <CheckCircle2 size={16} style={{ flexShrink: 0, marginTop: 2 }} />
        )}
        <div className="ex-alert-body">
          <strong>
            {failed.length > 0
              ? `部分完成：成功 ${added.length} 项，失败 ${failed.length} 项，跳过 ${skipped.length} 项`
              : unverified.length > 0
                ? `已提交 ${added.length} 项写入，其中 ${unverified.length} 项回读未确认，请检查目标文件`
                : `已向 ${result.destSummary} 添加 ${added.length} 项能力`}
          </strong>
          {result.reloadTargets.length > 0 && (
            <p>
              请在 {result.reloadTargets.join('、')} 内确认已加载新能力（未支持热刷新的工具需重启）。
            </p>
          )}
        </div>
      </div>

      <div className="dt-group ex-preview-list">
        {result.items.map((item) => {
          const isUnverifiedWrite =
            (item.state === 'added' || item.state === 'replaced') && !item.verifiedOnReadback;
          const Icon =
            item.state === 'failed'
              ? XCircle
              : isUnverifiedWrite
                ? AlertTriangle
                : item.state === 'skipped'
                  ? Check
                  : CheckCircle2;
          const color =
            item.state === 'failed'
              ? 'var(--dt-err)'
              : isUnverifiedWrite
                ? 'var(--dt-warn)'
                : item.state === 'skipped'
                  ? 'var(--dt-fg-3)'
                  : 'var(--dt-ok)';
          return (
            <div key={item.key} className="dt-row ex-preview-row">
              <div
                className="ex-inline-actions"
                style={{ alignItems: 'flex-start', flexWrap: 'nowrap', flex: 1, minWidth: 0 }}
              >
                <Icon size={15} style={{ color, marginTop: 2, flexShrink: 0 }} />
                <div className="dt-row-info">
                  <span className="dt-row-label">
                    {item.entry.title}
                    {item.state === 'added'
                      ? item.verifiedOnReadback
                        ? ` 已写入 ${item.entry.targetLabel} 并回读确认`
                        : ` 已提交写入 ${item.entry.targetLabel}，但回读未检测到配置，请检查目标文件`
                      : item.state === 'replaced'
                        ? item.verifiedOnReadback
                          ? ` 已按来源版本替换并回读确认`
                          : ` 已提交替换 ${item.entry.targetLabel}，但回读未检测到变更，请检查目标文件`
                        : item.state === 'failed'
                          ? ` 写入 ${item.entry.targetLabel} 失败`
                          : ` 原已存在或无需重复写入`}
                  </span>
                  {item.errorMessage && (
                    <span className="ex-error-text">{item.errorMessage}</span>
                  )}
                </div>
              </div>
              <div className="ex-inline-actions" style={{ flexShrink: 0 }}>
                {(item.state === 'added' || item.state === 'replaced') && onOpenUsage && (
                  <button
                    type="button"
                    className="dt-btn ex-mini-btn"
                    onClick={() => {
                      onOpenUsage(item.entry.uid);
                      onClose();
                    }}
                  >
                    看用法
                  </button>
                )}
                {item.state === 'failed' && (
                  <button
                    type="button"
                    className="dt-btn ex-mini-btn"
                    disabled={busy}
                    onClick={() => onRetryFailed(item.entry)}
                  >
                    只重试失败项
                  </button>
                )}
              </div>
            </div>
          );
        })}

        {result.authHints.map((hint) => (
          <div key={hint} className="dt-row ex-preview-row">
            <div className="ex-inline-actions" style={{ alignItems: 'flex-start' }}>
              <Circle size={14} style={{ color: '#3b82f6', marginTop: 2, flexShrink: 0 }} />
              <span className="dt-row-desc">{hint}</span>
            </div>
          </div>
        ))}
      </div>

      {result.snapshot && added.length > 0 && restoreConfirm && (
        <div className="dm-warn-box" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <AlertTriangle size={14} />
            <strong>
              {postMods.length > 0
                ? `检测到 ${postMods.length} 处配置在变更后又被修改过，确认仍要恢复？`
                : '确认撤回本次新增/替换的配置？'}
            </strong>
          </div>
          {postMods.length > 0 && (
            <div className="ex-evidence-text">
              {postMods.map((m) => `${m.targetLabel} · ${m.entryId}（${m.reason}）`).join('；')}
            </div>
          )}
          <div className="ex-inline-actions" style={{ justifyContent: 'flex-end' }}>
            <button
              type="button"
              className="dt-btn ex-mini-btn"
              onClick={() => setRestoreConfirm(false)}
            >
              取消
            </button>
            <button
              type="button"
              className="dt-btn-primary ex-mini-btn"
              disabled={busy}
              onClick={() => onRestoreSnapshot(result.snapshot!)}
            >
              确认恢复
            </button>
          </div>
        </div>
      )}

      <div className="ex-result-footer">
        <div>
          {result.snapshot && added.length > 0 && !restoreConfirm && (
            <button
              type="button"
              className="dt-btn ex-mini-btn"
              disabled={busy}
              onClick={() => setRestoreConfirm(true)}
            >
              <RotateCcw size={12} />
              <span>恢复到变更前</span>
            </button>
          )}
        </div>
        <div className="ex-inline-actions">
          <button type="button" className="dt-btn-primary" onClick={onClose}>
            完成
          </button>
        </div>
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
    ? `编辑 ${editingTarget ? formatTargetLabel(editingTarget, columns) : ''} · ${editor.name}`
    : editor.name
      ? `编辑 MCP 服务 · ${editor.name}`
      : '连接 MCP 服务';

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
                    ? `保存并添加到 ${targetIds.length} 个工具`
                    : '仅保存到本机库'}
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
            placeholder={'{\n  "mcpServers": {\n    "github": { "url": "https://api.githubcopilot.com/mcp" }\n  }\n}'}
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
                placeholder="例如 github / blender"
                onChange={(e) => {
                  setLocalError('');
                  setName(e.target.value);
                }}
              />
            </label>

            <div className="ex-field">
              <span>连接方式</span>
              <div className="dt-segmented">
                {(['stdio', 'http', 'sse'] as const).map((tr) => (
                  <button
                    key={tr}
                    type="button"
                    className={`dt-seg-btn${fields.transport === tr ? ' is-active' : ''}`}
                    onClick={() => patch({ transport: tr })}
                  >
                    {tr === 'stdio' ? '本机程序' : tr.toUpperCase()}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="ex-form-subhead">
            <span>{isLocal ? '本机启动参数（STDIO）' : '服务地址与认证（HTTP/SSE）'}</span>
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
              <span>同时添加到以下工具（不选则仅收录到本机库）</span>
              <div className="ex-check-grid">
                {writableTargets.map((site) => {
                  const checked = targetIds.includes(site.targetId);
                  return (
                    <label key={site.targetId} className="ex-check-chip">
                      <input
                        type="checkbox"
                        className="ex-checkbox"
                        checked={checked}
                        onChange={() => toggleTarget(site.targetId)}
                      />
                      {renderPlatformIcon(resolveAgentPlatformId(site.platformKey) as PlatformId, 14)}
                      <span className="ex-chip-label">{formatTargetLabel(site, columns)}</span>
                    </label>
                  );
                })}
              </div>
              {targetIds.length === 0 && (
                <span className="ex-evidence-text">
                  未选择目标工具：将仅保存到本机库，尚未添加到任何 AI 工具。
                </span>
              )}
            </div>
          )}
        </div>
      )}
    </ModalShell>
  );
}

/* ==================== 2. Native Skill Import Modal ==================== */

export function NativeSkillImportModal({
  initialTab = 'local',
  initialQuery = '',
  busy,
  error,
  clearError,
  save,
  onClose,
}: {
  initialTab?: 'local' | 'market' | 'repos';
  initialQuery?: string;
  busy: boolean;
  error: string;
  clearError: () => void;
  save: Save;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<'local' | 'market' | 'repos'>(initialTab);
  const [query, setQuery] = useState(initialQuery);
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
      title="导入技能"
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
            从本机目录或 ZIP 压缩包导入包含 <code>SKILL.md</code> 的技能到本机库，再按需添加到指定 AI 工具。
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
          {!isRepo && query.trim() && (
            <div className="ex-local-note">
              <Info size={13} style={{ flexShrink: 0, marginTop: 1 }} />
              <span>
                点击「搜索」后，才会向外部技能市场（skills.sh）发送关键词：「{query.trim()}」。
              </span>
            </div>
          )}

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
              placeholder={isRepo ? '例如 anthropics/skills' : '输入关键词后点击搜索…'}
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
                      <span className="dt-row-mono">
                        {sk.source}
                        {sk.folder ? ` / ${sk.folder}` : ''}
                      </span>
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
                        导入到本机库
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

/* ==================== 3. Import From Another Tool Modal (首版 B) ==================== */

export function ImportFromAgentModal({
  destAgentId,
  destAgentLabel,
  allItems,
  allMcpTargets,
  allSkillTargets,
  allMcpRows,
  allSkillRows,
  columns,
  busy,
  error,
  saveKind,
  onRefreshBoth,
  onOpenUsage,
  onClose,
}: {
  destAgentId: string;
  destAgentLabel: string;
  allItems: CapabilityItem[];
  allMcpTargets: Target[];
  allSkillTargets: Target[];
  allMcpRows: Row[];
  allSkillRows: Row[];
  columns: Column[];
  busy: boolean;
  error: string;
  saveKind: (kind: Kind, run: Parameters<Save>[0], inDialog?: boolean) => Promise<boolean>;
  onRefreshBoth: () => Promise<void>;
  onOpenUsage?: (uid: string) => void;
  onClose: () => void;
}) {
  const normalizedDest = resolveAgentPlatformId(destAgentId);
  const targetLabel = (t: Target) => formatTargetLabel(t, columns);

  const sourceOptions = useMemo(() => {
    const map = new Map<string, { id: string; label: string; count: number }>();
    for (const item of allItems) {
      if (item.origin !== 'user') continue;
      for (const chip of item.coveredAgents) {
        if (chip.platformId === normalizedDest) continue;
        const prev = map.get(chip.platformId);
        if (prev) prev.count++;
        else map.set(chip.platformId, { id: chip.platformId, label: chip.displayName, count: 1 });
      }
      if (item.row.entry.inLibrary && item.coveredAgents.length === 0) {
        const prev = map.get(COCKPIT_LIBRARY_SOURCE);
        if (prev) prev.count++;
        else map.set(COCKPIT_LIBRARY_SOURCE, { id: COCKPIT_LIBRARY_SOURCE, label: '本机库', count: 1 });
      }
    }
    return [...map.values()].sort((a, b) => b.count - a.count);
  }, [allItems, normalizedDest]);

  const allDestCandidates = useMemo(() => {
    const map = new Map<string, Target>();
    for (const t of [...allMcpTargets, ...allSkillTargets]) {
      if (isSourceOnlyPlatform(t.platformKey)) continue;
      if (resolveAgentPlatformId(t.platformKey) !== normalizedDest) continue;
      if (!t.detected && !t.readError) continue;
      map.set(t.targetId, t);
    }
    return [...map.values()].sort((a, b) => Number(b.isDefaultInstance) - Number(a.isDefaultInstance));
  }, [allMcpTargets, allSkillTargets, normalizedDest]);

  const [sourceId, setSourceId] = useState<string>(() => sourceOptions[0]?.id ?? '');
  const [selectedDestIds, setSelectedDestIds] = useState<string[]>(() =>
    allDestCandidates.length > 0 ? [allDestCandidates[0].targetId] : [],
  );
  const [showDestPicker, setShowDestPicker] = useState(false);
  const [search, setSearch] = useState('');
  const [onlyMissing, setOnlyMissing] = useState(true);
  const [selectedUids, setSelectedUids] = useState<string[]>([]);
  const [replaceUids, setReplaceUids] = useState<Set<string>>(() => new Set());
  const [runResult, setRunResult] = useState<TransferRunResult | null>(null);
  const [running, setRunning] = useState(false);

  const destTargets = allDestCandidates.filter((t) => selectedDestIds.includes(t.targetId));
  const destSummary = summarizeDestinations(destTargets, columns) || destAgentLabel;

  const candidateItems = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return allItems.filter((item) => {
      if (item.origin !== 'user') return false;
      const inSource =
        sourceId === COCKPIT_LIBRARY_SOURCE
          ? Boolean(item.row.entry.inLibrary)
          : item.coveredAgents.some((c) => c.platformId === sourceId);
      if (!inSource) return false;
      if (onlyMissing && destTargets.length > 0) {
        const alreadyOnAllSelected = destTargets.every((t) => isActive(item.row.sites.get(t.targetId)));
        if (alreadyOnAllSelected) return false;
      }
      if (needle) {
        const hay = `${item.displayTitle} ${item.rawName} ${item.summary}`.toLowerCase();
        if (!hay.includes(needle)) return false;
      }
      return true;
    });
  }, [allItems, sourceId, onlyMissing, destTargets, search]);

  const selectedItems = useMemo(() => {
    const set = new Set(selectedUids);
    return allItems.filter((i) => set.has(i.uid));
  }, [allItems, selectedUids]);

  const sourceByUid = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of selectedItems) {
      if (sourceId === COCKPIT_LIBRARY_SOURCE) {
        map.set(item.uid, COCKPIT_LIBRARY_SOURCE);
      } else {
        const chip = item.coveredAgents.find((c) => c.platformId === sourceId);
        if (chip?.targetIds[0]) map.set(item.uid, chip.targetIds[0]);
      }
    }
    return map;
  }, [selectedItems, sourceId]);

  const plan = useMemo(
    () =>
      buildCapabilityTransferPlan({
        items: selectedItems,
        destinationTargets: destTargets,
        sourceByUid,
        replaceUids,
        allMcpTargets,
        allSkillTargets,
        targetLabelFn: targetLabel,
      }),
    [selectedItems, destTargets, sourceByUid, replaceUids, allMcpTargets, allSkillTargets],
  );

  const toggleDest = (id: string) => {
    setSelectedDestIds((prev) =>
      prev.includes(id)
        ? prev.length > 1
          ? prev.filter((x) => x !== id)
          : prev
        : [...prev, id],
    );
  };

  const toggleUid = (uid: string) => {
    setSelectedUids((prev) =>
      prev.includes(uid) ? prev.filter((x) => x !== uid) : [...prev, uid],
    );
  };

  const toggleReplace = (uid: string) => {
    setReplaceUids((prev) => {
      const next = new Set(prev);
      if (next.has(uid)) next.delete(uid);
      else next.add(uid);
      return next;
    });
  };

  const runApply = async () => {
    if (plan.actionableCount === 0) return;
    setRunning(true);
    try {
      const srcName = sourceOptions.find((s) => s.id === sourceId)?.label ?? '其他工具';
      const res = await executeTransferPlan({
        label: `从 ${srcName} 添加到 ${destSummary}`,
        destSummary,
        plan,
        allItems,
        columns,
        saveKind,
        onRefreshBoth,
      });
      setRunResult(res);
    } finally {
      setRunning(false);
    }
  };

  const handleRetry = async (entry: TransferPreviewEntry) => {
    setRunning(true);
    try {
      const retryRes = await executeTransferPlan({
        label: `重试：${entry.title} → ${entry.targetLabel}`,
        destSummary,
        plan,
        allItems,
        columns,
        saveKind,
        onRefreshBoth,
        onlyEntries: [entry],
      });
      setRunResult((prev) => {
        if (!prev) return retryRes;
        const updated = retryRes.items[0];
        if (!updated) return prev;
        return {
          ...prev,
          items: prev.items.map((it) => (it.key === updated.key ? updated : it)),
        };
      });
    } finally {
      setRunning(false);
    }
  };

  const handleRestore = async (snapshot: CapabilitySnapshot) => {
    setRunning(true);
    try {
      for (const b of snapshot.items) {
        if (b.kind === 'mcp') {
          if (b.existedBefore && b.sanitizedSpecBefore) {
            await saveKind('mcp', () =>
              api.syncMcp([
                {
                  serverId: b.entryId,
                  spec: { ...b.sanitizedSpecBefore!, disabled: !b.hadEnabledBefore },
                  targetIds: [b.targetId],
                },
              ]),
            );
          } else {
            await saveKind('mcp', () =>
              api.removeMcp({ serverId: b.entryId, targetIds: [b.targetId] }),
            );
          }
        } else if (!b.existedBefore) {
          await saveKind('skills', () =>
            api.removeSkill({ skillId: b.entryId, targetIds: [b.targetId] }),
          );
        }
      }
      await onRefreshBoth();
      onClose();
    } finally {
      setRunning(false);
    }
  };

  return (
    <ModalShell
      title={`从其他工具添加到 ${destSummary}`}
      wide
      busy={busy || running}
      error={error}
      onClose={onClose}
      footer={
        !runResult ? (
          <div className="ex-modal-foot-split">
            <span className="ex-evidence-text">
              仅本次添加。保留目标已有设置，来源账号授权和密钥不随配置复制。
            </span>
            <div className="ex-inline-actions">
              <button type="button" className="dt-btn" disabled={busy || running} onClick={onClose}>
                取消
              </button>
              <button
                type="button"
                className="dt-btn-primary"
                disabled={busy || running || plan.actionableCount === 0}
                onClick={() => void runApply()}
              >
                {running
                  ? '正在添加…'
                  : plan.replaceCount > 0
                    ? `向 ${destSummary} 写入 ${plan.actionableCount} 项`
                    : `向 ${destSummary} 添加 ${plan.actionableCount} 项`}
              </button>
            </div>
          </div>
        ) : undefined
      }
    >
      {runResult ? (
        <TransferResultView
          result={runResult}
          allMcpRows={allMcpRows}
          allSkillRows={allSkillRows}
          busy={busy || running}
          onRetryFailed={(entry) => void handleRetry(entry)}
          onRestoreSnapshot={(snap) => void handleRestore(snap)}
          onOpenUsage={onOpenUsage}
          onClose={onClose}
        />
      ) : sourceOptions.length === 0 ? (
        <div className="dt-row dt-row-note">
          <span>其他 AI 工具或本机库中暂无可复用的能力。</span>
        </div>
      ) : (
        <div className="ex-form-stack">
          {/* Explicit Target Client Row */}
          <div className="ex-route-bar">
            <div className="ex-inline-actions">
              <span className="dt-tag">来源</span>
              <strong>{sourceOptions.find((s) => s.id === sourceId)?.label ?? '—'}</strong>
              <span className="dt-row-desc">→</span>
              <span className="dt-tag">目标客户端</span>
              <strong>{destTargets.map((t) => targetLabel(t)).join('、')}</strong>
            </div>
            {allDestCandidates.length > 1 && (
              <button
                type="button"
                className="dt-btn-ghost ex-mini-btn"
                onClick={() => setShowDestPicker((v) => !v)}
              >
                {showDestPicker ? '收起目标' : '更换目标'}
              </button>
            )}
          </div>

          {showDestPicker && allDestCandidates.length > 1 && (
            <div className="ex-check-grid">
              {allDestCandidates.map((site) => {
                const checked = selectedDestIds.includes(site.targetId);
                return (
                  <label key={site.targetId} className="ex-check-chip">
                    <input
                      type="checkbox"
                      className="ex-checkbox"
                      checked={checked}
                      onChange={() => toggleDest(site.targetId)}
                    />
                    <span className="ex-chip-label">{targetLabel(site)}</span>
                    {!site.supportsSkills && <span className="dt-tag">仅 MCP</span>}
                  </label>
                );
              })}
            </div>
          )}

          <div className="ex-form-subhead">
            <span>选择来源工具</span>
            <label className="ex-inline-actions" style={{ fontWeight: 400, cursor: 'pointer' }}>
              <input
                type="checkbox"
                className="ex-checkbox"
                checked={onlyMissing}
                onChange={(e) => setOnlyMissing(e.currentTarget.checked)}
              />
              <span>仅看 {destSummary} 缺少的</span>
            </label>
          </div>

          <div className="ex-check-grid">
            {sourceOptions.map((opt) => (
              <button
                key={opt.id}
                type="button"
                className={`ex-check-chip${sourceId === opt.id ? ' is-selected-src' : ''}`}
                onClick={() => {
                  setSourceId(opt.id);
                  setSelectedUids([]);
                }}
              >
                {opt.id !== COCKPIT_LIBRARY_SOURCE &&
                  renderPlatformIcon(opt.id as PlatformId, 14)}
                <span className="ex-chip-label">{opt.label}</span>
                <span className="dt-tag">{opt.count}</span>
              </button>
            ))}
          </div>

          <div className="ex-search-form">
            <input
              type="search"
              className="ex-input"
              value={search}
              placeholder="筛选技能或 MCP 服务…"
              onChange={(e) => setSearch(e.target.value)}
            />
            <button
              type="button"
              className="dt-btn ex-mini-btn"
              onClick={() => setSelectedUids(candidateItems.map((i) => i.uid))}
            >
              全选当前
            </button>
            <button
              type="button"
              className="dt-btn-ghost ex-mini-btn"
              onClick={() => setSelectedUids([])}
            >
              清空
            </button>
          </div>

          <div className="dt-group ex-remote-list">
            {candidateItems.length === 0 ? (
              <div className="dt-row dt-row-note">
                <span>当前筛选下没有可添加条目。</span>
              </div>
            ) : (
              candidateItems.map((item) => {
                const checked = selectedUids.includes(item.uid);
                return (
                  <label key={item.uid} className="ex-pick-row">
                    <input
                      type="checkbox"
                      className="ex-checkbox"
                      checked={checked}
                      onChange={() => toggleUid(item.uid)}
                    />
                    <div className="dt-row-info">
                      <div className="ex-title-line">
                        <span className="dt-row-label">{item.displayTitle}</span>
                        {item.zhTitle && item.zhTitle !== item.rawName && (
                          <span className="ex-raw-name">{item.rawName}</span>
                        )}
                        <span className="dt-tag">{item.kind === 'mcp' ? 'MCP' : '技能'}</span>
                      </div>
                      <span className="dt-row-desc">{item.summary}</span>
                    </div>
                  </label>
                );
              })
            )}
          </div>

          {selectedItems.length > 0 && (
            <TransferPreviewTable
              plan={plan}
              selectedItemCount={selectedItems.length}
              destSummaryLabel={destSummary}
              replaceUids={replaceUids}
              onToggleReplace={toggleReplace}
            />
          )}
        </div>
      )}
    </ModalShell>
  );
}

/* ==================== 4. Native Deploy / Add-to-Other-Tools Modal ==================== */

export function NativeDeployModal({
  items,
  allItems,
  initialTargetIds = [],
  replace = false,
  sourceTargetId,
  allMcpTargets,
  allSkillTargets,
  allMcpRows,
  allSkillRows,
  columns,
  busy,
  error,
  saveKind,
  onRefreshBoth,
  onOpenUsage,
  onClose,
  onApplied,
}: {
  items: CapabilityItem[];
  allItems: CapabilityItem[];
  initialTargetIds?: string[];
  replace?: boolean;
  sourceTargetId?: string;
  allMcpTargets: Target[];
  allSkillTargets: Target[];
  allMcpRows: Row[];
  allSkillRows: Row[];
  columns: Column[];
  busy: boolean;
  error: string;
  saveKind: (kind: Kind, run: Parameters<Save>[0], inDialog?: boolean) => Promise<boolean>;
  onRefreshBoth: () => Promise<void>;
  onOpenUsage?: (uid: string) => void;
  onClose: () => void;
  onApplied?: () => void;
}) {
  const targetLabel = (t: Target) => formatTargetLabel(t, columns);
  const allTargetsMerged = useMemo(() => {
    const map = new Map<string, Target>();
    for (const t of [...allMcpTargets, ...allSkillTargets]) {
      if (isSourceOnlyPlatform(t.platformKey)) continue;
      if (!t.detected && !t.readError) continue;
      map.set(t.targetId, t);
    }
    return [...map.values()];
  }, [allMcpTargets, allSkillTargets]);

  const writableTargets = useMemo(
    () =>
      allTargetsMerged.filter((t) =>
        items.some((i) =>
          i.kind === 'mcp'
            ? t.supportsMcp && !t.mcpReadOnly
            : t.supportsSkills && !t.skillsReadOnly,
        ),
      ),
    [allTargetsMerged, items],
  );

  const alreadyTargets = useMemo(() => {
    if (replace) return [];
    return writableTargets.filter(
      (site) =>
        items.length > 0 &&
        items.every((it) => isActive(it.row.sites.get(site.targetId))),
    );
  }, [writableTargets, items, replace]);

  const alreadyIdSet = useMemo(() => new Set(alreadyTargets.map((t) => t.targetId)), [alreadyTargets]);
  const selectableTargets = writableTargets.filter((t) => !alreadyIdSet.has(t.targetId));

  const singleItem = items.length === 1 ? items[0] : null;
  const [selectedSource, setSelectedSource] = useState<string>(() => sourceTargetId || '');
  const [selectedIds, setSelectedIds] = useState<string[]>(() =>
    initialTargetIds.filter((id) => !alreadyIdSet.has(id)),
  );
  const [showAlready, setShowAlready] = useState(false);
  const [replaceUids, setReplaceUids] = useState<Set<string>>(() =>
    replace ? new Set(items.map((i) => i.uid)) : new Set(),
  );
  const [runResult, setRunResult] = useState<TransferRunResult | null>(null);
  const [running, setRunning] = useState(false);

  const destTargets = selectableTargets.filter((t) => selectedIds.includes(t.targetId));
  const destSummary = summarizeDestinations(destTargets, columns);

  const sourceByUid = useMemo(() => {
    const map = new Map<string, string>();
    if (singleItem && selectedSource) map.set(singleItem.uid, selectedSource);
    return map;
  }, [singleItem, selectedSource]);

  const plan = useMemo(
    () =>
      buildCapabilityTransferPlan({
        items,
        destinationTargets: destTargets,
        sourceByUid,
        replaceUids,
        allMcpTargets,
        allSkillTargets,
        targetLabelFn: targetLabel,
      }),
    [items, destTargets, sourceByUid, replaceUids, allMcpTargets, allSkillTargets],
  );

  const sourceCandidates =
    replace && singleItem && singleItem.kind === 'mcp' && 'serverId' in singleItem.row.entry
      ? [
          ...(singleItem.row.entry.inLibrary
            ? [{ id: COCKPIT_LIBRARY_SOURCE, label: '本机库标准配置' }]
            : []),
          ...singleItem.row.entry.placements.map((p) => {
            const site = allMcpTargets.find((x) => x.targetId === p.targetId);
            return { id: p.targetId, label: site ? targetLabel(site) : p.targetId };
          }),
        ]
      : [];

  const toggleTarget = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const toggleReplace = (uid: string) => {
    setReplaceUids((prev) => {
      const next = new Set(prev);
      if (next.has(uid)) next.delete(uid);
      else next.add(uid);
      return next;
    });
  };

  const apply = async () => {
    if (plan.actionableCount === 0) return;
    setRunning(true);
    try {
      const res = await executeTransferPlan({
        label: `添加到 ${destSummary}（${items.length} 项）`,
        destSummary,
        plan,
        allItems,
        columns,
        saveKind,
        onRefreshBoth,
      });
      setRunResult(res);
      onApplied?.();
    } finally {
      setRunning(false);
    }
  };

  const handleRetry = async (entry: TransferPreviewEntry) => {
    setRunning(true);
    try {
      const retryRes = await executeTransferPlan({
        label: `重试：${entry.title} → ${entry.targetLabel}`,
        destSummary,
        plan,
        allItems,
        columns,
        saveKind,
        onRefreshBoth,
        onlyEntries: [entry],
      });
      setRunResult((prev) => {
        if (!prev) return retryRes;
        const updated = retryRes.items[0];
        if (!updated) return prev;
        return {
          ...prev,
          items: prev.items.map((it) => (it.key === updated.key ? updated : it)),
        };
      });
    } finally {
      setRunning(false);
    }
  };

  const handleRestore = async (snapshot: CapabilitySnapshot) => {
    setRunning(true);
    try {
      for (const b of snapshot.items) {
        if (b.kind === 'mcp') {
          if (b.existedBefore && b.sanitizedSpecBefore) {
            await saveKind('mcp', () =>
              api.syncMcp([
                {
                  serverId: b.entryId,
                  spec: { ...b.sanitizedSpecBefore!, disabled: !b.hadEnabledBefore },
                  targetIds: [b.targetId],
                },
              ]),
            );
          } else {
            await saveKind('mcp', () =>
              api.removeMcp({ serverId: b.entryId, targetIds: [b.targetId] }),
            );
          }
        } else if (!b.existedBefore) {
          await saveKind('skills', () =>
            api.removeSkill({ skillId: b.entryId, targetIds: [b.targetId] }),
          );
        }
      }
      await onRefreshBoth();
      onClose();
    } finally {
      setRunning(false);
    }
  };

  return (
    <ModalShell
      title={`${replace ? '查看差异并同步' : '添加到其他工具'}（${items.length} 项）`}
      wide
      busy={busy || running}
      error={error}
      onClose={onClose}
      footer={
        !runResult ? (
          <div className="ex-modal-foot-split">
            <span className="ex-evidence-text">
              仅本次添加。保留目标已有设置，密钥不随配置复制。
            </span>
            <div className="ex-inline-actions">
              <button type="button" className="dt-btn" disabled={busy || running} onClick={onClose}>
                取消
              </button>
              <button
                type="button"
                className="dt-btn-primary"
                disabled={busy || running || plan.actionableCount === 0}
                onClick={() => void apply()}
              >
                {running
                  ? '正在添加…'
                  : plan.actionableCount === 0
                    ? '选择目标后添加'
                    : `向 ${destSummary} 添加 ${plan.actionableCount} 项`}
              </button>
            </div>
          </div>
        ) : undefined
      }
    >
      {runResult ? (
        <TransferResultView
          result={runResult}
          allMcpRows={allMcpRows}
          allSkillRows={allSkillRows}
          busy={busy || running}
          onRetryFailed={(entry) => void handleRetry(entry)}
          onRestoreSnapshot={(snap) => void handleRestore(snap)}
          onOpenUsage={onOpenUsage}
          onClose={onClose}
        />
      ) : (
        <div className="ex-form-stack">
          {sourceCandidates.length > 1 && (
            <div className="ex-field">
              <span>选择基准版本（默认保留目标现有配置，勾选开关才替换）</span>
              <div className="ex-source-list">
                {sourceCandidates.map((cand) => (
                  <label key={cand.id} className="ex-source-opt">
                    <input
                      type="radio"
                      name="deploySource"
                      checked={(selectedSource || sourceCandidates[0].id) === cand.id}
                      onChange={() => setSelectedSource(cand.id)}
                    />
                    <span className="dt-row-label">{cand.label}</span>
                  </label>
                ))}
              </div>
            </div>
          )}

          {/* Collapsed strip for already-installed tools (reduces disabled checkbox clutter) */}
          {alreadyTargets.length > 0 && (
            <div className="ex-already-summary">
              <button
                type="button"
                className="ex-already-toggle"
                onClick={() => setShowAlready((v) => !v)}
              >
                <span className="ex-inline-actions">
                  <CheckCircle2 size={13} style={{ color: 'var(--dt-ok)' }} />
                  <strong>已添加到 {alreadyTargets.length} 个客户端</strong>
                  {!showAlready && (
                    <span className="dt-row-desc">
                      {alreadyTargets.map((t) => targetLabel(t)).join('、')}
                    </span>
                  )}
                </span>
                {showAlready ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
              </button>
              {showAlready && (
                <div className="ex-already-list">
                  {alreadyTargets.map((t) => (
                    <span key={t.targetId} className="dt-tag">
                      {targetLabel(t)}
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="ex-form-subhead">
            <span>选择要新增的目标工具</span>
            {selectableTargets.length > 1 && (
              <div className="ex-inline-actions">
                <button
                  type="button"
                  className="dt-btn-ghost ex-mini-btn"
                  onClick={() => setSelectedIds(selectableTargets.map((t) => t.targetId))}
                >
                  全选
                </button>
                <button
                  type="button"
                  className="dt-btn-ghost ex-mini-btn"
                  disabled={selectedIds.length === 0}
                  onClick={() => setSelectedIds([])}
                >
                  清空
                </button>
              </div>
            )}
          </div>

          {selectableTargets.length === 0 ? (
            <div className="dt-row dt-row-note">
              <span>所有可写 AI 工具都已包含所选内容。</span>
            </div>
          ) : (
            <div className="ex-check-grid">
              {selectableTargets.map((site) => {
                const count = items.filter((it) => isActive(it.row.sites.get(site.targetId))).length;
                const partially = !replace && items.length > 1 && count > 0 && count < items.length;
                const checked = selectedIds.includes(site.targetId);
                return (
                  <label key={site.targetId} className="ex-check-chip">
                    <input
                      type="checkbox"
                      className="ex-checkbox"
                      checked={checked}
                      onChange={() => toggleTarget(site.targetId)}
                    />
                    {renderPlatformIcon(resolveAgentPlatformId(site.platformKey) as PlatformId, 14)}
                    <span className="ex-chip-label">{targetLabel(site)}</span>
                    {partially && (
                      <span className="dt-tag">
                        已有 {count}/{items.length}
                      </span>
                    )}
                  </label>
                );
              })}
            </div>
          )}

          {destTargets.length > 0 && (
            <TransferPreviewTable
              plan={plan}
              selectedItemCount={items.length}
              destSummaryLabel={destSummary}
              replaceUids={replaceUids}
              onToggleReplace={toggleReplace}
            />
          )}
        </div>
      )}
    </ModalShell>
  );
}

/* ==================== 5. Native Remove Confirm Modal ==================== */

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
  const label = site ? formatTargetLabel(site, columns) : '本机库';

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
      title={site ? `从 ${label} 移除「${row.title}」` : `从本机库删除「${row.title}」`}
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
          ? `将从 ${label} 移除该${isMcp ? ' MCP 服务配置' : '技能目录'}；本机库和其他 AI 工具的独立副本不受影响。`
          : `将从本机库删除该${isMcp ? ' MCP 服务定义' : '技能副本'}，已添加到各个 AI 工具的现有配置不会被自动删除。`}
      </p>
      {impacted.length > 1 && (
        <div className="dm-warn-box">
          <AlertTriangle size={14} />
          <span>
            共享目录提示：此操作会联动影响{' '}
            {impacted.map((t) => formatTargetLabel(t, columns)).join('、')}。
          </span>
        </div>
      )}
    </ModalShell>
  );
}
