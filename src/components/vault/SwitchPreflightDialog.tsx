import { AlertTriangle, CheckCircle2, HelpCircle, X } from 'lucide-react';
import type { SwitchPreflightPlan } from '../../services/vault/switchPreflightModel';

interface SwitchPreflightDialogProps {
  plan: SwitchPreflightPlan;
  submitting?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export function SwitchPreflightDialog({
  plan,
  submitting = false,
  onCancel,
  onConfirm,
}: SwitchPreflightDialogProps) {
  return (
    <div
      className="modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={`切换 ${plan.platformLabel} 账号前核对`}
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onCancel();
      }}
    >
      <div
        className="dt-group"
        style={{
          width: 'min(560px, calc(100vw - 32px))',
          maxHeight: 'calc(100vh - 48px)',
          overflowY: 'auto',
          padding: 18,
          background: 'var(--bg-elevated, var(--bg-panel, #111827))',
          color: 'var(--text-primary, #f1f5f9)',
          border: '1px solid var(--border-subtle, rgba(255,255,255,0.14))',
          borderRadius: 12,
          boxShadow: '0 20px 50px rgba(0, 0, 0, 0.45)',
          boxSizing: 'border-box',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
          <div>
            <div style={{ fontSize: 15, fontWeight: 600 }}>
              切换到 {plan.platformLabel} 账号前核对 5 项
            </div>
            <div style={{ fontSize: 12, opacity: 0.82, marginTop: 2 }}>
              目标：{plan.maskedTargetLabel}
              {plan.unconfirmedCount > 0 ? ` · ${plan.unconfirmedCount} 项暂无法确认` : ''}
            </div>
          </div>
          <button
            type="button"
            className="dt-btn-ghost dt-btn-icon"
            aria-label="取消切号"
            disabled={submitting}
            onClick={onCancel}
          >
            <X size={15} />
          </button>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 12 }}>
          {plan.checks.map((item) => {
            const Icon =
              item.status === 'ok'
                ? CheckCircle2
                : item.status === 'warn'
                  ? AlertTriangle
                  : HelpCircle;
            const color =
              item.status === 'ok'
                ? 'var(--color-safe, #22c55e)'
                : item.status === 'warn'
                  ? 'var(--color-warn, #f59e0b)'
                  : 'var(--text-secondary, #94a3b8)';
            return (
              <div
                key={item.id}
                style={{
                  display: 'flex',
                  gap: 10,
                  padding: '8px 10px',
                  borderRadius: 8,
                  background: 'rgba(148, 163, 184, 0.08)',
                }}
              >
                <Icon size={15} style={{ color, flexShrink: 0, marginTop: 2 }} aria-hidden="true" />
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 13, fontWeight: 600 }}>
                    {item.title}：{item.summary}
                  </div>
                  <div style={{ fontSize: 12, opacity: 0.78, marginTop: 2 }}>{item.detail}</div>
                </div>
              </div>
            );
          })}
        </div>

        <div style={{ fontSize: 12, opacity: 0.76, marginBottom: 14 }}>
          {plan.boundaryNote}
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" className="dt-btn" disabled={submitting} onClick={onCancel}>
            取消
          </button>
          <button type="button" className="dt-btn-primary" disabled={submitting} onClick={onConfirm}>
            {submitting ? '切换中…' : '确认切换账号'}
          </button>
        </div>
      </div>
    </div>
  );
}
