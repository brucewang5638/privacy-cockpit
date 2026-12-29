import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Lock,
  ShieldAlert,
} from 'lucide-react';
import type { PrivacyChangePlan } from '../../services/privacyShieldService';

interface PrivacyChangePreviewProps {
  plan: PrivacyChangePlan;
  stale: boolean;
  applying: boolean;
  onCancel: () => void;
  onRegenerate: () => void;
  onConfirmApply: (selectedTargetIds: string[]) => void;
}

export function PrivacyChangePreview({
  plan,
  stale,
  applying,
  onCancel,
  onRegenerate,
  onConfirmApply,
}: PrivacyChangePreviewProps) {
  const [selectedIds, setSelectedIds] = useState<Set<string>>(
    () =>
      new Set(
        plan.targets
          .filter((t) => t.selectedDefault && t.actionKind !== 'blocked' && t.actionKind !== 'no_change')
          .map((t) => t.targetId),
      ),
  );
  const [openDiffIds, setOpenDiffIds] = useState<Set<string>>(() => new Set());

  const selectableTargets = useMemo(
    () => plan.targets.filter((t) => t.actionKind === 'create' || t.actionKind === 'merge_update'),
    [plan.targets],
  );
  const blockedTargets = useMemo(
    () => plan.targets.filter((t) => t.actionKind === 'blocked'),
    [plan.targets],
  );
  const activeCount = useMemo(
    () => selectableTargets.filter((t) => selectedIds.has(t.targetId)).length,
    [selectableTargets, selectedIds],
  );

  const toggleSelect = (targetId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(targetId)) next.delete(targetId);
      else next.add(targetId);
      return next;
    });
  };

  const toggleDiff = (targetId: string) => {
    setOpenDiffIds((prev) => {
      const next = new Set(prev);
      if (next.has(targetId)) next.delete(targetId);
      else next.add(targetId);
      return next;
    });
  };

  return (
    <div className="ps-stack" role="region" aria-label="改动预览">
      {/* Top Preview Summary */}
      <section className={`dt-group ps-hero${stale || blockedTargets.length > 0 ? ' is-warn' : ''}`}>
        <div className="ps-hero-copy">
          <div className="ps-hero-title">{stale ? '所选范围已变化，此预览已过期' : plan.headline}</div>
          <div className="ps-hero-desc">
            {stale
              ? '为避免误改其他客户端配置，请重新生成预览后再应用。'
              : plan.scopeWarning}
          </div>
        </div>
        <div className="ps-btn-row">
          <button type="button" className="dt-btn" disabled={applying} onClick={onCancel}>
            <ArrowLeft size={13} />
            <span>返回修改</span>
          </button>
          {stale && (
            <button type="button" className="dt-btn-primary" onClick={onRegenerate}>
              重新生成预览
            </button>
          )}
        </div>
      </section>

      {/* Targets Checklist */}
      <section className="dt-group">
        <div className="ps-card-head ps-pad-head">
          <span className="ps-card-title">
            {activeCount > 0 ? `已选 ${activeCount} 项` : '无待写入项'}
          </span>
          <span className="ps-card-meta">应用前将逐项再次核对文件版本与目标范围</span>
        </div>

        {plan.targets.length === 0 ? (
          <div className="dt-row dt-row-note">
            <span>当前范围没有需要自动修改的配置文件。</span>
          </div>
        ) : (
          plan.targets.map((target) => {
            const isWritable = target.actionKind === 'create' || target.actionKind === 'merge_update';
            const isBlocked = target.actionKind === 'blocked';
            const isNoChange = target.actionKind === 'no_change';
            const checked = selectedIds.has(target.targetId) && isWritable && !stale;
            const diffOpen = openDiffIds.has(target.targetId);

            return (
              <div key={target.targetId} className="ps-preview-row">
                <div className="ps-preview-row-main">
                  <label className="ps-preview-check">
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={!isWritable || stale || applying}
                      onChange={() => toggleSelect(target.targetId)}
                    />
                    <div className="dt-row-info">
                      <span className="dt-row-label" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <span>{target.title}</span>
                        <span
                          className={`ps-badge ${
                            isBlocked
                              ? 'is-risk'
                              : isNoChange
                                ? 'is-muted'
                                : target.actionKind === 'create'
                                  ? 'is-info'
                                  : 'is-warning'
                          }`}
                        >
                          {isBlocked
                            ? '已暂停'
                            : isNoChange
                              ? '无需修改'
                              : target.actionKind === 'create'
                                ? '新建文件'
                                : '合并更新'}
                        </span>
                      </span>
                      <span className="dt-row-desc">
                        {isBlocked ? target.blockedReason || target.summary : target.summary}
                      </span>
                      <span className="dt-row-mono">
                        {target.scopeNote} · {target.filePath}
                      </span>
                    </div>
                  </label>

                  <button
                    type="button"
                    className="dt-btn-ghost"
                    onClick={() => toggleDiff(target.targetId)}
                  >
                    <span>看差异</span>
                    {diffOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                  </button>
                </div>

                {diffOpen && (
                  <div className="ps-preview-diff-panel">
                    {target.preservedItems.length > 0 && (
                      <div className="ps-preview-meta-line">
                        <CheckCircle2 size={13} style={{ color: 'var(--dt-ok)', flexShrink: 0 }} />
                        <span>{target.preservedItems.join('；')}</span>
                      </div>
                    )}
                    {target.diffPreview.length > 0 && (
                      <pre className="dt-code">{target.diffPreview.join('\n')}</pre>
                    )}
                    {target.postVerifyHint && (
                      <div className="ps-card-meta">应用后：{target.postVerifyHint}</div>
                    )}
                    {target.beforeSha256 && (
                      <div className="ps-card-meta">
                        当前文件指纹：<code>{target.beforeSha256.slice(0, 12)}…</code>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </section>

      {/* Scope & Recovery Guarantees */}
      <section className="dt-group">
        <div className="ps-card-head ps-pad-head">
          <span className="ps-card-title">范围与恢复</span>
          <span className="ps-card-meta">应用前再次核对</span>
        </div>
        <div className="dt-row">
          <span className="dt-row-label" style={{ width: 112, flexShrink: 0 }}>保持原样</span>
          <span className="dt-row-desc">{plan.unchangedNote}</span>
        </div>
        <div className="dt-row">
          <span className="dt-row-label" style={{ width: 112, flexShrink: 0 }}>备份与恢复</span>
          <span className="dt-row-desc">
            <Lock size={12} style={{ verticalAlign: '-2px', marginRight: 4 }} />
            同一文件的多项修改会合并为一次写入并生成唯一独立备份；原配置可能含凭据，备份按敏感文件控制保留期限，支持在「操作与恢复」逐文件恢复。
          </span>
        </div>
        <div className="dt-row">
          <span className="dt-row-label" style={{ width: 112, flexShrink: 0 }}>配置有变化时</span>
          <span className="dt-row-desc">
            <ShieldAlert size={12} style={{ verticalAlign: '-2px', marginRight: 4 }} />
            若文件在预览后被外部修改或格式损坏，松松会暂停该项写入，绝不以空配置覆盖原文件。
          </span>
        </div>
      </section>

      {/* Action Footer */}
      <div className="ps-preview-footer">
        <span className="ps-card-meta">
          {blockedTargets.length > 0
            ? `有 ${blockedTargets.length} 项因格式或范围问题已暂停，不会被写入。`
            : '应用后将逐项显示结果与待验证内容。'}
        </span>
        <div className="ps-btn-row">
          <button type="button" className="dt-btn" disabled={applying} onClick={onCancel}>
            取消
          </button>
          <button
            type="button"
            className="dt-btn-primary"
            disabled={stale || applying || activeCount === 0}
            onClick={() => onConfirmApply(Array.from(selectedIds))}
          >
            <AlertTriangle size={13} style={{ display: stale ? undefined : 'none' }} />
            <span>{applying ? '正在应用…' : `应用这 ${activeCount} 项改动`}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
