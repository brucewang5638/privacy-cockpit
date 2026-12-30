import { forwardRef, type ButtonHTMLAttributes } from 'react';
import clsx from 'clsx';

export type ButtonVariant = 'default' | 'primary' | 'ghost' | 'link';
export type ButtonSize = 'md' | 'sm';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  danger?: boolean;
  iconOnly?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = 'default',
    size = 'md',
    danger = false,
    iconOnly = false,
    type = 'button',
    className,
    ...props
  },
  ref,
) {
  const baseClass =
    variant === 'primary'
      ? 'dt-btn-primary'
      : variant === 'ghost'
        ? 'dt-btn-ghost'
        : variant === 'link'
          ? 'dt-link-btn'
          : 'dt-btn';

  return (
    <button
      ref={ref}
      type={type}
      className={clsx(
        baseClass,
        size === 'sm' && variant !== 'link' && 'dt-btn-sm',
        iconOnly && variant !== 'link' && 'dt-btn-icon',
        danger && 'dt-danger',
        className,
      )}
      {...props}
    />
  );
});
