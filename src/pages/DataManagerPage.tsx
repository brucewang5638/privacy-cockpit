import { displayError } from '../utils/displayError';
import { DesktopTabs } from '../components/DesktopTabs';
import { Suspense, lazy, useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  ChevronDown,
  ChevronUp,
  Download,
  FolderOpen,
  HardDrive,
  History,
  MessageSquare,
  RefreshCw,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { open as openDialog, save as saveDialog } from '@tauri-apps/plugin-dialog';
import type { EChartsCoreOption } from 'echarts/core';
import type { PlatformId } from '../types/platform';
import { useTranslation } from 'react-i18next';
import { getPlatformLabel, renderPlatformIcon } from '../utils/platformMeta';
import { isTauriRuntime } from '../services/privacyShieldService';
import {
  cleanAgentDataTargets,
  deleteAgentSessions,
  deleteLocalBackup,
  exportAgentBackup,
  formatBytes,
  formatRelativeTime,
  importAgentBackup,
  openAgentDataPath,
  previewAgentBackup,
  type AgentCleanupReport,
  type AgentSessionItem,
  type AgentStorageEntry,
  type BackupImportPreview,
  type CleanableTarget,
  type ExportBackupReport,
  type ImportBackupReport,
  type LocalBackupSnapshot,
} from '../services/dataManagerService';
import { useDataManagerStore } from '../stores/data/useDataManagerStore';
import { EChartBox } from '../components/charts/EChartBox';
import { Eli5Tip } from '../components/common/Eli5Tip';
import {
  AgentUnverifiedBanner,
  AgentVerificationBadge,
} from '../components/common/AgentVerificationBadge';
import { useAgentTreeStore } from '../stores/shell/useAgentTreeStore';
import { useCodebuddyAccountStore } from '../stores/accounts/useCodebuddyAccountStore';
import { useCodebuddyCnAccountStore } from '../stores/accounts/useCodebuddyCnAccountStore';
import { useWorkbuddyAccountStore } from '../stores/accounts/useWorkbuddyAccountStore';
import { AgentSessionGroupList } from '../components/data-manager/AgentSessionGroupList';
import { isNativeSessionManagerAgent } from '../components/data-manager/agentSessionGrouping';
import { Modal } from '../components/ui/Modal';
// 会话列表与两个客户端管理器共用基础样式，页面覆盖规则放在后面。
import '../styles/pages/codex-session-manager.css';
import './DataManagerPage.css';

const CodexSessionManager = lazy(() =>
  import('../components/codex/CodexSessionManager').then((m) => ({
    default: m.CodexSessionManager,
  })),
);
const CodebuddySessionManager = lazy(() =>
  import('../components/codebuddy/CodebuddySessionManager').then((m) => ({
    default: m.CodebuddySessionManager,
  })),
);

interface DataManagerPageProps {
  agentId?: PlatformId | 'all';
  onSelectAgent?: (id: PlatformId | 'all') => void;
}

type GlobalTab = 'overview' | 'backup' | 'audit';
type AgentTab = 'sessions' | 'storage' | 'backup';

type PendingDelete =
  | { kind: 'targets'; targets: CleanableTarget[] }
  | { kind: 'sessions'; agentId: string; sessions: AgentSessionItem[] }
  | { kind: 'backups'; backups: LocalBackupSnapshot[] };

const CATEGORY_LABEL: Record<string, string> = {
  cache: '缓存',
  logs: '日志',
  temp: '临时文件',
  sessions: '会话/历史',
  core: '受保护的数据',
};

const CATEGORY_COLOR: Record<string, string> = {
  cache: '#16a34a',
  logs: '#3b82f6',
  temp: '#0891b2',
  sessions: '#d97706',
  core: '#64748b',
};

const AUDIT_ACTION_LABEL: Record<string, string> = {
  clean_targets: '空间清理',
  delete_sessions: '删除会话',
  export_backup: '导出备份',
  import_backup: '导入备份',
};

const BACKUP_KIND_LABEL: Record<string, string> = {
  manual: '手动备份',
  pre_delete: '删除前备份',
  pre_import: '覆盖前备份',
};

function mapAgentIdForIcon(agentId: string): PlatformId | null {
  const known = new Set([
    'codex', 'claude_manager', 'antigravity', 'cursor', 'github-copilot',
    'windsurf', 'kiro', 'gemini_desktop', 'trae', 'codebuddy', 'workbuddy',
    'qoder', 'zed', 'zcode', 'minimaxcode', 't3code', 'grok',
  ]);
  return known.has(agentId) ? (agentId as PlatformId) : null;
}

export function DataManagerPage({ agentId: propAgentId, onSelectAgent }: DataManagerPageProps) {
  const { t } = useTranslation();
  const storeSelectedAgent = useAgentTreeStore((s) => s.selectedAgent);
  const setStoreSelectedAgent = useAgentTreeStore((s) => s.setSelectedAgent);
  const agentId = propAgentId ?? storeSelectedAgent;
  const handleSelectAgent = onSelectAgent ?? setStoreSelectedAgent;
  const inTauri = isTauriRuntime();

  // Cached global store (survives route navigation for instant revisit!)
  const overview = useDataManagerStore((s) => s.overview);
  const scanning = useDataManagerStore((s) => s.scanning);
  const scanError = useDataManagerStore((s) => s.scanError);
  const scanProgress = useDataManagerStore((s) => s.scanProgress);
  const sessionsByAgent = useDataManagerStore((s) => s.sessionsByAgent);
  const sessionsLoading = useDataManagerStore((s) => s.sessionsLoading);
  const sessionsError = useDataManagerStore((s) => s.sessionsError);
  const backups = useDataManagerStore((s) => s.backups);
  const backupsLoading = useDataManagerStore((s) => s.backupsLoading);
  const auditLogs = useDataManagerStore((s) => s.auditLogs);
  const auditLoading = useDataManagerStore((s) => s.auditLoading);
  const hydrateCacheOrScan = useDataManagerStore((s) => s.hydrateCacheOrScan);
  const runFullScan = useDataManagerStore((s) => s.runFullScan);
  const refreshSingleAgent = useDataManagerStore((s) => s.refreshSingleAgent);
  const loadSessions = useDataManagerStore((s) => s.loadSessions);
  const loadBackups = useDataManagerStore((s) => s.loadBackups);
  const loadAuditLogs = useDataManagerStore((s) => s.loadAuditLogs);

  const [globalTab, setGlobalTab] = useState<GlobalTab>('overview');
  const [agentTab, setAgentTab] = useState<AgentTab>('sessions');
  const [cleaning, setCleaning] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);
  const [expandedAgents, setExpandedAgents] = useState<Set<string>>(new Set());
  const [selectedTargetIds, setSelectedTargetIds] = useState<Set<string>>(new Set());
  const [lastReport, setLastReport] = useState<AgentCleanupReport | null>(null);

  // Sessions tab state
  const [selectedSessionPaths, setSelectedSessionPaths] = useState<Set<string>>(new Set());
  const codebuddyAccounts = useCodebuddyAccountStore((s) => s.accounts);
  const codebuddyCnAccounts = useCodebuddyCnAccountStore((s) => s.accounts);
  const workbuddyAccounts = useWorkbuddyAccountStore((s) => s.accounts);

  // Careful Deletion Modal state (trash-only, explicit risk confirmation)
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null);
  const [backupBeforeDelete, setBackupBeforeDelete] = useState(true);
  const [confirmTrashRisk, setConfirmTrashRisk] = useState(false);
  const [confirmSessionRisk, setConfirmSessionRisk] = useState(false);
  const [selectedBackupPaths, setSelectedBackupPaths] = useState<Set<string>>(new Set());

  // Backup & Migration state
  const [expIncludeSessions, setExpIncludeSessions] = useState(true);
  const [expIncludeConfigs, setExpIncludeConfigs] = useState(true);
  const [expIncludeCredentials, setExpIncludeCredentials] = useState(false);
  const [expSaveSnapshot, setExpSaveSnapshot] = useState(true);
  const [expBusy, setExpBusy] = useState(false);
  const [lastExportReport, setLastExportReport] = useState<ExportBackupReport | null>(null);
  const [importPreview, setImportPreview] = useState<BackupImportPreview | null>(null);
  const [importConflictPolicy, setImportConflictPolicy] = useState<'skip' | 'overwrite_with_backup'>('skip');
  const [importAllowCredentials, setImportAllowCredentials] = useState(false);
  const [impBusy, setImpBusy] = useState(false);
  const [lastImportReport, setLastImportReport] = useState<ImportBackupReport | null>(null);

  useEffect(() => {
    if (inTauri) void hydrateCacheOrScan();
  }, [inTauri, hydrateCacheOrScan]);

  useEffect(() => {
    if (!inTauri) return;
    if (agentId !== 'all') {
      setSelectedSessionPaths(new Set());
      if (agentTab === 'sessions' && !isNativeSessionManagerAgent(agentId)) {
        void loadSessions(agentId);
      }
      if (agentTab === 'backup') void loadBackups();
    } else {
      if (globalTab === 'backup') void loadBackups();
      if (globalTab === 'audit') void loadAuditLogs();
    }
  }, [agentId, agentTab, globalTab, inTauri, loadAuditLogs, loadBackups, loadSessions]);

  // Prune stale selectedTargetIds when overview refreshes
  useEffect(() => {
    if (!overview) return;
    const validIds = new Set<string>();
    overview.agents.forEach((a) => a.cleanableTargets.forEach((t) => validIds.add(t.id)));
    setSelectedTargetIds((prev) => {
      let changed = false;
      const next = new Set<string>();
      prev.forEach((id) => {
        if (validIds.has(id)) next.add(id);
        else changed = true;
      });
      return changed ? next : prev;
    });
  }, [overview]);

  const activeEntry: AgentStorageEntry | null = useMemo(() => {
    if (!overview || agentId === 'all') return null;
    return overview.agents.find((a) => a.agentId === agentId) ?? null;
  }, [agentId, overview]);

  const safeTargetsAll = useMemo(() => {
    if (!overview) return [];
    const scope = activeEntry ? [activeEntry] : overview.agents;
    return scope.flatMap((a) => a.cleanableTargets.filter((t) => t.safeByDefault));
  }, [activeEntry, overview]);

  const selectedGlobalTargets = useMemo(() => {
    if (!overview) return [];
    return overview.agents.flatMap((a) =>
      a.cleanableTargets.filter((t) => selectedTargetIds.has(t.id)),
    );
  }, [overview, selectedTargetIds]);

  const selectedTargetsForEntry = useMemo(() => {
    if (!activeEntry) return [];
    return activeEntry.cleanableTargets.filter((t) => selectedTargetIds.has(t.id));
  }, [activeEntry, selectedTargetIds]);

  const sessionResp = agentId !== 'all' ? sessionsByAgent[agentId] : undefined;

  const stackedOption = useMemo<EChartsCoreOption>(() => {
    const top = (overview?.agents ?? []).slice(0, 8).slice().reverse();
    return {
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        valueFormatter: (v: unknown) => formatBytes(Number(v) || 0),
      },
      legend: { bottom: 0, textStyle: { fontSize: 11 } },
      grid: { left: 100, right: 20, top: 12, bottom: 38 },
      xAxis: {
        type: 'value',
        axisLabel: { fontSize: 10, formatter: (v: number) => formatBytes(v) },
      },
      yAxis: {
        type: 'category',
        data: top.map((a) => a.name),
        axisLabel: { fontSize: 11 },
      },
      series: (['cache', 'logs', 'temp', 'sessions', 'core'] as const).map((k) => ({
        name: CATEGORY_LABEL[k],
        type: 'bar',
        stack: 'total',
        itemStyle: { color: CATEGORY_COLOR[k] },
        data: top.map((a) => a.sizes[k]),
      })),
    };
  }, [overview]);

  const donutOption = useMemo<EChartsCoreOption>(() => {
    const safe = overview?.safeCleanableBytes ?? 0;
    const sess = overview?.sessionsBytes ?? 0;
    const core = overview?.coreBytes ?? 0;
    return {
      tooltip: {
        trigger: 'item',
        formatter: (p: { name: string; value: number; percent: number }) =>
          `${p.name}<br/>${formatBytes(p.value)}（${p.percent}%）`,
      },
      legend: { bottom: 0, textStyle: { fontSize: 11 } },
      series: [
        {
          type: 'pie',
          radius: ['48%', '74%'],
          center: ['50%', '44%'],
          label: { show: false },
          data: [
            { value: safe, name: '缓存、日志和临时文件', itemStyle: { color: '#16a34a' } },
            { value: sess, name: '会话与历史', itemStyle: { color: '#d97706' } },
            { value: core, name: '受保护的数据', itemStyle: { color: '#64748b' } },
          ].filter((d) => d.value > 0),
        },
      ],
    };
  }, [overview]);

  const selectedBackups = useMemo(
    () => backups.filter((b) => selectedBackupPaths.has(b.path)),
    [backups, selectedBackupPaths],
  );

  const openDeleteTargets = (targets: CleanableTarget[]) => {
    if (targets.length === 0) return;
    setNotice(null);
    const hasSess = targets.some((t) => t.category === 'sessions');
    setBackupBeforeDelete(hasSess);
    setConfirmTrashRisk(false);
    setConfirmSessionRisk(false);
    setPendingDelete({ kind: 'targets', targets });
  };

  const openDeleteSessions = (aid: string, sessions: AgentSessionItem[]) => {
    const deletable = sessions.filter((s) => s.canDeleteSingle && s.sourcePath);
    if (deletable.length === 0) return;
    setNotice(null);
    setBackupBeforeDelete(true);
    setConfirmTrashRisk(false);
    setConfirmSessionRisk(false);
    setPendingDelete({ kind: 'sessions', agentId: aid, sessions: deletable });
  };

  const openDeleteBackups = (items: LocalBackupSnapshot[]) => {
    if (items.length === 0) return;
    setNotice(null);
    setBackupBeforeDelete(false);
    setConfirmTrashRisk(false);
    setConfirmSessionRisk(false);
    setPendingDelete({ kind: 'backups', backups: items });
  };

  const executePendingDelete = async () => {
    if (!pendingDelete) return;
    setCleaning(true);
    setNotice(null);
    try {
      if (pendingDelete.kind === 'backups') {
        let removed = 0;
        let failed = 0;
        for (const item of pendingDelete.backups) {
          try {
            await deleteLocalBackup(item.path);
            removed += 1;
          } catch {
            failed += 1;
          }
        }
        setSelectedBackupPaths(new Set());
        setPendingDelete(null);
        setNotice({
          text: `已将 ${removed} 份本机备份移入系统回收站${failed > 0 ? `，${failed} 份失败` : ''}。`,
          error: failed > 0 && removed === 0,
        });
        await loadBackups();
        return;
      }

      let report: AgentCleanupReport;
      if (pendingDelete.kind === 'targets') {
        const hasSessions = pendingDelete.targets.some((t) => t.category === 'sessions');
        report = await cleanAgentDataTargets(
          pendingDelete.targets.map((t) => t.id),
          hasSessions && confirmSessionRisk,
          { deleteMode: 'trash', backupBeforeDelete },
        );
        setSelectedTargetIds(new Set());
      } else {
        report = await deleteAgentSessions(
          pendingDelete.agentId,
          pendingDelete.sessions.map((s) => s.sourcePath),
          { deleteMode: 'trash', backupBeforeDelete },
        );
        setSelectedSessionPaths(new Set());
        await loadSessions(pendingDelete.agentId, true);
      }
      setLastReport(report);
      setPendingDelete(null);
      setNotice({
        text: `移入回收站 ${formatBytes(report.freedBytes)}，处理 ${report.deletedFiles} 项${
          report.backupPath ? '（已自动备份）' : ''
        }${report.skippedLocked > 0 ? `，保留 ${report.skippedLocked} 项已变更、被占用或未确认的内容` : ''}。`,
      });
      if (agentId !== 'all') {
        await refreshSingleAgent(agentId);
      } else {
        await runFullScan();
      }
      await loadBackups();
      await loadAuditLogs();
    } catch (err) {
      setNotice({ text: `操作失败：${displayError(err)}`, error: true });
    } finally {
      setCleaning(false);
    }
  };

  const handleExportBackup = useCallback(
    async (opts?: { sessionPaths?: string[]; agentIds?: string[] }) => {
      if (!inTauri) return;
      setExpBusy(true);
      setNotice(null);
      try {
        const picked = await saveDialog({
          title: '导出备份',
          defaultPath: `privacy-cockpit-backup-${new Date().toISOString().slice(0, 10)}.zip`,
          filters: [{ name: 'ZIP 备份包', extensions: ['zip'] }],
        });
        if (!picked) {
          setExpBusy(false);
          return;
        }
        const report = await exportAgentBackup({
          agentIds: opts?.agentIds ?? (agentId !== 'all' ? [agentId] : []),
          sessionPaths: opts?.sessionPaths ?? [],
          includeSessions: expIncludeSessions,
          includeConfigs: expIncludeConfigs,
          includeCredentials: expIncludeCredentials,
          destinationPath: picked,
          saveLocalSnapshot: expSaveSnapshot,
        });
        setLastExportReport(report);
        setNotice({
          error: report.skippedCount > 0,
          text: report.skippedCount > 0
            ? `备份不完整，已导出 ${report.fileCount} 个文件，跳过 ${report.skippedCount} 个。请保留原文件。${report.warnings[0] ?? ''}`
            : `备份导出成功：共 ${report.fileCount} 个文件（${formatBytes(report.totalBytes)}）→ ${report.archivePath}`,
        });
        await loadBackups();
        await loadAuditLogs();
      } catch (err) {
        setNotice({ text: `导出备份失败：${displayError(err)}`, error: true });
      } finally {
        setExpBusy(false);
      }
    },
    [agentId, expIncludeConfigs, expIncludeCredentials, expIncludeSessions, expSaveSnapshot, inTauri, loadAuditLogs, loadBackups],
  );

  const handlePickAndPreviewBackup = async (archivePathOverride?: string) => {
    setImpBusy(true);
    setNotice(null);
    setLastImportReport(null);
    try {
      let targetPath = archivePathOverride;
      if (!targetPath) {
        const picked = await openDialog({
          title: '选择要导入的备份包 (.zip)',
          multiple: false,
          directory: false,
          filters: [{ name: 'ZIP 备份包', extensions: ['zip'] }],
        });
        if (!picked || typeof picked !== 'string') {
          setImpBusy(false);
          return;
        }
        targetPath = picked;
      }
      setImportPreview(null);
      const prev = await previewAgentBackup(targetPath);
      setImportPreview(prev);
      setImportAllowCredentials(false);
      setImportConflictPolicy('skip');
    } catch (err) {
      setNotice({ text: `解析备份包失败：${displayError(err)}`, error: true });
    } finally {
      setImpBusy(false);
    }
  };

  const handleExecuteImport = async () => {
    if (!importPreview) return;
    setImpBusy(true);
    setNotice(null);
    try {
      const report = await importAgentBackup({
        archivePath: importPreview.archivePath,
        previewId: importPreview.previewId,
        conflictPolicy: importConflictPolicy,
        allowCredentials: importAllowCredentials,
        agentIds: agentId !== 'all' ? [agentId] : [],
      });
      setLastImportReport(report);
      setImportPreview(null);
      setNotice({
        text: `导入完成：写入 ${report.importedFiles} 个文件（覆盖 ${report.overwrittenFiles}，跳过已存在 ${report.skippedExisting}）${
          report.backupPath ? '，已在覆盖前备份原文件' : ''
        }。`,
      });
      if (agentId !== 'all') {
        await loadSessions(agentId, true);
        await refreshSingleAgent(agentId);
      } else {
        await runFullScan();
      }
      await loadBackups();
      await loadAuditLogs();
    } catch (err) {
      setImportPreview(null);
      setNotice({ text: `导入失败：${displayError(err)}`, error: true });
    } finally {
      setImpBusy(false);
    }
  };

  const handleOpenDir = async (p: string) => {
    try {
      await openAgentDataPath(p);
    } catch (err) {
      setNotice({ text: `无法打开目录：${displayError(err)}`, error: true });
    }
  };

  const toggleExpand = (id: string) => {
    setExpandedAgents((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleTarget = (id: string) => {
    setSelectedTargetIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleAgentTargets = (entry: AgentStorageEntry) => {
    const ids = entry.cleanableTargets.map((t) => t.id);
    if (ids.length === 0) return;
    setSelectedTargetIds((prev) => {
      const next = new Set(prev);
      const allSelected = ids.every((id) => next.has(id));
      if (allSelected) ids.forEach((id) => next.delete(id));
      else ids.forEach((id) => next.add(id));
      return next;
    });
  };

  const toggleBackupSelect = (path: string) => {
    setSelectedBackupPaths((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const friendlyAgentName =
    agentId === 'all'
      ? ''
      : activeEntry?.name || getPlatformLabel(agentId, t);
  const title = agentId === 'all' ? '数据管理' : `${friendlyAgentName} · 数据与会话`;

  const pendingIsSessions = pendingDelete?.kind === 'sessions';
  const pendingIsBackups = pendingDelete?.kind === 'backups';
  const pendingHasSessions =
    pendingIsSessions ||
    (pendingDelete?.kind === 'targets' && pendingDelete.targets.some((t) => t.category === 'sessions'));
  const pendingCount =
    pendingDelete?.kind === 'sessions'
      ? pendingDelete.sessions.length
      : pendingDelete?.kind === 'backups'
        ? pendingDelete.backups.length
        : pendingDelete?.targets.length ?? 0;
  const pendingBytes =
    pendingDelete?.kind === 'sessions'
      ? pendingDelete.sessions.reduce((s, x) => s + x.sizeBytes, 0)
      : pendingDelete?.kind === 'backups'
        ? pendingDelete.backups.reduce((s, x) => s + x.sizeBytes, 0)
        : pendingDelete?.targets.reduce((s, t) => s + t.bytes, 0) ?? 0;
  const confirmReady = confirmTrashRisk && (!pendingHasSessions || confirmSessionRisk);

  const renderBackupPanel = () => (
    <div className="dm-backup-grid">
      {/* Export Card */}
      <section className="dt-group dm-backup-card">
        <div className="dm-backup-head">
          <Download size={15} />
          <strong>导出备份包（.zip）</strong>
          <span className="dt-tag">{agentId === 'all' ? '全部平台' : friendlyAgentName}</span>
        </div>
        <p className="dm-muted">
          可带到另一台电脑恢复。默认跳过缓存、日志和临时文件。
        </p>
        <div className="dm-check-stack">
          <label className="dm-inline-check">
            <input type="checkbox" className="dt-checkbox" checked={expIncludeSessions} onChange={(e) => setExpIncludeSessions(e.target.checked)} />
            <span>包含会话与历史记录</span>
          </label>
          <label className="dm-inline-check">
            <input type="checkbox" className="dt-checkbox" checked={expIncludeConfigs} onChange={(e) => setExpIncludeConfigs(e.target.checked)} />
            <span>包含设置、MCP 工具和技能</span>
          </label>
          <label className="dm-inline-check dm-cred-check">
            <input type="checkbox" className="dt-checkbox" checked={expIncludeCredentials} onChange={(e) => setExpIncludeCredentials(e.target.checked)} />
            <span>包含登录信息和密钥（默认关闭）</span>
          </label>
          <label className="dm-inline-check">
            <input type="checkbox" className="dt-checkbox" checked={expSaveSnapshot} onChange={(e) => setExpSaveSnapshot(e.target.checked)} />
            <span>在本机也留一份备份</span>
          </label>
        </div>
        {expIncludeCredentials && (
          <div className="dm-warn-box">
            <AlertTriangle size={14} />
            <span>备份里有登录信息或密钥。请妥善保管，不要公开分享。</span>
          </div>
        )}
        <div className="dm-card-actions">
          <button
            type="button"
            className="dt-btn-primary"
            disabled={!inTauri || expBusy || (!expIncludeSessions && !expIncludeConfigs && !expIncludeCredentials)}
            onClick={() => void handleExportBackup()}
          >
            <Download size={13} />
            <span>{expBusy ? '正在导出…' : '选择位置并导出'}</span>
          </button>
        </div>
        {lastExportReport && (
          <div className="dm-result-hint">
            上次导出：{lastExportReport.fileCount} 个文件（{formatBytes(lastExportReport.totalBytes)}）
            {lastExportReport.skippedCount > 0 && ` · 未备份 ${lastExportReport.skippedCount} 项`}
          </div>
        )}
      </section>

      {/* Import Card */}
      <section className="dt-group dm-backup-card">
        <div className="dm-backup-head">
          <Upload size={15} />
          <strong>导入备份</strong>
        </div>
        <p className="dm-muted">
          先检查文件和保存路径，再列出新增和重名文件。预览不会改动本机文件。
        </p>
        <div className="dm-card-actions">
          <button
            type="button"
            className="dt-btn"
            disabled={!inTauri || impBusy}
            onClick={() => void handlePickAndPreviewBackup()}
          >
            <Upload size={13} />
            <span>{impBusy ? '正在检查…' : '选择 ZIP 并预览'}</span>
          </button>
        </div>
        {importPreview && (
          <div className="dm-preview-box">
            <div className="dm-preview-head">
              <strong>{importPreview.checksumValid ? '检查通过' : '文件校验失败'}</strong>
              <span className="dt-tag">
                {importPreview.totalFiles} 文件 · {formatBytes(importPreview.totalBytes)} · 来源 {importPreview.sourceOs}
              </span>
            </div>
            {importPreview.warnings.length > 0 && <p role="alert">{importPreview.warnings[0]}</p>}
            <div className="dm-preview-agents">
              {importPreview.agents.map((ag) => (
                <div key={ag.agentId} className="dm-preview-row">
                  <span>{ag.agentName}</span>
                  <span className="dm-muted">
                    新增 {ag.newFiles} · 冲突 {ag.conflictFiles}
                    {ag.credentialFiles > 0 ? ` · 含凭据 ${ag.credentialFiles}` : ''}
                  </span>
                </div>
              ))}
            </div>
            <div className="dm-radio-group">
              <label className="dm-inline-check">
                <input
                  type="radio"
                  name="conflictPolicy"
                  checked={importConflictPolicy === 'skip'}
                  onChange={() => setImportConflictPolicy('skip')}
                />
                <span>保留本机同名文件（推荐）</span>
              </label>
              <label className="dm-inline-check">
                <input
                  type="radio"
                  name="conflictPolicy"
                  checked={importConflictPolicy === 'overwrite_with_backup'}
                  onChange={() => setImportConflictPolicy('overwrite_with_backup')}
                />
                <span>先备份本机原文件，再覆盖</span>
              </label>
            </div>
            {importPreview.containsCredentials && (
              <label className="dm-inline-check dm-cred-check">
                <input
                  type="checkbox"
                  className="dt-checkbox"
                  checked={importAllowCredentials}
                  onChange={(e) => setImportAllowCredentials(e.target.checked)}
                />
                <span>导入登录信息和密钥（默认跳过）</span>
              </label>
            )}
            <div className="dm-card-actions">
              <button type="button" className="dt-btn" onClick={() => setImportPreview(null)}>取消</button>
              <button
                type="button"
                className="dt-btn-primary"
                disabled={impBusy || !importPreview.checksumValid || !importPreview.previewId}
                onClick={() => void handleExecuteImport()}
              >
                {impBusy ? '导入中…' : '确认导入'}
              </button>
            </div>
          </div>
        )}
        {lastImportReport && (
          <div className="dm-result-hint">
            上次导入：写入 {lastImportReport.importedFiles} 项，保留本机文件 {lastImportReport.skippedExisting} 项，跳过登录信息和密钥 {lastImportReport.skippedCredentials} 项
            {lastImportReport.warnings.length > 0 && <p role="status">{lastImportReport.warnings[0]}</p>}
          </div>
        )}
      </section>

      {/* Local Backup Vault */}
      <section className="dt-group dm-backup-card dm-span-full">
        <div className="dm-backup-head">
          <Archive size={15} />
          <strong>本机备份（{backups.length}）</strong>
          <button type="button" className="dt-btn-ghost" onClick={() => void loadBackups()} disabled={backupsLoading}>
            <RefreshCw size={12} className={backupsLoading ? 'spin' : undefined} />
            <span>刷新</span>
          </button>
          {backups.length > 0 && (
            <div className="dm-inline-actions" style={{ marginLeft: 'auto' }}>
              <button
                type="button"
                className="dt-btn-ghost"
                onClick={() =>
                  setSelectedBackupPaths(
                    selectedBackups.length === backups.length
                      ? new Set()
                      : new Set(backups.map((b) => b.path)),
                  )
                }
              >
                {selectedBackups.length === backups.length ? '取消全选' : '全选'}
              </button>
              {selectedBackups.length > 0 && (
                <button
                  type="button"
                  className="dt-btn-primary"
                  onClick={() => openDeleteBackups(selectedBackups)}
                >
                  <Trash2 size={12} />
                  <span>移入回收站（{selectedBackups.length}）</span>
                </button>
              )}
            </div>
          )}
        </div>
        {backups.length === 0 ? (
          <p className="dm-muted">还没有本机备份。导出时可勾选「在本机也留一份备份」。</p>
        ) : (
          <div className="dm-target-list">
            {backups.map((b) => (
              <div key={b.path} className="dm-backup-row">
                <input
                  type="checkbox"
                  className="dt-checkbox"
                  checked={selectedBackupPaths.has(b.path)}
                  onChange={() => toggleBackupSelect(b.path)}
                  aria-label={`选择备份 ${b.name}`}
                />
                <span className="dt-tag">{BACKUP_KIND_LABEL[b.kind] || b.kind}</span>
                <div className="dm-backup-row-info">
                  <strong title={b.path}>{b.name}</strong>
                  <span className="dm-muted">
                    {formatRelativeTime(b.modifiedMs)} · {formatBytes(b.sizeBytes)}
                    {b.fileCount != null ? ` · ${b.fileCount} 文件` : ''}
                    {b.containsCredentials ? ' · 含凭据' : ''}
                  </span>
                </div>
                <div className="dm-agent-act-col">
                  <button type="button" className="dt-btn" onClick={() => void handlePickAndPreviewBackup(b.path)}>
                    预览恢复
                  </button>
                  <button type="button" className="dt-btn-ghost dt-btn-icon" onClick={() => void handleOpenDir(b.path)} title="打开位置">
                    <FolderOpen size={12} />
                  </button>
                  <button type="button" className="dt-btn-ghost dt-btn-icon" onClick={() => openDeleteBackups([b])} title="移入回收站">
                    <Trash2 size={12} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );

  return (
    <div className="dt-page">
      <header className="dt-toolbar">
        <div className="dt-toolbar-left">
          <HardDrive size={15} aria-hidden="true" />
          <h1 className="dt-toolbar-title">{title}</h1>
          {agentId !== 'all' && (
            <AgentVerificationBadge platformId={agentId} variant="pill" />
          )}
          {overview && (
            <span className="dt-tag">
              {overview.agents.length} 个平台 · {formatRelativeTime(overview.scannedAtMs)}
            </span>
          )}
          <Eli5Tip text="查看各平台占了多少空间。选中要清理的文件，确认后移入回收站。" />
        </div>
        <div className="dt-toolbar-right">
          {agentId !== 'all' && (
            <button type="button" className="dt-btn" onClick={() => handleSelectAgent('all')}>
              返回全部
            </button>
          )}
          {agentId !== 'all' ? (
            <button
              type="button"
              className="dt-btn"
              disabled={!inTauri || scanning}
              onClick={() => void refreshSingleAgent(agentId)}
            >
              <RefreshCw size={13} className={scanning ? 'spin' : undefined} />
              <span>{scanning ? '刷新中…' : '刷新此平台'}</span>
            </button>
          ) : (
            <button
              type="button"
              className="dt-btn"
              disabled={!inTauri || scanning}
              onClick={() => void runFullScan()}
            >
              <RefreshCw size={13} className={scanning ? 'spin' : undefined} />
              <span>{scanning ? '扫描中…' : '重新扫描'}</span>
            </button>
          )}
          <button
            type="button"
            className="dt-btn-primary"
            disabled={!inTauri || scanning || safeTargetsAll.length === 0}
            onClick={() => openDeleteTargets(safeTargetsAll)}
          >
            <Sparkles size={13} />
            <span>
              清理缓存等文件
              {safeTargetsAll.length > 0
                ? `（${formatBytes(safeTargetsAll.reduce((s, t) => s + t.bytes, 0))}）`
                : ''}
            </span>
          </button>
        </div>
      </header>

      {/* Streaming Scan Progress Bar */}
      {scanning && (
        <div className="dm-progress-wrap" role="status" aria-live="polite">
          <div className="dm-progress-head">
            <span>
              {scanProgress
                ? `正在扫描 ${scanProgress.currentAgentName || '本机目录'} · ${scanProgress.completedAgents}/${scanProgress.totalAgents || '?'} (${scanProgress.percent}%)`
                : '正在检查各平台的数据…'}
            </span>
          </div>
          <div className="dm-progress-track">
            <div
              className="dm-progress-fill"
              style={{ width: `${Math.max(4, scanProgress?.percent ?? 10)}%` }}
            />
          </div>
        </div>
      )}

      {inTauri && (agentId === 'all' ? (
        <DesktopTabs<GlobalTab>
          label="数据管理"
          tabs={[
            { id: 'overview', label: '空间概览', icon: <HardDrive /> },
            { id: 'backup', label: '备份迁移', icon: <Archive /> },
            { id: 'audit', label: '操作记录', icon: <History /> },
          ]}
          value={globalTab}
          onChange={setGlobalTab}
        />
      ) : (
        <DesktopTabs<AgentTab>
          label="数据管理"
          tabs={[
            { id: 'sessions', label: '会话记录', icon: <MessageSquare />, count: sessionResp?.totalCount },
            { id: 'storage', label: '清理空间', icon: <HardDrive /> },
            { id: 'backup', label: '备份迁移', icon: <Archive /> },
          ]}
          value={agentTab}
          onChange={setAgentTab}
        />
      ))}

      <div className="dt-body">
        {(notice || scanError) && (
          <div className={`dt-notice${notice?.error || scanError ? ' is-error' : ''}`} role="status">
            <span>{notice?.text ?? `扫描失败：${displayError(scanError)}`}</span>
            <button
              type="button"
              className="dt-btn-ghost dt-btn-icon"
              onClick={() => setNotice(null)}
              aria-label="关闭提示"
            >
              <X size={13} />
            </button>
          </div>
        )}

        {agentId !== 'all' && (
          <AgentUnverifiedBanner platformId={agentId} />
        )}

        {!inTauri ? (
          <div className="dt-group">
            <div className="dt-row dm-empty-state">
              <HardDrive size={22} className="dm-empty-icon" aria-hidden="true" />
              <div>
                <strong>浏览器无法读取本机文件</strong>
                <p>请在桌面应用中打开「数据管理」，查看占用、备份或清理文件。</p>
              </div>
            </div>
          </div>
        ) : agentId === 'all' ? (
          globalTab === 'backup' ? (
            renderBackupPanel()
          ) : globalTab === 'audit' ? (
            <section className="dt-group dm-backup-card">
              <div className="dm-backup-head">
                <History size={15} />
                <strong>操作记录（{auditLogs.length}）</strong>
                <button type="button" className="dt-btn-ghost" onClick={() => void loadAuditLogs()} disabled={auditLoading}>
                  <RefreshCw size={12} className={auditLoading ? 'spin' : undefined} />
                  <span>刷新</span>
                </button>
              </div>
              {auditLogs.length === 0 ? (
                <p className="dm-muted">暂无清理、删除或备份操作记录。</p>
              ) : (
                <div className="dm-target-list">
                  {auditLogs.map((row, idx) => (
                    <div key={`${row.timestampMs}-${idx}`} className="dm-audit-row">
                      <span className="dt-tag">{AUDIT_ACTION_LABEL[row.action] || row.action}</span>
                      <span className="dm-target-label">{row.summary}</span>
                      <span className="dm-muted">{formatRelativeTime(row.timestampMs)}</span>
                    </div>
                  ))}
                </div>
              )}
            </section>
          ) : !overview ? (
            <div className="dt-group">
              <div className="dt-row dm-empty-state">
                <span>{scanning ? '正在检查各平台的文件…' : '还没有结果。点「重新扫描」开始检查。'}</span>
              </div>
            </div>
          ) : (
            <>
              <section className="dm-kpi-grid">
                <div className="dm-kpi-card">
                  <span>总占用</span>
                  <strong>{formatBytes(overview.totalBytes)}</strong>
                </div>
                <div className="dm-kpi-card is-safe">
                  <span>可清理的缓存、日志和临时文件</span>
                  <strong>{formatBytes(overview.safeCleanableBytes)}</strong>
                </div>
                <div className="dm-kpi-card is-warn">
                  <span>会话与历史占用</span>
                  <strong>{formatBytes(overview.sessionsBytes)}</strong>
                </div>
                <div className="dm-kpi-card">
                  <span>受保护的数据</span>
                  <strong>{formatBytes(overview.coreBytes)}</strong>
                </div>
              </section>

              <section className="dm-charts-grid">
                <div className="dt-group dm-chart-card">
                  <h2 className="dm-card-title">占用最多的 8 个平台</h2>
                  <EChartBox option={stackedOption} height={260} />
                </div>
                <div className="dt-group dm-chart-card">
                  <h2 className="dm-card-title">数据类别占比</h2>
                  <EChartBox option={donutOption} height={260} />
                </div>
              </section>

              {/* Top Large Items Panel */}
              {(overview.largeItems?.length ?? 0) > 0 && (
                <section className="dt-section">
                  <div className="dt-section-head">
                    <h2 className="dt-section-label">大文件和目录（≥ 5 MB）</h2>
                  </div>
                  <div className="dt-group dm-target-list" style={{ padding: '10px 14px' }}>
                    {overview.largeItems!.slice(0, 8).map((item) => (
                      <div key={item.path} className="dm-target-row">
                        <span className="dt-tag">{item.agentName}</span>
                        <span className="dm-target-label" title={item.path}>{item.label}</span>
                        <span className="dm-target-size">{formatBytes(item.bytes)}</span>
                        <button type="button" className="dt-btn-ghost" onClick={() => void handleOpenDir(item.path)}>
                          <FolderOpen size={12} /> 打开
                        </button>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              <section className="dt-section">
                <div className="dt-section-head">
                  <h2 className="dt-section-label">各平台数据（{overview.agents.length}）</h2>
                  <div className="dm-inline-actions">
                    <button
                      type="button"
                      className="dt-btn-ghost"
                      disabled={safeTargetsAll.length === 0}
                      onClick={() => setSelectedTargetIds(new Set(safeTargetsAll.map((t) => t.id)))}
                    >
                      全选可清理项
                    </button>
                    {selectedGlobalTargets.length > 0 && (
                      <>
                        <button
                          type="button"
                          className="dt-btn-ghost"
                          onClick={() => setSelectedTargetIds(new Set())}
                        >
                          取消选择
                        </button>
                        <button
                          type="button"
                          className="dt-btn-primary"
                          onClick={() => openDeleteTargets(selectedGlobalTargets)}
                        >
                          <Trash2 size={12} />
                          <span>
                            移入回收站（已选 {selectedGlobalTargets.length} 项 ·{' '}
                            {formatBytes(selectedGlobalTargets.reduce((s, t) => s + t.bytes, 0))}）
                          </span>
                        </button>
                      </>
                    )}
                  </div>
                </div>
                <div className="dt-group dm-agent-list">
                  {overview.agents.map((entry) => {
                    const iconId = mapAgentIdForIcon(entry.agentId);
                    const expanded = expandedAgents.has(entry.agentId);
                    const safeList = entry.cleanableTargets.filter((t) => t.safeByDefault);
                    const total = Math.max(1, entry.sizes.total);
                    const agentTargetCount = entry.cleanableTargets.length;
                    const agentCheckedCount = entry.cleanableTargets.filter((t) =>
                      selectedTargetIds.has(t.id),
                    ).length;
                    return (
                      <div key={entry.agentId} className="dm-agent-item">
                        <div className="dm-agent-row">
                          <div className="dm-agent-name-col">
                            <input
                              type="checkbox"
                              className="dt-checkbox"
                              disabled={agentTargetCount === 0}
                              checked={agentTargetCount > 0 && agentCheckedCount === agentTargetCount}
                              onChange={() => toggleAgentTargets(entry)}
                              aria-label={`选择 ${entry.name} 的可清理项`}
                            />
                            <span className="dm-agent-icon">
                              {iconId ? renderPlatformIcon(iconId, 16) : <HardDrive size={15} />}
                            </span>
                            <div>
                              <div className="dm-agent-name-line">
                                <button
                                  type="button"
                                  className="dm-link-btn"
                                  onClick={() => {
                                    setAgentTab('sessions');
                                    handleSelectAgent(entry.agentId as PlatformId);
                                  }}
                                >
                                  {entry.name}
                                </button>
                                <span className="dt-tag">{entry.roots.length} 目录</span>
                                <AgentVerificationBadge
                                  platformId={entry.agentId as PlatformId}
                                  variant="compact"
                                />
                                {entry.incomplete && <span className="dt-tag">统计不完整</span>}
                              </div>
                              <span className="dm-agent-sub">
                                缓存 {formatBytes(entry.sizes.cache)} · 日志 {formatBytes(entry.sizes.logs)} · 临时 {formatBytes(entry.sizes.temp)} · 会话 {formatBytes(entry.sizes.sessions)}
                              </span>
                            </div>
                          </div>

                          <div className="dm-agent-bar-col">
                            <div className="dm-mini-stack" aria-hidden="true">
                              <span style={{ width: `${(entry.sizes.cache / total) * 100}%`, background: CATEGORY_COLOR.cache }} />
                              <span style={{ width: `${(entry.sizes.logs / total) * 100}%`, background: CATEGORY_COLOR.logs }} />
                              <span style={{ width: `${(entry.sizes.temp / total) * 100}%`, background: CATEGORY_COLOR.temp }} />
                              <span style={{ width: `${(entry.sizes.sessions / total) * 100}%`, background: CATEGORY_COLOR.sessions }} />
                              <span style={{ width: `${(entry.sizes.core / total) * 100}%`, background: CATEGORY_COLOR.core }} />
                            </div>
                          </div>

                          <div className="dm-agent-size-col">
                            <strong>{formatBytes(entry.sizes.total)}</strong>
                            <span className="dm-safe-pill">可清 {formatBytes(entry.sizes.safeCleanable)}</span>
                          </div>

                          <div className="dm-agent-act-col">
                            <button
                              type="button"
                              className="dt-btn"
                              onClick={() => {
                                setAgentTab('sessions');
                                handleSelectAgent(entry.agentId as PlatformId);
                              }}
                            >
                              <MessageSquare size={12} /> 会话
                            </button>
                            <button
                              type="button"
                              className="dt-btn"
                              disabled={safeList.length === 0}
                              onClick={() => openDeleteTargets(safeList)}
                            >
                              <Trash2 size={12} /> 清理
                            </button>
                            <button type="button" className="dt-btn-ghost" onClick={() => toggleExpand(entry.agentId)}>
                              {expanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                            </button>
                          </div>
                        </div>

                        {expanded && (
                          <div className="dm-agent-expanded">
                            <div className="dm-roots-row">
                              {entry.roots.map((r) => (
                                <button key={r} type="button" className="dt-btn dm-root-chip" onClick={() => void handleOpenDir(r)} title={r}>
                                  <FolderOpen size={11} />
                                  <span>{r}</span>
                                </button>
                              ))}
                            </div>
                            {entry.cleanableTargets.length === 0 ? (
                              <p className="dm-muted">没有可清理的缓存、日志或临时文件。</p>
                            ) : (
                              <div className="dm-target-list">
                                {entry.cleanableTargets.map((t) => (
                                  <div key={t.id} className="dm-target-row dm-target-check-row">
                                    <input
                                      type="checkbox"
                                      className="dt-checkbox"
                                      checked={selectedTargetIds.has(t.id)}
                                      onChange={() => toggleTarget(t.id)}
                                      aria-label={`选择 ${t.label}`}
                                    />
                                    <span className="dt-tag">{CATEGORY_LABEL[t.category] || t.category}</span>
                                    <span className="dm-target-label" title={t.path}>{t.label}</span>
                                    <span className="dm-target-size">{formatBytes(t.bytes)}</span>
                                    <button type="button" className="dt-btn-ghost" onClick={() => openDeleteTargets([t])}>
                                      移入回收站
                                    </button>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>
            </>
          )
        ) : agentTab === 'backup' ? (
          renderBackupPanel()
        ) : agentTab === 'sessions' ? (
          isNativeSessionManagerAgent(agentId) ? (
            <div className="dm-native-session-wrap">
              <Suspense
                fallback={
                  <div className="dt-group">
                    <div className="dt-row dm-empty-state">
                      <span>正在读取 {friendlyAgentName} 的会话…</span>
                    </div>
                  </div>
                }
              >
                {agentId === 'codex' ? (
                  <CodexSessionManager />
                ) : agentId === 'codebuddy' ? (
                  <CodebuddySessionManager platform="intl" accounts={codebuddyAccounts as any} />
                ) : agentId === 'codebuddy_cn' ? (
                  <CodebuddySessionManager platform="cn" accounts={codebuddyCnAccounts as any} />
                ) : (
                  <CodebuddySessionManager platform="workbuddy" accounts={workbuddyAccounts as any} />
                )}
              </Suspense>
            </div>
          ) : (
            <AgentSessionGroupList
              agentId={agentId}
              agentName={friendlyAgentName}
              response={sessionResp}
              loading={Boolean(sessionsLoading[agentId])}
              error={sessionsError[agentId] ? displayError(sessionsError[agentId]) : null}
              selectedPaths={selectedSessionPaths}
              onChangeSelectedPaths={setSelectedSessionPaths}
              onRefresh={() => void loadSessions(agentId, true)}
              onOpenLocation={(p) => void handleOpenDir(p)}
              onExportSessions={(paths) =>
                void handleExportBackup({ sessionPaths: paths, agentIds: [agentId] })
              }
              onDeleteSessions={(sessions) => openDeleteSessions(agentId, sessions)}
              onSwitchToStorage={() => setAgentTab('storage')}
            />
          )
        ) : activeEntry ? (
          <>
            <section className="dm-kpi-grid">
              <div className="dm-kpi-card"><span>{activeEntry.name} 总占用</span><strong>{formatBytes(activeEntry.sizes.total)}</strong></div>
              <div className="dm-kpi-card is-safe"><span>可清理</span><strong>{formatBytes(activeEntry.sizes.safeCleanable)}</strong></div>
              <div className="dm-kpi-card is-warn"><span>会话与历史</span><strong>{formatBytes(activeEntry.sizes.sessions)}</strong></div>
              <div className="dm-kpi-card"><span>受保护的数据</span><strong>{formatBytes(activeEntry.sizes.core)}</strong></div>
            </section>
            <section className="dt-section">
              <div className="dt-section-head"><h2 className="dt-section-label">数据目录（{activeEntry.roots.length}）</h2></div>
              <div className="dt-group">
                {activeEntry.roots.map((r) => (
                  <div key={r} className="dt-row">
                    <span className="dt-row-mono">{r}</span>
                    <button type="button" className="dt-btn" onClick={() => void handleOpenDir(r)}><FolderOpen size={12} /> 打开目录</button>
                  </div>
                ))}
              </div>
            </section>
            <section className="dt-section">
              <div className="dt-section-head">
                <h2 className="dt-section-label">可清理的文件（{activeEntry.cleanableTargets.length}）</h2>
                <div className="dm-inline-actions">
                  {activeEntry.cleanableTargets.length > 0 && (
                    <>
                      <button
                        type="button"
                        className="dt-btn-ghost"
                        onClick={() =>
                          setSelectedTargetIds(new Set(activeEntry.cleanableTargets.map((t) => t.id)))
                        }
                      >
                        全选
                      </button>
                      <button
                        type="button"
                        className="dt-btn-ghost"
                        onClick={() =>
                          setSelectedTargetIds(
                            new Set(
                              activeEntry.cleanableTargets
                                .filter((t) => t.safeByDefault)
                                .map((t) => t.id),
                            ),
                          )
                        }
                      >
                        仅选安全项
                      </button>
                      {selectedTargetsForEntry.length > 0 && (
                        <button
                          type="button"
                          className="dt-btn-ghost"
                          onClick={() => setSelectedTargetIds(new Set())}
                        >
                          取消选择
                        </button>
                      )}
                    </>
                  )}
                  <button
                    type="button"
                    className="dt-btn-primary"
                    disabled={selectedTargetsForEntry.length === 0}
                    onClick={() => openDeleteTargets(selectedTargetsForEntry)}
                  >
                    <Trash2 size={12} />
                    <span>
                      移入回收站（{selectedTargetsForEntry.length} 项 ·{' '}
                      {formatBytes(selectedTargetsForEntry.reduce((s, t) => s + t.bytes, 0))}）
                    </span>
                  </button>
                </div>
              </div>
              <div className="dt-group">
                {activeEntry.cleanableTargets.length === 0 ? (
                  <div className="dt-row"><span className="dm-muted">未发现可清理条目。</span></div>
                ) : (
                  activeEntry.cleanableTargets.map((t) => (
                    <label key={t.id} className="dt-row dm-check-row">
                      <input type="checkbox" className="dt-checkbox" checked={selectedTargetIds.has(t.id)} onChange={() => toggleTarget(t.id)} />
                      <div className="dt-row-info">
                        <span className="dt-row-label" style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                          <span className="dt-tag">{CATEGORY_LABEL[t.category] || t.category}</span>
                          <span>{t.label}</span>
                          {t.category === 'sessions' && <span className="dt-tag dm-warn-tag">谨慎：历史会话</span>}
                        </span>
                        <span className="dt-row-mono">{t.path}</span>
                      </div>
                      <span className="dm-target-size">{formatBytes(t.bytes)}</span>
                    </label>
                  ))
                )}
              </div>
            </section>
          </>
        ) : (
          <div className="dt-group">
            <div className="dt-row dm-empty-state"><span>没找到这个平台的数据目录。</span></div>
          </div>
        )}

        {lastReport && (
          <div className="dt-group dm-report-card">
            <strong>上次操作结果</strong>
            <span>
              移入回收站 {formatBytes(lastReport.freedBytes)} · 处理 {lastReport.deletedFiles} 项 · 跳过 {lastReport.skippedLocked} 项 · 拒绝 {lastReport.rejected} 项
              {lastReport.backupPath ? ` · 快照：${lastReport.backupPath}` : ''}
            </span>
          </div>
        )}
      </div>

      {/* Trash-Only Careful Deletion Modal */}
      <Modal
        open={Boolean(pendingDelete)}
        title={`确认将 ${pendingCount} 项${pendingIsSessions ? '会话' : pendingIsBackups ? '本机备份' : '数据'}移入系统回收站（${formatBytes(pendingBytes)}）`}
        busy={cleaning}
        error={notice?.error ? notice.text : undefined}
        onClose={() => setPendingDelete(null)}
        footer={
          <>
            <button type="button" className="dt-btn" disabled={cleaning} onClick={() => setPendingDelete(null)}>取消</button>
            <button
              type="button"
              className="dt-btn-primary dt-danger"
              disabled={cleaning || !confirmReady}
              onClick={() => void executePendingDelete()}
            >
              {cleaning ? '正在移入…' : '确认移入回收站'}
            </button>
          </>
        }
      >
        {pendingDelete && (
          <>
            <div className="dm-del-path-list">
              {(pendingDelete.kind === 'sessions'
                ? pendingDelete.sessions.map((s) => ({ key: s.sourcePath, label: s.title, sub: s.sourcePath, bytes: s.sizeBytes }))
                : pendingDelete.kind === 'backups'
                  ? pendingDelete.backups.map((b) => ({ key: b.path, label: b.name, sub: b.path, bytes: b.sizeBytes }))
                  : pendingDelete.targets.map((t) => ({ key: t.id, label: t.label, sub: t.path, bytes: t.bytes }))
              )
                .slice(0, 8)
                .map((item) => (
                  <div key={item.key} className="dm-del-path-row">
                    <span className="dm-target-label" title={item.sub}>{item.label}</span>
                    <span className="dm-target-size">{formatBytes(item.bytes)}</span>
                  </div>
                ))}
              {pendingCount > 8 && <span className="dm-muted">…以及其余 {pendingCount - 8} 项</span>}
            </div>

            {!pendingIsBackups && (
              <label className="dm-inline-check">
                <input
                  type="checkbox"
                  className="dt-checkbox"
                  checked={backupBeforeDelete}
                  onChange={(e) => setBackupBeforeDelete(e.target.checked)}
                />
                <span>先在本机备份并检查文件。备份不完整就取消整批清理。</span>
              </label>
            )}

            <label className="dm-confirm-warn">
              <input
                type="checkbox"
                className="dt-checkbox"
                checked={confirmTrashRisk}
                onChange={(e) => setConfirmTrashRisk(e.target.checked)}
              />
              <AlertTriangle size={14} aria-hidden="true" />
              <span>
                我已核对所选内容。移入回收站后，软件将无法使用这些文件，可从回收站恢复。
              </span>
            </label>

            {pendingHasSessions && (
              <label className="dm-confirm-warn">
                <input
                  type="checkbox"
                  className="dt-checkbox"
                  checked={confirmSessionRisk}
                  onChange={(e) => setConfirmSessionRisk(e.target.checked)}
                />
                <AlertTriangle size={14} aria-hidden="true" />
                <span>
                  我知道这些历史对话会从软件里消失。
                </span>
              </label>
            )}
          </>
        )}
      </Modal>
    </div>
  );
}
