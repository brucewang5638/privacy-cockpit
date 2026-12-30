import type { ButtonHTMLAttributes, HTMLAttributes, ReactNode } from 'react';
import clsx from 'clsx';

export type BadgeTone =
  | 'muted'
  | 'ok'
  | 'warn'
  | 'err'
  | 'info'
  | 'accent'
  | 'teal'
  | 'purple';

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: BadgeTone;
  pill?: boolean;
  children: ReactNode;
}

export function Badge({
  tone = 'muted',
  pill = false,
  className,
  children,
  ...props
}: BadgeProps) {
  return (
    <span className={clsx('dt-badge', pill && 'is-pill', `is-${tone}`, className)} {...props}>
      {children}
    </span>
  );
}

export interface StatusDotProps extends HTMLAttributes<HTMLSpanElement> {
  state?: 'safe' | 'warning' | 'risk' | 'neutral';
  children: ReactNode;
}

export function StatusDot({
  state = 'neutral',
  className,
  children,
  ...props
}: StatusDotProps) {
  return (
    <span
      className={clsx('dt-status', className)}
      data-state={state === 'neutral' ? undefined : state}
      {...props}
    >
      <span className="dt-dot" aria-hidden="true" />
      {children}
    </span>
  );
}

export interface FilterChipProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  active?: boolean;
  warn?: boolean;
}

export function FilterChip({
  active = false,
  warn = false,
  type = 'button',
  className,
  ...props
}: FilterChipProps) {
  return (
    <button
      type={type}
      aria-pressed={active}
      className={clsx('dt-chip', active && 'is-active', warn && 'is-warn', className)}
      {...props}
    />
  );
}
