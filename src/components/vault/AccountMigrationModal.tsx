import { displayError } from '../../utils/displayError';
import { maskAccountLabel } from '../../utils/privacy';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArrowLeftRight,
  Check,
  CheckCircle2,
  ChevronLeft,
  Copy,
  ExternalLink,
  Layers,
  Monitor,
  Plug,
  Radar,
  RefreshCw,
  ShieldCheck,
  Terminal,
  Upload,
  X,
} from 'lucide-react';
import type { PlatformId } from '../../types/platform';
import { getPlatformLabel, renderPlatformIcon } from '../../utils/platformMeta';
import {
  importAgyToolsSource,
  importCcSwitchSource,
  importCodebuddyExtension,
  previewCcSwitchSource,
  scanExtractableAccounts,
  type ExistingAccountRef,
  type ExistingProviderRef,
} from '../../services/vault/vaultMigrationService';
import {
  VAULT_SOURCE_CATEGORY_ORDER,
  annotateCrossSourceDuplicates,
  defaultSelectedAccountKeys,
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
  type MergedAccountSource,
  type VaultScanTabKey,
  type VaultSourceCategoryKey,
} from '../../services/vault/vaultScanHelpers';
import type {
  AccountAuthStatus,
  DiscoveredToolSource,
  ExtractedAccountCandidate,
  MigrationItemResult,
  VaultMigrationReport,
} from '../../services/vault/vaultTypes';

export interface VaultOAuthReauthTarget {
  accountId: string;
  platformId: PlatformId;
  label: string;
  email?: string;
  authStatus: AccountAuthStatus;
  validationUrl?: string;
}
import {
  OAUTH_BROWSER_MODE_CHANGED_EVENT,
  cancelVaultOAuthSession,
  completeVaultOAuthSession,
  getGlobalOAuthBrowserMode,
  getOAuthPlatformLabel,
  getOAuthPlatformsForScope,
  normalizeOAuthPlatformId,
  reopenVaultOAuthUrl,
  startVaultOAuthSession,
  submitVaultOAuthCallback,
  supportsVaultOAuth,
  type OAuthBrowserMode,
  type VaultOAuthSession,
} from '../../services/vault/vaultOAuthService';

type WizardStep = 'discover' | 'manual' | 'report';
type ManualSourceKind = 'json' | 'oauth';

function resolveDefaultOAuthPlatform(
  scopeAgent: PlatformId | 'all',
  fallbackPlatform: PlatformId,
): PlatformId {
  const options = getOAuthPlatformsForScope(scopeAgent);
  if (scopeAgent !== 'all' && options.length > 0) {
    return options[0].id;
  }
  const normalizedFallback = normalizeOAuthPlatformId(fallbackPlatform);
  if (options.some((item) => item.id === normalizedFallback)) {
    return normalizedFallback;
  }
  return options[0]?.id ?? 'codex';
}

function isAntigravityUnifiedCliMissingError(err: unknown): boolean {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  return (
    raw.includes('ANTIGRAVITY_UNIFIED_CLI_REQUIRED') ||
    raw.includes('ANTIGRAVITY_UNIFIED_CLI_OUTDATED')
  );
}

const JSON_PLATFORMS: Array<{ id: PlatformId; label: string }> = [
  { id: 'codex', label: 'Codex' },
  { id: 'antigravity', label: 'Antigravity' },
  { id: 'claude_manager', label: 'Claude Code' },
  { id: 'cursor', label: 'Cursor' },
  { id: 'github-copilot', label: 'GitHub Copilot' },
  { id: 'windsurf', label: 'Windsurf' },
  { id: 'kiro', label: 'Kiro' },
  { id: 'zed', label: 'Zed' },
  { id: 'trae', label: 'Trae' },
  { id: 'trae_cn', label: 'Trae CN' },
  { id: 'codebuddy', label: 'CodeBuddy' },
  { id: 'codebuddy_cn', label: 'CodeBuddy CN' },
  { id: 'qoder', label: 'Qoder' },
  { id: 'qoder_cn', label: 'Qoder CN' },
  { id: 'workbuddy', label: 'WorkBuddy' },
  { id: 'workbuddy_ai', label: 'WorkBuddy AI' },
  { id: 'minimaxcode', label: 'MiniMax Code' },
  { id: 'zcode', label: 'ZCode' },
  { id: 't3code', label: 'T3Code' },
  { id: 'grok', label: 'Grok' },
];

const SCAN_TABS: Array<{
  key: VaultScanTabKey;
  label: string;
  icon: 'all' | 'app' | 'cli' | 'ext' | 'tool';
}> = [
  { key: 'all', label: '全部', icon: 'all' },
  ...VAULT_SOURCE_CATEGORY_ORDER,
];

interface AccountMigrationModalProps {
  open: boolean;
  scopeAgent: PlatformId | 'all';
  platformId: PlatformId;
  platformTitle: string;
  discoveredTools: DiscoveredToolSource[];
  existingProviders: ExistingProviderRef[];
  existingAccounts: ExistingAccountRef[];
  initialTab?: VaultScanTabKey;
  reauthTarget?: VaultOAuthReauthTarget | null;
  onClose: () => void;
  onRefreshDiscoveredTools?: () => Promise<DiscoveredToolSource[]>;
  onImportLocal: (platformId: PlatformId) => Promise<string>;
  onImportExtension?: () => Promise<number>;
  onImportJson: (platformId: PlatformId, jsonText: string) => Promise<number>;
  onAddApiKey?: (platformId: PlatformId, input: { label: string; apiKey: string }) => Promise<void>;
  onStartOAuth?: (platformId: PlatformId) => Promise<unknown>;
  onAfterImport: () => Promise<void>;
}

