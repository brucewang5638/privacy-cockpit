import { useMemo } from 'react';
import { ArrowLeftRight, ExternalLink, Layers, Monitor, Plug, ShieldCheck, Terminal, Upload } from 'lucide-react';
import type { PlatformId } from '../../types/platform';
import { supportsVaultOAuth } from '../../services/vault/vaultOAuthService';
import { VaultCandidateList } from './VaultCandidateList';
import type { useVaultDiscovery } from './useVaultDiscovery';
import {
  VAULT_SOURCE_CATEGORY_ORDER,
  annotateCrossSourceDuplicates,
  filterMergedByTab,
  filterPendingMergedAccounts,
  groupMergedByAgent,
  groupThirdPartyTools,
  isCcSwitchMissingDbWarning,
  matchesAgentScope,
  mergeCandidatesByAccount,
  resolveCandidateForScope,
  resolveStatusForScope,
  selectNewAccountKeysForScope,
  type AgentAccountGroup,
  type MergedAccountCandidate,
  type VaultScanTabKey,
} from '../../services/vault/vaultScanHelpers';

const SCAN_TABS: Array<{
  key: VaultScanTabKey;
  label: string;
  icon: 'all' | 'app' | 'cli' | 'ext' | 'tool';
}> = [
  { key: 'all', label: '全部', icon: 'all' },
  ...VAULT_SOURCE_CATEGORY_ORDER,
];

function renderCategoryIcon(icon: 'all' | 'tool' | 'app' | 'cli' | 'ext', size = 13) {
  if (icon === 'all') return <Layers size={size} aria-hidden="true" />;
  if (icon === 'tool') return <ArrowLeftRight size={size} aria-hidden="true" />;
  if (icon === 'cli') return <Terminal size={size} aria-hidden="true" />;
  if (icon === 'ext') return <Plug size={size} aria-hidden="true" />;
  return <Monitor size={size} aria-hidden="true" />;
}

interface DiscoveryProps {
  scan: ReturnType<typeof useVaultDiscovery>;
  scopeAgent: PlatformId | 'all';
  platformTitle: string;
  busy: boolean;
  openManualSource: (next: 'oauth' | 'json') => void;
  handleCloseModal: () => void;
}

