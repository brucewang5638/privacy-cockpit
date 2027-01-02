import { ArrowLeftRight, Monitor, Plug, Terminal } from 'lucide-react';
import type { PlatformId } from '../../types/platform';
import { useTranslation } from 'react-i18next';
import { getPlatformLabel, renderPlatformIcon } from '../../utils/platformMeta';
import { maskAccountLabel } from '../../utils/privacy';
import {
  resolveCandidateForScope, type AgentAccountGroup, type MergedAccountCandidate,
  type MergedAccountSource, type VaultScanTabKey, type VaultSourceCategoryKey,
} from '../../services/vault/vaultScanHelpers';

const STATUS_META: Record<string, { label: string; cls: string }> = {
  new: { label: '新增', cls: 'is-ok' },
  duplicate: { label: '已存在(跳过)', cls: 'is-muted' },
  conflict: { label: '冲突', cls: 'is-warn' },
  needs_auth: { label: '需授权', cls: 'is-warn' },
};

function renderBadgeIcon(category: VaultSourceCategoryKey) {
  if (category === 'migration_tool') return <ArrowLeftRight size={10} aria-hidden="true" />;
  if (category === 'cli') return <Terminal size={10} aria-hidden="true" />;
  if (category === 'ide_extension') return <Plug size={10} aria-hidden="true" />;
  return <Monitor size={10} aria-hidden="true" />;
}

function badgeCategoryClass(category: VaultSourceCategoryKey): string {
  if (category === 'desktop_app') return 'is-app';
  if (category === 'cli') return 'is-cli';
  if (category === 'ide_extension') return 'is-ext';
  return 'is-tool';
}

interface GroupedBadge {
  key: string;
  category: VaultSourceCategoryKey;
  badgeLabel: string;
  sourceNames: string[];
  sourceIds: string[];
}

function collapseSourcesToBadges(sources: MergedAccountSource[]): GroupedBadge[] {
  const map = new Map<string, GroupedBadge>();
  for (const s of sources) {
    const key = `${s.category}::${s.badgeLabel}`;
    const existing = map.get(key);
    if (existing) {
      if (!existing.sourceNames.includes(s.candidate.sourceName)) {
        existing.sourceNames.push(s.candidate.sourceName);
      }
      if (!existing.sourceIds.includes(s.candidate.sourceId)) {
        existing.sourceIds.push(s.candidate.sourceId);
      }
    } else {
      map.set(key, {
        key,
        category: s.category,
        badgeLabel: s.badgeLabel,
        sourceNames: [s.candidate.sourceName],
        sourceIds: [s.candidate.sourceId],
      });
    }
  }
  return Array.from(map.values());
}

interface CandidateListProps {
  groups: AgentAccountGroup[] | null;
  accounts: MergedAccountCandidate[];
  activeTab: VaultScanTabKey;
  thirdPartyToolFilter: string;
  selectedAccountKeys: Set<string>;
  authorizeApiKeys: boolean;
  toggleAccount: (key: string) => void;
  toggleAgentGroupSelection: (group: AgentAccountGroup) => void;
}

export function VaultCandidateList({
  groups, accounts, activeTab, thirdPartyToolFilter, selectedAccountKeys,
  authorizeApiKeys, toggleAccount, toggleAgentGroupSelection,
}: CandidateListProps) {
  const { t } = useTranslation();
  const renderAccountRow = (entry: MergedAccountCandidate) => {
    const scopedCandidate = resolveCandidateForScope(
      entry,
      activeTab,
      thirdPartyToolFilter,
    );
    const status = scopedCandidate.status;
    const sm = STATUS_META[status] ?? STATUS_META.new;
    const checked = selectedAccountKeys.has(entry.accountKey);
    const badges = collapseSourcesToBadges(entry.sources);

    return (
      <label key={entry.accountKey} className="ss-mig-item ss-mig-check-row">
        <input
          type="checkbox"
          className="dt-checkbox"
          checked={checked}
          onChange={() => toggleAccount(entry.accountKey)}
        />
        <div className="ss-mig-item-main">
          <div className="ss-mig-item-top">
            <strong>{maskAccountLabel(entry.label)}</strong>
            {badges.map((badge) => {
              const isMatched =
                activeTab !== 'all' &&
                badge.category === activeTab &&
                (activeTab !== 'migration_tool' ||
                  thirdPartyToolFilter === 'all' ||
                  badge.sourceIds.includes(thirdPartyToolFilter));
              return (
                <span
                  key={badge.key}
                  className={`ss-mig-src-badge ${badgeCategoryClass(badge.category)}${isMatched ? ' is-matched' : ''}`}
                  title={badge.sourceNames.join(' / ')}
                >
                  {renderBadgeIcon(badge.category)}
                  <span>{badge.badgeLabel}</span>
                </span>
              );
            })}
            {scopedCandidate.importAction === 'cc_switch_provider' &&
              (scopedCandidate.kind === 'account' && authorizeApiKeys ? (
                <span
                  className="ss-acc-pill is-info"
                  title="可用 API 密钥添加账号，并单独设置网络。"
                >
                  → 账号列表（可切换）
                </span>
              ) : (
                <span
                  className="ss-acc-pill is-plan"
                  title="保存为自定义供应商配置模板"
                >
                  → 自定义供应商
                </span>
              ))}
            <span className={`ss-acc-pill ${sm.cls}`}>{sm.label}</span>
          </div>
          <div className="ss-mig-item-sub">
            {scopedCandidate.detail || entry.detail || entry.reason}
          </div>
        </div>
      </label>
    );
  };

  const renderAgentGroup = (group: AgentAccountGroup) => {
    const label = getPlatformLabel(group.platformId as PlatformId, t) || group.platformId;
    const allSelected =
      group.items.length > 0 &&
      group.items.every((e) => selectedAccountKeys.has(e.accountKey));
    return (
      <div key={group.platformId} className="ss-mig-cat-block">
        <div className="ss-mig-agent-head">
          <div className="ss-mig-agent-title">
            <span className="ss-mig-agent-icon">
              {renderPlatformIcon(group.platformId as PlatformId, 14)}
            </span>
            <span>{label}</span>
            <span className="dt-tag">{group.items.length}</span>
          </div>
          <button
            type="button"
            className="dt-btn-ghost"
            onClick={() => toggleAgentGroupSelection(group)}
          >
            {allSelected ? '取消此平台' : '全选此平台'}
          </button>
        </div>
        <div className="ss-mig-list">{group.items.map(renderAccountRow)}</div>
      </div>
    );
  };

  return groups
    ? <>{groups.map(renderAgentGroup)}</>
    : <div className="ss-mig-list">{accounts.map(renderAccountRow)}</div>;
}
