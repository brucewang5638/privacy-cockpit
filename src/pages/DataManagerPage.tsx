import { useCallback, useEffect, useMemo, useState } from 'react';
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
  clearAcpCache,
  deleteAgentSessions,
  deleteLocalBackup,
  deleteOrphanInstances,
  exportAgentBackup,
  formatBytes,
  formatRelativeTime,
  importAgentBackup,
  openAgentDataPath,
  previewAgentBackup,
  scanAcpCache,
  scanOrphanInstances,
  type AgentCleanupReport,
  type AgentSessionItem,
  type AgentStorageEntry,
  type BackupImportPreview,
  type CleanableTarget,
  type ExportBackupReport,
  type ImportBackupReport,
  type LocalBackupSnapshot,
} from '../services/dataManagerService';
import { useDataManagerStore } from '../stores/useDataManagerStore';
import { EChartBox } from '../components/charts/EChartBox';
import { Eli5Tip } from '../components/common/Eli5Tip';
import {
  AgentUnverifiedBanner,
  AgentVerificationBadge,
} from '../components/common/AgentVerificationBadge';
import { useAgentTreeStore } from '../stores/useAgentTreeStore';
import './DataManagerPage.css';

interface DataManagerPageProps {
  agentId?: PlatformId | 'all' | 'songsong_desk';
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
  core: '核心受保护',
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
  pre_delete: '删除前快照',
  pre_import: '覆盖前快照',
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
  const [sessionQuery, setSessionQuery] = useState('');
  const [sessionSort, setSessionSort] = useState<'recent' | 'size'>('recent');
  const [selectedSessionPaths, setSelectedSessionPaths] = useState<Set<string>>(new Set());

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

  // Songsong special maintenance state
  const [orphanInfo, setOrphanInfo] = useState<{ count: number; bytes: number; paths: string[] } | null>(null);
  const [acpInfo, setAcpInfo] = useState<{ previewId: string; bytes: number } | null>(null);
  const [specialBusy, setSpecialBusy] = useState(false);

  useEffect(() => {
    if (inTauri) void hydrateCacheOrScan();
  }, [inTauri, hydrateCacheOrScan]);