export function VaultDiscoveryStep({
  scan, scopeAgent, platformTitle, busy, openManualSource, handleCloseModal,
}: DiscoveryProps) {
  const {
    scanning, scanDone, activeTab, setActiveTab, thirdPartyToolFilter, setThirdPartyToolFilter,
    candidates, scanWarnings, detectedScanSources, selectedAccountKeys, setSelectedAccountKeys,
    showCcCustomPath, setShowCcCustomPath, ccFilePath, setCcFilePath, ccCustomLoading,
    handleLoadCustomCcSwitch, authorizeApiKeys, setAuthorizeApiKeys, handleImportAccounts,
  } = scan;

  const scopedCandidates = useMemo(
    () => candidates.filter((c) => matchesAgentScope(scopeAgent, c.platformId)),
    [candidates, scopeAgent],
  );

  const allMergedAccounts = useMemo(
    () => mergeCandidatesByAccount(scopedCandidates),
    [scopedCandidates],
  );

  const { pending: mergedAccounts, hiddenImportedCount } = useMemo(
    () => filterPendingMergedAccounts(allMergedAccounts),
    [allMergedAccounts],
  );

  const thirdPartyToolGroups = useMemo(() => {
    const annotated = annotateCrossSourceDuplicates(scopedCandidates);
    return groupThirdPartyTools(
      annotated.filter((e) => e.item.category === 'migration_tool'),
      detectedScanSources,
      scanWarnings,
    );
  }, [scopedCandidates, detectedScanSources, scanWarnings]);

  const ccSwitchMissingGroup = useMemo(
    () =>
      thirdPartyToolGroups.find(
        (g) => g.sourceId === 'cc_switch' && g.missingDefaultDb,
      ) ?? null,
    [thirdPartyToolGroups],
  );

  const activeTabAccounts = useMemo(
    () => filterMergedByTab(mergedAccounts, activeTab, thirdPartyToolFilter),
    [mergedAccounts, activeTab, thirdPartyToolFilter],
  );

  const activeAgentGroups = useMemo(
    () => groupMergedByAgent(activeTabAccounts),
    [activeTabAccounts],
  );

  const allSelectedAccounts = useMemo(
    () => mergedAccounts.filter((entry) => selectedAccountKeys.has(entry.accountKey)),
    [mergedAccounts, selectedAccountKeys],
  );

  const activeTabSelectedAccounts = useMemo(
    () => activeTabAccounts.filter((entry) => selectedAccountKeys.has(entry.accountKey)),
    [activeTabAccounts, selectedAccountKeys],
  );

  const targetImportAccounts =
    activeTab === 'all' ? allSelectedAccounts : activeTabSelectedAccounts;

  const otherTabsSelectedCount = Math.max(
    0,
    allSelectedAccounts.length - activeTabSelectedAccounts.length,
  );

  const multiSourceAccountCount = useMemo(
    () => mergedAccounts.filter((entry) => entry.sources.length > 1).length,
    [mergedAccounts],
  );

  const activeTabNewCount = useMemo(
    () =>
      activeTabAccounts.filter(
        (entry) => resolveStatusForScope(entry, activeTab, thirdPartyToolFilter) === 'new',
      ).length,
    [activeTabAccounts, activeTab, thirdPartyToolFilter],
  );

  const hasSelectedApiKeyProvider = useMemo(() => {
    const check = (entries: MergedAccountCandidate[], useScope: boolean) =>
      entries.some((entry) => {
        const cand = useScope
          ? resolveCandidateForScope(entry, activeTab, thirdPartyToolFilter)
          : entry.primaryCandidate;
        return cand.importAction === 'cc_switch_provider' && cand.hasApiKey;
      });
    return (
      check(targetImportAccounts, activeTab !== 'all') ||
      (activeTab !== 'all' && check(allSelectedAccounts, false))
    );
  }, [activeTab, allSelectedAccounts, targetImportAccounts, thirdPartyToolFilter]);

  const globalWarnings = useMemo(
    () => scanWarnings.filter((w) => !isCcSwitchMissingDbWarning(w)),
    [scanWarnings],
  );

  const getTabCount = (tab: VaultScanTabKey) =>
    filterMergedByTab(mergedAccounts, tab).length;

  const getTabSelectedCount = (tab: VaultScanTabKey) =>
    filterMergedByTab(mergedAccounts, tab).filter((e) =>
      selectedAccountKeys.has(e.accountKey),
    ).length;

  const activeScopeLabel = (() => {
    if (activeTab === 'all') return '全部';
    if (activeTab === 'migration_tool' && thirdPartyToolFilter !== 'all') {
      const grp = thirdPartyToolGroups.find((g) => g.sourceId === thirdPartyToolFilter);
      if (grp) return grp.displayName;
    }
    return SCAN_TABS.find((tb) => tb.key === activeTab)?.label ?? '当前页';
  })();

  const handleSelectTab = (tab: VaultScanTabKey) => {
    setActiveTab(tab);
    if (tab !== 'migration_tool') {
      setThirdPartyToolFilter('all');
    }
  };

  const toggleAccount = (accountKey: string) => {
    setSelectedAccountKeys((prev) => {
      const next = new Set(prev);
      if (next.has(accountKey)) next.delete(accountKey);
      else next.add(accountKey);
      return next;
    });
  };

  const handleSelectAllNewInView = () => {
    const pickedKeys = selectNewAccountKeysForScope(
      mergedAccounts,
      activeTab,
      thirdPartyToolFilter,
    );
    if (activeTab === 'all') {
      setSelectedAccountKeys(pickedKeys);
      return;
    }
    setSelectedAccountKeys((prev) => {
      const next = new Set(prev);
      for (const entry of activeTabAccounts) {
        next.delete(entry.accountKey);
      }
      for (const k of pickedKeys) {
        next.add(k);
      }
      return next;
    });
  };

  const handleClearInView = () => {
    if (activeTab === 'all') {
      setSelectedAccountKeys(new Set());
      return;
    }
    setSelectedAccountKeys((prev) => {
      const next = new Set(prev);
      for (const entry of activeTabAccounts) {
        next.delete(entry.accountKey);
      }
      return next;
    });
  };

  const toggleAgentGroupSelection = (group: AgentAccountGroup) => {
    if (group.items.length === 0) return;
    const allSelected = group.items.every((e) => selectedAccountKeys.has(e.accountKey));
    setSelectedAccountKeys((prev) => {
      const next = new Set(prev);
      if (allSelected) {
        for (const e of group.items) next.delete(e.accountKey);
      } else {
        const newItems = group.items.filter(
          (e) => resolveStatusForScope(e, activeTab, thirdPartyToolFilter) === 'new',
        );
        const targets =
          newItems.length > 0
            ? newItems
            : group.items.filter(
                (e) =>
                  resolveStatusForScope(e, activeTab, thirdPartyToolFilter) !== 'duplicate',
              );
        for (const e of targets) next.add(e.accountKey);
      }
      return next;
    });
  };

  const showCcFallbackHere =
    activeTab === 'migration_tool' &&
    ccSwitchMissingGroup !== null &&
    (thirdPartyToolFilter === 'all' || thirdPartyToolFilter === 'cc_switch');

  return (
    <>
      <div className="ss-mig-privacy-bar">
        <ShieldCheck size={14} aria-hidden="true" />
        <span>
          {scopeAgent === 'all'
            ? '同一账号只列一次，旁边标明来源。不会显示完整密钥或修改原始数据。'
            : `这里只列出 ${platformTitle} 账号。相同账号已合并，来源都保留。`}
        </span>
      </div>

      {/* 5 Top Source Filter Tabs */}
      <div className="dt-segmented ss-mig-tabs" role="tablist" aria-label="按来源筛选">
        {SCAN_TABS.map((tab) => {
          const isActive = activeTab === tab.key;
          const count = getTabCount(tab.key);
          const selCount = getTabSelectedCount(tab.key);
          return (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={isActive}
              className={`dt-seg-btn ss-mig-tab${isActive ? ' is-active' : ''}`}
              onClick={() => handleSelectTab(tab.key)}
            >
              {renderCategoryIcon(tab.icon, 12)}
              <span>{tab.label}</span>
              <span className="ss-mig-tab-badge">{count}</span>
              {tab.key !== 'all' && selCount > 0 && (
                <span className="ss-mig-tab-sel" title={`此来源已选 ${selCount} 个账号`}>
                  {selCount}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {globalWarnings.map((w, i) => (
        <div key={i} className="dt-notice">
          {w}
        </div>
      ))}

      {/* Third-party tool sub-filter pills inside 第三方工具 tab */}
      {activeTab === 'migration_tool' && thirdPartyToolGroups.length > 0 && (
        <div className="ss-mig-tool-pills" aria-label="第三方工具筛选">
          <button
            type="button"
            className={`ss-mig-tool-pill${thirdPartyToolFilter === 'all' ? ' is-active' : ''}`}
            onClick={() => setThirdPartyToolFilter('all')}
          >
            全部工具 ({filterMergedByTab(mergedAccounts, 'migration_tool').length})
          </button>
          {thirdPartyToolGroups.map((group) => (
            <button
              key={group.sourceId}
              type="button"
              className={`ss-mig-tool-pill${thirdPartyToolFilter === group.sourceId ? ' is-active' : ''}`}
              onClick={() => setThirdPartyToolFilter(group.sourceId)}
            >
              {group.displayName} (
              {
                filterMergedByTab(mergedAccounts, 'migration_tool', group.sourceId)
                  .length
              }
              )
            </button>
          ))}
        </div>
      )}

      {scanning && (
        <div className="ss-mig-scan-status">
          正在查找本机账号并合并重复项…
        </div>
      )}

      {/* Per-View Action Bar */}
      {activeTabAccounts.length > 0 && (
        <div className="ss-mig-batch-cta">
          <div className="ss-mig-batch-info">
            {activeTab === 'all' ? (
              <span>
                共 <strong>{mergedAccounts.length}</strong> 个账号
                {multiSourceAccountCount > 0 && (
                  <>
                    （<strong>{multiSourceAccountCount}</strong> 个在多个来源中同时存在）
                  </>
                )}
                ，已勾选 <strong>{allSelectedAccounts.length}</strong> 个
                {hiddenImportedCount > 0 && (
                  <span className="ss-mig-other-hint">
                    {' '}
                    · 已隐藏 {hiddenImportedCount} 个已导入账号
                  </span>
                )}
              </span>
            ) : (
              <span>
                当前筛选 <strong>{activeTabAccounts.length}</strong> 个账号，已选{' '}
                <strong>{activeTabSelectedAccounts.length}</strong> 个
                {hiddenImportedCount > 0 && (
                  <span className="ss-mig-other-hint">
                    {' '}
                    · 已隐藏 {hiddenImportedCount} 个已导入账号
                  </span>
                )}
                {otherTabsSelectedCount > 0 && (
                  <span className="ss-mig-other-hint">
                    {' '}
                    · 其他来源另有 {otherTabsSelectedCount} 个已选
                  </span>
                )}
              </span>
            )}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
            <button
              type="button"
              className="dt-btn-ghost"
              onClick={handleSelectAllNewInView}
              disabled={activeTabNewCount === 0}
            >
              {activeTab === 'all' ? '全选新增' : '全选本页新增'}
            </button>
            <button
              type="button"
              className="dt-btn-ghost"
              onClick={handleClearInView}
              disabled={activeTabSelectedAccounts.length === 0}
            >
              {activeTab === 'all' ? '清空' : '清空本页'}
            </button>
          </div>
        </div>
      )}

      <div className="ss-mig-cat-scroll">
        {!scanning &&
          scanDone &&
          activeTabAccounts.length === 0 &&
          !showCcFallbackHere && (
            <div className="ss-mig-scan-status">
              {activeTab === 'all'
                ? hiddenImportedCount > 0
                  ? `扫描到的 ${hiddenImportedCount} 个账号均已导入，暂无新账号。如需添加其他账号，可直接使用下方备选方式。`
                  : `未在默认路径扫描到可导入的${scopeAgent === 'all' ? '' : ` ${platformTitle}`} 账号，可直接使用下方备选方式添加。`
                : filterMergedByTab(allMergedAccounts, activeTab, thirdPartyToolFilter)
                      .length > 0
                  ? `「${activeScopeLabel}」中扫描到的账号均已导入。`
                  : `「${activeScopeLabel}」里没找到账号。试试其他来源，或使用下方备选方式。`}
            </div>
          )}

        {activeTabAccounts.length > 0 && (
          <VaultCandidateList
            groups={scopeAgent === 'all' ? activeAgentGroups : null}
            accounts={activeTabAccounts}
            activeTab={activeTab}
            thirdPartyToolFilter={thirdPartyToolFilter}
            selectedAccountKeys={selectedAccountKeys}
            authorizeApiKeys={authorizeApiKeys}
            toggleAccount={toggleAccount}
            toggleAgentGroupSelection={toggleAgentGroupSelection}
          />
        )}

        {/* Discreet inline CC Switch fallback ONLY when detected without default db */}
        {showCcFallbackHere && (
          <div className="ss-mig-inline-fallback">
            <div className="ss-mig-inline-fallback-head">
              <span>已检测到 CC Switch，但默认路径未找到 cc-switch.db。</span>
              <button
                type="button"
                className="dt-btn-ghost"
                onClick={() => setShowCcCustomPath((v) => !v)}
              >
                {showCcCustomPath ? '收起' : '手动指定备份文件…'}
              </button>
            </div>
            {showCcCustomPath && (
              <div className="ss-mig-inline-fallback-form">
                <input
                  type="text"
                  className="dt-input dt-input-mono"
                  value={ccFilePath}
                  onChange={(e) => setCcFilePath(e.target.value)}
                  placeholder="填写 .sql 或 .db 备份文件路径"
                />
                <button
                  type="button"
                  className="dt-btn"
                  disabled={ccCustomLoading || !ccFilePath.trim()}
                  onClick={() => void handleLoadCustomCcSwitch()}
                >
                  {ccCustomLoading ? '读取中…' : '读取'}
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Always-visible fallback bar — Browser OAuth highlighted first */}
      <div className="ss-mig-fallback-bar">
        <span className="ss-mig-fallback-label">
          没扫到想加的新号？直接登录或导入：
        </span>
        <div className="ss-mig-fallback-actions">
          {supportsVaultOAuth(scopeAgent) && (
            <button
              type="button"
              className="dt-btn ss-mig-oauth-btn"
              title="打开浏览器登录全新账号"
              disabled={busy}
              onClick={() => openManualSource('oauth')}
            >
              <ExternalLink size={13} aria-hidden="true" />
              <span>{scopeAgent === 'claude_manager' ? '添加 Claude 账号' : '浏览器 OAuth 登录'}</span>
              <span className="ss-mig-oauth-tag">新账号</span>
            </button>
          )}
          <button
            type="button"
            className="dt-btn-ghost"
            disabled={busy}
            onClick={() => openManualSource('json')}
          >
            <Upload size={12} aria-hidden="true" />
            <span>JSON 批量导入</span>
          </button>
        </div>
      </div>

      {hasSelectedApiKeyProvider && (
        <div className="ss-mig-auth-opts">
          <label className="ss-mig-check">
            <input
              type="checkbox"
              className="dt-checkbox"
              checked={authorizeApiKeys}
              onChange={(e) => setAuthorizeApiKeys(e.target.checked)}
            />
            <span>
              也把密钥加密保存为可切换的账号。导入后不会自动切换。不勾选只保存供应商模板。
            </span>
          </label>
        </div>
      )}

      <div className="dt-modal-foot">
        <button type="button" className="dt-btn" onClick={handleCloseModal}>
          取消
        </button>
        {activeTab !== 'all' &&
          allSelectedAccounts.length > targetImportAccounts.length && (
            <button
              type="button"
              className="dt-btn"
              disabled={busy}
              onClick={() => void handleImportAccounts(allSelectedAccounts, false)}
            >
              {busy ? '正在导入…' : `导入全部已选（${allSelectedAccounts.length}）`}
            </button>
          )}
        <button
          type="button"
          className="dt-btn-primary"
          disabled={busy || targetImportAccounts.length === 0}
          onClick={() =>
            void handleImportAccounts(targetImportAccounts, activeTab !== 'all')
          }
        >
          {busy
            ? '正在导入…'
            : activeTab === 'all'
              ? `导入已选（${allSelectedAccounts.length}）`
              : `仅导入「${activeScopeLabel}」已选（${targetImportAccounts.length}）`}
        </button>
      </div>
    </>
  );
}
