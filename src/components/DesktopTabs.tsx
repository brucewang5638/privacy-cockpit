import { useRef, type KeyboardEvent, type ReactNode } from 'react';

interface DesktopTabsProps<Id extends string> {
  label: string;
  tabs: ReadonlyArray<{ id: Id; label: string; icon: ReactNode; count?: number }>;
  value: Id;
  onChange: (id: Id) => void;
  previewing?: boolean;
}

/** 主页面共用页签。预览改动时保留键盘入口，选原页签也能退出预览。 */
export function DesktopTabs<Id extends string>({
  label, tabs, value, onChange, previewing = false,
}: DesktopTabsProps<Id>) {
  const buttons = useRef<Array<HTMLButtonElement | null>>([]);

  function move(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next: number;
    switch (event.key) {
      case 'ArrowRight': next = (index + 1) % tabs.length; break;
      case 'ArrowLeft': next = (index + tabs.length - 1) % tabs.length; break;
      case 'Home': next = 0; break;
      case 'End': next = tabs.length - 1; break;
      default: return;
    }
    event.preventDefault();
    onChange(tabs[next].id);
    buttons.current[next]?.focus();
  }

  return (
    <nav className="dt-tabs" role="tablist" aria-label={label}>
      {tabs.map((tab, index) => (
        <button
          key={tab.id}
          className="dt-tab"
          ref={(button) => { buttons.current[index] = button; }}
          type="button"
          role="tab"
          aria-selected={value === tab.id && !previewing}
          tabIndex={value === tab.id ? 0 : -1}
          onKeyDown={(event) => move(event, index)}
          onClick={() => onChange(tab.id)}
        >
          <span className="dt-tab-icon" aria-hidden="true">{tab.icon}</span>
          {tab.label}
          {tab.count != null && <span className="dt-tag">{tab.count}</span>}
        </button>
      ))}
    </nav>
  );
}
