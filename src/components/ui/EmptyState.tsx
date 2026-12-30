import type { ReactNode } from 'react';
import clsx from 'clsx';

export interface EmptyStateProps {
  icon?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  inline?: boolean;
  className?: string;
}

export function EmptyState({
  icon,
  title,
  description,
  action,
  inline = false,
  className,
}: EmptyStateProps) {
  return (
    <div className={clsx('dt-empty', inline && 'is-inline', className)}>
      {icon && (
        <span className="dt-empty-icon" aria-hidden="true">
          {icon}
        </span>
      )}
      <div className="dt-empty-copy">
        <div className="dt-empty-title">{title}</div>
        {description && <p className="dt-empty-desc">{description}</p>}
      </div>
      {action && <div className="dt-empty-actions">{action}</div>}
    </div>
  );
}