const STATUS_META: Record<string, { label: string; cls: string }> = {
  new: { label: '新增', cls: 'is-ok' },
  duplicate: { label: '已存在(跳过)', cls: 'is-muted' },
  conflict: { label: '冲突', cls: 'is-warn' },
  needs_auth: { label: '需授权', cls: 'is-warn' },
};

function renderCategoryIcon(icon: 'all' | 'tool' | 'app' | 'cli' | 'ext', size = 13) {
  if (icon === 'all') return <Layers size={size} aria-hidden="true" />;
  if (icon === 'tool') return <ArrowLeftRight size={size} aria-hidden="true" />;
  if (icon === 'cli') return <Terminal size={size} aria-hidden="true" />;
  if (icon === 'ext') return <Plug size={size} aria-hidden="true" />;
  return <Monitor size={size} aria-hidden="true" />;
}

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

function buildReportFromItems(
  srcName: string,
  items: MigrationItemResult[],
): VaultMigrationReport {
  return {
    source: srcName,
    succeeded: items.filter((i) => i.status === 'succeeded').length,
    existing: items.filter((i) => i.status === 'existing').length,
    needsAuth: items.filter((i) => i.status === 'needs_auth').length,
    failed: items.filter((i) => i.status === 'failed').length,
    importedAccounts: items.filter((i) => i.status === 'succeeded' && i.kind === 'account').length,
    importedProviders: items.filter((i) => i.status === 'succeeded' && i.kind === 'provider').length,
    items,
    providers: [],
  };
}

