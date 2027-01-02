import { useEffect, useRef } from 'react';
import { AlertTriangle, CheckCircle2, HelpCircle, X } from 'lucide-react';
import { platformPlanBadgeClasses } from '../../presentation/platformPlanBadge';
import type { SwitchPreflightPlan } from '../../services/vault/switchPreflightModel';
import './SwitchPreflightDialog.css';

interface SwitchPreflightDialogProps {
  plan: SwitchPreflightPlan;
  submitting?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export function SwitchPreflightDialog({
  plan, submitting = false, onCancel, onConfirm,
}: SwitchPreflightDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // 原生对话框固定键盘焦点，防止核对时触发背景里的切换或移除。
    const el = dialog.current;
    el?.showModal();
    cancel.current?.focus();
    return () => el?.close();
  }, []);
  const target = plan.targetAccount;
  return <dialog className="dt-modal is-md ss-switch-check" ref={dialog}
    aria-label={`切换 ${plan.platformLabel} 账号前核对`}
    onCancel={event => { event.preventDefault(); if (!submitting) onCancel(); }}
    onClick={event => {
      if (event.target !== event.currentTarget || submitting) return;
      const box = event.currentTarget.getBoundingClientRect();
      if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) onCancel();
    }}>
    <header className="dt-modal-head">
      <h2 className="dt-modal-title">切换 {plan.platformLabel} 账号前核对 5 项</h2>
      <button type="button" className="dt-btn-ghost dt-btn-icon" aria-label="取消切号"
        disabled={submitting} onClick={onCancel}><X size={15} /></button>
    </header>
    <div className="dt-modal-body">
      <div className="ss-switch-target"><strong>{plan.maskedTargetLabel}</strong>
        {target.planBadge && <span className={'ss-acc-plan-badge ' + platformPlanBadgeClasses(target.platformId, target.planClass || 'unknown')}>
          {target.planBadge}</span>}
        {plan.unconfirmedCount > 0 && <span>{plan.unconfirmedCount} 项暂无法确认</span>}
      </div>
      {plan.checks.map(item => {
        const Icon = item.status === 'ok' ? CheckCircle2 : item.status === 'warn' ? AlertTriangle : HelpCircle;
        return <div className="ss-switch-row" key={item.id} data-status={item.status}>
          <Icon size={16} aria-hidden="true" />
          <div><strong>{item.title}</strong>　{item.summary}<p>{item.detail}</p></div>
        </div>;
      })}
      <p>{plan.boundaryNote}</p>
    </div>
    <footer className="dt-modal-foot">
      <button ref={cancel} type="button" className="dt-btn" disabled={submitting} onClick={onCancel}>取消</button>
      <button type="button" className="dt-btn-primary" disabled={submitting} onClick={onConfirm}>
        {submitting ? '切换中…' : '确认切换账号'}
      </button>
    </footer>
  </dialog>;
}
