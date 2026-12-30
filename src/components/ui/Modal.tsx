import { useEffect, useId, type ReactNode } from 'react';
import clsx from 'clsx';
import { X } from 'lucide-react';

export interface ModalProps {
  open: boolean;
  title: ReactNode;
  size?: 'sm' | 'md' | 'lg';
  busy?: boolean;
  error?: ReactNode;
  onClose: () => void;
  footer?: ReactNode;
  closeOnBackdrop?: boolean;
  closeLabel?: string;
  className?: string;
  bodyClassName?: string;
  footerClassName?: string;
  backdropClassName?: string;
  children: ReactNode;
}

export function Modal({
  open,
  title,
  size,
  busy = false,
  error,
  onClose,
  footer,
  closeOnBackdrop = false,
  closeLabel = '关闭',
  className,
  bodyClassName,
  footerClassName,
  backdropClassName,
  children,
}: ModalProps) {
  const titleId = useId();

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, busy, onClose]);

  if (!open) return null;

  return (
    <div
      className={clsx('dt-modal-backdrop', backdropClassName)}
      onMouseDown={(event) => {
        if (closeOnBackdrop && event.target === event.currentTarget && !busy) {
          onClose();
        }
      }}
    >
      <div
        className={clsx('dt-modal', size && `is-${size}`, className)}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(event) => event.stopPropagation()}
      >
        <header className="dt-modal-head">
          <h2 id={titleId} className="dt-modal-title">
            {title}
          </h2>
          <button
            type="button"
            className="dt-btn-ghost dt-btn-icon"
            aria-label={closeLabel}
            disabled={busy}
            onClick={onClose}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </header>
        <div className={clsx('dt-modal-body', bodyClassName)}>
          {error && (
            <div className="dt-notice is-error" role="alert">
              <span>{error}</span>
            </div>
          )}
          {children}
        </div>
        {footer && <footer className={clsx('dt-modal-foot', footerClassName)}>{footer}</footer>}
      </div>
    </div>
  );
}

export interface DrawerProps {
  open: boolean;
  title: ReactNode;
  subtitle?: ReactNode;
  icon?: ReactNode;
  wide?: boolean;
  busy?: boolean;
  onClose: () => void;
  footer?: ReactNode;
  closeOnBackdrop?: boolean;
  closeLabel?: string;
  className?: string;
  bodyClassName?: string;
  footerClassName?: string;
  backdropClassName?: string;
  ariaLabel?: string;
  children: ReactNode;
}

export function Drawer({
  open,
  title,
  subtitle,
  icon,
  wide = false,
  busy = false,
  onClose,
  footer,
  closeOnBackdrop = true,
  closeLabel = '关闭',
  className,
  bodyClassName,
  footerClassName,
  backdropClassName,
  ariaLabel,
  children,
}: DrawerProps) {
  const titleId = useId();

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, busy, onClose]);

  if (!open) return null;

  return (
    <div
      className={clsx('dt-modal-backdrop', backdropClassName)}
      onMouseDown={(event) => {
        if (closeOnBackdrop && event.target === event.currentTarget && !busy) {
          onClose();
        }
      }}
    >
      <aside
        className={clsx('dt-drawer-panel', wide && 'is-wide', className)}
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel}
        aria-labelledby={ariaLabel ? undefined : titleId}
        onClick={(event) => event.stopPropagation()}
      >
        <header className="dt-drawer-head">
          <div className="dt-drawer-head-main">
            {icon}
            <div className="dt-drawer-title-group">
              <h2 id={titleId} className="dt-drawer-title">
                {title}
              </h2>
              {subtitle && <div className="dt-drawer-sub">{subtitle}</div>}
            </div>
          </div>
          <button
            type="button"
            className="dt-btn-ghost dt-btn-icon"
            aria-label={closeLabel}
            disabled={busy}
            onClick={onClose}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </header>
        <div className={clsx('dt-drawer-body', bodyClassName)}>{children}</div>
        {footer && <footer className={clsx('dt-drawer-foot', footerClassName)}>{footer}</footer>}
      </aside>
    </div>
  );
}
