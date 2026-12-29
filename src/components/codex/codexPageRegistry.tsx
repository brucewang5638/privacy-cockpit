import type { ReactNode } from 'react';
import type { TFunction } from 'i18next';
import { Server } from 'lucide-react';
import type { CodexTab } from '../CodexOverviewTabsHeader';
import { CodexIcon } from '../icons/CodexIcon';

export interface CodexRegisteredPage {
  id: CodexTab;
  label: string;
  icon: ReactNode;
}

/** Header, More, layout and render guard consume this one live page registry. */
export function codexPageRegistry(t: TFunction): CodexRegisteredPage[] {
  return [
    { id: 'overview', label: t('overview.title', '账号列表'), icon: <CodexIcon className="tab-icon" /> },
    { id: 'providers', label: t('codex.modelProviders.tab', '自定义供应商'), icon: <Server className="tab-icon" /> },
  ];
}
