import { useEffect, useRef, useState } from 'react';
import type { PlatformId } from '../../types/platform';
import { displayError } from '../../utils/displayError';
import { ccSwitchCandidates, executeVaultImport, type ImportActions } from '../../services/vault/vaultImport';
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
  defaultSelectedAccountKeys, filterPendingMergedAccounts, isCcSwitchMissingDbWarning,
  matchesAgentScope, mergeCandidatesByAccount, resolveCandidateForScope, selectNewAccountKeysForScope,
  type MergedAccountCandidate, type VaultScanTabKey,
} from '../../services/vault/vaultScanHelpers';
import type {
  DiscoveredToolSource,
  ExtractedAccountCandidate,
  VaultMigrationReport,
} from '../../services/vault/vaultTypes';

interface DiscoveryOptions extends Pick<ImportActions, 'onImportLocal' | 'onImportExtension'> {
  scopeAgent: PlatformId | 'all';
  initialTab: VaultScanTabKey;
  existingAccounts: ExistingAccountRef[];
  existingProviders: ExistingProviderRef[];
  discoveredTools: DiscoveredToolSource[];
  setError: (error: string | null) => void;
  setBusy: (value: boolean) => void;
  showReport: (result: VaultMigrationReport) => void;
  onAfterImport: () => Promise<void>;
}

// 扫描状态跟随向导存活，用户从手动添加返回时保留已勾选的来源。
export function useVaultDiscovery({
  scopeAgent, initialTab, existingAccounts, existingProviders, discoveredTools,
  setError, setBusy, showReport, onAfterImport, onImportLocal, onImportExtension,
}: DiscoveryOptions) {
  const [activeTab, setActiveTab] = useState<VaultScanTabKey>(initialTab);
  const [thirdPartyToolFilter, setThirdPartyToolFilter] = useState<string>('all');
  const [scanning, setScanning] = useState(false);
  const [scanDone, setScanDone] = useState(false);
  const [scanWarnings, setScanWarnings] = useState<string[]>([]);
  const [detectedScanSources, setDetectedScanSources] =
    useState<DiscoveredToolSource[]>(discoveredTools);
  const [candidates, setCandidates] = useState<ExtractedAccountCandidate[]>([]);
  const [selectedAccountKeys, setSelectedAccountKeys] = useState<Set<string>>(new Set());

  // 检测到 CC Switch 但默认文件缺失时，允许指定导出路径。
  const [showCcCustomPath, setShowCcCustomPath] = useState(false);
  const [ccFilePath, setCcFilePath] = useState('');
  const [ccCustomLoading, setCcCustomLoading] = useState(false);
  const [authorizeApiKeys, setAuthorizeApiKeys] = useState(true);


  // 重新扫描、切换平台或关闭向导后，旧结果不再写回。
  const generation = useRef(0);
  useEffect(() => () => { generation.current += 1; }, []);
  const invalidate = () => { generation.current += 1; };

  const resetScan = () => {
    setAuthorizeApiKeys(true);
    setShowCcCustomPath(false);
    setCcFilePath('');
    setDetectedScanSources(discoveredTools);
    setActiveTab(initialTab);
    setThirdPartyToolFilter('all');
    setScanDone(false);
    setCandidates([]);
    setScanWarnings([]);
    setSelectedAccountKeys(new Set());
    void runUnifiedScan();
  };

  const runUnifiedScan = async () => {
    const id = ++generation.current;
    setCcCustomLoading(false);
    setScanning(true);
    setError(null);
    try {
      const res = await scanExtractableAccounts({
        platformFilter: scopeAgent === 'all' ? null : scopeAgent,
        existingAccounts,
        existingProviders,
      });
      if (id !== generation.current) return;
      const scoped = res.items.filter((item) => matchesAgentScope(scopeAgent, item.platformId));
      setCandidates(scoped);
      setDetectedScanSources(res.detectedSources);
      setScanWarnings(res.warnings);
      const { pending } = filterPendingMergedAccounts(mergeCandidatesByAccount(scoped));
      setSelectedAccountKeys(defaultSelectedAccountKeys(pending));
      setScanDone(true);
    } catch (err) {
      if (id !== generation.current) return;
      setCandidates([]);
      setDetectedScanSources(discoveredTools);
      setSelectedAccountKeys(new Set());
      setScanWarnings([]);
      setScanDone(true);
      setError(displayError(err));
    } finally {
      if (id === generation.current) setScanning(false);
    }
  };

  const handleLoadCustomCcSwitch = async () => {
    const targetPath = ccFilePath.trim();
    if (!targetPath) {
      setError('请填写 CC Switch 导出的 .sql 或 .db 文件路径。');
      return;
    }
    const id = generation.current;
    setCcCustomLoading(true);
    setError(null);
    try {
      const res = await previewCcSwitchSource({
        filePath: targetPath,
        existingProviders,
        existingAccounts,
      });

      if (id !== generation.current) return;
      const importedCandidates = ccSwitchCandidates(res, scopeAgent);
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
      if (id !== generation.current) return;
      setError(displayError(err));
    } finally {
      if (id === generation.current) setCcCustomLoading(false);
    }
  };

  // 单页导入使用当前来源，跨页导入保留每个账号的主来源。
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

    const id = generation.current;
    setBusy(true);
    setError(null);
    try {
      const result = await executeVaultImport(
        concreteItems,
        { scopeAgent, ccFilePath, authorizeApiKeys, existingProviders, existingAccounts },
        { onImportLocal, onImportExtension, importCodebuddyExtension, importCcSwitchSource, importAgyToolsSource },
      );
      await onAfterImport().catch(() => {});
      if (id === generation.current) showReport(result);
    } finally {
      if (id === generation.current) setBusy(false);
    }
  };

  return {
    resetScan, invalidate, scanning, scanDone, runUnifiedScan,
    activeTab, setActiveTab, thirdPartyToolFilter, setThirdPartyToolFilter,
    candidates, scanWarnings, detectedScanSources, selectedAccountKeys, setSelectedAccountKeys,
    showCcCustomPath, setShowCcCustomPath, ccFilePath, setCcFilePath,
    ccCustomLoading, handleLoadCustomCcSwitch, authorizeApiKeys, setAuthorizeApiKeys,
    handleImportAccounts,
  };
}
