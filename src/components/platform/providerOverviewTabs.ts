import type { PlatformId } from '../../types/platform';

// Keep all standard account pages clean with a single accounts list view.
const accounts = ['overview'] as const;

export function providerOverviewTabs(_id: PlatformId) {
  return accounts;
}
