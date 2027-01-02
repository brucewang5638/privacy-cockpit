import { useId, type CSSProperties, type ReactNode } from 'react';
import { Switch, type SwitchProps } from './ui/Switch';

type QuickSwitchProps = Pick<SwitchProps, 'checked' | 'disabled' | 'onChange' | 'aria-label'> & {
  children: ReactNode;
  style?: CSSProperties;
  top?: boolean;
};

export function QuickSwitchRow({ children, style, top, ...control }: QuickSwitchProps) {
  const label = useId();
  return (
    <div className={top ? 'qs-row qs-row--top' : 'qs-row'} style={style}>
      <div id={label} className="qs-row-label">{children}</div>
      <div className="qs-row-control">
        <Switch {...control} aria-labelledby={control['aria-label'] ? undefined : label}
          labelClassName="qs-switch" sliderClassName="qs-switch-slider" />
      </div>
    </div>
  );
}
