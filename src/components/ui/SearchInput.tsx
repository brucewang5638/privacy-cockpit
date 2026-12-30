import { forwardRef, type InputHTMLAttributes } from 'react';
import clsx from 'clsx';
import { Search, X } from 'lucide-react';

export interface SearchInputProps
  extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'value' | 'onChange'> {
  value: string;
  onChange: (value: string) => void;
  ariaLabel?: string;
  clearable?: boolean;
  clearLabel?: string;
  inputClassName?: string;
}

export const SearchInput = forwardRef<HTMLInputElement, SearchInputProps>(function SearchInput(
  {
    value,
    onChange,
    placeholder = '搜索…',
    ariaLabel,
    clearable = true,
    clearLabel = '清空搜索',
    className,
    inputClassName,
    disabled,
    ...props
  },
  ref,
) {
  const showClear = clearable && Boolean(value) && !disabled;

  return (
    <div className={clsx('dt-search', className)}>
      <Search className="dt-search-icon" size={14} aria-hidden="true" />
      <input
        ref={ref}
        type="search"
        className={clsx('dt-input', 'dt-search-input', showClear && 'has-clear', inputClassName)}
        value={value}
        placeholder={placeholder}
        aria-label={ariaLabel ?? placeholder}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        {...props}
      />
      {showClear && (
        <button
          type="button"
          className="dt-search-clear"
          aria-label={clearLabel}
          onClick={() => onChange('')}
        >
          <X size={13} aria-hidden="true" />
        </button>
      )}
    </div>
  );
});
