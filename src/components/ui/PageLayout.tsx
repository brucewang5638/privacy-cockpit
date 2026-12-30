import type { HTMLAttributes, ReactNode } from 'react';
import clsx from 'clsx';

export function PageShell({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={clsx('dt-page', className)} {...props} />;
}

export interface PageToolbarProps {
  left: ReactNode;
  right?: ReactNode;
  className?: string;
}

export function PageToolbar({ left, right, className }: PageToolbarProps) {
  return (
    <header className={clsx('dt-toolbar', className)}>
      <div className="dt-toolbar-left">{left}</div>
      {right && <div className="dt-toolbar-right">{right}</div>}
    </header>
  );
}

export function PageBody({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={clsx('dt-body', className)} {...props} />;
}

export interface SectionProps {
  label?: ReactNode;
  actions?: ReactNode;
  className?: string;
  children: ReactNode;
}

export function Section({ label, actions, className, children }: SectionProps) {
  return (
    <section className={clsx('dt-section', className)}>
      {(label || actions) && (
        <div className="dt-section-head">
          {label && <h2 className="dt-section-label">{label}</h2>}
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}

export interface CardProps extends Omit<HTMLAttributes<HTMLDivElement>, 'title'> {
  title?: ReactNode;
  icon?: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
}

export function Card({ title, icon, meta, actions, className, children, ...props }: CardProps) {
  return (
    <div className={clsx('dt-card', className)} {...props}>
      {(title || icon || meta || actions) && (
        <div className="dt-card-head">
          <div className="dt-card-head-left">
            {icon}
            {title && <h3 className="dt-card-title">{title}</h3>}
            {meta && <span className="dt-card-meta">{meta}</span>}
          </div>
          {actions}
        </div>
      )}
      {children}
    </div>
  );
}

export function KpiStrip({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={clsx('dt-kpi-strip', className)} {...props} />;
}

export interface KpiCellProps {
  label: ReactNode;
  value: ReactNode;
  sub?: ReactNode;
  className?: string;
}

export function KpiCell({ label, value, sub, className }: KpiCellProps) {
  return (
    <div className={clsx('dt-kpi-cell', className)}>
      <span className="dt-kpi-label">{label}</span>
      <div className="dt-kpi-value">{value}</div>
      {sub && <span className="dt-kpi-sub">{sub}</span>}
    </div>
  );
}
