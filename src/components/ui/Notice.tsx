import type { ReactNode } from 'react';
import clsx from 'clsx';
import { X } from 'lucide-react';

export type NoticeTone = 'ok' | 'error' | 'warn' | 'info' | 'neutral';

export interface NoticeProps {
  tone?: NoticeTone;
  variant?: 'strip' | 'callout';
  icon?: ReactNode;
  action?: ReactNode;
  onClose?: () => void;
  closeLabel?: string;
  className?: string;
  children: ReactNode;
}

export function Notice({
  tone = 'ok',
  variant = 'strip',
  icon,
  action,
  onClose,
  closeLabel = '关闭提示',
  className,
  children,
}: NoticeProps) {
  const toneClass =
    variant === 'callout'
      ? tone === 'error'
        ? 'is-err'
        : tone === 'neutral'
          ? ''
          : `is-${tone}`
      : tone === 'ok'
        ? ''
        : `is-${tone}`;

  return (
    <div
      className={clsx(variant === 'callout' ? 'dt-callout' : 'dt-notice', toneClass, className)}
      role={tone === 'error' ? 'alert' : 'status'}
    >
      {icon}
      <div style={{ minWidth: 0, flex: '1 1 auto' }}>{children}</div>
      {action}
      {onClose && (
        <button
          type="button"
          className="dt-btn-ghost dt-btn-icon dt-btn-sm"
          aria-label={closeLabel}
          onClick={onClose}
        >
          <X size={14} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
