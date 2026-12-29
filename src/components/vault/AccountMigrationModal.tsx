import { useEffect, useMemo, useRef, useState } from 'react';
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
  Monitor,
  Plug,
  Radar,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Terminal,
  Upload,
  X,
} from 'lucide-react';
import type { PlatformId } from '../../types/platform';
import {
  importAgyToolsSource,
  importCcSwitchSource,
  previewAgyToolsSource,
  previewCcSwitchSource,
  type ExistingAccountRef,
  type ExistingProviderRef,
} from '../../services/vault/vaultMigrationService';
import type {
  AgyToolsPreviewResult,
  CcSwitchPreviewResult,
  DiscoveredToolSource,
  MigrationItemResult,
  VaultMigrationReport,
} from '../../services/vault/vaultTypes';

type WizardStep = 'discover' | 'authorize' | 'preview' | 'report';
type SourceKind = 'auto_all' | 'cc_switch' | 'agy_tools' | 'local_client' | 'api_key' | 'json' | 'oauth';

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

const CATEGORY_META: Array<{
  key: DiscoveredToolSource['category'];
  label: string;
  icon: 'tool' | 'app' | 'cli' | 'ext';
}> = [
  { key: 'migration_tool', label: '第三方迁移工具', icon: 'tool' },
  { key: 'desktop_app', label: '本机 App', icon: 'app' },
  { key: 'cli', label: 'CLI 工具', icon: 'cli' },
  { key: 'ide_extension', label: 'IDE 插件 / 扩展', icon: 'ext' },
];

