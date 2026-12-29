import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArrowLeftRight,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ExternalLink,
  FileJson,
  KeyRound,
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
  groupMergedByAgent,
  groupThirdPartyTools,
  isCcSwitchMissingDbWarning,
  matchesAgentScope,
  mergeCandidatesByAccount,
  resolveCandidateForScope,
  resolveStatusForScope,
  selectNewAccountKeysForScope,
  supportsManualApiKey,
  type AgentAccountGroup,
  type MergedAccountCandidate,
  type MergedAccountSource,
  type VaultScanTabKey,
  type VaultSourceCategoryKey,
} from '../../services/vault/vaultScanHelpers';
import type {
  DiscoveredToolSource,
  ExtractedAccountCandidate,
  MigrationItemResult,
  VaultMigrationReport,
} from '../../services/vault/vaultTypes';

type WizardStep = 'discover' | 'manual' | 'report';
type ManualSourceKind = 'api_key' | 'json' | 'oauth';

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

const API_KEY_PLATFORMS: Array<{ id: PlatformId; label: string }> = [
  { id: 'codex', label: 'Codex (OpenAI)' },
  { id: 'claude_manager', label: 'Claude Code' },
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
  onClose: () => void;
  onRefreshDiscoveredTools?: () => Promise<DiscoveredToolSource[]>;
  onImportLocal: (platformId: PlatformId) => Promise<string>;
  onImportExtension?: () => Promise<number>;
  onImportJson: (platformId: PlatformId, jsonText: string) => Promise<number>;
  onAddApiKey: (platformId: PlatformId, input: { label: string; apiKey: string }) => Promise<void>;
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
  onClose,
  onImportLocal,
  onImportExtension,
  onImportJson,
  onAddApiKey,
  onStartOAuth,
  onAfterImport,
}: AccountMigrationModalProps) {
  const { t } = useTranslation();
  const [step, setStep] = useState<WizardStep>('discover');
  const [manualSource, setManualSource] = useState<ManualSourceKind>('json');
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
  // Default-expanded per user request
  const [showManualFallback, setShowManualFallback] = useState(true);

  // Discreet inline CC Switch backup path fallback (ONLY shown when detected without default db)
  const [showCcCustomPath, setShowCcCustomPath] = useState(false);
  const [ccFilePath, setCcFilePath] = useState('');
  const [ccCustomLoading, setCcCustomLoading] = useState(false);
  const [authorizeApiKeys, setAuthorizeApiKeys] = useState(true);

  // Manual / JSON
  const [apiPlatform, setApiPlatform] = useState<PlatformId>(
    scopeAgent === 'claude_manager' || platformId === 'claude_manager'
      ? 'claude_manager'
      : 'codex',
  );
  const [apiLabel, setApiLabel] = useState('');
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [jsonPlatform, setJsonPlatform] = useState<PlatformId>(platformId);
  const [jsonInput, setJsonInput] = useState('');
  const [jsonFileName, setJsonFileName] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [report, setReport] = useState<VaultMigrationReport | null>(null);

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
      const merged = mergeCandidatesByAccount(scoped);
      setSelectedAccountKeys(defaultSelectedAccountKeys(merged));
      setScanDone(true);
    } catch (err) {
      setCandidates([]);
      setDetectedScanSources(discoveredTools);
      setSelectedAccountKeys(new Set());
      setScanWarnings([]);
      setScanDone(true);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setScanning(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    setStep('discover');
    setActiveTab(initialTab);
    setThirdPartyToolFilter('all');
    setError(null);
    setReport(null);
    setAuthorizeApiKeys(true);
    setShowManualFallback(true);
    setShowCcCustomPath(false);
    setCcFilePath('');
    setDetectedScanSources(discoveredTools);
    setApiPlatform(
      scopeAgent === 'claude_manager' || platformId === 'claude_manager'
        ? 'claude_manager'
        : 'codex',
    );
    setJsonPlatform(platformId);
    setScanDone(false);

    void runUnifiedScan();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialTab, scopeAgent, platformId]);

  const scopedCandidates = useMemo(
    () => candidates.filter((c) => matchesAgentScope(scopeAgent, c.platformId)),
    [candidates, scopeAgent],
  );

  const mergedAccounts = useMemo(
    () => mergeCandidatesByAccount(scopedCandidates),
    [scopedCandidates],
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

  const availableApiKeyPlatforms = useMemo(
    () =>
      scopeAgent === 'all'
        ? API_KEY_PLATFORMS
        : API_KEY_PLATFORMS.filter((p) => matchesAgentScope(scopeAgent, p.id)),
    [scopeAgent],
  );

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
    setManualSource(next);
    setError(null);
    setStep('manual');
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
      const ccNewKeys = selectNewAccountKeysForScope(
        nextMerged,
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
      setError(err instanceof Error ? err.message : String(err));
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
            name: item.label,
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
              message: err instanceof Error ? err.message : String(err),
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
              name: item.label,
              status: 'succeeded',
              message: msg,
            });
          } catch (err) {
            results.push({
              id: item.id,
              kind: 'account',
              platformId: pid,
              name: item.label,
              status: 'failed',
              message: err instanceof Error ? err.message : String(err),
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
            name: item.label,
            status: 'succeeded',
            message: msg,
          });
        } catch (err) {
          results.push({
            id: item.id,
            kind: 'account',
            platformId: pid,
            name: item.label,
            status: 'failed',
            message: err instanceof Error ? err.message : String(err),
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
            message: err instanceof Error ? err.message : String(err),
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
            message: err instanceof Error ? err.message : String(err),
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

  const handleDirectApiKey = async () => {
    setBusy(true);
    setError(null);
    try {
      const targetPid = scopeAgent === 'all' ? apiPlatform : scopeAgent;
      await onAddApiKey(targetPid, { label: apiLabel, apiKey: apiKeyInput });
      const savedLabel = apiLabel || targetPid;
      setApiLabel('');
      setApiKeyInput('');
      setReport(
        buildReportFromItems('api_key', [
          {
            id: 'manual',
            kind: 'account',
            platformId: targetPid,
            name: savedLabel,
            status: 'succeeded',
            message: '已保存账号。',
          },
        ]),
      );
      await onAfterImport();
      setStep('report');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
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
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleOAuthLaunch = async () => {
    if (!onStartOAuth) {
      setError('当前平台请使用桌面端官方授权入口。');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onStartOAuth(platformId);
      setReport(
        buildReportFromItems('oauth', [
          {
            id: platformId,
            kind: 'account',
            platformId,
            name: platformTitle,
            status: 'needs_auth',
            message: '已发起官方 OAuth 登录，请在浏览器完成授权后刷新列表。',
          },
        ]),
      );
      setStep('report');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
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
          checked={checked}
          onChange={() => toggleAccount(entry.accountKey)}
        />
        <div className="ss-mig-item-main">
          <div className="ss-mig-item-top">
            <strong>{entry.label}</strong>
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
                  title="导入为真实平台 API Key 账号，支持一键切换与出口 IP 隔离"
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
            className="dt-btn-ghost ss-acc-btn-sm"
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
      className="ss-vault-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="ss-vault-modal ss-mig-modal"
        role="dialog"
        aria-modal="true"
        aria-label="添加账号"
      >
        <div className="ss-vault-modal-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {step !== 'discover' ? (
              <button
                type="button"
                className="dt-btn-ghost ss-acc-btn-sm"
                onClick={() => setStep('discover')}
                aria-label="返回"
              >
                <ChevronLeft size={14} aria-hidden="true" />
                <span>返回</span>
              </button>
            ) : (
              <Radar size={15} aria-hidden="true" />
            )}
            <strong>
              {step === 'discover'
                ? `添加账号 · ${scopedTitle}`
                : step === 'report'
                  ? '导入结果'
                  : manualSource === 'api_key'
                    ? `手动录入 API Key · ${scopedTitle}`
                    : manualSource === 'json'
                      ? `JSON 批量导入 · ${scopedTitle}`
                      : `官方 OAuth 登录 · ${platformTitle}`}
            </strong>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            {step === 'discover' && (
              <button
                type="button"
                className="dt-btn ss-acc-btn-sm"
                disabled={scanning}
                onClick={() => void runUnifiedScan()}
              >
                <RefreshCw size={11} className={scanning ? 'spin' : undefined} />
                <span>{scanning ? '扫描中…' : '重新扫描'}</span>
              </button>
            )}
            <button type="button" className="ss-drawer-close" onClick={onClose} aria-label="关闭">
              <X size={14} />
            </button>
          </div>
        </div>

        <div className="ss-vault-modal-body">
          {error && <div className="dt-notice is-error">{error}</div>}

          {/* Account-Centric Unified Scan View */}
          {step === 'discover' && (
            <>
              <div className="ss-mig-privacy-bar">
                <ShieldCheck size={14} aria-hidden="true" />
                <span>
                  {scopeAgent === 'all'
                    ? '已按 Agent 与账号自动聚合合并，每个账号后标记全部来源（App / CLI / 插件 / 第三方工具），绝不展示明文 Key 或修改原数据。'
                    : `当前仅展示「${platformTitle}」账号，同账号跨来源已合并并保留全部来源标记。`}
                </span>
              </div>

              {/* 5 Top Source Filter Tabs */}
              <div className="ss-mig-tabs" role="tablist" aria-label="按来源筛选">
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
                      className={`ss-mig-tab${isActive ? ' is-active' : ''}`}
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
                  正在扫描本机 App、CLI、插件扩展与第三方工具并按账号合并…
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
                      </span>
                    ) : (
                      <span>
                        当前筛选 <strong>{activeTabAccounts.length}</strong> 个账号，已选{' '}
                        <strong>{activeTabSelectedAccounts.length}</strong> 个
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
                      className="dt-btn-ghost ss-acc-btn-sm"
                      onClick={handleSelectAllNewInView}
                      disabled={activeTabNewCount === 0}
                    >
                      {activeTab === 'all' ? '全选新增' : '全选本页新增'}
                    </button>
                    <button
                      type="button"
                      className="dt-btn-ghost ss-acc-btn-sm"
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
                        ? `未在默认路径扫描到可导入的${scopeAgent === 'all' ? '' : ` ${platformTitle}`} 账号，可直接使用下方手动录入或 JSON 批量导入。`
                        : `「${activeScopeLabel}」下暂未扫描到账号，可切换其他来源标签页查看或使用下方手动录入。`}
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
                        className="dt-btn-ghost ss-acc-btn-sm"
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
                          className="dt-btn ss-acc-btn-sm"
                          disabled={ccCustomLoading || !ccFilePath.trim()}
                          onClick={() => void handleLoadCustomCcSwitch()}
                        >
                          {ccCustomLoading ? '读取中…' : '读取'}
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {/* Manual Fallback — EXPANDED BY DEFAULT */}
                <div className="ss-mig-cat-block">
                  <button
                    type="button"
                    className="ss-mig-manual-toggle"
                    aria-expanded={showManualFallback}
                    onClick={() => setShowManualFallback((v) => !v)}
                  >
                    <FileJson size={13} aria-hidden="true" />
                    <span>没有扫描到想要的？手动录入 / JSON 批量导入</span>
                    {showManualFallback ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                  </button>

                  {showManualFallback && (
                    <div className="ss-mig-manual-grid">
                      <button
                        type="button"
                        className="ss-mig-source"
                        onClick={() => openManualSource('oauth')}
                      >
                        <ExternalLink size={15} />
                        <div>
                          <strong>官方 OAuth 登录</strong>
                          <span>{platformTitle} 浏览器授权</span>
                        </div>
                        <ChevronRight size={14} />
                      </button>
                      {supportsManualApiKey(scopeAgent) && (
                        <button
                          type="button"
                          className="ss-mig-source"
                          onClick={() => openManualSource('api_key')}
                        >
                          <KeyRound size={15} />
                          <div>
                            <strong>手动录入 API Key</strong>
                            <span>
                              {scopeAgent === 'all'
                                ? 'Codex / Claude API Key'
                                : `${platformTitle} API Key`}
                            </span>
                          </div>
                          <ChevronRight size={14} />
                        </button>
                      )}
                      <button
                        type="button"
                        className="ss-mig-source"
                        onClick={() => openManualSource('json')}
                      >
                        <Upload size={15} />
                        <div>
                          <strong>JSON 批量导入</strong>
                          <span>粘贴或选择 .json 文件</span>
                        </div>
                        <ChevronRight size={14} />
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {hasSelectedApiKeyProvider && (
                <div className="ss-mig-auth-opts">
                  <label className="ss-mig-check">
                    <input
                      type="checkbox"
                      checked={authorizeApiKeys}
                      onChange={(e) => setAuthorizeApiKeys(e.target.checked)}
                    />
                    <span>
                      同时导入 API Key 为可切换账号（加密写入账号库，默认不自动切换；取消勾选则仅保存供应商模板）
                    </span>
                  </label>
                </div>
              )}

              <div className="ss-vault-modal-foot">
                <button type="button" className="dt-btn" onClick={onClose}>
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
                  <p className="ss-vault-help">
                    将发起 {platformTitle} 官方 OAuth 授权登录（在系统浏览器完成授权后返回松松）。
                  </p>
                  <div className="ss-vault-modal-foot">
                    <button type="button" className="dt-btn" onClick={() => setStep('discover')}>
                      返回
                    </button>
                    <button
                      type="button"
                      className="dt-btn-primary"
                      disabled={busy}
                      onClick={() => void handleOAuthLaunch()}
                    >
                      {busy ? '发起中…' : `发起 ${platformTitle} OAuth 登录`}
                    </button>
                  </div>
                </>
              )}

              {manualSource === 'api_key' && (
                <>
                  {scopeAgent === 'all' && (
                    <label className="ss-vault-field">
                      <span>目标平台</span>
                      <select
                        className="dt-input"
                        value={apiPlatform}
                        onChange={(e) => setApiPlatform(e.target.value as PlatformId)}
                      >
                        {availableApiKeyPlatforms.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <label className="ss-vault-field">
                    <span>账号备注</span>
                    <input
                      type="text"
                      className="dt-input"
                      value={apiLabel}
                      onChange={(e) => setApiLabel(e.target.value)}
                      placeholder="例如：工作 Key"
                    />
                  </label>
                  <label className="ss-vault-field">
                    <span>API Key</span>
                    <input
                      type="password"
                      className="dt-input dt-input-mono"
                      value={apiKeyInput}
                      onChange={(e) => setApiKeyInput(e.target.value)}
                      placeholder="sk-..."
                    />
                  </label>
                  <div className="ss-vault-modal-foot">
                    <button type="button" className="dt-btn" onClick={() => setStep('discover')}>
                      返回
                    </button>
                    <button
                      type="button"
                      className="dt-btn-primary"
                      disabled={busy}
                      onClick={() => void handleDirectApiKey()}
                    >
                      {busy ? '保存中…' : '保存账号'}
                    </button>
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
                  <div className="ss-vault-modal-foot">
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
              <div className="ss-vault-modal-foot">
                <button type="button" className="dt-btn" onClick={() => setStep('discover')}>
                  继续添加
                </button>
                <button type="button" className="dt-btn-primary" onClick={onClose}>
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