  useEffect(() => {
    if (!inTauri) return;
    if (agentId !== 'all') {
      setSelectedSessionPaths(new Set());
      if (agentTab === 'sessions') void loadSessions(agentId);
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
  const filteredSessions = useMemo(() => {
    const list = sessionResp?.sessions ?? [];
    const q = sessionQuery.trim().toLowerCase();
    const matched = q
      ? list.filter(
          (s) =>
            s.title.toLowerCase().includes(q) ||
            (s.workspacePath ?? '').toLowerCase().includes(q) ||
            s.sessionId.toLowerCase().includes(q),
        )
      : list;
    const sorted = [...matched];
    if (sessionSort === 'size') {
      sorted.sort((a, b) => b.sizeBytes - a.sizeBytes);
    } else {
      sorted.sort((a, b) => (b.updatedAtMs ?? 0) - (a.updatedAtMs ?? 0));
    }
    return sorted;
  }, [sessionQuery, sessionResp?.sessions, sessionSort]);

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
            { value: safe, name: '可安全清理（缓存/日志/临时）', itemStyle: { color: '#16a34a' } },
            { value: sess, name: '会话与历史', itemStyle: { color: '#d97706' } },
            { value: core, name: '核心受保护数据', itemStyle: { color: '#64748b' } },
          ].filter((d) => d.value > 0),
        },
      ],
    };
  }, [overview]);

  const deletableFilteredSessions = useMemo(
    () => filteredSessions.filter((s) => s.canDeleteSingle && s.sourcePath),
    [filteredSessions],
  );

  const selectedDeletableSessions = useMemo(
    () =>
      (sessionResp?.sessions ?? []).filter(
        (s) => s.canDeleteSingle && s.sourcePath && selectedSessionPaths.has(s.sourcePath),
      ),
    [selectedSessionPaths, sessionResp?.sessions],
  );

  const allDeletableSessionsChecked =
    deletableFilteredSessions.length > 0 &&
    deletableFilteredSessions.every((s) => selectedSessionPaths.has(s.sourcePath));

  const selectedBackups = useMemo(
    () => backups.filter((b) => selectedBackupPaths.has(b.path)),
    [backups, selectedBackupPaths],
  );

  const openDeleteTargets = (targets: CleanableTarget[]) => {
    if (targets.length === 0) return;
    const hasSess = targets.some((t) => t.category === 'sessions');
    setBackupBeforeDelete(hasSess);
    setConfirmTrashRisk(false);
    setConfirmSessionRisk(false);
    setPendingDelete({ kind: 'targets', targets });
  };

  const openDeleteSessions = (aid: string, sessions: AgentSessionItem[]) => {
    const deletable = sessions.filter((s) => s.canDeleteSingle && s.sourcePath);
    if (deletable.length === 0) return;
    setBackupBeforeDelete(true);
    setConfirmTrashRisk(false);
    setConfirmSessionRisk(false);
    setPendingDelete({ kind: 'sessions', agentId: aid, sessions: deletable });
  };

  const openDeleteBackups = (items: LocalBackupSnapshot[]) => {
    if (items.length === 0) return;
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
          text: `已将 ${removed} 份备份快照移入系统回收站${failed > 0 ? `，${failed} 份失败` : ''}。`,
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
        text: `已移入系统回收站：释放 ${formatBytes(report.freedBytes)}，处理 ${report.deletedFiles} 项${
          report.backupPath ? '（已自动创建备份快照）' : ''
        }${report.skippedLocked > 0 ? `，跳过 ${report.skippedLocked} 项被占用或受保护项` : ''}。`,
      });
      if (agentId !== 'all') {
        await refreshSingleAgent(agentId);
      } else {
        await runFullScan();
      }
      await loadBackups();
      await loadAuditLogs();
    } catch (err) {
      setNotice({ text: `操作失败：${err instanceof Error ? err.message : String(err)}`, error: true });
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
          title: '导出 Privacy Cockpit 备份包',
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
          text: `备份导出成功：共 ${report.fileCount} 个文件（${formatBytes(report.totalBytes)}）→ ${report.archivePath}`,
        });
        await loadBackups();
        await loadAuditLogs();
      } catch (err) {
        setNotice({ text: `导出备份失败：${err instanceof Error ? err.message : String(err)}`, error: true });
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
      const prev = await previewAgentBackup(targetPath);
      setImportPreview(prev);
      setImportAllowCredentials(false);
      setImportConflictPolicy('skip');
    } catch (err) {
      setNotice({ text: `解析备份包失败：${err instanceof Error ? err.message : String(err)}`, error: true });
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
        conflictPolicy: importConflictPolicy,
        allowCredentials: importAllowCredentials,
        agentIds: agentId !== 'all' ? [agentId] : [],
      });
      setLastImportReport(report);
      setImportPreview(null);
      setNotice({
        text: `导入完成：写入 ${report.importedFiles} 个文件（覆盖 ${report.overwrittenFiles}，跳过已存在 ${report.skippedExisting}）${
          report.backupPath ? '，覆盖前已自动创建回滚快照' : ''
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
      setNotice({ text: `导入失败：${err instanceof Error ? err.message : String(err)}`, error: true });
    } finally {
      setImpBusy(false);
    }
  };

  const handleOpenDir = async (p: string) => {
    try {
      await openAgentDataPath(p);
    } catch (err) {
      setNotice({ text: `无法打开目录：${err instanceof Error ? err.message : String(err)}`, error: true });
    }
  };

  const handleScanSpecial = async (kind: 'orphan' | 'acp') => {
    setSpecialBusy(true);
    try {
      if (kind === 'orphan') {
        const res = await scanOrphanInstances();
        const dirs = res?.dirs ?? [];
        setOrphanInfo({
          count: dirs.length,
          bytes: res?.totalBytes ?? dirs.reduce((s, d) => s + (d.bytes ?? 0), 0),
          paths: dirs.map((d) => d.path),
        });
      } else {
        const res = await scanAcpCache();
        setAcpInfo({ previewId: res?.previewId ?? '', bytes: res?.totalBytes ?? 0 });
      }
    } catch (err) {
      setNotice({ text: `扫描失败：${err instanceof Error ? err.message : String(err)}`, error: true });
    } finally {
      setSpecialBusy(false);
    }
  };

  const handleCleanSpecial = async (kind: 'orphan' | 'acp') => {
    setSpecialBusy(true);
    try {
      if (kind === 'orphan' && orphanInfo?.paths.length) {
        await deleteOrphanInstances(orphanInfo.paths);
        setOrphanInfo(null);
        setNotice({ text: '已清理孤儿实例目录。' });
      } else if (kind === 'acp' && acpInfo?.previewId) {
        await clearAcpCache(acpInfo.previewId, false);
        setAcpInfo(null);
        setNotice({ text: '已清理 ACP 缓存。' });
      }
      await runFullScan();
    } catch (err) {
      setNotice({ text: `清理失败：${err instanceof Error ? err.message : String(err)}`, error: true });
    } finally {
      setSpecialBusy(false);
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

  const toggleSessionSelect = (path: string) => {
    setSelectedSessionPaths((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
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

  const toggleAllDeletableSessions = () => {
    if (allDeletableSessionsChecked) {
      setSelectedSessionPaths((prev) => {
        const next = new Set(prev);
        deletableFilteredSessions.forEach((s) => next.delete(s.sourcePath));
        return next;
      });
    } else {
      setSelectedSessionPaths((prev) => {
        const next = new Set(prev);
        deletableFilteredSessions.forEach((s) => next.add(s.sourcePath));
        return next;
      });
    }
  };

  const friendlyAgentName =
    agentId === 'all'
      ? ''
      : agentId === 'songsong_desk'
        ? '隐私工作台'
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
          <span className="dt-tag">{agentId === 'all' ? '全部 Agent' : friendlyAgentName}</span>
        </div>
        <p className="dm-muted">
          使用 <code>$HOME</code> / <code>$APPDATA</code> 可移植路径与 SHA-256 校验，方便迁移到另一台电脑；默认自动跳过缓存、日志与临时文件。
        </p>
        <div className="dm-check-stack">
          <label className="dm-inline-check">
            <input type="checkbox" checked={expIncludeSessions} onChange={(e) => setExpIncludeSessions(e.target.checked)} />
            <span>包含会话与历史记录</span>
          </label>
          <label className="dm-inline-check">
            <input type="checkbox" checked={expIncludeConfigs} onChange={(e) => setExpIncludeConfigs(e.target.checked)} />
            <span>包含配置、MCP 与 Skills</span>
          </label>
          <label className="dm-inline-check dm-cred-check">
            <input type="checkbox" checked={expIncludeCredentials} onChange={(e) => setExpIncludeCredentials(e.target.checked)} />
            <span>包含登录凭据（auth.json / 密钥等，默认关闭）</span>
          </label>
          <label className="dm-inline-check">
            <input type="checkbox" checked={expSaveSnapshot} onChange={(e) => setExpSaveSnapshot(e.target.checked)} />
            <span>同时在本机备份库保留一份快照</span>
          </label>
        </div>
        {expIncludeCredentials && (
          <div className="dm-warn-box">
            <AlertTriangle size={14} />
            <span>注意：导出的 ZIP 包将包含敏感凭据，请妥善保管并避免上传至公开网盘。</span>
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
            <span>{expBusy ? '正在导出…' : '选择位置并导出备份'}</span>
          </button>
        </div>
        {lastExportReport && (
          <div className="dm-result-hint">
            上次导出：{lastExportReport.fileCount} 个文件（{formatBytes(lastExportReport.totalBytes)}）
          </div>
        )}
      </section>

      {/* Import Card */}
      <section className="dt-group dm-backup-card">
        <div className="dm-backup-head">
          <Upload size={15} />
          <strong>导入备份包（干跑预览）</strong>
        </div>
        <p className="dm-muted">
          导入前会先校验 SHA-256 与路径安全，展示新增与冲突文件数量。选择「覆盖」模式时会在写入前自动创建本地回滚快照。
        </p>
        <div className="dm-card-actions">
          <button
            type="button"
            className="dt-btn"
            disabled={!inTauri || impBusy}
            onClick={() => void handlePickAndPreviewBackup()}
          >
            <Upload size={13} />
            <span>{impBusy ? '正在解析…' : '选择备份 ZIP 预览导入'}</span>
          </button>
        </div>
        {importPreview && (
          <div className="dm-preview-box">
            <div className="dm-preview-head">
              <strong>{importPreview.checksumValid ? '校验通过' : '发现校验异常'}</strong>
              <span className="dt-tag">
                {importPreview.totalFiles} 文件 · {formatBytes(importPreview.totalBytes)} · 来源 {importPreview.sourceOs}
              </span>
            </div>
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
                <span>跳过本机已存在文件（安全合并，推荐）</span>
              </label>
              <label className="dm-inline-check">
                <input
                  type="radio"
                  name="conflictPolicy"
                  checked={importConflictPolicy === 'overwrite_with_backup'}
                  onChange={() => setImportConflictPolicy('overwrite_with_backup')}
                />
                <span>覆盖冲突文件（自动先备份本机原文件）</span>
              </label>
            </div>
            {importPreview.containsCredentials && (
              <label className="dm-inline-check dm-cred-check">
                <input
                  type="checkbox"
                  checked={importAllowCredentials}
                  onChange={(e) => setImportAllowCredentials(e.target.checked)}
                />
                <span>允许导入备份中的登录凭据（默认跳过）</span>
              </label>
            )}
            <div className="dm-card-actions">
              <button type="button" className="dt-btn" onClick={() => setImportPreview(null)}>取消</button>
              <button
                type="button"
                className="dt-btn-primary"
                disabled={impBusy || !importPreview.checksumValid}
                onClick={() => void handleExecuteImport()}
              >
                {impBusy ? '导入中…' : '确认导入'}
              </button>
            </div>
          </div>
        )}
        {lastImportReport && (
          <div className="dm-result-hint">
            上次导入：写入 {lastImportReport.importedFiles} 项，跳过 {lastImportReport.skippedExisting} 项
          </div>
        )}
      </section>

      {/* Local Backup Vault */}
      <section className="dt-group dm-backup-card dm-span-full">
        <div className="dm-backup-head">
          <Archive size={15} />
          <strong>本机备份快照库（{backups.length}）</strong>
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
          <p className="dm-muted">暂无本地快照。导出备份、删除会话或覆盖导入时会自动沉淀于此。</p>
        ) : (
          <div className="dm-target-list">
            {backups.map((b) => (
              <div key={b.path} className="dm-backup-row">
                <input
                  type="checkbox"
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
                    恢复/预览
                  </button>
                  <button type="button" className="dt-btn-ghost" onClick={() => void handleOpenDir(b.path)} title="打开位置">
                    <FolderOpen size={12} />
                  </button>
                  <button type="button" className="dt-btn-ghost" onClick={() => openDeleteBackups([b])} title="移入回收站">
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
          {agentId !== 'all' && agentId !== 'songsong_desk' && (
            <AgentVerificationBadge platformId={agentId} variant="pill" />
          )}
          {overview && (
            <span className="dt-tag">
              {overview.agents.length} 个已检测 · {formatRelativeTime(overview.scannedAtMs)}
            </span>
          )}
          <Eli5Tip text="查看各 Agent 占用的本地空间、会话记录与备份快照，可多选后统一移入系统回收站。" />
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
              <span>{scanning ? '刷新中…' : '仅刷新此 Agent'}</span>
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
              一键安全清理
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
                : '正在扫描本机 Agent 数据目录…'}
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

      {/* Sub Tabs */}
      {inTauri && (
        <nav className="dm-tabs" aria-label="数据管理视图">
          {agentId === 'all' ? (
            <>
              <button type="button" className={`dm-tab-btn${globalTab === 'overview' ? ' is-active' : ''}`} onClick={() => setGlobalTab('overview')}>
                <HardDrive size={13} /> <span>空间总览</span>
              </button>
              <button type="button" className={`dm-tab-btn${globalTab === 'backup' ? ' is-active' : ''}`} onClick={() => setGlobalTab('backup')}>
                <Archive size={13} /> <span>备份与迁移</span>
              </button>
              <button type="button" className={`dm-tab-btn${globalTab === 'audit' ? ' is-active' : ''}`} onClick={() => setGlobalTab('audit')}>
                <History size={13} /> <span>操作审计</span>
              </button>
            </>
          ) : (
            <>
              <button type="button" className={`dm-tab-btn${agentTab === 'sessions' ? ' is-active' : ''}`} onClick={() => setAgentTab('sessions')}>
                <MessageSquare size={13} /> <span>会话记录</span>
                {sessionResp && <span className="dt-tag">{sessionResp.totalCount}</span>}
              </button>
              <button type="button" className={`dm-tab-btn${agentTab === 'storage' ? ' is-active' : ''}`} onClick={() => setAgentTab('storage')}>
                <HardDrive size={13} /> <span>空间与清理</span>
              </button>
              <button type="button" className={`dm-tab-btn${agentTab === 'backup' ? ' is-active' : ''}`} onClick={() => setAgentTab('backup')}>
                <Archive size={13} /> <span>备份与迁移</span>
              </button>
            </>
          )}
        </nav>
      )}

      <div className="dt-body">
        {(notice || scanError) && (
          <div className={`dt-notice${notice?.error || scanError ? ' is-error' : ''}`} role="status">
            <span>{notice?.text ?? `扫描失败：${scanError}`}</span>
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

        {agentId !== 'all' && agentId !== 'songsong_desk' && (
          <AgentUnverifiedBanner platformId={agentId} />
        )}

        {!inTauri ? (
          <div className="dt-group">
            <div className="dt-row dm-empty-state">
              <HardDrive size={22} className="dm-empty-icon" aria-hidden="true" />
              <div>
                <strong>浏览器预览模式无法读取本机磁盘</strong>
                <p>请在 Windows 桌面端（Privacy Cockpit .exe）中打开「数据管理」，查看全部 Agent 真实空间占用、会话记录并执行安全备份与清理。</p>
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
                <strong>操作审计记录（{auditLogs.length}）</strong>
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
                <span>{scanning ? '正在并行扫描本机 Agent 数据目录，马上就会逐项显示…' : '暂无扫描结果，请点击右上角「重新扫描」。'}</span>
              </div>
            </div>
          ) : (
            <>
              <section className="dm-kpi-grid">
                <div className="dm-kpi-card">
                  <span>全部 Agent 总占用</span>
                  <strong>{formatBytes(overview.totalBytes)}</strong>
                </div>
                <div className="dm-kpi-card is-safe">
                  <span>可安全释放（缓存/日志/临时）</span>
                  <strong>{formatBytes(overview.safeCleanableBytes)}</strong>
                </div>
                <div className="dm-kpi-card is-warn">
                  <span>会话与历史占用</span>
                  <strong>{formatBytes(overview.sessionsBytes)}</strong>
                </div>
                <div className="dm-kpi-card">
                  <span>核心受保护数据</span>
                  <strong>{formatBytes(overview.coreBytes)}</strong>
                </div>
              </section>

              <section className="dm-charts-grid">
                <div className="dt-group dm-chart-card">
                  <h2 className="dm-card-title">各 Agent 占用排行（Top 8）</h2>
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
                    <h2 className="dt-section-label">大目录 / 膨胀文件关注（≥ 5 MB）</h2>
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
                  <h2 className="dt-section-label">全部 Agent 数据与会话（{overview.agents.length}）</h2>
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
                          清空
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
                                {entry.agentId !== 'songsong_desk' && (
                                  <AgentVerificationBadge
                                    platformId={entry.agentId as PlatformId}
                                    variant="compact"
                                  />
                                )}
                                {entry.incomplete && <span className="dt-tag">部分统计</span>}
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
                              <p className="dm-muted">未发现可清理的缓存、日志或临时文件。</p>
                            ) : (
                              <div className="dm-target-list">
                                {entry.cleanableTargets.map((t) => (
                                  <div key={t.id} className="dm-target-row dm-target-check-row">
                                    <input
                                      type="checkbox"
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

              <section className="dt-section">
                <div className="dt-section-head">
                  <h2 className="dt-section-label">隐私工作台专项清理</h2>
                </div>
                <div className="dt-group">
                  <div className="dt-row">
                    <div className="dt-row-info">
                      <span className="dt-row-label">孤儿实例目录</span>
                      <span className="dt-row-desc">
                        {orphanInfo
                          ? `检测到 ${orphanInfo.count} 个孤儿目录（${formatBytes(orphanInfo.bytes)}）`
                          : '清理已删除账号或异常退出遗留的无引用实例目录。'}
                      </span>
                    </div>
                    <div className="dt-row-control">
                      <button type="button" className="dt-btn" disabled={specialBusy} onClick={() => void handleScanSpecial('orphan')}>扫描</button>
                      {orphanInfo && orphanInfo.count > 0 && (
                        <button type="button" className="dt-btn-primary" disabled={specialBusy} onClick={() => void handleCleanSpecial('orphan')}>清理</button>
                      )}
                    </div>
                  </div>
                  <div className="dt-row">
                    <div className="dt-row-info">
                      <span className="dt-row-label">ACP 代理缓存</span>
                      <span className="dt-row-desc">
                        {acpInfo ? `检测到可清理 ACP 缓存 ${formatBytes(acpInfo.bytes)}` : '扫描并清理无活跃会话引用的 ACP 运行缓存。'}
                      </span>
                    </div>
                    <div className="dt-row-control">
                      <button type="button" className="dt-btn" disabled={specialBusy} onClick={() => void handleScanSpecial('acp')}>扫描</button>
                      {acpInfo && acpInfo.bytes > 0 && (
                        <button type="button" className="dt-btn-primary" disabled={specialBusy} onClick={() => void handleCleanSpecial('acp')}>清理</button>
                      )}
                    </div>
                  </div>
                </div>
              </section>
            </>
          )
        ) : agentTab === 'backup' ? (
          renderBackupPanel()
        ) : agentTab === 'sessions' ? (
          <section className="dt-section">
            <div className="dm-session-toolbar">
              {deletableFilteredSessions.length > 0 && (
                <label className="dm-inline-check">
                  <input
                    type="checkbox"
                    checked={allDeletableSessionsChecked}
                    onChange={toggleAllDeletableSessions}
                  />
                  <span>全选 ({deletableFilteredSessions.length})</span>
                </label>
              )}
              <input
                type="search"
                className="dm-search-input"
                placeholder="搜索会话标题、工作区路径或 ID…"
                value={sessionQuery}
                onChange={(e) => setSessionQuery(e.target.value)}
              />
              <select className="oc-select" value={sessionSort} onChange={(e) => setSessionSort(e.target.value as 'recent' | 'size')}>
                <option value="recent">按最近更新</option>
                <option value="size">按体积最大</option>
              </select>
              <button
                type="button"
                className="dt-btn"
                disabled={Boolean(sessionsLoading[agentId])}
                onClick={() => void loadSessions(agentId, true)}
              >
                <RefreshCw size={12} className={sessionsLoading[agentId] ? 'spin' : undefined} />
                <span>刷新会话</span>
              </button>
              {selectedSessionPaths.size > 0 && (
                <>
                  <button
                    type="button"
                    className="dt-btn"
                    onClick={() => void handleExportBackup({ sessionPaths: [...selectedSessionPaths], agentIds: [agentId] })}
                  >
                    <Download size={12} /> 导出已选 ({selectedSessionPaths.size})
                  </button>
                  <button
                    type="button"
                    className="dt-btn-primary"
                    disabled={selectedDeletableSessions.length === 0}
                    onClick={() => openDeleteSessions(agentId, selectedDeletableSessions)}
                  >
                    <Trash2 size={12} /> 移入回收站 ({selectedDeletableSessions.length})
                  </button>
                </>
              )}
            </div>

            {sessionResp?.note && (
              <div className="dm-warn-box">
                <AlertTriangle size={14} />
                <span>{sessionResp.note}</span>
              </div>
            )}

            {sessionsError[agentId] && (
              <div className="dt-notice is-error">{sessionsError[agentId]}</div>
            )}

            <div className="dt-group">
              {sessionsLoading[agentId] && !sessionResp ? (
                <div className="dt-row dm-empty-state"><span>正在读取 {friendlyAgentName} 本机会话列表…</span></div>
              ) : filteredSessions.length === 0 ? (
                <div className="dt-row dm-empty-state"><span>未在该 Agent 下检测到本地会话记录。</span></div>
              ) : (
                filteredSessions.map((sess) => {
                  const checked = selectedSessionPaths.has(sess.sourcePath);
                  return (
                    <div key={`${sess.sessionId}-${sess.sourcePath}`} className="dm-session-row">
                      <input
                        type="checkbox"
                        disabled={!sess.sourcePath}
                        checked={checked}
                        onChange={() => toggleSessionSelect(sess.sourcePath)}
                        aria-label={`选择会话 ${sess.title}`}
                      />
                      <div className="dm-session-info">
                        <div className="dm-agent-name-line">
                          <strong title={sess.title}>{sess.title}</strong>
                          <span className="dt-tag">{sess.storageKind === 'sqlite_db' ? 'SQLite 工作区' : sess.storageKind === 'sqlite_row' ? 'SQLite 记录' : sess.storageKind === 'directory' ? '目录' : '文件'}</span>
                        </div>
                        <span className="dm-agent-sub" title={sess.workspacePath || sess.sourcePath}>
                          {formatRelativeTime(sess.updatedAtMs)}
                          {sess.messageCount != null ? ` · ${sess.messageCount} 行` : ''}
                          {sess.workspacePath ? ` · ${sess.workspacePath}` : ''}
                        </span>
                      </div>
                      <span className="dm-target-size">{sess.sizeBytes > 0 ? formatBytes(sess.sizeBytes) : '—'}</span>
                      <div className="dm-agent-act-col">
                        {sess.sourcePath && (
                          <button type="button" className="dt-btn-ghost" title="打开文件位置" onClick={() => void handleOpenDir(sess.sourcePath)}>
                            <FolderOpen size={12} />
                          </button>
                        )}
                        {sess.canExport && sess.sourcePath && (
                          <button
                            type="button"
                            className="dt-btn-ghost"
                            title="导出此会话"
                            onClick={() => void handleExportBackup({ sessionPaths: [sess.sourcePath], agentIds: [agentId] })}
                          >
                            <Download size={12} />
                          </button>
                        )}
                        {sess.canDeleteSingle && sess.sourcePath && (
                          <button type="button" className="dt-btn-ghost" title="安全删除" onClick={() => openDeleteSessions(agentId, [sess])}>
                            <Trash2 size={12} />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </section>
        ) : activeEntry ? (
          <>
            <section className="dm-kpi-grid">
              <div className="dm-kpi-card"><span>{activeEntry.name} 总占用</span><strong>{formatBytes(activeEntry.sizes.total)}</strong></div>
              <div className="dm-kpi-card is-safe"><span>可安全清理</span><strong>{formatBytes(activeEntry.sizes.safeCleanable)}</strong></div>
              <div className="dm-kpi-card is-warn"><span>会话与历史</span><strong>{formatBytes(activeEntry.sizes.sessions)}</strong></div>
              <div className="dm-kpi-card"><span>核心受保护数据</span><strong>{formatBytes(activeEntry.sizes.core)}</strong></div>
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
                <h2 className="dt-section-label">可清理条目（{activeEntry.cleanableTargets.length}）</h2>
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
                          清空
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
                      <input type="checkbox" checked={selectedTargetIds.has(t.id)} onChange={() => toggleTarget(t.id)} />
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
            <div className="dt-row dm-empty-state"><span>未在本机检测到该 Agent 的数据目录。</span></div>
          </div>
        )}

        {lastReport && (
          <div className="dt-group dm-report-card">
            <strong>上次操作结果</strong>
            <span>
              释放 {formatBytes(lastReport.freedBytes)} · 处理 {lastReport.deletedFiles} 项 · 跳过 {lastReport.skippedLocked} 项 · 拒绝 {lastReport.rejected} 项
              {lastReport.backupPath ? ` · 快照：${lastReport.backupPath}` : ''}
            </span>
          </div>
        )}
      </div>

      {/* Trash-Only Careful Deletion Modal */}
      {pendingDelete && (
        <div
          className="ss-vault-backdrop"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !cleaning) setPendingDelete(null);
          }}
        >
          <div className="ss-vault-modal" role="dialog" aria-modal="true" aria-label="确认移入系统回收站">
            <div className="ss-vault-modal-head">
              <strong>
                确认将 {pendingCount} 项{pendingIsSessions ? '会话' : pendingIsBackups ? '备份快照' : '数据'}移入系统回收站（{formatBytes(pendingBytes)}）
              </strong>
              <button type="button" className="ss-drawer-close" onClick={() => setPendingDelete(null)} aria-label="关闭">
                <X size={14} />
              </button>
            </div>
            <div className="ss-vault-modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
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
                    checked={backupBeforeDelete}
                    onChange={(e) => setBackupBeforeDelete(e.target.checked)}
                  />
                  <span>移入回收站前自动创建本地 .zip 备份快照（推荐开启）</span>
                </label>
              )}

              <label className="dm-confirm-warn">
                <input
                  type="checkbox"
                  checked={confirmTrashRisk}
                  onChange={(e) => setConfirmTrashRisk(e.target.checked)}
                />
                <AlertTriangle size={14} aria-hidden="true" />
                <span>
                  我已核对以上条目与体积，确认将其移入系统回收站（移出后对应客户端将不再读取这些数据，可前往系统回收站恢复）。
                </span>
              </label>

              {pendingHasSessions && (
                <label className="dm-confirm-warn">
                  <input
                    type="checkbox"
                    checked={confirmSessionRisk}
                    onChange={(e) => setConfirmSessionRisk(e.target.checked)}
                  />
                  <AlertTriangle size={14} aria-hidden="true" />
                  <span>
                    本次包含「历史会话」，我明确知晓移入回收站后对应 Agent 中将不再显示这些历史对话。
                  </span>
                </label>
              )}

              <div className="ss-vault-modal-foot">
                <button type="button" className="dt-btn" disabled={cleaning} onClick={() => setPendingDelete(null)}>取消</button>
                <button
                  type="button"
                  className="dt-btn-primary"
                  disabled={cleaning || !confirmReady}
                  onClick={() => void executePendingDelete()}
                >
                  {cleaning ? '正在移入…' : '确认移入回收站'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
