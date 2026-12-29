import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronRight, FlaskConical, Plus, Trash2 } from 'lucide-react';
import {
  DLP_ACTION_LABELS,
  DLP_CATEGORIES,
  DLP_TIER_META,
  normalizeLegacyDlpAction,
  type DlpAction,
  type DlpCategoryId,
} from '../../services/privacyDlpService';
import {
  addDlpAllowlist,
  clearDlpAllowlist,
  getDlpPolicy,
  isTauriRuntime,
  removeDlpAllowlist,
  saveDlpPolicy,
  type DlpAllowlistEntry,
  type DlpPolicyConfig,
  type HookHealthReport,
  type HookSelfTestResult,
} from '../../services/privacyShieldService';
import { useSelfPrivacyStore } from '../../stores/useSelfPrivacyStore';
import { usePrivacyAuditStore } from '../../stores/usePrivacyAuditStore';

interface DlpGuardTabProps {
  hookHealth?: HookHealthReport | null;
  hookTestResult?: HookSelfTestResult | null;
  busyKey?: string | null;
  onRequestHookPlan?: () => void;
  onTestHook?: () => void;
  onNotice?: (text: string, error?: boolean) => void;
}

const CATEGORY_LABEL_MAP = new Map<string, string>(
  DLP_CATEGORIES.map((c) => [c.id, c.label]),
);

function buildNormalizedActions(
  raw: Record<string, string> | undefined,
): Record<DlpCategoryId, DlpAction> {
  const out = {} as Record<DlpCategoryId, DlpAction>;
  for (const cat of DLP_CATEGORIES) {
    out[cat.id] = normalizeLegacyDlpAction(raw?.[cat.id] ?? cat.defaultAction);
  }
  return out;
}