export function AccountMigrationModal({
  open,
  scopeAgent,
  platformId,
  platformTitle,
  discoveredTools,
  existingProviders,
  existingAccounts,
  initialTab = 'all',
  reauthTarget = null,
  onClose,
  onImportLocal,
  onImportExtension,
  onImportJson,
  onAfterImport,
}: AccountMigrationModalProps) {
  const { t } = useTranslation();
  const isTargetedReauth = Boolean(reauthTarget);
  const [step, setStep] = useState<WizardStep>(() => (reauthTarget ? 'manual' : 'discover'));
  const [manualSource, setManualSource] = useState<ManualSourceKind>(() =>
    reauthTarget ? 'oauth' : 'json',
  );
  const [activeTab, setActiveTab] = useState<VaultScanTabKey>(initialTab);
  const [thirdPartyToolFilter, setThirdPartyToolFilter] = useState<string>('all');
  const [scanning, setScanning] = useState(false);
  const [scanDone, setScanDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [scanWarnings, setScanWarnings] = useState<string[]>([]);
  const [detectedScanSources, setDetectedScanSources] =
    useState<DiscoveredToolSource[]>(discoveredTools);
  const [candidates, setCandidates] = useState<ExtractedAccountCandidate[]>([]);
  const [selectedAccountKeys, setSelectedAccountKeys] = useState<Set<string>>(new Set());

  // Discreet inline CC Switch backup path fallback (ONLY shown when detected without default db)
  const [showCcCustomPath, setShowCcCustomPath] = useState(false);
  const [ccFilePath, setCcFilePath] = useState('');
  const [ccCustomLoading, setCcCustomLoading] = useState(false);
  const [authorizeApiKeys, setAuthorizeApiKeys] = useState(true);

  // JSON / OAuth
  const [jsonPlatform, setJsonPlatform] = useState<PlatformId>(platformId);
  const [jsonInput, setJsonInput] = useState('');
  const [jsonFileName, setJsonFileName] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [oauthPlatform, setOauthPlatform] = useState<PlatformId>(() =>
    reauthTarget
      ? normalizeOAuthPlatformId(reauthTarget.platformId)
      : resolveDefaultOAuthPlatform(scopeAgent, platformId),
  );
  const [oauthSession, setOauthSession] = useState<VaultOAuthSession | null>(null);
  const [oauthWaiting, setOauthWaiting] = useState(false);
  const [oauthCallbackInput, setOauthCallbackInput] = useState('');
  const [oauthCallbackBusy, setOauthCallbackBusy] = useState(false);
  const [oauthCopiedKey, setOauthCopiedKey] = useState<'code' | 'url' | null>(null);
  const [oauthOfferLegacyAgy, setOauthOfferLegacyAgy] = useState(false);
  const [oauthBrowserMode, setOauthBrowserMode] = useState<OAuthBrowserMode>(() =>
    getGlobalOAuthBrowserMode(),
  );
  const oauthSessionRef = useRef<VaultOAuthSession | null>(null);
  const activeOAuthRunRef = useRef(0);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const sync = () => setOauthBrowserMode(getGlobalOAuthBrowserMode());
    window.addEventListener(OAUTH_BROWSER_MODE_CHANGED_EVENT, sync);
    return () => window.removeEventListener(OAUTH_BROWSER_MODE_CHANGED_EVENT, sync);
  }, []);

  const [report, setReport] = useState<VaultMigrationReport | null>(null);

  const cancelActiveOAuth = async () => {
    activeOAuthRunRef.current += 1;
    const current = oauthSessionRef.current;
    oauthSessionRef.current = null;
    setOauthSession(null);
    setOauthWaiting(false);
    setOauthCallbackInput('');
    setOauthCallbackBusy(false);
    if (current) {
      await cancelVaultOAuthSession(current);
    }
  };

  useEffect(() => {
    return () => {
      clearTimeout(copyTimerRef.current);
      const current = oauthSessionRef.current;
      oauthSessionRef.current = null;
      activeOAuthRunRef.current += 1;
      if (current) {
        void cancelVaultOAuthSession(current);
      }
    };
  }, []);

  const runUnifiedScan = async () => {
    setScanning(true);
    setError(null);
    try {
      const res = await scanExtractableAccounts({
        platformFilter: scopeAgent === 'all' ? null : scopeAgent,
        existingAccounts,
        existingProviders,
      });
      const scoped = res.items.filter((item) => matchesAgentScope(scopeAgent, item.platformId));
      setCandidates(scoped);
      setDetectedScanSources(res.detectedSources);
      setScanWarnings(res.warnings);
      const { pending } = filterPendingMergedAccounts(mergeCandidatesByAccount(scoped));
      setSelectedAccountKeys(defaultSelectedAccountKeys(pending));
      setScanDone(true);
    } catch (err) {
      setCandidates([]);
      setDetectedScanSources(discoveredTools);
      setSelectedAccountKeys(new Set());
      setScanWarnings([]);
      setScanDone(true);
      setError(displayError(err));
    } finally {
      setScanning(false);
    }
  };

  useEffect(() => {
    if (!open) {
      void cancelActiveOAuth();
      return;
    }
    setError(null);
    setReport(null);
    setAuthorizeApiKeys(true);
    setShowCcCustomPath(false);
    setCcFilePath('');
    setOauthOfferLegacyAgy(false);
    setOauthCopiedKey(null);
    setDetectedScanSources(discoveredTools);
    setJsonPlatform(platformId);
    void cancelActiveOAuth();

    if (reauthTarget) {
      setStep('manual');
      setManualSource('oauth');
      setOauthPlatform(normalizeOAuthPlatformId(reauthTarget.platformId));
      setScanDone(true);
      return;
    }

    setStep('discover');
    setActiveTab(initialTab);
    setThirdPartyToolFilter('all');
    setOauthPlatform(resolveDefaultOAuthPlatform(scopeAgent, platformId));
    setScanDone(false);

    void runUnifiedScan();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialTab, scopeAgent, platformId, reauthTarget?.accountId, reauthTarget?.platformId]);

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

  const availableJsonPlatforms = useMemo(
    () =>
      scopeAgent === 'all'
        ? JSON_PLATFORMS
        : JSON_PLATFORMS.filter((p) => matchesAgentScope(scopeAgent, p.id)),
    [scopeAgent],
  );

  const availableOAuthPlatforms = useMemo(
    () => getOAuthPlatformsForScope(scopeAgent),
    [scopeAgent],
  );

  const activeOAuthPlatformId = reauthTarget
    ? normalizeOAuthPlatformId(reauthTarget.platformId)
    : scopeAgent === 'all'
      ? oauthPlatform
      : availableOAuthPlatforms[0]?.id ?? normalizeOAuthPlatformId(platformId);
  const activeOAuthPlatformLabel = getOAuthPlatformLabel(activeOAuthPlatformId);

  if (!open) return null;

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

  const openManualSource = (next: ManualSourceKind) => {
    void cancelActiveOAuth();
    setOauthOfferLegacyAgy(false);
    setManualSource(next);
    setError(null);
    setStep('manual');
  };

  const handleCloseModal = () => {
    void cancelActiveOAuth();
    onClose();
  };

  const handleBackToDiscover = () => {
    void cancelActiveOAuth();
    setOauthOfferLegacyAgy(false);
    setError(null);
    setStep('discover');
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

  /** Discreet inline CC Switch backup file loader (stays inside the modal tab). */
  const handleLoadCustomCcSwitch = async () => {
    const targetPath = ccFilePath.trim();
    if (!targetPath) {
      setError('请填写 CC Switch 导出的 .sql 或 .db 文件路径。');
      return;
    }
    setCcCustomLoading(true);
    setError(null);
    try {
      const res = await previewCcSwitchSource({
        filePath: targetPath,
        existingProviders,
        existingAccounts,
      });

      const importedCandidates: ExtractedAccountCandidate[] = [];
      for (const p of res.providers) {
        if (!matchesAgentScope(scopeAgent, p.platformId)) continue;
        const isDirectAccount =
          p.hasApiKey && (p.platformId === 'codex' || p.platformId === 'claude_manager');
        const detail = [
          p.baseUrl,
          p.defaultModel ? `模型 ${p.defaultModel}` : '',
          p.apiKeyMasked ? `Key ${p.apiKeyMasked}` : '',
        ]
          .filter(Boolean)
          .join(' · ');
        importedCandidates.push({
          id: `cc_switch::provider::${p.id}`,
          sourceId: 'cc_switch',
          sourceName: 'CC Switch',
          category: 'migration_tool',
          kind: isDirectAccount ? 'account' : 'provider',
          platformId: p.platformId,
          label: p.name,
          detail,
          status: p.status,
          reason: p.reason,
          importAction: 'cc_switch_provider',
          ccItemId: p.id,
          hasApiKey: p.hasApiKey,
          sourcePath: res.sourceLabel,
        });
      }
      for (const a of res.accounts) {
        if (!matchesAgentScope(scopeAgent, a.platformId)) continue;
        importedCandidates.push({
          id: `cc_switch::account::${a.id}`,
          sourceId: 'cc_switch',
          sourceName: 'CC Switch',
          category: 'migration_tool',
          kind: 'account',
          platformId: a.platformId,
          label: a.label,
          detail: a.planLabel || '官方账号身份提示',
          status: a.status,
          reason: a.reason,
          importAction: 'cc_switch_account',
          ccItemId: a.id,
          hasApiKey: false,
          sourcePath: res.sourceLabel,
        });
      }

      const nextCandidates = [
        ...candidates.filter((c) => c.sourceId !== 'cc_switch'),
        ...importedCandidates,
      ];
      setCandidates(nextCandidates);

      const nonMissingWarnings = res.warnings.filter((w) => !isCcSwitchMissingDbWarning(w));
      setScanWarnings((prev) => [
        ...prev.filter((w) => !isCcSwitchMissingDbWarning(w)),
        ...nonMissingWarnings,
      ]);

      const nextMerged = mergeCandidatesByAccount(
        nextCandidates.filter((c) => matchesAgentScope(scopeAgent, c.platformId)),
      );
      const { pending: nextPending } = filterPendingMergedAccounts(nextMerged);
      const ccNewKeys = selectNewAccountKeysForScope(
        nextPending,
        'migration_tool',
        'cc_switch',
      );
      setSelectedAccountKeys((prev) => {
        const next = new Set(prev);
        for (const k of ccNewKeys) next.add(k);
        return next;
      });
      setShowCcCustomPath(false);
    } catch (err) {
      setError(displayError(err));
    } finally {
      setCcCustomLoading(false);
    }
  };

  /** Commit selected merged accounts using either the active tab's concrete source or the primary source. */
  const handleImportAccounts = async (
    entriesToCommit: MergedAccountCandidate[],
    useActiveTabSource: boolean,
  ) => {
    if (entriesToCommit.length === 0) return;

    const concreteItems = entriesToCommit.map((entry) =>
      useActiveTabSource
        ? resolveCandidateForScope(entry, activeTab, thirdPartyToolFilter)
        : entry.primaryCandidate,
    );

    setBusy(true);
    setError(null);
    const results: MigrationItemResult[] = [];
    const seenLocalPlatforms = new Set<string>();
    const seenCodebuddyModes = new Set<string>();
    let syncedAgExt = false;

    const ccProviderIds: string[] = [];
    const ccAccountIds: string[] = [];
    const agyIds: string[] = [];

    try {
      for (const item of concreteItems) {
        const pid = item.platformId as PlatformId;
        if (item.importAction === 'cc_switch_provider') {
          if (item.ccItemId) ccProviderIds.push(item.ccItemId);
          continue;
        }
        if (item.importAction === 'cc_switch_account') {
          if (item.ccItemId) ccAccountIds.push(item.ccItemId);
          continue;
        }
        if (item.importAction === 'agy_tools') {
          if (item.ccItemId) agyIds.push(item.ccItemId);
          continue;
        }
        if (item.importAction === 'oauth_only') {
          results.push({
            id: item.id,
            kind: 'account',
            platformId: pid,
            name: maskAccountLabel(item.label),
            status: 'needs_auth',
            message: item.reason,
          });
          continue;
        }
        if (item.importAction === 'extension_sync') {
          if (syncedAgExt) continue;
          syncedAgExt = true;
          try {
            if (!onImportExtension) throw new Error('扩展同步回调未就绪。');
            const count = await onImportExtension();
            results.push({
              id: item.id,
              kind: 'account',
              platformId: pid,
              name: item.sourceName,
              status: 'succeeded',
              message: count > 0 ? `已从扩展同步 ${count} 个账号。` : '扩展中暂无可新增账号。',
            });
          } catch (err) {
            results.push({
              id: item.id,
              kind: 'account',
              platformId: pid,
              name: item.sourceName,
              status: 'failed',
              message: displayError(err),
            });
          }
          continue;
        }
        if (
          item.importAction === 'codebuddy_vscode_ext' ||
          item.importAction === 'codebuddy_cn_vscode_ext' ||
          item.importAction === 'codebuddy_cli'
        ) {
          const mode: 'global' | 'cn' | 'cli' =
            item.importAction === 'codebuddy_cli'
              ? 'cli'
              : item.importAction === 'codebuddy_cn_vscode_ext'
                ? 'cn'
                : 'global';
          if (seenCodebuddyModes.has(mode)) continue;
          seenCodebuddyModes.add(mode);
          try {
            const msg = await importCodebuddyExtension(mode);
            results.push({
              id: item.id,
              kind: 'account',
              platformId: pid,
              name: maskAccountLabel(item.label),
              status: 'succeeded',
              message: msg,
            });
          } catch (err) {
            results.push({
              id: item.id,
              kind: 'account',
              platformId: pid,
              name: maskAccountLabel(item.label),
              status: 'failed',
              message: displayError(err),
            });
          }
          continue;
        }
        // Standard local_import (deduplicated per platformId so App + CLI sharing one auth file only import once)
        if (seenLocalPlatforms.has(pid)) continue;
        seenLocalPlatforms.add(pid);
        try {
          const msg = await onImportLocal(pid);
          results.push({
            id: item.id,
            kind: 'account',
            platformId: pid,
            name: maskAccountLabel(item.label),
            status: 'succeeded',
            message: msg,
          });
        } catch (err) {
          results.push({
            id: item.id,
            kind: 'account',
            platformId: pid,
            name: maskAccountLabel(item.label),
            status: 'failed',
            message: displayError(err),
          });
        }
      }

      if (ccProviderIds.length > 0 || ccAccountIds.length > 0) {
        try {
          const ccRep = await importCcSwitchSource({
            filePath: ccFilePath.trim() || undefined,
            selectedProviderIds: ccProviderIds,
            selectedAccountIds: ccAccountIds,
            authorizeApiKeys,
            conflictStrategy: 'skip',
            existingProviders,
            existingAccounts,
          });
          results.push(...ccRep.items);
        } catch (err) {
          results.push({
            id: 'cc_switch',
            kind: 'provider',
            platformId: scopeAgent === 'all' ? 'codex' : scopeAgent,
            name: 'CC Switch',
            status: 'failed',
            message: displayError(err),
          });
        }
      }

      if (agyIds.length > 0) {
        try {
          const agyRep = await importAgyToolsSource(existingAccounts, agyIds);
          results.push(...agyRep.items);
        } catch (err) {
          results.push({
            id: 'agy_tools',
            kind: 'account',
            platformId: 'antigravity',
            name: 'Antigravity Tools',
            status: 'failed',
            message: displayError(err),
          });
        }
      }

      setReport(buildReportFromItems('unified_scan', results));
      await onAfterImport().catch(() => {});
      setStep('report');
    } finally {
      setBusy(false);
    }
  };

  const handleJsonFilePick = async (file: File | undefined) => {
    if (!file) return;
    setJsonFileName(file.name);
    const text = await file.text();
    setJsonInput(text);
  };

  const handleDirectJson = async () => {
    setBusy(true);
    setError(null);
    try {
      const targetPid = scopeAgent === 'all' ? jsonPlatform : scopeAgent;
      const count = await onImportJson(targetPid, jsonInput);
      setJsonInput('');
      setJsonFileName('');
      setReport(
        buildReportFromItems('json', [
          {
            id: 'json',
            kind: 'account',
            platformId: targetPid,
            name: `${targetPid} JSON`,
            status: 'succeeded',
            message: `已导入 ${count} 个账号。`,
          },
        ]),
      );
      await onAfterImport();
      setStep('report');
    } catch (err) {
      setError(displayError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCopyOAuthValue = async (key: 'code' | 'url', value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setOauthCopiedKey(key);
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setOauthCopiedKey(null), 1800);
    } catch {
      setError('未能复制到剪贴板，请手动选中复制。');
    }
  };

  const handleOAuthCompleteSuccess = async (pid: PlatformId, accountLabel: string) => {
    oauthSessionRef.current = null;
    setOauthSession(null);
    setOauthWaiting(false);
    setOauthCallbackInput('');
    setOauthOfferLegacyAgy(false);
    setReport(
      buildReportFromItems('oauth', [
        {
          id: pid,
          kind: 'account',
          platformId: pid,
          name: maskAccountLabel(accountLabel),
          status: 'succeeded',
          message: `已通过浏览器 OAuth 登录并导入 ${getOAuthPlatformLabel(pid)} 账号。`,
        },
      ]),
    );
    await onAfterImport().catch(() => {});
    setStep('report');
  };

  const handleOAuthLaunch = async (antigravityMode: 'unified' | 'legacy' = 'unified') => {
    await cancelActiveOAuth();
    const runId = activeOAuthRunRef.current + 1;
    activeOAuthRunRef.current = runId;
    setBusy(true);
    setError(null);
    setOauthOfferLegacyAgy(false);
    setOauthCopiedKey(null);
    try {
      const session = await startVaultOAuthSession(activeOAuthPlatformId, {
        antigravityMode,
        accountId: reauthTarget?.accountId,
        expectedEmail: reauthTarget?.email,
        browserMode: oauthBrowserMode,
      });
      if (activeOAuthRunRef.current !== runId) {
        await cancelVaultOAuthSession(session);
        return;
      }
      oauthSessionRef.current = session;
      setOauthSession(session);
      setBusy(false);

      if (session.completionMode === 'auto_wait') {
        setOauthWaiting(true);
        void completeVaultOAuthSession(session)
          .then(async (done) => {
            if (activeOAuthRunRef.current !== runId) return;
            await handleOAuthCompleteSuccess(session.platformId, done.label);
          })
          .catch((err) => {
            if (activeOAuthRunRef.current !== runId) return;
            oauthSessionRef.current = null;
            setOauthSession(null);
            setOauthWaiting(false);
            const raw = err instanceof Error ? err.message : String(err ?? '');
            if (raw.includes('ANTIGRAVITY_OAUTH_ACCOUNT_MISMATCH')) {
              setError('浏览器中登录的 Google 账号与目标账号不一致，请切换为目标邮箱后重试。');
            } else {
              setError(displayError(err));
            }
          });
      }
    } catch (err) {
      if (activeOAuthRunRef.current !== runId) return;
      setBusy(false);
      setOauthWaiting(false);
      if (
        activeOAuthPlatformId === 'antigravity' &&
        antigravityMode === 'unified' &&
        isAntigravityUnifiedCliMissingError(err)
      ) {
        setOauthOfferLegacyAgy(true);
        setError('当前未检测到可用的 agy CLI（统一登录依赖官方 CLI），可改用旧版 OAuth 登录继续。');
      } else {
        setError(displayError(err));
      }
    }
  };

  const handleOAuthManualConfirm = async () => {
    const session = oauthSessionRef.current;
    if (!session) return;
    const runId = activeOAuthRunRef.current;
    setBusy(true);
    setError(null);
    try {
      const done = await completeVaultOAuthSession(session);
      if (activeOAuthRunRef.current !== runId) return;
      await handleOAuthCompleteSuccess(session.platformId, done.label);
    } catch (err) {
      if (activeOAuthRunRef.current !== runId) return;
      setError(displayError(err));
    } finally {
      if (activeOAuthRunRef.current === runId) {
        setBusy(false);
      }
    }
  };

  const handleOAuthCallbackSubmit = async () => {
    const session = oauthSessionRef.current;
    if (!session || !oauthCallbackInput.trim()) return;
    setOauthCallbackBusy(true);
    setError(null);
    try {
      await submitVaultOAuthCallback(session, oauthCallbackInput);
      setOauthCallbackInput('');
    } catch (err) {
      setError(displayError(err));
    } finally {
      setOauthCallbackBusy(false);
    }
  };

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

  const showCcFallbackHere =
    activeTab === 'migration_tool' &&
    ccSwitchMissingGroup !== null &&
    (thirdPartyToolFilter === 'all' || thirdPartyToolFilter === 'cc_switch');

  const scopedTitle = scopeAgent === 'all' ? '全部平台' : platformTitle;

  return (
    <div
      className="dt-modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) handleCloseModal();
      }}
    >
      <div
        className="dt-modal is-lg ss-mig-modal"
        role="dialog"
        aria-modal="true"
        aria-label="添加账号"
      >
        <div className="dt-modal-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {step !== 'discover' && !isTargetedReauth ? (
              <button
                type="button"
                className="dt-btn-ghost"
                onClick={handleBackToDiscover}
                aria-label="返回"
              >
                <ChevronLeft size={14} aria-hidden="true" />
                <span>返回</span>
              </button>
            ) : (
              <Radar size={15} aria-hidden="true" />
            )}
            <strong>
              {isTargetedReauth && step !== 'report'
                ? `${reauthTarget?.authStatus === 'pending_oauth' ? '授权登录' : '重新授权'} · ${maskAccountLabel(reauthTarget?.label)}`
                : step === 'discover'
                  ? `添加账号 · ${scopedTitle}`
                  : step === 'report'
                    ? '导入结果'
                    : manualSource === 'json'
                      ? `JSON 批量导入 · ${scopedTitle}`
                      : `浏览器 OAuth 登录 · ${activeOAuthPlatformLabel}`}
            </strong>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            {step === 'discover' && (
              <button
                type="button"
                className="dt-btn"
                disabled={scanning}
                onClick={() => void runUnifiedScan()}
              >
                <RefreshCw size={11} className={scanning ? 'spin' : undefined} />
                <span>{scanning ? '扫描中…' : '重新扫描'}</span>
              </button>
            )}
            <button type="button" className="dt-btn-ghost dt-btn-icon" onClick={handleCloseModal} aria-label="关闭">
              <X size={14} />
            </button>
          </div>
        </div>

        <div className="dt-modal-body">
          {error && <div className="dt-notice is-error">{error}</div>}

          {/* Account-Centric Unified Scan View */}
          {step === 'discover' && (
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

                {/* Grouped by Agent when scopeAgent === 'all'; flat merged list when scoped to one Agent */}
                {activeTabAccounts.length > 0 &&
                  (scopeAgent === 'all' ? (
                    activeAgentGroups.map(renderAgentGroup)
                  ) : (
                    <div className="ss-mig-list">{activeTabAccounts.map(renderAccountRow)}</div>
                  ))}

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
                      onClick={() => openManualSource('oauth')}
                    >
                      <ExternalLink size={13} aria-hidden="true" />
                      <span>浏览器 OAuth 登录</span>
                      <span className="ss-mig-oauth-tag">新账号</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="dt-btn-ghost"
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
          )}

          {/* Manual Input Step (OAuth / API Key / JSON) */}
          {step === 'manual' && (
            <div className="ss-vault-form">
              {manualSource === 'oauth' && (
                <>
                  {reauthTarget ? (
                    <div className="ss-mig-oauth-panel">
                      <p className="ss-vault-help" style={{ margin: 0 }}>
                        目标账号：<strong>{maskAccountLabel(reauthTarget.email || reauthTarget.label)}</strong>
                        （{activeOAuthPlatformLabel}）。请在浏览器中核对邮箱和工作区。选错账号可能会添加另一个账号。
                      </p>
                      {reauthTarget.validationUrl && (
                        <div className="ss-mig-oauth-actions">
                          <button
                            type="button"
                            className="dt-btn"
                            onClick={() => {
                              void reopenVaultOAuthUrl(reauthTarget.validationUrl!, oauthBrowserMode, {
                                platformId: reauthTarget.platformId,
                                title: '网页验证',
                              }).catch((err) => {
                                setError(displayError(err));
                              });
                            }}
                          >
                            <ExternalLink size={12} aria-hidden="true" />
                            <span>打开 Google 网页验证</span>
                          </button>
                        </div>
                      )}
                    </div>
                  ) : (
                    <p className="ss-vault-help">
                      建议优先从本机已登录客户端导入；仅在需要登录全新账号时使用浏览器 OAuth 授权。
                    </p>
                  )}
                  {!isTargetedReauth && scopeAgent === 'all' && (
                    <label className="ss-vault-field">
                      <span>目标平台</span>
                      <select
                        className="dt-input"
                        value={oauthPlatform}
                        onChange={(e) => {
                          void cancelActiveOAuth();
                          setError(null);
                          setOauthOfferLegacyAgy(false);
                          setOauthPlatform(e.target.value as PlatformId);
                        }}
                      >
                        {availableOAuthPlatforms.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}

                  {oauthOfferLegacyAgy && activeOAuthPlatformId === 'antigravity' && !oauthSession && (
                    <div className="ss-mig-oauth-fallback-row">
                      <span>官方统一登录需要安装较新版本的 agy CLI。</span>
                      <button
                        type="button"
                        className="dt-btn"
                        disabled={busy}
                        onClick={() => void handleOAuthLaunch('legacy')}
                      >
                        改用旧版 OAuth 登录
                      </button>
                    </div>
                  )}

                  {oauthSession && (
                    <div className="ss-mig-oauth-panel">
                      <div className="ss-mig-oauth-status">
                        {oauthWaiting && oauthSession.manualInputKind !== 'auth_code' && (
                          <RefreshCw size={13} className="spin" aria-hidden="true" />
                        )}
                        <span>{oauthSession.instruction}</span>
                      </div>

                      {oauthSession.browserOpenError && (
                        <div className="dt-notice">{oauthSession.browserOpenError}</div>
                      )}

                      {oauthSession.userCode && (
                        <div className="ss-mig-oauth-code">
                          <span className="ss-mig-oauth-code-val">{oauthSession.userCode}</span>
                          <button
                            type="button"
                            className="dt-btn"
                            onClick={() => void handleCopyOAuthValue('code', oauthSession.userCode!)}
                          >
                            {oauthCopiedKey === 'code' ? <Check size={12} /> : <Copy size={12} />}
                            <span>{oauthCopiedKey === 'code' ? '已复制' : '复制验证码'}</span>
                          </button>
                        </div>
                      )}

                      {oauthSession.authUrl && (
                        <>
                          <div className="ss-mig-oauth-actions">
                            <button
                              type="button"
                              className="dt-btn"
                              onClick={() => {
                                void reopenVaultOAuthUrl(oauthSession.authUrl!, oauthBrowserMode, {
                                  platformId: oauthSession.platformId,
                                  title: `${activeOAuthPlatformLabel} 登录`,
                                }).catch((err) => {
                                  setError(displayError(err));
                                });
                              }}
                            >
                              <ExternalLink size={12} aria-hidden="true" />
                              <span>重新打开浏览器</span>
                            </button>
                            <button
                              type="button"
                              className="dt-btn"
                              onClick={() => void handleCopyOAuthValue('url', oauthSession.authUrl!)}
                            >
                              {oauthCopiedKey === 'url' ? <Check size={12} /> : <Copy size={12} />}
                              <span>{oauthCopiedKey === 'url' ? '已复制' : '复制授权链接'}</span>
                            </button>
                          </div>
                          <span className="ss-vault-help">
                            如需使用无痕窗口登录，点击「复制授权链接」后自行粘贴到无痕窗口打开即可。
                          </span>
                        </>
                      )}

                      {oauthSession.supportsManualCallback && (
                        <div className="ss-mig-oauth-callback">
                          <span className="ss-vault-help">
                            {oauthSession.manualInputKind === 'auth_code'
                              ? '粘贴 Google 授权码：'
                              : '浏览器未自动回跳？可粘贴地址栏中的完整回调链接：'}
                          </span>
                          <div className="ss-mig-oauth-callback-row">
                            <input
                              type="text"
                              className="dt-input dt-input-mono"
                              value={oauthCallbackInput}
                              onChange={(e) => setOauthCallbackInput(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
                                e.preventDefault();
                                if (!oauthCallbackBusy && oauthCallbackInput.trim()) {
                                  void handleOAuthCallbackSubmit();
                                }
                              }}
                              placeholder={
                                oauthSession.manualInputKind === 'auth_code'
                                  ? '粘贴浏览器里显示的授权码（如 4/0A...）'
                                  : oauthSession.callbackUrl || 'http://127.0.0.1:...'
                              }
                            />
                            <button
                              type="button"
                              className={
                                oauthSession.manualInputKind === 'auth_code'
                                  ? 'dt-btn-primary'
                                  : 'dt-btn'
                              }
                              disabled={oauthCallbackBusy || !oauthCallbackInput.trim()}
                              onClick={() => void handleOAuthCallbackSubmit()}
                            >
                              {oauthSession.manualInputKind === 'auth_code'
                                ? oauthCallbackBusy
                                  ? '验证授权码中…'
                                  : '确认授权'
                                : oauthCallbackBusy
                                  ? '提交中…'
                                  : '提交回调'}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  <div className="dt-modal-foot">
                    {oauthSession ? (
                      <>
                        <button
                          type="button"
                          className="dt-btn"
                          onClick={() => {
                            void cancelActiveOAuth();
                            setError(null);
                          }}
                        >
                          取消登录
                        </button>
                        {oauthSession.completionMode === 'manual_confirm' && (
                          <button
                            type="button"
                            className="dt-btn-primary"
                            disabled={busy}
                            onClick={() => void handleOAuthManualConfirm()}
                          >
                            {busy ? '正在导入…' : '我已完成登录，导入账号'}
                          </button>
                        )}
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          className="dt-btn"
                          onClick={isTargetedReauth ? handleCloseModal : handleBackToDiscover}
                        >
                          {isTargetedReauth ? '关闭' : '返回'}
                        </button>
                        <button
                          type="button"
                          className="dt-btn-primary"
                          disabled={busy || !supportsVaultOAuth(activeOAuthPlatformId)}
                          onClick={() => void handleOAuthLaunch('unified')}
                        >
                          {busy
                            ? '发起中…'
                            : activeOAuthPlatformId === 'claude_manager'
                              ? '打开 Claude 独立登录窗口'
                              : reauthTarget
                                ? `打开浏览器授权 ${activeOAuthPlatformLabel}`
                                : `打开浏览器登录 ${activeOAuthPlatformLabel}`}
                        </button>
                      </>
                    )}
                  </div>
                </>
              )}

              {manualSource === 'json' && (
                <>
                  <div className="ss-mig-json-top">
                    {scopeAgent === 'all' && (
                      <label className="ss-vault-field" style={{ flex: 1 }}>
                        <span>目标平台</span>
                        <select
                          className="dt-input"
                          value={jsonPlatform}
                          onChange={(e) => setJsonPlatform(e.target.value as PlatformId)}
                        >
                          {availableJsonPlatforms.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.label}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                    <div className="ss-mig-file-btn-wrap">
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept=".json,.txt"
                        style={{ display: 'none' }}
                        onChange={(e) => void handleJsonFilePick(e.target.files?.[0])}
                      />
                      <button
                        type="button"
                        className="dt-btn"
                        onClick={() => fileInputRef.current?.click()}
                      >
                        <Upload size={12} /> 选择 .json 文件
                      </button>
                      {jsonFileName && <span className="ss-vault-help">{jsonFileName}</span>}
                    </div>
                  </div>
                  <label className="ss-vault-field">
                    <span>粘贴批量 JSON 内容</span>
                    <textarea
                      className="dt-input dt-input-mono"
                      rows={6}
                      value={jsonInput}
                      onChange={(e) => setJsonInput(e.target.value)}
                      placeholder="[ { ... }, { ... } ]"
                    />
                  </label>
                  <div className="dt-modal-foot">
                    <button type="button" className="dt-btn" onClick={() => setStep('discover')}>
                      返回
                    </button>
                    <button
                      type="button"
                      className="dt-btn-primary"
                      disabled={busy || !jsonInput.trim()}
                      onClick={() => void handleDirectJson()}
                    >
                      {busy ? '导入中…' : '开始批量导入'}
                    </button>
                  </div>
                </>
              )}
            </div>
          )}

          {/* Result Report */}
          {step === 'report' && report && (
            <div className="ss-mig-report">
              <div className="ss-mig-report-head">
                <CheckCircle2 size={20} className="is-ok-icon" />
                <strong>导入完成</strong>
              </div>
              <div className="ss-mig-kpis">
                <div>
                  <strong className="is-ok-text">{report.succeeded}</strong>
                  <span>成功</span>
                </div>
                <div>
                  <strong>{report.existing}</strong>
                  <span>已存在</span>
                </div>
                <div>
                  <strong className="is-warn-text">{report.needsAuth}</strong>
                  <span>需授权</span>
                </div>
                <div>
                  <strong className="is-err-text">{report.failed}</strong>
                  <span>失败</span>
                </div>
              </div>
              <div className="ss-mig-list">
                {report.items.map((it, idx) => (
                  <div key={`${it.id}-${idx}`} className="ss-mig-item">
                    <div className="ss-mig-item-main">
                      <div className="ss-mig-item-top">
                        <strong>{it.name}</strong>
                        <span className="dt-tag">{it.kind === 'provider' ? '供应商' : '账号'}</span>
                        <span className="dt-tag">{it.status}</span>
                      </div>
                      <div className="ss-mig-item-sub">{it.message}</div>
                    </div>
                  </div>
                ))}
              </div>
              <div className="dt-modal-foot">
                {!isTargetedReauth && (
                  <button type="button" className="dt-btn" onClick={handleBackToDiscover}>
                    继续添加
                  </button>
                )}
                <button type="button" className="dt-btn-primary" onClick={handleCloseModal}>
                  完成
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
