import { useEffect, useState } from 'react';
import { AlertTriangle, CircleCheck, Plus, ShieldCheck, Trash2 } from 'lucide-react';
import {
  DLP_ACTION_LABELS,
  DLP_CATEGORIES,
  DLP_TIER_META,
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
  onInstallHooks?: () => void;
  onTestHook?: () => void;
  onNotice?: (text: string, error?: boolean) => void;
}

const CATEGORY_LABEL_MAP = new Map<string, string>(
  DLP_CATEGORIES.map((c) => [c.id, c.label]),
);

function localQuickFingerprint(categoryId: string, raw: string): string {
  const input = `${categoryId}::${raw.trim()}`;
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `fp_${(h >>> 0).toString(16)}`;
}

function maskSnippetLocal(raw: string): string {
  const t = raw.trim();
  if (t.length <= 8) return '****';
  return `${t.slice(0, 4)}••••${t.slice(-4)}`;
}

export function DlpGuardTab({
  hookHealth,
  hookTestResult,
  busyKey,
  onInstallHooks,
  onTestHook,
  onNotice,
}: DlpGuardTabProps) {
  const storeActions = useSelfPrivacyStore((s) => s.dlpCategoryActions);
  const setStoreDlpAction = useSelfPrivacyStore((s) => s.setDlpAction);
  const addEvent = usePrivacyAuditStore((s) => s.addEvent);

  const [policy, setPolicy] = useState<DlpPolicyConfig>(() => ({
    version: 1,
    categoryActions: { ...storeActions },
    allowlist: [],
    updatedAt: 0,
  }));
  const [saving, setSaving] = useState(false);

  const [newCategory, setNewCategory] = useState<string>('any');
  const [newSnippet, setNewSnippet] = useState('');
  const [newNote, setNewNote] = useState('');

  const tauriLive = isTauriRuntime();
  const isBusy = saving || busyKey !== null;

  useEffect(() => {
    let active = true;
    void getDlpPolicy()
      .then((loaded) => {
        if (!active) return;
        setPolicy(loaded);
        if (tauriLive) {
          Object.entries(loaded.categoryActions).forEach(([k, v]) => {
            if (CATEGORY_LABEL_MAP.has(k)) {
              setStoreDlpAction(k as DlpCategoryId, v);
            }
          });
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tauriLive]);

  const hookInstalled = Boolean(
    hookHealth?.scriptInstalled && (hookHealth.claudeHookRegistered || hookHealth.codexHookRegistered),
  );

  const handleActionChange = async (categoryId: DlpCategoryId, nextAction: DlpAction) => {
    const nextPolicy: DlpPolicyConfig = {
      ...policy,
      categoryActions: {
        ...policy.categoryActions,
        [categoryId]: nextAction,
      },
    };
    setPolicy(nextPolicy);
    setStoreDlpAction(categoryId, nextAction);

    if (!tauriLive) {
      onNotice?.('浏览器预览模式：规则仅暂存当前会话。');
      return;
    }

    setSaving(true);
    try {
      const saved = await saveDlpPolicy(nextPolicy);
      setPolicy(saved);
      addEvent({
        module: 'dlp',
        action: `调整规则「${CATEGORY_LABEL_MAP.get(categoryId) ?? categoryId}」为${DLP_ACTION_LABELS[nextAction]}`,
        resultStatus: 'configured',
        summary: '已写入本地 dlp-policy.json，发送前门卫即时生效。',
      });
    } catch (err) {
      onNotice?.(`保存规则失败：${String(err)}`, true);
    } finally {
      setSaving(false);
    }
  };

  const handleAddAllowlist = async (e: React.FormEvent) => {
    e.preventDefault();
    const raw = newSnippet.trim();
    if (!raw) {
      onNotice?.('请先输入被误拦的测试片段或假密钥。', true);
      return;
    }

    // Clear raw text from input state immediately upon submission.
    setNewSnippet('');
    const remark = newNote.trim();
    setNewNote('');

    if (!tauriLive) {
      const fp = localQuickFingerprint(newCategory, raw);
      const entry: DlpAllowlistEntry = {
        fingerprint: fp,
        categoryId: newCategory,
        label: remark || maskSnippetLocal(raw),
        addedAt: Math.floor(Date.now() / 1000),
      };
      setPolicy((prev) => ({
        ...prev,
        allowlist: prev.allowlist.some((x) => x.fingerprint === fp)
          ? prev.allowlist
          : [entry, ...prev.allowlist],
      }));
      onNotice?.('预览模式：已转为不可逆指纹加入当前会话白名单（未保存原文）。');
      return;
    }

    setSaving(true);
    try {
      const saved = await addDlpAllowlist(newCategory, raw, remark || undefined);
      setPolicy(saved);
      addEvent({
        module: 'dlp',
        action: '新增误报白名单指纹',
        resultStatus: 'configured',
        summary: `类别：${CATEGORY_LABEL_MAP.get(newCategory) ?? '全部类别'}（仅保存不可逆 SHA-256 指纹，未存原文）。`,
      });
      onNotice?.('已转为不可逆指纹加入白名单，不会保存任何原文。');
    } catch (err) {
      onNotice?.(`加入白名单失败：${String(err)}`, true);
    } finally {
      setSaving(false);
    }
  };

  const handleRemoveAllowlist = async (fp: string) => {
    if (!tauriLive) {
      setPolicy((prev) => ({
        ...prev,
        allowlist: prev.allowlist.filter((x) => x.fingerprint !== fp),
      }));
      return;
    }
    setSaving(true);
    try {
      const saved = await removeDlpAllowlist(fp);
      setPolicy(saved);
      onNotice?.('已从误报白名单移除。');
    } catch (err) {
      onNotice?.(`移除失败：${String(err)}`, true);
    } finally {
      setSaving(false);
    }
  };

  const handleClearAllowlist = async () => {
    if (!tauriLive) {
      setPolicy((prev) => ({ ...prev, allowlist: [] }));
      return;
    }
    setSaving(true);
    try {
      const saved = await clearDlpAllowlist();
      setPolicy(saved);
      addEvent({
        module: 'dlp',
        action: '清空误报白名单',
        resultStatus: 'configured',
        summary: '已清空所有误报指纹。',
      });
      onNotice?.('已清空误报白名单。');
    } catch (err) {
      onNotice?.(`清空失败：${String(err)}`, true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="ps-stack">
      {/* Compact Status Strip tied directly to the Pre-Send Hook */}
      <section className="dt-group ps-compact-intro">
        <div className="ps-compact-intro-left">
          <ShieldCheck size={16} style={{ color: 'var(--dt-ok)', flexShrink: 0 }} />
          <span>
            以下 8 类规则与误报白名单会直接驱动发送前门卫，发消息给 Claude Code / Codex 时自动拦截。
          </span>
        </div>
        <div className="ps-btn-row">
          <span className={`ps-badge ${hookInstalled ? 'is-safe' : 'is-muted'}`}>
            {!tauriLive ? '需桌面端' : hookInstalled ? '发前门卫已装' : '发前门卫未装'}
          </span>
          {onTestHook && (
            <button
              type="button"
              className="dt-btn"
              disabled={!tauriLive || !hookHealth?.scriptInstalled || isBusy}
              onClick={onTestHook}
            >
              {busyKey === 'test-hook' ? '测试中…' : '演练测试'}
            </button>
          )}
          {onInstallHooks && (
            <button
              type="button"
              className="dt-btn-primary"
              disabled={!tauriLive || isBusy}
              onClick={onInstallHooks}
            >
              {busyKey === 'install-hooks'
                ? '安装中…'
                : hookInstalled
                  ? '更新门卫'
                  : '一键安装门卫'}
            </button>
          )}
        </div>
      </section>

      {hookTestResult && (
        <div
          className={`ps-inline-feedback ${hookTestResult.blocked ? 'is-safe' : 'is-warning'}`}
          role="status"
        >
          {hookTestResult.blocked ? <CircleCheck size={14} /> : <AlertTriangle size={14} />}
          <span>{hookTestResult.message}</span>
        </div>
      )}

      {/* Section 1: 8-Category DLP Rules (Always Visible) */}
      <section className="dt-group">
        <div className="ps-card-head ps-pad-head">
          <span className="ps-card-title">8 类防泄密规则（实时写入门卫策略）</span>
          <span className="ps-card-meta">默认阻止 / 确认后拦截会直接阻断发送；仅提醒只警告不拦</span>
        </div>
        <div className="ps-policy-table">
          {DLP_CATEGORIES.map((cat) => {
            const tMeta = DLP_TIER_META[cat.tier];
            const currentAction = (policy.categoryActions[cat.id] ?? cat.defaultAction) as DlpAction;
            return (
              <div key={cat.id} className="dt-row">
                <div className="dt-row-info">
                  <span className="dt-row-label" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <span>{cat.label}</span>
                    <span className={`ps-badge is-${tMeta.tone}`}>{tMeta.label}</span>
                  </span>
                  <span className="dt-row-desc">{cat.description}</span>
                </div>
                <select
                  className="dt-select"
                  aria-label={`${cat.label} 处理策略`}
                  disabled={saving}
                  value={currentAction}
                  onChange={(e) => void handleActionChange(cat.id, e.target.value as DlpAction)}
                >
                  {(['block', 'confirm', 'redact', 'info', 'off'] as DlpAction[]).map((a) => (
                    <option key={a} value={a}>{DLP_ACTION_LABELS[a]}</option>
                  ))}
                </select>
              </div>
            );
          })}
        </div>
      </section>

      {/* Section 2: False-Positive Allowlist (SHA-256 Fingerprint Only) */}
      <section className="dt-group ps-card">
        <div className="ps-card-head">
          <div className="ps-card-head-left">
            <span className="ps-card-title">误报白名单（不存原文，仅存不可逆指纹）</span>
            <span className="ps-badge is-muted">{policy.allowlist.length} 项</span>
          </div>
          {policy.allowlist.length > 0 && (
            <button
              type="button"
              className="dt-btn-ghost"
              disabled={saving}
              onClick={() => void handleClearAllowlist()}
            >
              <Trash2 size={12} />
              <span>清空全部</span>
            </button>
          )}
        </div>

        <p className="ps-muted-text">
          如果某个测试假密钥或示例地址总是被误拦，填在下面点「加入白名单」。系统会立刻转成不可逆 SHA-256 指纹保存，绝不记录原文。
        </p>

        <form className="ps-allowlist-form" onSubmit={(e) => void handleAddAllowlist(e)}>
          <select
            className="dt-select"
            aria-label="误报类别"
            value={newCategory}
            onChange={(e) => setNewCategory(e.target.value)}
          >
            <option value="any">全部类别</option>
            {DLP_CATEGORIES.map((cat) => (
              <option key={cat.id} value={cat.id}>{cat.label}</option>
            ))}
          </select>
          <input
            type="text"
            className="dt-input dt-input-mono ps-allowlist-input"
            aria-label="误报片段"
            value={newSnippet}
            onChange={(e) => setNewSnippet(e.target.value)}
            placeholder="粘贴被误拦的假密钥或测试片段，提交后立刻转为指纹"
            autoComplete="off"
          />
          <input
            type="text"
            className="dt-input ps-allowlist-note"
            aria-label="备注"
            value={newNote}
            onChange={(e) => setNewNote(e.target.value)}
            placeholder="备注（可选）"
          />
          <button type="submit" className="dt-btn-primary" disabled={saving || !newSnippet.trim()}>
            <Plus size={13} />
            <span>加入白名单</span>
          </button>
        </form>

        {policy.allowlist.length > 0 ? (
          <div className="ps-allowlist-list">
            {policy.allowlist.map((entry) => (
              <div key={entry.fingerprint} className="ps-allowlist-row">
                <span className="dt-tag">
                  {CATEGORY_LABEL_MAP.get(entry.categoryId) ?? '全部类别'}
                </span>
                <span className="ps-allowlist-label">{entry.label}</span>
                <code className="dt-row-mono ps-allowlist-fp">{entry.fingerprint}</code>
                <button
                  type="button"
                  className="dt-btn-ghost"
                  disabled={saving}
                  onClick={() => void handleRemoveAllowlist(entry.fingerprint)}
                >
                  移除
                </button>
              </div>
            ))}
          </div>
        ) : (
          <div className="ps-muted-text" style={{ fontSize: 12 }}>
            暂无白名单条目。遇到测试数据被误拦时在此添加即可。
          </div>
        )}
      </section>
    </div>
  );
}