interface AccountMigrationModalProps {
  open: boolean;
  platformId: PlatformId;
  platformTitle: string;
  discoveredTools: DiscoveredToolSource[];
  existingProviders: ExistingProviderRef[];
  existingAccounts: ExistingAccountRef[];
  initialSource?: SourceKind | null;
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

function renderCategoryIcon(icon: 'tool' | 'app' | 'cli' | 'ext') {
  if (icon === 'tool') return <ArrowLeftRight size={13} aria-hidden="true" />;
  if (icon === 'cli') return <Terminal size={13} aria-hidden="true" />;
  if (icon === 'ext') return <Plug size={13} aria-hidden="true" />;
  return <Monitor size={13} aria-hidden="true" />;
}

function autoSelectableLocalIds(list: DiscoveredToolSource[]): Set<string> {
  return new Set(
    list
      .filter(
        (t) =>
          t.detected &&
          (t.importAction === 'local_import' || t.importAction === 'extension_sync'),
      )
      .map((t) => t.id),
  );
}

export function AccountMigrationModal({
  open,
  platformId,
  platformTitle,
  discoveredTools,
  existingProviders,
  existingAccounts,
  initialSource,
  onClose,
  onRefreshDiscoveredTools,
  onImportLocal,
  onImportExtension,
  onImportJson,
  onAddApiKey,
  onStartOAuth,
  onAfterImport,
}: AccountMigrationModalProps) {
  const [step, setStep] = useState<WizardStep>(initialSource ? 'authorize' : 'discover');
  const [source, setSource] = useState<SourceKind>(initialSource ?? 'cc_switch');
  const [scanning, setScanning] = useState(false);
  const [scanDone, setScanDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [localTools, setLocalTools] = useState<DiscoveredToolSource[]>(discoveredTools);
  const [selectedSourceIds, setSelectedSourceIds] = useState<Set<string>>(new Set());
  const [showManualFallback, setShowManualFallback] = useState(false);
  const [showUndetected, setShowUndetected] = useState(false);

  // CC Switch options
  const [ccFilePath, setCcFilePath] = useState('');
  const [ccPreview, setCcPreview] = useState<CcSwitchPreviewResult | null>(null);
  const [selectedProviderIds, setSelectedProviderIds] = useState<Set<string>>(new Set());
  const [selectedAccountIds, setSelectedAccountIds] = useState<Set<string>>(new Set());
  const [authorizeApiKeys, setAuthorizeApiKeys] = useState(false);
  const [conflictStrategy, setConflictStrategy] = useState<'skip' | 'keep_both'>('skip');

  // agy-tools preview
  const [agyPreview, setAgyPreview] = useState<AgyToolsPreviewResult | null>(null);

  // manual / JSON
  const [apiPlatform, setApiPlatform] = useState<PlatformId>(
    platformId === 'claude_manager' ? 'claude_manager' : 'codex',
  );
  const [apiLabel, setApiLabel] = useState('');
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [jsonPlatform, setJsonPlatform] = useState<PlatformId>(platformId);
  const [jsonInput, setJsonInput] = useState('');
  const [jsonFileName, setJsonFileName] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // final report
  const [report, setReport] = useState<VaultMigrationReport | null>(null);

  const applyScanResults = (list: DiscoveredToolSource[]) => {
    setLocalTools(list);
    setSelectedSourceIds(autoSelectableLocalIds(list));
    const hasAnyDetected = list.some((t) => t.detected);
    // Auto-First: collapse manual fallback when automatic sources are available; auto-expand otherwise!
    setShowManualFallback(!hasAnyDetected);
    setScanDone(true);
  };

  useEffect(() => {
    if (discoveredTools.length > 0 && localTools.length === 0) {
      setLocalTools(discoveredTools);
    }
  }, [discoveredTools, localTools.length]);

  // Auto-scan immediately when modal opens (existence-only, never reads credentials!)
  useEffect(() => {
    if (!open) return;
    setStep(initialSource ? 'authorize' : 'discover');
    setSource(initialSource ?? 'cc_switch');
    setError(null);
    setReport(null);
    setCcPreview(null);
    setAgyPreview(null);
    setAuthorizeApiKeys(false);
    setApiPlatform(platformId === 'claude_manager' ? 'claude_manager' : 'codex');
    setJsonPlatform(platformId);
    setShowUndetected(false);
    setScanDone(false);

    if (onRefreshDiscoveredTools) {
      let alive = true;
      setScanning(true);
      onRefreshDiscoveredTools()
        .then((list) => {
          if (alive) applyScanResults(list);
        })
        .catch(() => {
          if (alive) applyScanResults([]);
        })
        .finally(() => {
          if (alive) setScanning(false);
        });
      return () => {
        alive = false;
      };
    }
    applyScanResults(discoveredTools);
  }, [open, initialSource, platformId]);

  const detectedTools = useMemo(() => localTools.filter((t) => t.detected), [localTools]);
  const undetectedTools = useMemo(() => localTools.filter((t) => !t.detected), [localTools]);
  const hasDetectedCcSwitch = useMemo(
    () => detectedTools.some((t) => t.importAction === 'cc_switch'),
    [detectedTools],
  );
  const hasDetectedAgyTools = useMemo(
    () => detectedTools.some((t) => t.importAction === 'agy_tools'),
    [detectedTools],
  );
  const totalAutoCount = useMemo(
    () =>
      selectedSourceIds.size +
      (hasDetectedCcSwitch ? 1 : 0) +
      (hasDetectedAgyTools ? 1 : 0),
    [selectedSourceIds.size, hasDetectedCcSwitch, hasDetectedAgyTools],
  );

  if (!open) return null;

  const rescanNow = async () => {
    if (!onRefreshDiscoveredTools) return;
    setScanning(true);
    setError(null);
    try {
      const list = await onRefreshDiscoveredTools();
      applyScanResults(list);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setScanning(false);
    }
  };

  const chooseSource = (next: SourceKind) => {
    setSource(next);
    setError(null);
    setStep('authorize');
  };

  const toggleSourceCheck = (id: string) => {
    setSelectedSourceIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const runSelectedLocalBatch = async (): Promise<MigrationItemResult[]> => {
    const targets = localTools.filter(
      (t) =>
        selectedSourceIds.has(t.id) &&
        t.importAction !== 'cc_switch' &&
        t.importAction !== 'agy_tools',
    );
    const items: MigrationItemResult[] = [];
    for (const src of targets) {
      const pid = (src.platformId || platformId) as PlatformId;
      try {
        if (src.importAction === 'extension_sync') {
          if (!onImportExtension) throw new Error('扩展同步回调未就绪。');
          const count = await onImportExtension();
          items.push({
            id: src.id,
            kind: 'account',
            platformId: pid,
            name: src.name,
            status: 'succeeded',
            message: count > 0 ? `已从扩展同步 ${count} 个账号。` : '扩展中暂无可新增账号。',
          });
        } else if (src.importAction === 'oauth_only') {
          items.push({
            id: src.id,
            kind: 'account',
            platformId: pid,
            name: src.name,
            status: 'needs_auth',
            message: src.description,
          });
        } else {
          const msg = await onImportLocal(pid);
          items.push({
            id: src.id,
            kind: 'account',
            platformId: pid,
            name: src.name,
            status: 'succeeded',
            message: msg,
          });
        }
      } catch (err) {
        items.push({
          id: src.id,
          kind: 'account',
          platformId: pid,
          name: src.name,
          status: 'failed',
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return items;
  };

  const buildReportFromItems = (srcName: string, items: MigrationItemResult[]): VaultMigrationReport => {
    const succeeded = items.filter((i) => i.status === 'succeeded').length;
    const existing = items.filter((i) => i.status === 'existing').length;
    const needsAuth = items.filter((i) => i.status === 'needs_auth').length;
    const failed = items.filter((i) => i.status === 'failed').length;
    return {
      source: srcName,
      succeeded,
      existing,
      needsAuth,
      failed,
      importedAccounts: items.filter((i) => i.status === 'succeeded' && i.kind === 'account').length,
      importedProviders: items.filter((i) => i.status === 'succeeded' && i.kind === 'provider').length,
      items,
      providers: [],
    };
  };

  /** Load preview directly (skipping redundant Step 2 path confirmation when default path exists!) */
  const handleLoadPreview = async (target: SourceKind = source, customPath?: string) => {
    setSource(target);
    setBusy(true);
    setError(null);
    try {
      if (target === 'cc_switch') {
        const res = await previewCcSwitchSource({
          filePath: (customPath ?? ccFilePath).trim() || undefined,
          existingProviders,
          existingAccounts,
        });
        setCcPreview(res);
        setSelectedProviderIds(
          new Set(res.providers.filter((p) => p.status === 'new').map((p) => p.id)),
        );
        setSelectedAccountIds(
          new Set(res.accounts.filter((a) => a.status === 'needs_auth').map((a) => a.id)),
        );
        setAuthorizeApiKeys(false);
        setStep('preview');
      } else if (target === 'agy_tools') {
        const res = await previewAgyToolsSource(existingAccounts);
        setAgyPreview(res);
        setStep('preview');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  /** Hero One-Click Auto-Import: auto-previews migration tools if detected, otherwise imports all checked local sources immediately! */
  const handleAutoUnifiedImport = async () => {
    if (!hasDetectedCcSwitch && !hasDetectedAgyTools) {
      setBusy(true);
      setError(null);
      try {
        const items = await runSelectedLocalBatch();
        setReport(buildReportFromItems('auto_local', items));
        await onAfterImport().catch(() => {});
        setStep('report');
      } finally {
        setBusy(false);
      }
      return;
    }

    setBusy(true);
    setError(null);
    setSource('auto_all');
    try {
      const [ccRes, agyRes] = await Promise.all([
        hasDetectedCcSwitch
          ? previewCcSwitchSource({
              filePath: undefined,
              existingProviders,
              existingAccounts,
            }).catch(() => null)
          : Promise.resolve(null),
        hasDetectedAgyTools
          ? previewAgyToolsSource(existingAccounts).catch(() => null)
          : Promise.resolve(null),
      ]);
      setCcPreview(ccRes);
      if (ccRes) {
        setSelectedProviderIds(
          new Set(ccRes.providers.filter((p) => p.status === 'new').map((p) => p.id)),
        );
        setSelectedAccountIds(
          new Set(ccRes.accounts.filter((a) => a.status === 'needs_auth').map((a) => a.id)),
        );
      }
      setAgyPreview(agyRes);
      setAuthorizeApiKeys(false);
      setStep('preview');
    } finally {
      setBusy(false);
    }
  };

  const handleCommitMigration = async () => {
    setBusy(true);
    setError(null);
    try {
      if (source === 'auto_all') {
        const allItems: MigrationItemResult[] = [];
        const localItems = await runSelectedLocalBatch();
        allItems.push(...localItems);
        if (ccPreview && (selectedProviderIds.size > 0 || selectedAccountIds.size > 0)) {
          try {
            const ccRep = await importCcSwitchSource({
              filePath: ccFilePath.trim() || undefined,
              selectedProviderIds: Array.from(selectedProviderIds),
              selectedAccountIds: Array.from(selectedAccountIds),
              authorizeApiKeys,
              conflictStrategy,
              existingProviders,
              existingAccounts,
            });
            allItems.push(...ccRep.items);
          } catch (err) {
            allItems.push({
              id: 'cc_switch',
              kind: 'provider',
              platformId: 'codex',
              name: 'CC Switch',
              status: 'failed',
              message: err instanceof Error ? err.message : String(err),
            });
          }
        }
        if (agyPreview?.detected) {
          try {
            const agyRep = await importAgyToolsSource(existingAccounts);
            allItems.push(...agyRep.items);
          } catch (err) {
            allItems.push({
              id: 'agy_tools',
              kind: 'account',
              platformId: 'antigravity',
              name: 'Antigravity Tools (agy-tools)',
              status: 'failed',
              message: err instanceof Error ? err.message : String(err),
            });
          }
        }
        setReport(buildReportFromItems('auto_all', allItems));
        await onAfterImport().catch(() => {});
        setStep('report');
      } else if (source === 'cc_switch') {
        const res = await importCcSwitchSource({
          filePath: ccFilePath.trim() || undefined,
          selectedProviderIds: Array.from(selectedProviderIds),
          selectedAccountIds: Array.from(selectedAccountIds),
          authorizeApiKeys,
          conflictStrategy,
          existingProviders,
          existingAccounts,
        });
        setReport(res);
        await onAfterImport();
        setStep('report');
      } else if (source === 'agy_tools') {
        const res = await importAgyToolsSource(existingAccounts);
        setReport(res);
        await onAfterImport();
        setStep('report');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDirectLocalImport = async () => {
    setBusy(true);
    setError(null);
    try {
      const msg = await onImportLocal(platformId);
      setReport(
        buildReportFromItems('local_client', [
          { id: platformId, kind: 'account', platformId, name: platformTitle, status: 'succeeded', message: msg },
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

  const handleDirectApiKey = async () => {
    setBusy(true);
    setError(null);
    try {
      await onAddApiKey(apiPlatform, { label: apiLabel, apiKey: apiKeyInput });
      setApiLabel('');
      setApiKeyInput('');
      setReport(
        buildReportFromItems('api_key', [
          { id: 'manual', kind: 'account', platformId: apiPlatform, name: apiLabel || apiPlatform, status: 'succeeded', message: '已保存账号。' },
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
      const count = await onImportJson(jsonPlatform, jsonInput);
      setJsonInput('');
      setJsonFileName('');
      setReport(
        buildReportFromItems('json', [
          { id: 'json', kind: 'account', platformId: jsonPlatform, name: `${jsonPlatform} JSON`, status: 'succeeded', message: `已导入 ${count} 个账号。` },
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
          { id: platformId, kind: 'account', platformId, name: platformTitle, status: 'needs_auth', message: '已发起官方 OAuth 登录，请在浏览器完成授权后刷新列表。' },
        ]),
      );
      setStep('report');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const toggleId = (set: Set<string>, fn: (next: Set<string>) => void, id: string) => {
    const next = new Set(set);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    fn(next);
  };

  return (
    <div
      className="ss-vault-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="ss-vault-modal ss-mig-modal" role="dialog" aria-modal="true" aria-label="添加账号">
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
                ? `添加账号 · ${platformTitle}`
                : step === 'preview'
                  ? '确认迁移清单'
                  : step === 'report'
                    ? '导入结果'
                    : source === 'api_key'
                      ? '手动录入 API Key'
                      : source === 'json'
                        ? 'JSON / 备份文件导入'
                        : source === 'oauth'
                          ? `官方 OAuth 登录 · ${platformTitle}`
                          : source === 'cc_switch'
                            ? 'CC Switch 备份文件'
                            : source === 'agy_tools'
                              ? 'Antigravity Tools (agy-tools)'
                              : `添加账号 · ${platformTitle}`}
            </strong>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            {step === 'discover' && onRefreshDiscoveredTools && (
              <button
                type="button"
                className="dt-btn ss-acc-btn-sm"
                disabled={scanning}
                onClick={() => void rescanNow()}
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

          {/* Step 1: Auto-First Scan & Unified Import */}
          {step === 'discover' && (
            <>
              <div className="ss-mig-privacy-bar">
                <ShieldCheck size={14} aria-hidden="true" />
                <span>自动扫描仅检测本机工具是否存在，点击确认后才读取与导入。</span>
              </div>

              {/* Hero Auto-First Action Card */}
              {detectedTools.length > 0 && (
                <div className="ss-mig-hero-auto">
                  <div>
                    <strong>
                      <Sparkles size={13} aria-hidden="true" /> 已自动识别 {detectedTools.length} 个可用来源
                    </strong>
                    <span>
                      本机 App / CLI / 插件已默认全部勾选
                      {hasDetectedCcSwitch || hasDetectedAgyTools
                        ? '，点右侧直接汇总脱敏预览并一键导入。'
                        : '，点右侧一键全部导入。'}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="dt-btn-primary"
                    disabled={busy || totalAutoCount === 0}
                    onClick={() => void handleAutoUnifiedImport()}
                  >
                    {busy
                      ? '准备中…'
                      : `一键自动导入全部（${totalAutoCount} 项）`}
                  </button>
                </div>
              )}

              {detectedTools.length === 0 && scanDone && !scanning && (
                <div className="ss-mig-scan-status">
                  未检测到本机默认路径工具（浏览器预览模式下无法访问本机磁盘），已自动为你展开手动录入与批量导入方式：
                </div>
              )}

              {scanning && (
                <div className="ss-mig-scan-status">
                  正在自动扫描本机第三方工具、App、CLI 与 IDE 插件…
                </div>
              )}

              <div className="ss-mig-cat-scroll">
                {/* 4 Detected Source Categories */}
                {CATEGORY_META.map((cat) => {
                  const found = localTools.filter((t) => t.category === cat.key && t.detected);
                  if (found.length === 0) return null;
                  return (
                    <div key={cat.key} className="ss-mig-cat-block">
                      <div className="ss-mig-cat-head">
                        {renderCategoryIcon(cat.icon)}
                        <span>{cat.label}</span>
                        <span className="dt-tag">{found.length}</span>
                      </div>
                      <div className="ss-mig-list">
                        {found.map((item) => {
                          const isMigTool =
                            item.importAction === 'cc_switch' || item.importAction === 'agy_tools';
                          if (isMigTool) {
                            return (
                              <button
                                key={item.id}
                                type="button"
                                className="ss-mig-source"
                                disabled={busy}
                                onClick={() =>
                                  void handleLoadPreview(
                                    item.importAction === 'cc_switch' ? 'cc_switch' : 'agy_tools',
                                  )
                                }
                              >
                                <ArrowLeftRight size={15} />
                                <div>
                                  <span className="ss-mig-item-top">
                                    <strong>{item.name}</strong>
                                    <span className="ss-acc-pill is-ok">点击直接预览</span>
                                  </span>
                                  <span>{item.description}</span>
                                </div>
                                <ChevronRight size={14} />
                              </button>
                            );
                          }
                          return (
                            <label key={item.id} className="ss-mig-item ss-mig-check-row">
                              <input
                                type="checkbox"
                                checked={selectedSourceIds.has(item.id)}
                                onChange={() => toggleSourceCheck(item.id)}
                              />
                              <div className="ss-mig-item-main">
                                <div className="ss-mig-item-top">
                                  <strong>{item.name}</strong>
                                  <span className="ss-acc-pill is-ok">已自动勾选</span>
                                  {item.importAction === 'oauth_only' && (
                                    <span className="ss-acc-pill is-warn">需官方授权</span>
                                  )}
                                </div>
                                <div className="ss-mig-item-sub">{item.description}</div>
                              </div>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}

                {/* Manual Fallback Section — Auto-collapsed when automatic sources exist! */}
                <div className="ss-mig-cat-block">
                  <button
                    type="button"
                    className="ss-mig-manual-toggle"
                    onClick={() => setShowManualFallback((v) => !v)}
                  >
                    <FileJson size={13} aria-hidden="true" />
                    <span>
                      {detectedTools.length > 0
                        ? '没有扫描到想要的？展开手动录入 / JSON 批量 / 指定文件'
                        : '手动录入与批量导入'}
                    </span>
                    {showManualFallback ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                  </button>

                  {showManualFallback && (
                    <div className="ss-mig-manual-grid">
                      <button type="button" className="ss-mig-source" onClick={() => chooseSource('oauth')}>
                        <ExternalLink size={15} />
                        <div>
                          <strong>官方 OAuth 登录</strong>
                          <span>新账号授权或重新登录</span>
                        </div>
                        <ChevronRight size={14} />
                      </button>
                      <button type="button" className="ss-mig-source" onClick={() => chooseSource('api_key')}>
                        <KeyRound size={15} />
                        <div>
                          <strong>手动录入 API Key</strong>
                          <span>Codex / Claude API Key 模式</span>
                        </div>
                        <ChevronRight size={14} />
                      </button>
                      <button type="button" className="ss-mig-source" onClick={() => chooseSource('json')}>
                        <Upload size={15} />
                        <div>
                          <strong>JSON / 备份文件批量导入</strong>
                          <span>.json 批量或外置 .sql/.db 备份</span>
                        </div>
                        <ChevronRight size={14} />
                      </button>
                    </div>
                  )}
                </div>

                {/* Collapsible Undetected Sources */}
                {undetectedTools.length > 0 && (
                  <div className="ss-mig-cat-block">
                    <button
                      type="button"
                      className="ss-mig-undetected-toggle"
                      onClick={() => setShowUndetected((v) => !v)}
                    >
                      <span>未检测到本机路径的 {undetectedTools.length} 个来源</span>
                      {showUndetected ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                    </button>
                    {showUndetected && (
                      <div className="ss-mig-undetected-list">
                        {undetectedTools.map((u) => (
                          <span key={u.id} className="dt-tag">{u.name}</span>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </>
          )}

          {/* Step 2: Manual / Custom Path Authorize */}
          {step === 'authorize' && (
            <div className="ss-vault-form">
              {source === 'cc_switch' && (
                <>
                  <p className="ss-vault-help">
                    填写 CC Switch 官方导出的 <code>.sql</code> 备份路径（纯静态解析，绝不执行任何 SQL），或留空以只读方式预览本机 <code>~/.cc-switch/cc-switch.db</code>。
                  </p>
                  <label className="ss-vault-field">
                    <span>指定 .sql 导出文件或 .db 路径（留空则读取本机默认目录）</span>
                    <input
                      type="text"
                      className="dt-input dt-input-mono"
                      value={ccFilePath}
                      onChange={(e) => setCcFilePath(e.target.value)}
                      placeholder="例如：C:\Users\...\cc-switch-backup.sql"
                    />
                  </label>
                  <div className="ss-vault-modal-foot">
                    <button type="button" className="dt-btn" onClick={() => setStep('discover')}>返回</button>
                    <button type="button" className="dt-btn-primary" disabled={busy} onClick={() => void handleLoadPreview('cc_switch')}>
                      {busy ? '正在生成脱敏预览…' : '授权读取并预览'}
                    </button>
                  </div>
                </>
              )}

              {source === 'agy_tools' && (
                <>
                  <p className="ss-vault-help">
                    点击下方按钮后将只读解析 <code>~/.antigravity_tools/accounts.json</code> 身份索引，预览中不会展示任何 Refresh Token。
                  </p>
                  <div className="ss-vault-modal-foot">
                    <button type="button" className="dt-btn" onClick={() => setStep('discover')}>返回</button>
                    <button type="button" className="dt-btn-primary" disabled={busy} onClick={() => void handleLoadPreview('agy_tools')}>
                      {busy ? '正在预览…' : '授权预览 agy-tools'}
                    </button>
                  </div>
                </>
              )}

              {source === 'local_client' && (
                <>
                  <p className="ss-vault-help">
                    将调用 {platformTitle} 真实本机导入接口。若当前为浏览器预览或平台不支持，将如实提示而不会插入任何示例账号。
                  </p>
                  <div className="ss-vault-modal-foot">
                    <button type="button" className="dt-btn" onClick={() => setStep('discover')}>返回</button>
                    <button type="button" className="dt-btn-primary" disabled={busy} onClick={() => void handleDirectLocalImport()}>
                      {busy ? '读取中…' : `立即读取本机 ${platformTitle}`}
                    </button>
                  </div>
                </>
              )}

              {source === 'oauth' && (
                <>
                  <p className="ss-vault-help">
                    将发起 {platformTitle} 官方 OAuth 授权登录（在系统浏览器完成授权后返回松松）。
                  </p>
                  <div className="ss-vault-modal-foot">
                    <button type="button" className="dt-btn" onClick={() => setStep('discover')}>返回</button>
                    <button type="button" className="dt-btn-primary" disabled={busy} onClick={() => void handleOAuthLaunch()}>
                      {busy ? '发起中…' : `发起 ${platformTitle} OAuth 登录`}
                    </button>
                  </div>
                </>
              )}

              {source === 'api_key' && (
                <>
                  <label className="ss-vault-field">
                    <span>目标平台</span>
                    <select
                      className="dt-input"
                      value={apiPlatform}
                      onChange={(e) => setApiPlatform(e.target.value as PlatformId)}
                    >
                      {API_KEY_PLATFORMS.map((p) => (
                        <option key={p.id} value={p.id}>{p.label}</option>
                      ))}
                    </select>
                  </label>
                  <label className="ss-vault-field">
                    <span>账号备注</span>
                    <input type="text" className="dt-input" value={apiLabel} onChange={(e) => setApiLabel(e.target.value)} placeholder="例如：工作 Key" />
                  </label>
                  <label className="ss-vault-field">
                    <span>API Key</span>
                    <input type="password" className="dt-input dt-input-mono" value={apiKeyInput} onChange={(e) => setApiKeyInput(e.target.value)} placeholder="sk-..." />
                  </label>
                  <div className="ss-vault-modal-foot">
                    <button type="button" className="dt-btn" onClick={() => setStep('discover')}>返回</button>
                    <button type="button" className="dt-btn-primary" disabled={busy} onClick={() => void handleDirectApiKey()}>
                      {busy ? '保存中…' : '保存账号'}
                    </button>
                  </div>
                </>
              )}

              {source === 'json' && (
                <>
                  <div className="ss-mig-json-top">
                    <label className="ss-vault-field" style={{ flex: 1 }}>
                      <span>目标平台</span>
                      <select
                        className="dt-input"
                        value={jsonPlatform}
                        onChange={(e) => setJsonPlatform(e.target.value as PlatformId)}
                      >
                        {JSON_PLATFORMS.map((p) => (
                          <option key={p.id} value={p.id}>{p.label}</option>
                        ))}
                      </select>
                    </label>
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
                  <div style={{ display: 'flex', justifyContent: 'flex-start' }}>
                    <button
                      type="button"
                      className="dt-btn-ghost ss-acc-btn-sm"
                      onClick={() => chooseSource('cc_switch')}
                    >
                      导入 CC Switch 外部 .sql / .db 备份 →
                    </button>
                  </div>
                  <div className="ss-vault-modal-foot">
                    <button type="button" className="dt-btn" onClick={() => setStep('discover')}>返回</button>
                    <button type="button" className="dt-btn-primary" disabled={busy || !jsonInput.trim()} onClick={() => void handleDirectJson()}>
                      {busy ? '导入中…' : '开始批量导入'}
                    </button>
                  </div>
                </>
              )}
            </div>
          )}

          {/* Step 3: Unified Auto Preview / Single-Tool Preview */}
          {step === 'preview' && (source === 'auto_all' || source === 'cc_switch' || source === 'agy_tools') && (
            <div className="ss-mig-preview">
              {source === 'auto_all' && selectedSourceIds.size > 0 && (
                <>
                  <h4 className="ss-mig-group-title">已自动勾选的本机 App / CLI / 插件（{selectedSourceIds.size}）</h4>
                  <div className="ss-mig-undetected-list">
                    {localTools
                      .filter((t) => selectedSourceIds.has(t.id))
                      .map((t) => (
                        <span key={t.id} className="dt-tag">{t.name}</span>
                      ))}
                  </div>
                </>
              )}

              {(source === 'cc_switch' || source === 'auto_all') && ccPreview && (
                <>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <h4 className="ss-mig-group-title" style={{ margin: 0 }}>
                      CC Switch 自定义模型供应商（{ccPreview.providers.length}）
                    </h4>
                    <button
                      type="button"
                      className="dt-btn-ghost ss-acc-btn-sm"
                      onClick={() => chooseSource('cc_switch')}
                    >
                      改用其他 .sql / .db 文件
                    </button>
                  </div>
                  {ccPreview.warnings.map((w, i) => (
                    <div key={i} className="dt-notice">{w}</div>
                  ))}
                  <div className="ss-mig-list">
                    {ccPreview.providers.length === 0 ? (
                      <p className="ss-vault-help">未发现可迁移供应商。</p>
                    ) : (
                      ccPreview.providers.map((p) => {
                        const sm = STATUS_META[p.status] ?? STATUS_META.new;
                        return (
                          <label key={p.id} className="ss-mig-item">
                            <input
                              type="checkbox"
                              checked={selectedProviderIds.has(p.id)}
                              disabled={p.status === 'duplicate'}
                              onChange={() => toggleId(selectedProviderIds, setSelectedProviderIds, p.id)}
                            />
                            <div className="ss-mig-item-main">
                              <div className="ss-mig-item-top">
                                <strong>{p.name}</strong>
                                <span className="dt-tag">{p.platformId}</span>
                                <span className={`ss-acc-pill ${sm.cls}`}>{sm.label}</span>
                                {p.hasApiKey && <span className="dt-tag">{p.apiKeyMasked || '含 Key'}</span>}
                              </div>
                              <div className="ss-mig-item-sub">
                                <span>{p.baseUrl || '未填 Base URL'}</span>
                                {p.defaultModel && <span> · 模型 {p.defaultModel}</span>}
                              </div>
                            </div>
                          </label>
                        );
                      })
                    )}
                  </div>

                  <h4 className="ss-mig-group-title">CC Switch 官方平台账号（{ccPreview.accounts.length}）</h4>
                  <div className="ss-mig-list">
                    {ccPreview.accounts.length === 0 ? (
                      <p className="ss-vault-help">未发现官方账号身份记录。</p>
                    ) : (
                      ccPreview.accounts.map((a) => {
                        const sm = STATUS_META[a.status] ?? STATUS_META.needs_auth;
                        return (
                          <label key={a.id} className="ss-mig-item">
                            <input
                              type="checkbox"
                              checked={selectedAccountIds.has(a.id)}
                              disabled={a.status === 'duplicate'}
                              onChange={() => toggleId(selectedAccountIds, setSelectedAccountIds, a.id)}
                            />
                            <div className="ss-mig-item-main">
                              <div className="ss-mig-item-top">
                                <strong>{a.label}</strong>
                                <span className="dt-tag">{a.platformId}</span>
                                <span className={`ss-acc-pill ${sm.cls}`}>{sm.label}</span>
                              </div>
                              <div className="ss-mig-item-sub">{a.reason}</div>
                            </div>
                          </label>
                        );
                      })
                    )}
                  </div>

                  <div className="ss-mig-auth-opts">
                    <label className="ss-mig-check">
                      <input
                        type="checkbox"
                        checked={authorizeApiKeys}
                        onChange={(e) => setAuthorizeApiKeys(e.target.checked)}
                      />
                      <span>独立授权导入 API Key（使用 Windows DPAPI 加密保存，不自动启用且不发测试请求）</span>
                    </label>
                    <label className="ss-mig-check">
                      <span>冲突策略：</span>
                      <select
                        className="dt-input"
                        value={conflictStrategy}
                        onChange={(e) => setConflictStrategy(e.target.value as 'skip' | 'keep_both')}
                      >
                        <option value="skip">跳过冲突项（默认安全）</option>
                        <option value="keep_both">保留副本</option>
                      </select>
                    </label>
                  </div>
                </>
              )}

              {(source === 'agy_tools' || source === 'auto_all') && agyPreview && (
                <>
                  <h4 className="ss-mig-group-title">Antigravity Tools (agy-tools) 账号（{agyPreview.accounts.length}）</h4>
                  {agyPreview.warnings.map((w, i) => (
                    <div key={i} className="dt-notice">{w}</div>
                  ))}
                  <div className="ss-mig-list">
                    {agyPreview.accounts.map((a) => {
                      const sm = STATUS_META[a.status] ?? STATUS_META.new;
                      return (
                        <div key={a.id} className="ss-mig-item">
                          <div className="ss-mig-item-main">
                            <div className="ss-mig-item-top">
                              <strong>{a.label}</strong>
                              <span className={`ss-acc-pill ${sm.cls}`}>{sm.label}</span>
                            </div>
                            <div className="ss-mig-item-sub">{a.reason}</div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </>
              )}

              <div className="ss-vault-modal-foot">
                <button type="button" className="dt-btn" onClick={() => setStep('discover')}>返回</button>
                <button type="button" className="dt-btn-primary" disabled={busy} onClick={() => void handleCommitMigration()}>
                  {busy ? '正在一键导入…' : source === 'auto_all' ? '确认一键全部导入' : '确认导入'}
                </button>
              </div>
            </div>
          )}

          {/* Step 4: Result Report */}
          {step === 'report' && report && (
            <div className="ss-mig-report">
              <div className="ss-mig-report-head">
                <CheckCircle2 size={20} className="is-ok-icon" />
                <strong>导入完成</strong>
              </div>
              <div className="ss-mig-kpis">
                <div><strong className="is-ok-text">{report.succeeded}</strong><span>成功</span></div>
                <div><strong>{report.existing}</strong><span>已存在</span></div>
                <div><strong className="is-warn-text">{report.needsAuth}</strong><span>需授权</span></div>
                <div><strong className="is-err-text">{report.failed}</strong><span>失败</span></div>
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
                <button type="button" className="dt-btn" onClick={() => setStep('discover')}>继续添加</button>
                <button type="button" className="dt-btn-primary" onClick={onClose}>完成</button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