export function DlpGuardTab({
  hookHealth,
  hookTestResult,
  busyKey,
  onRequestHookPlan,
  onTestHook,
  onNotice,
}: DlpGuardTabProps) {
  const storeActions = useSelfPrivacyStore((s) => s.dlpCategoryActions);
  const setStoreDlpAction = useSelfPrivacyStore((s) => s.setDlpAction);
  const addEvent = usePrivacyAuditStore((s) => s.addEvent);

  const [appliedPolicy, setAppliedPolicy] = useState<DlpPolicyConfig>(() => ({
    version: 2,
    categoryActions: buildNormalizedActions(storeActions),
    allowlist: [],
    updatedAt: 0,
    migratedFromRedact: false,
  }));
  const [draftActions, setDraftActions] = useState<Record<DlpCategoryId, DlpAction>>(() =>
    buildNormalizedActions(storeActions),
  );
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [allowlistOpen, setAllowlistOpen] = useState(false);

  // Default to a specific category (never "all categories" by default)
  const [newCategory, setNewCategory] = useState<DlpCategoryId>('api_key_jwt');
  const [newSnippet, setNewSnippet] = useState('');
  const [newNote, setNewNote] = useState('');
  const [newTtlDays, setNewTtlDays] = useState<number>(30);

  const tauriLive = isTauriRuntime();
  const isBusy = saving || busyKey !== null;

  useEffect(() => {
    let active = true;
    void getDlpPolicy()
      .then((loaded) => {
        if (!active) return;
        const normalized = buildNormalizedActions(loaded.categoryActions);
        setAppliedPolicy({ ...loaded, categoryActions: normalized });
        setDraftActions(normalized);
        if (tauriLive) {
          DLP_CATEGORIES.forEach((c) => setStoreDlpAction(c.id, normalized[c.id]));
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tauriLive]);

  const appliedActions = useMemo(
    () => buildNormalizedActions(appliedPolicy.categoryActions),
    [appliedPolicy.categoryActions],
  );

  const isDirty = useMemo(
    () => DLP_CATEGORIES.some((c) => draftActions[c.id] !== appliedActions[c.id]),
    [appliedActions, draftActions],
  );

  const anyWarnEnabled = useMemo(
    () => DLP_CATEGORIES.some((c) => draftActions[c.id] === 'warn'),
    [draftActions],
  );

  const hookRegistered = Boolean(
    hookHealth?.scriptInstalled && (hookHealth.claudeHookRegistered || hookHealth.codexHookRegistered),
  );

  const handleDraftChange = (categoryId: DlpCategoryId, nextAction: DlpAction) => {
    setSaveError(null);
    setDraftActions((prev) => ({
      ...prev,
      [categoryId]: nextAction,
    }));
  };

  const handleDiscardDraft = () => {
    setDraftActions(appliedActions);
    setSaveError(null);
  };

  const handleSaveRules = async () => {
    if (!tauriLive) {
      onNotice?.('未连接桌面端，规则仅在当前会话草稿中预览，未写入本机。', true);
      return;
    }
    setSaving(true);
    setSaveError(null);
    const nextPolicy: DlpPolicyConfig = {
      ...appliedPolicy,
      version: 2,
      categoryActions: { ...draftActions },
    };
    try {
      const saved = await saveDlpPolicy(nextPolicy);
      const norm = buildNormalizedActions(saved.categoryActions);
      setAppliedPolicy({ ...saved, categoryActions: norm });
      setDraftActions(norm);
      DLP_CATEGORIES.forEach((c) => setStoreDlpAction(c.id, norm[c.id]));
      addEvent({
        module: 'dlp',
        action: '保存 8 类防泄密规则',
        resultStatus: 'configured',
        summary: '已写入本地 dlp-policy.json；如有客户端已完成验证，请按提示重新复测。',
      });
      onNotice?.('已保存 8 类规则。若规则发生变动，请回到「防护概览」重新确认客户端验证。');
    } catch (err) {
      // NEVER display failed draft as applied! Keep appliedPolicy intact.
      const msg = String(err);
      setSaveError(msg);
      onNotice?.(`保存规则失败：${msg}（仍以旧生效版本为准）`, true);
    } finally {
      setSaving(false);
    }
  };

  const handleAddAllowlist = async (e: React.FormEvent) => {
    e.preventDefault();
    const raw = newSnippet.trim();
    if (!raw) {
      onNotice?.('请先输入被误拦的测试片段。', true);
      return;
    }
    setNewSnippet('');
    const remark = newNote.trim();
    setNewNote('');

    if (!tauriLive) {
      onNotice?.('未连接桌面端，无法保存全局例外。', true);
      return;
    }

    setSaving(true);
    try {
      const saved = await addDlpAllowlist(
        newCategory,
        raw,
        remark || undefined,
        newTtlDays > 0 ? newTtlDays : null,
      );
      setAppliedPolicy(saved);
      addEvent({
        module: 'dlp',
        action: '新增全局防泄密例外',
        resultStatus: 'configured',
        summary: `类别：${CATEGORY_LABEL_MAP.get(newCategory) ?? newCategory}（全局生效；保存摘要指纹、类别、备注与到期时间）。`,
      });
      onNotice?.('已添加全局例外（未保存原始片段）。');
    } catch (err) {
      onNotice?.(`添加例外失败：${String(err)}`, true);
    } finally {
      setSaving(false);
    }
  };

  const handleRemoveAllowlist = async (fp: string) => {
    if (!tauriLive) return;
    setSaving(true);
    try {
      const saved = await removeDlpAllowlist(fp);
      setAppliedPolicy(saved);
      onNotice?.('已撤销该例外。');
    } catch (err) {
      onNotice?.(`撤销失败：${String(err)}`, true);
    } finally {
      setSaving(false);
    }
  };

  const handleClearAllowlist = async () => {
    if (!tauriLive) return;
    setSaving(true);
    try {
      const saved = await clearDlpAllowlist();
      setAppliedPolicy(saved);
      onNotice?.('已清空全部例外。');
    } catch (err) {
      onNotice?.(`清空失败：${String(err)}`, true);
    } finally {
      setSaving(false);
    }
  };

  const formatExpiry = (entry: DlpAllowlistEntry) => {
    if (!entry.expiresAt) return '长期有效';
    const d = new Date(entry.expiresAt * 1000);
    if (d.getTime() < Date.now()) return '已过期';
    return `到期 ${d.toLocaleDateString()}`;
  };

  return (
    <div className="ps-stack">
      {/* Legacy Migration Disclosure Banner */}
      {appliedPolicy.migratedFromRedact && (
        <div className="ps-inline-feedback is-warning" role="status">
          <AlertTriangle size={14} />
          <span>
            已将旧版「建议脱敏 / 一般提示」迁移为「提示并放行」（原脚本并不会自动改写原文，原文仍会被发送）；如需阻止提交请改为「拦截发送」并保存。
          </span>
        </div>
      )}

      {/* Top Draft / Applied Hero Bar */}
      <section className={`dt-group ps-hero${isDirty || saveError ? ' is-warn' : ''}`}>
        <div className="ps-hero-copy">
          <div className="ps-hero-title">
            {saveError
              ? '保存失败，仍以旧生效规则为准'
              : isDirty
                ? '正在编辑全局规则草稿'
                : '全局 8 类防泄密规则'}
          </div>
          <div className="ps-hero-desc">
            {saveError
              ? `错误原因：${saveError}。下方草稿尚未应用。`
              : isDirty
                ? '草稿尚未应用；保存后将影响共用这套规则的已接入客户端。'
                : '这页只管提交消息时的行为。拦截仅覆盖已接入且生效的消息提交入口。'}
          </div>
        </div>
        <div className="ps-btn-row">
          {isDirty && (
            <button type="button" className="dt-btn" disabled={saving} onClick={handleDiscardDraft}>
              放弃草稿
            </button>
          )}
          <button
            type="button"
            className={isDirty ? 'dt-btn-primary' : 'dt-btn'}
            disabled={!tauriLive || saving || !isDirty}
            onClick={() => void handleSaveRules()}
          >
            {saving ? '保存中…' : isDirty ? '保存规则改动' : '已是生效版本'}
          </button>
        </div>
      </section>

      {/* 8-Category Rule Table (strictly 3 real actions) */}
      <section className="dt-group">
        <div className="ps-card-head ps-pad-head">
          <div className="ps-card-head-left">
            <span className="ps-card-title">消息中的敏感信息 · 8 类</span>
            <span className={`ps-badge ${isDirty ? 'is-warning' : 'is-info'}`}>
              {isDirty ? '草稿尚未应用' : tauriLive ? '已读回生效值' : '未连接桌面端'}
            </span>
          </div>
          <div className="ps-btn-row">
            {onTestHook && (
              <button
                type="button"
                className="dt-btn-ghost"
                disabled={!tauriLive || !hookHealth?.scriptInstalled || isBusy}
                onClick={onTestHook}
              >
                <FlaskConical size={13} />
                <span>{busyKey === 'test-hook' ? '演练中…' : '用合成样例试一下'}</span>
              </button>
            )}
            {onRequestHookPlan && !hookRegistered && tauriLive && (
              <button type="button" className="dt-btn" onClick={onRequestHookPlan}>
                预览接入客户端
              </button>
            )}
          </div>
        </div>

        <div className="ps-policy-table">
          {DLP_CATEGORIES.map((cat) => {
            const tMeta = DLP_TIER_META[cat.tier];
            const draftVal = draftActions[cat.id];
            const appliedVal = appliedActions[cat.id];
            const changed = draftVal !== appliedVal;
            return (
              <div key={cat.id} className="dt-row ps-rule-row">
                <div className="dt-row-info">
                  <span className="dt-row-label" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <span>{cat.label}</span>
                    <span className={`ps-badge is-${tMeta.tone}`}>{tMeta.label}</span>
                    {changed && (
                      <span className="ps-badge is-warning">
                        生效中：{DLP_ACTION_LABELS[appliedVal]}
                      </span>
                    )}
                  </span>
                  <span className="dt-row-desc">{cat.description}</span>
                </div>
                <select
                  className="dt-select"
                  aria-label={`${cat.label} 处理策略`}
                  disabled={saving}
                  value={draftVal}
                  onChange={(e) => handleDraftChange(cat.id, e.target.value as DlpAction)}
                >
                  {(['block', 'warn', 'off'] as DlpAction[]).map((act) => (
                    <option key={act} value={act}>
                      {DLP_ACTION_LABELS[act]}
                    </option>
                  ))}
                </select>
              </div>
            );
          })}
        </div>

        {anyWarnEnabled && (
          <div className="ps-rule-footnote">
            <AlertTriangle size={13} style={{ color: 'var(--dt-warn)', flexShrink: 0 }} />
            <span>
              “提示并放行”会发送原文，客户端可能不显示提示。需要阻止提交的内容请选择“拦截发送”。
            </span>
          </div>
        )}
      </section>

      {hookTestResult && (
        <div
          className={`ps-inline-feedback ${hookTestResult.blocked ? 'is-info' : 'is-warning'}`}
          role="status"
        >
          <FlaskConical size={14} />
          <span>
            {hookTestResult.message}（仅测试本地脚本；客户端实际是否拦截仍需独立验证。）
          </span>
        </div>
      )}

      {/* Collapsible Exceptions & Expiry */}
      <section className="dt-group">
        <button
          type="button"
          className="ps-collapse-bar"
          aria-expanded={allowlistOpen}
          onClick={() => setAllowlistOpen((v) => !v)}
        >
          <span className="ps-card-head-left">
            {allowlistOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            <span className="ps-card-title">管理例外与到期时间</span>
            <span className="ps-badge is-muted">{appliedPolicy.allowlist.length} 项</span>
          </span>
          <span className="ps-card-meta">规则仅覆盖已接入的消息提交入口 · 当前例外全局生效</span>
        </button>

        {allowlistOpen && (
          <div className="ps-overview-detail">
            <p className="ps-muted-text">
              当前后端仅支持<strong>全局例外</strong>（对共用同一规则文件的所有客户端生效）。记录仅保存摘要指纹、类别、到期时间与备注，绝不记录原始片段。建议不要把真实生产凭据粘贴到这里。
            </p>

            <form className="ps-allowlist-form" onSubmit={(e) => void handleAddAllowlist(e)}>
              <select
                className="dt-select"
                aria-label="例外类别"
                value={newCategory}
                onChange={(e) => setNewCategory(e.target.value as DlpCategoryId)}
              >
                {DLP_CATEGORIES.map((cat) => (
                  <option key={cat.id} value={cat.id}>
                    {cat.label}
                  </option>
                ))}
              </select>
              <input
                type="text"
                className="dt-input dt-input-mono ps-allowlist-input"
                aria-label="误报测试片段"
                value={newSnippet}
                onChange={(e) => setNewSnippet(e.target.value)}
                placeholder="输入误报的测试片段（提交后立刻转为指纹）"
                autoComplete="off"
              />
              <select
                className="dt-select"
                aria-label="例外有效期"
                value={String(newTtlDays)}
                onChange={(e) => setNewTtlDays(Number(e.target.value))}
              >
                <option value="7">7 天后过期</option>
                <option value="30">30 天后过期</option>
                <option value="90">90 天后过期</option>
                <option value="0">长期有效</option>
              </select>
              <input
                type="text"
                className="dt-input ps-allowlist-note"
                aria-label="备注"
                value={newNote}
                onChange={(e) => setNewNote(e.target.value)}
                placeholder="备注（勿填敏感词）"
              />
              <button
                type="submit"
                className="dt-btn-primary"
                disabled={!tauriLive || saving || !newSnippet.trim()}
              >
                <Plus size={13} />
                <span>添加例外</span>
              </button>
            </form>

            {appliedPolicy.allowlist.length > 0 ? (
              <div className="ps-allowlist-list">
                <div className="ps-card-head">
                  <span className="ps-card-meta">共 {appliedPolicy.allowlist.length} 项全局例外</span>
                  <button
                    type="button"
                    className="dt-btn-ghost"
                    disabled={saving}
                    onClick={() => void handleClearAllowlist()}
                  >
                    <Trash2 size={12} />
                    <span>清空全部</span>
                  </button>
                </div>
                {appliedPolicy.allowlist.map((entry) => (
                  <div key={entry.fingerprint} className="ps-allowlist-row">
                    <span className="dt-tag">
                      {CATEGORY_LABEL_MAP.get(entry.categoryId) ?? entry.categoryId}
                    </span>
                    <span className="ps-allowlist-label">{entry.label}</span>
                    <span className="ps-card-meta">{formatExpiry(entry)}</span>
                    <code className="dt-row-mono ps-allowlist-fp">{entry.fingerprint}</code>
                    <button
                      type="button"
                      className="dt-btn-ghost"
                      disabled={saving}
                      onClick={() => void handleRemoveAllowlist(entry.fingerprint)}
                    >
                      撤销
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <div className="ps-card-meta">暂无例外记录。</div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
