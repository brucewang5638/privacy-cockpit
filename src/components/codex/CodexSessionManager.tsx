import { SessionTransferDialog, SessionTransferSummary } from './SessionTransferProgress';
import { useSessionTransfer } from './useSessionTransfer';
import { CodexSessionImportDialog } from './CodexSessionImportDialog';
import { useSessionImportPreview } from './useSessionImportPreview';
import { CodexSessionExportDialog } from './CodexSessionExportDialog';
import { useSessionExportPreview } from './useSessionExportPreview';
import { formatBytes, formatRelativeTime, formatSessionId, formatTokenStats } from './sessionDisplay';
import {
  buildDefaultExpandedGroups,
  buildGroups,
  resolveGroupLabel,
  sortInstancesForDisplay,
  type SessionGroup,
} from './sessionGroups';
import { displayError } from '../../utils/displayError';
import { QuickActions } from '../quick-actions/QuickActions';
import { SessionNavigator } from '../data-manager/SessionNavigator';
import { useDurableUiSetting } from '../../hooks/useDurableUiSetting';
import { type MouseEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { confirm as confirmDialog, open as openFileDialog } from '@tauri-apps/plugin-dialog';
import { ArrowLeftRight, Check, ChevronDown, ChevronRight, Copy, Download, Eye, FileText, Folder, FolderOpen, RefreshCw, RotateCcw, Search, Trash2, Upload, Wrench, X } from 'lucide-react';
import { ModalErrorMessage, useModalErrorState } from '../ModalErrorMessage';
import { SingleSelectDropdown, type SingleSelectOption } from '../SingleSelectDropdown';
import { useDialogControls } from '../../hooks/useDialogControls';
import type {
  CodexSessionRecord,
  CodexSessionTokenStats,
  CodexSessionTrashSummary,
  CodexTrashedSessionRecord,
} from '../../types/codex';
import { useCodexInstanceStore } from '../../stores/accounts/useCodexInstanceStore';
import {
  filterCodexSessionsByKind,
  type CodexSessionKindFilter,
} from '../../utils/codexSessionFilters';
import { CodexSessionVisibilityRepairModal } from './CodexSessionVisibilityRepairModal';
import {
  CodexSessionUsagePanel,
  CodexSessionUsageSummary,
} from './CodexSessionUsagePanel';

type SessionManagerView = 'list' | 'usage';

type MessageState = { text: string; tone?: 'error' };
type SessionTokenStatsMap = Record<string, CodexSessionTokenStats>;

export function CodexSessionManager({ initialView = 'list' }: { initialView?: SessionManagerView }) {
  const { t, i18n } = useTranslation();
  const instances = useCodexInstanceStore((state) => state.instances);
  const refreshInstances = useCodexInstanceStore((state) => state.refreshInstances);
  const syncThreadsAcrossInstances = useCodexInstanceStore((state) => state.syncThreadsAcrossInstances);
  const syncSessionsToInstance = useCodexInstanceStore((state) => state.syncSessionsToInstance);
  const listSessionsAcrossInstances = useCodexInstanceStore((state) => state.listSessionsAcrossInstances);
  const getSessionTokenStatsAcrossInstances = useCodexInstanceStore(
    (state) => state.getSessionTokenStatsAcrossInstances,
  );
  const moveSessionsToTrashAcrossInstances = useCodexInstanceStore(
    (state) => state.moveSessionsToTrashAcrossInstances,
  );
  const listTrashedSessionsAcrossInstances = useCodexInstanceStore(
    (state) => state.listTrashedSessionsAcrossInstances,
  );
  const restoreSessionsFromTrashAcrossInstances = useCodexInstanceStore(
    (state) => state.restoreSessionsFromTrashAcrossInstances,
  );
  const deleteTrashedSessionsAcrossInstances = useCodexInstanceStore(
    (state) => state.deleteTrashedSessionsAcrossInstances,
  );
  const emptySessionTrashAcrossInstances = useCodexInstanceStore(
    (state) => state.emptySessionTrashAcrossInstances,
  );
  const previewSessionExport = useCodexInstanceStore((state) => state.previewSessionExport);
  const exportSessions = useCodexInstanceStore((state) => state.exportSessions);
  const previewSessionImport = useCodexInstanceStore((state) => state.previewSessionImport);
  const importSessions = useCodexInstanceStore((state) => state.importSessions);
  const openSessionLocation = useCodexInstanceStore((state) => state.openSessionLocation);
  const openSessionRollout = useCodexInstanceStore((state) => state.openSessionRollout);
  const [sessions, setSessions] = useState<CodexSessionRecord[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [expandedGroups, setExpandedGroups] = useState<string[]>([]);
  const folderHeadings = useRef(new Map<string, HTMLButtonElement>());
  const [showSyncTargetModal, setShowSyncTargetModal] = useState(false);
  const [syncTargetInstanceId, setSyncTargetInstanceId] = useState('');
  const [showRestoreModal, setShowRestoreModal] = useState(false);
  const exportPreview = useSessionExportPreview(previewSessionExport);
  const loadingExportPreview = exportPreview.dialog?.loading ?? false;
  const importFlow = useSessionImportPreview(previewSessionImport);
  const loadingImportPreview = importFlow.dialog?.loading ?? false;
  const [repairDialogKind, setRepairDialogKind] = useState<'visibility' | 'history' | null>(null);
  const [trashedSessions, setTrashedSessions] = useState<CodexTrashedSessionRecord[]>([]);
  const [selectedTrashIds, setSelectedTrashIds] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [syncingToInstance, setSyncingToInstance] = useState(false);
  const [repairingVisibility, setRepairingVisibility] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [loadingTrash, setLoadingTrash] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [purgingTrash, setPurgingTrash] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [importing, setImporting] = useState(false);
  const transfer = useSessionTransfer();
  const [message, setMessage] = useState<MessageState | null>(null);
  const [copiedSessionId, setCopiedSessionId] = useState<string | null>(null);
  const [tokenStatsBySessionId, setTokenStatsBySessionId] = useState<SessionTokenStatsMap>({});
  const [loadingTokenGroupCwds, setLoadingTokenGroupCwds] = useState<string[]>([]);
  const [loadedTokenGroupCwds, setLoadedTokenGroupCwds] = useState<string[]>([]);
  const [titleSearchInput, setTitleSearchInput] = useState('');
  const [appliedTitleSearch, setAppliedTitleSearch] = useState('');
  const [sessionKindFilter, setSessionKindFilter] = useState<CodexSessionKindFilter>('conversation');
  const [sessionView, setSessionView] = useState<SessionManagerView>(initialView);
  const [sessionLocationTarget, setSessionLocationTarget] = useState<{
    session: CodexSessionRecord;
    action: 'location' | 'rollout';
  } | null>(null);
  const [openingSessionLocation, setOpeningSessionLocation] = useState(false);
  const {
    message: restoreModalError,
    scrollKey: restoreModalErrorScrollKey,
    set: setRestoreModalError,
  } = useModalErrorState();
  const {
    message: syncTargetModalError,
    scrollKey: syncTargetModalErrorScrollKey,
    set: setSyncTargetModalError,
  } = useModalErrorState();
  const {
    message: sessionLocationError,
    scrollKey: sessionLocationErrorScrollKey,
    set: setSessionLocationError,
  } = useModalErrorState();
  const hasInitializedExpandedGroupsRef = useRef(false);
  const loadSessionsPromiseRef = useRef<Promise<void> | null>(null);
  const copyResetTimerRef = useRef<number | null>(null);
  const tokenStatsVersionRef = useRef(0);
  const isZh = i18n.resolvedLanguage?.toLowerCase().startsWith('zh') ?? true;

  const visibleSessions = useMemo(
    // 标题已随列表返回，输入关键词时无需重新遍历本机文件。
    () => {
      const query = appliedTitleSearch.toLowerCase();
      const rows = filterCodexSessionsByKind(sessions, sessionKindFilter);
      return query ? rows.filter((row) => row.title.toLowerCase().includes(query)) : rows;
    },
    [sessionKindFilter, sessions, appliedTitleSearch],
  );
  const groupedSessions = useMemo(() => buildGroups(visibleSessions), [visibleSessions]);
  const allSessionIds = useMemo(
    () => Array.from(new Set(visibleSessions.map((session) => session.sessionId))),
    [visibleSessions],
  );
  useEffect(() => {
    // 隐藏的会话不能被下一次批量操作选中。
    const visible = new Set(allSessionIds);
    setSelectedIds((ids) => ids.every((id) => visible.has(id)) ? ids : ids.filter((id) => visible.has(id)));
  }, [allSessionIds]);
  const selectedIdSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const selectedTrashIdSet = useMemo(() => new Set(selectedTrashIds), [selectedTrashIds]);

  const loadingTokenGroupSet = useMemo(() => new Set(loadingTokenGroupCwds), [loadingTokenGroupCwds]);
  const loadedTokenGroupSet = useMemo(() => new Set(loadedTokenGroupCwds), [loadedTokenGroupCwds]);
  const trashTotalSizeBytes = useMemo(
    () => trashedSessions.reduce((sum, session) => sum + (session.sizeBytes ?? 0), 0),
    [trashedSessions],
  );
  const selectedTrashSizeBytes = useMemo(
    () =>
      trashedSessions
        .filter((session) => selectedTrashIdSet.has(session.sessionId))
        .reduce((sum, session) => sum + (session.sizeBytes ?? 0), 0),
    [selectedTrashIdSet, trashedSessions],
  );
  const selectedSessions = useMemo(
    () => visibleSessions.filter((session) => selectedIdSet.has(session.sessionId)),
    [selectedIdSet, visibleSessions],
  );
  useEffect(() => {
    const visibleIds = new Set(visibleSessions.map((session) => session.sessionId));
    setSelectedIds((previous) => {
      const next = previous.filter((sessionId) => visibleIds.has(sessionId));
      return next.length === previous.length ? previous : next;
    });
  }, [visibleSessions]);
  const instanceSortField = useDurableUiSetting('agtools.codex.instances.sort_field') === 'lastLaunchedAt'
    ? 'lastLaunchedAt' : 'createdAt';
  const instanceSortDirection = useDurableUiSetting('agtools.codex.instances.sort_direction') === 'desc' ? 'desc' : 'asc';
  const orderedInstances = useMemo(
    () => sortInstancesForDisplay(instances, instanceSortField, instanceSortDirection),
    [instances, instanceSortField, instanceSortDirection],
  );
  const targetInstanceOptions = useMemo<SingleSelectOption[]>(
    () => [
      {
        value: '',
        label: t('codex.sessionManager.targetModal.pickTarget', '请选择目标实例'),
      },
      ...orderedInstances.map((instance) => ({
        value: instance.id,
        label: instance.isDefault
          ? t('instances.defaultName', '默认实例')
          : instance.name || t('instances.defaultName', '默认实例'),
      })),
    ],
    [orderedInstances, t],
  );
  const sessionKindOptions = useMemo<SingleSelectOption[]>(
    () => [
      {
        value: 'conversation',
        label: t('codex.sessionManager.kind.conversation', '对话'),
      },
      {
        value: 'external',
        label: t('codex.sessionManager.kind.external', '外部'),
      },
      {
        value: 'subagent',
        label: t('codex.sessionManager.kind.subagent', '子代理'),
      },
      {
        value: 'all',
        label: t('codex.sessionManager.kind.all', '全部类型'),
      },
    ],
    [t],
  );
  const syncTargetInstance = useMemo(
    () => orderedInstances.find((instance) => instance.id === syncTargetInstanceId) ?? null,
    [orderedInstances, syncTargetInstanceId],
  );
  const syncTargetExistingCount = useMemo(() => {
    if (!syncTargetInstance) return 0;
    return selectedSessions.filter((session) =>
      session.locations.some((location) => location.instanceId === syncTargetInstance.id),
    ).length;
  }, [selectedSessions, syncTargetInstance]);
  const allSessionsSelected = allSessionIds.length > 0 && allSessionIds.every((id) => selectedIdSet.has(id));
  const allTrashSelected =
    trashedSessions.length > 0 &&
    trashedSessions.every((session) => selectedTrashIdSet.has(session.sessionId));
  const trashBusy = restoring || purgingTrash || loadingTrash;
  const hasAppliedSearch = Boolean(appliedTitleSearch);
  const hasSearchInput = Boolean(titleSearchInput.trim());

  const loadSessions = useCallback(async () => {
    if (loadSessionsPromiseRef.current) {
      return await loadSessionsPromiseRef.current;
    }

    const task = (async () => {
      setLoading(true);
      try {
        const nextSessions = await listSessionsAcrossInstances({
          titleQuery: null,
        });
        const nextGroups = buildGroups(nextSessions);
        const hasInitializedExpandedGroups = hasInitializedExpandedGroupsRef.current;
        tokenStatsVersionRef.current += 1;
        setSessions(nextSessions);
        setTokenStatsBySessionId({});
        setLoadingTokenGroupCwds([]);
        setLoadedTokenGroupCwds([]);
        const validIds = new Set(nextSessions.map((row) => row.sessionId));
        setSelectedIds((prev) => prev.filter((id) => validIds.has(id)));
        setExpandedGroups((prev) => {
          const valid = prev.filter((cwd) => nextGroups.some((group) => group.cwd === cwd));

          if (prev.length === 0) {
            return hasInitializedExpandedGroups ? [] : buildDefaultExpandedGroups(nextGroups);
          }

          return valid.length > 0 ? valid : buildDefaultExpandedGroups(nextGroups);
        });
        hasInitializedExpandedGroupsRef.current = true;
      } catch (error) {
        setMessage({ text: displayError(error), tone: 'error' });
      } finally {
        setLoading(false);
      }
    })();

    loadSessionsPromiseRef.current = task;
    try {
      await task;
    } finally {
      if (loadSessionsPromiseRef.current === task) {
        loadSessionsPromiseRef.current = null;
      }
    }
  }, [listSessionsAcrossInstances]);

  const loadTokenStatsForGroups = useCallback(
    async (groups: SessionGroup[]) => {
      if (groups.length === 0) {
        return;
      }

      const groupCwds = groups.map((group) => group.cwd);
      const sessionIds = Array.from(new Set(groups.flatMap((group) => group.sessions.map((session) => session.sessionId))));
      if (sessionIds.length === 0) {
        setLoadedTokenGroupCwds((prev) => Array.from(new Set([...prev, ...groupCwds])));
        return;
      }

      const requestVersion = tokenStatsVersionRef.current;
      setLoadingTokenGroupCwds((prev) => Array.from(new Set([...prev, ...groupCwds])));

      try {
        const stats = await getSessionTokenStatsAcrossInstances(sessionIds);
        if (tokenStatsVersionRef.current !== requestVersion) {
          return;
        }

        setTokenStatsBySessionId((prev) => {
          const next = { ...prev };
          stats.forEach((item) => {
            next[item.sessionId] = item;
          });
          return next;
        });
      } catch (error) {
        if (tokenStatsVersionRef.current === requestVersion) {
          console.error('Failed to load session token stats:', error);
        }
      } finally {
        if (tokenStatsVersionRef.current !== requestVersion) {
          return;
        }
        setLoadingTokenGroupCwds((prev) => prev.filter((cwd) => !groupCwds.includes(cwd)));
        setLoadedTokenGroupCwds((prev) => Array.from(new Set([...prev, ...groupCwds])));
      }
    },
    [getSessionTokenStatsAcrossInstances],
  );

  const loadTrashedSessions = useCallback(async () => {
    setLoadingTrash(true);
    setRestoreModalError(null);
    setTrashedSessions([]);
    try {
      const nextSessions = await listTrashedSessionsAcrossInstances();
      setTrashedSessions(nextSessions);
      setSelectedTrashIds((prev) => prev.filter((id) => nextSessions.some((item) => item.sessionId === id)));
      return nextSessions;
    } catch (error) {
      setRestoreModalError(displayError(error));
      return [];
    } finally {
      setLoadingTrash(false);
    }
  }, [listTrashedSessionsAcrossInstances, setRestoreModalError]);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  useEffect(() => {
    const nextTitleQuery = titleSearchInput.trim();
    const timer = window.setTimeout(() => {
      setMessage(null);
      setAppliedTitleSearch((current) => (current === nextTitleQuery ? current : nextTitleQuery));
    }, 300);

    return () => {
      window.clearTimeout(timer);
    };
  }, [titleSearchInput]);

  useEffect(() => {
    const groupsToLoad = groupedSessions.filter(
      (group) =>
        expandedGroups.includes(group.cwd) &&
        !loadingTokenGroupSet.has(group.cwd) &&
        !loadedTokenGroupSet.has(group.cwd),
    );
    if (groupsToLoad.length === 0) {
      return;
    }

    void loadTokenStatsForGroups(groupsToLoad);
  }, [expandedGroups, groupedSessions, loadedTokenGroupSet, loadTokenStatsForGroups, loadingTokenGroupSet]);

  useEffect(() => {
    return () => {
      if (copyResetTimerRef.current !== null) {
        window.clearTimeout(copyResetTimerRef.current);
      }
    };
  }, []);

  const toggleSession = (sessionId: string) => {
    setSelectedIds((prev) =>
      prev.includes(sessionId) ? prev.filter((id) => id !== sessionId) : [...prev, sessionId],
    );
  };

  const toggleGroupSelection = (sessionIds: string[]) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      const allSelected = sessionIds.every((id) => next.has(id));
      if (allSelected) {
        sessionIds.forEach((id) => next.delete(id));
      } else {
        sessionIds.forEach((id) => next.add(id));
      }
      return Array.from(next);
    });
  };

  const toggleAllSessions = () => {
    if (allSessionIds.length === 0) return;

    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allSessionIds.every((id) => next.has(id))) {
        allSessionIds.forEach((id) => next.delete(id));
      } else {
        allSessionIds.forEach((id) => next.add(id));
      }
      return Array.from(next);
    });
  };

  const toggleGroupExpanded = (cwd: string) => {
    setExpandedGroups((prev) => (prev.includes(cwd) ? prev.filter((item) => item !== cwd) : [...prev, cwd]));
  };

  const toggleTrashedSession = (sessionId: string) => {
    setSelectedTrashIds((prev) =>
      prev.includes(sessionId) ? prev.filter((id) => id !== sessionId) : [...prev, sessionId],
    );
  };

  const toggleAllTrashedSessions = () => {
    if (trashedSessions.length === 0) return;
    setSelectedTrashIds(allTrashSelected ? [] : trashedSessions.map((session) => session.sessionId));
  };

  const handleOpenRestoreModal = async () => {
    setShowRestoreModal(true);
    setSelectedTrashIds([]);
    await loadTrashedSessions();
  };

  const handleOpenSyncTargetModal = async () => {
    if (selectedIds.length === 0) {
      setMessage({ text: t('codex.sessionManager.messages.pickOne', '请至少选择一条会话'), tone: 'error' });
      return;
    }

    setMessage(null);
    setSyncTargetModalError(null);
    try {
      const latestInstances = await refreshInstances({ throwOnError: true });
      const targetCandidates = sortInstancesForDisplay(
        latestInstances,
        instanceSortField,
        instanceSortDirection,
      );
      const firstMissingTarget = targetCandidates.find((instance) =>
        selectedSessions.some((session) =>
          !session.locations.some((location) => location.instanceId === instance.id),
        ),
      );
      setSyncTargetInstanceId((firstMissingTarget ?? targetCandidates[0])?.id ?? '');
      setShowSyncTargetModal(true);
    } catch (error) {
      setMessage({ text: displayError(error), tone: 'error' });
    }
  };

  const handleCloseSyncTargetModal = () => {
    setShowSyncTargetModal(false);
  };

  const targetDialog = useDialogControls(showSyncTargetModal, handleCloseSyncTargetModal);

  const handleCloseRestoreModal = () => {
    if (restoring || purgingTrash) return;
    setShowRestoreModal(false);
    setSelectedTrashIds([]);
    setRestoreModalError(null);
  };

  const restoreDialog = useDialogControls(showRestoreModal, handleCloseRestoreModal);

  const handleSyncSessions = async () => {
    setMessage(null);
    // Direct entry can have an empty or stale instance cache. Use the fresh list below.
    setSyncing(true);
    try {
      const latestInstances = await refreshInstances({ throwOnError: true });
      if (latestInstances.length < 2) {
        setMessage({
          text: t('codex.sessionManager.messages.syncNeedTwo', '至少需要两个实例才能同步会话'),
          tone: 'error',
        });
        return;
      }

      const confirmed = await confirmDialog(
        t('codex.sessionManager.confirm.syncMessage'),
        {
          title: t('codex.sessionManager.actions.syncSessions', '同步会话'),
          okLabel: t('common.confirm', '确认'),
          cancelLabel: t('common.cancel', '取消'),
        },
      );
      if (!confirmed) return;

      const summary = await syncThreadsAcrossInstances();
      setMessage({ text: summary.message });
      await loadSessions();
    } catch (error) {
      setMessage({ text: displayError(error), tone: 'error' });
    } finally {
      setSyncing(false);
    }
  };

  const handleSyncSelectedToInstance = async () => {
    if (selectedIds.length === 0) {
      setSyncTargetModalError(t('codex.sessionManager.messages.pickOne', '请至少选择一条会话'));
      return;
    }
    if (!syncTargetInstanceId) {
      setSyncTargetModalError(t('codex.sessionManager.targetModal.pickTarget', '请选择目标实例'));
      return;
    }

    setSyncingToInstance(true);
    setSyncTargetModalError(null);
    try {
      const summary = await syncSessionsToInstance(selectedIds, syncTargetInstanceId);
      setMessage({ text: summary.message });
      setShowSyncTargetModal(false);
      setSyncTargetInstanceId('');
      setSelectedIds([]);
      await loadSessions();
    } catch (error) {
      setSyncTargetModalError(displayError(error));
    } finally {
      setSyncingToInstance(false);
    }
  };

  const handleRefresh = async () => {
    setMessage(null);
    try {
      await refreshInstances();
      await loadSessions();
      if (showRestoreModal) {
        await loadTrashedSessions();
      }
    } catch (error) {
      setMessage({ text: displayError(error), tone: 'error' });
    }
  };

  const handleClearSearch = () => {
    setTitleSearchInput('');
    setMessage(null);

    if (!appliedTitleSearch) {
      return;
    }

    setAppliedTitleSearch('');
  };

  const handleOpenRepair = (kind: 'visibility' | 'history') => {
    setMessage(null);
    setRepairDialogKind(kind);
  };

  /** 用翻译键组装“移到废纸篓”结果提示；后端未返回结构化计数时回退到后端文案。 */
  const buildTrashSummaryText = (summary: CodexSessionTrashSummary): string => {
    const hasStructuredCounts =
      summary.runningInstanceCount !== undefined
      || summary.officialDeleteFallbackInstanceCount !== undefined
      || summary.metadataRebuildFailedInstanceCount !== undefined;
    if (!hasStructuredCounts && summary.message.trim()) {
      return summary.message;
    }
    if (summary.trashedSessionCount === 0) {
      return t('codex.sessionManager.messages.trashSummaryEmpty', '所选会话在当前实例集合中不存在，无需处理');
    }

    const separator = isZh ? '；' : '; ';
    const fallbackInstanceCount = summary.officialDeleteFallbackInstanceCount ?? 0;
    const rebuildFailedInstanceCount = summary.metadataRebuildFailedInstanceCount ?? 0;
    const runningInstanceCount = summary.runningInstanceCount ?? 0;
    const parts = [
      fallbackInstanceCount > 0
        ? t(
          'codex.sessionManager.messages.trashSummaryFallback',
          '已将 {{count}} 条会话移到废纸篓，并已触发官方 Codex 重建会话索引',
          { count: summary.trashedSessionCount },
        )
        : t(
          'codex.sessionManager.messages.trashSummary',
          '已将 {{count}} 条会话移到废纸篓，并已在官方 Codex 中删除',
          { count: summary.trashedSessionCount },
        ),
    ];
    if (runningInstanceCount > 0) {
      parts.push(t(
        'codex.sessionManager.messages.trashSummaryRunningHint',
        '运行中的实例可能需要刷新或重启后显示',
      ));
    }
    if (fallbackInstanceCount > 0) {
      parts.push(t(
        'codex.sessionManager.messages.trashSummaryFallbackHint',
        '{{count}} 个实例的官方删除未完成，已按文件方式移除，Codex 重启后会同步',
        { count: fallbackInstanceCount },
      ));
    }
    if (rebuildFailedInstanceCount > 0) {
      parts.push(t(
        'codex.sessionManager.messages.trashSummaryRebuildFailedHint',
        '{{count}} 个实例的官方侧边栏索引重建未完成，重启 Codex 后会重新加载',
        { count: rebuildFailedInstanceCount },
      ));
    }
    return parts.join(separator);
  };

  const handleMoveToTrash = async () => {
    if (selectedIds.length === 0) {
      setMessage({ text: t('codex.sessionManager.messages.pickOne', '请至少选择一条会话'), tone: 'error' });
      return;
    }

    const confirmed = await confirmDialog(
      t(
        'codex.sessionManager.confirm.message',
        '会将所选会话从对应实例中移到废纸篓，便于后续恢复；运行中的实例可能需要重启后才会反映。确认继续？',
      ),
      {
        title: t('codex.sessionManager.confirm.title', '移到废纸篓'),
        okLabel: t('common.confirm', '确认'),
        cancelLabel: t('common.cancel', '取消'),
        kind: 'warning',
      },
    );
    if (!confirmed) return;

    setDeleting(true);
    setMessage(null);
    try {
      const summary = await moveSessionsToTrashAcrossInstances(selectedIds);
      setMessage({ text: buildTrashSummaryText(summary) });
      setSelectedIds([]);
      await loadSessions();
      if (showRestoreModal) {
        await loadTrashedSessions();
      }
    } catch (error) {
      setMessage({ text: displayError(error), tone: 'error' });
    } finally {
      setDeleting(false);
    }
  };

  const handleRestoreFromTrash = async () => {
    if (selectedTrashIds.length === 0) {
      setRestoreModalError(t('codex.sessionManager.messages.pickRestoreOne', '请至少选择一条待恢复会话'));
      return;
    }

    setRestoring(true);
    setRestoreModalError(null);
    try {
      const summary = await restoreSessionsFromTrashAcrossInstances(selectedTrashIds);
      setMessage({ text: summary.message });
      setSelectedTrashIds([]);
      const [nextTrashedSessions] = await Promise.all([loadTrashedSessions(), loadSessions()]);
      if (nextTrashedSessions.length === 0) {
        setShowRestoreModal(false);
      }
    } catch (error) {
      setRestoreModalError(displayError(error));
    } finally {
      setRestoring(false);
    }
  };

  const handleDeleteTrashedSessions = async (sessionIds: string[]) => {
    const normalizedSessionIds = Array.from(new Set(sessionIds.filter(Boolean)));
    if (normalizedSessionIds.length === 0) {
      setRestoreModalError(t('codex.sessionManager.restoreModal.pickDeleteOne', '请至少选择一条要永久删除的会话'));
      return;
    }

    const deletingSessions = trashedSessions.filter((session) =>
      normalizedSessionIds.includes(session.sessionId),
    );
    const deletingSizeBytes = deletingSessions.reduce(
      (sum, session) => sum + (session.sizeBytes ?? 0),
      0,
    );
    const isSingle = normalizedSessionIds.length === 1;
    const confirmed = await confirmDialog(
      isSingle
        ? t(
            'codex.sessionManager.restoreModal.deleteOneConfirm',
            '确定要永久删除这个会话吗？删除后无法恢复，预计释放 {{size}}。',
            { size: formatBytes(deletingSizeBytes) },
          )
        : t(
            'codex.sessionManager.restoreModal.deleteSelectedConfirm',
            '确定要永久删除选中的 {{count}} 条会话吗？删除后无法恢复，预计释放 {{size}}。',
            { count: normalizedSessionIds.length, size: formatBytes(deletingSizeBytes) },
          ),
      {
        title: t('codex.sessionManager.restoreModal.permanentDeleteTitle', '永久删除'),
        okLabel: t('codex.sessionManager.restoreModal.permanentDeleteAction', '永久删除'),
        cancelLabel: t('common.cancel', '取消'),
        kind: 'warning',
      },
    );
    if (!confirmed) return;

    setPurgingTrash(true);
    setRestoreModalError(null);
    try {
      const summary = await deleteTrashedSessionsAcrossInstances(normalizedSessionIds);
      setMessage({ text: summary.message });
      setSelectedTrashIds((prev) => prev.filter((id) => !normalizedSessionIds.includes(id)));
      const nextTrashedSessions = await loadTrashedSessions();
      if (nextTrashedSessions.length === 0) {
        setShowRestoreModal(false);
      }
    } catch (error) {
      setRestoreModalError(displayError(error));
    } finally {
      setPurgingTrash(false);
    }
  };

  const handleEmptySessionTrash = async () => {
    if (trashedSessions.length === 0) {
      return;
    }

    const confirmed = await confirmDialog(
      t(
        'codex.sessionManager.restoreModal.emptyTrashConfirm',
        '确定要清空废纸篓吗？其中 {{count}} 条会话将被永久删除且无法恢复，预计释放 {{size}}。',
        { count: trashedSessions.length, size: formatBytes(trashTotalSizeBytes) },
      ),
      {
        title: t('codex.sessionManager.restoreModal.emptyTrash', '清空废纸篓'),
        okLabel: t('codex.sessionManager.restoreModal.emptyTrash', '清空废纸篓'),
        cancelLabel: t('common.cancel', '取消'),
        kind: 'warning',
      },
    );
    if (!confirmed) return;

    setPurgingTrash(true);
    setRestoreModalError(null);
    try {
      const summary = await emptySessionTrashAcrossInstances();
      setMessage({ text: summary.message });
      setSelectedTrashIds([]);
      await loadTrashedSessions();
      setShowRestoreModal(false);
    } catch (error) {
      setRestoreModalError(displayError(error));
    } finally {
      setPurgingTrash(false);
    }
  };

  const handleExportSessions = async () => {
    if (selectedIds.length === 0) {
      setMessage({ text: t('codex.sessionManager.messages.pickOne', '请至少选择一条会话'), tone: 'error' });
      return;
    }

    setMessage(null);
    await exportPreview.open(selectedIds);
  };

  const handleConfirmExportSessions = async (sessionIdsToExport: string[], targetExportPath: string) => {
    setExporting(true);
    setMessage(null);
    const transferId = transfer.start('export', sessionIdsToExport.length);
    exportPreview.close();
    try {
      const summary = await exportSessions(sessionIdsToExport, targetExportPath, transferId);
      transfer.succeed(transferId, summary.message);
      setMessage({ text: summary.message });
    } catch (error) {
      transfer.fail(transferId, String(error));
      setMessage({ text: displayError(error), tone: 'error' });
    } finally {
      setExporting(false);
    }
  };

  const handleOpenImportModal = async () => {
    const selected = await openFileDialog({
      multiple: false,
      filters: [{ name: 'ZIP', extensions: ['zip'] }],
    });
    const filePath = Array.isArray(selected) ? selected[0] : selected;
    if (!filePath) return;

    setMessage(null);
    await importFlow.open(filePath, async (lastTarget) => {
      const latestInstances = await refreshInstances({ throwOnError: true });
      const candidates = sortInstancesForDisplay(latestInstances, instanceSortField, instanceSortDirection);
      const target = candidates.find((instance) => instance.id === lastTarget)
        ?? candidates.find((instance) => instance.isDefault)
        ?? candidates[0];
      if (!target) {
        throw new Error(t('codex.sessionManager.importModal.noTarget', '未发现可导入的 Codex 实例'));
      }
      return target.id;
    });
  };

  const handleImportSelectedSessions = async (
    filePath: string,
    importTargetInstanceId: string,
    selectedImportIds: string[],
    cwdMappings: Record<string, string>,
  ) => {
    setImporting(true);
    const transferId = transfer.start('import', selectedImportIds.length);
    importFlow.close();
    try {
      const summary = await importSessions(
        filePath,
        importTargetInstanceId,
        selectedImportIds,
        cwdMappings,
        transferId,
      );
      transfer.succeed(transferId, summary.message);
      setMessage({ text: summary.message });
      await loadSessions();
    } catch (error) {
      transfer.fail(transferId, String(error));
    } finally {
      setImporting(false);
    }
  };

  const pickSessionInstanceId = (session: CodexSessionRecord): string | null => {
    if (session.locations.length === 1) {
      return session.locations[0]?.instanceId ?? null;
    }
    if (session.locations.length > 1) {
      // Prefer default instance when present; otherwise first location.
      const preferred =
        session.locations.find((loc) => loc.instanceId === '__default__') ??
        session.locations[0];
      return preferred?.instanceId ?? null;
    }
    return null;
  };

  const openSessionAtInstance = async (
    session: CodexSessionRecord,
    action: 'location' | 'rollout',
    instanceId: string | null,
    insidePicker: boolean,
  ) => {
    setOpeningSessionLocation(true);
    if (insidePicker) {
      setSessionLocationError(null);
    }
    try {
      if (action === 'location') {
        await openSessionLocation(session.sessionId, instanceId);
      } else {
        await openSessionRollout(session.sessionId, instanceId);
      }
      setSessionLocationTarget(null);
      setSessionLocationError(null);
    } catch (error) {
      const errorText = String(error);
      if (insidePicker) {
        setSessionLocationError(errorText);
        return;
      }
      setMessage({ text: errorText, tone: 'error' });
    } finally {
      setOpeningSessionLocation(false);
    }
  };

  const handleOpenSessionTarget = (
    event: MouseEvent<HTMLButtonElement>,
    session: CodexSessionRecord,
    action: 'location' | 'rollout',
  ) => {
    event.preventDefault();
    event.stopPropagation();
    setMessage(null);
    if (session.locations.length > 1) {
      // Require explicit choice when ambiguous (#1510); use an in-app picker so the
      // instance name shown in the location column is directly selectable (#2129).
      setSessionLocationError(null);
      setSessionLocationTarget({ session, action });
      return;
    }
    void openSessionAtInstance(session, action, pickSessionInstanceId(session), false);
  };

  const handleOpenSessionLocation = (
    event: MouseEvent<HTMLButtonElement>,
    session: CodexSessionRecord,
  ) => {
    handleOpenSessionTarget(event, session, 'location');
  };

  const handleOpenSessionRollout = (
    event: MouseEvent<HTMLButtonElement>,
    session: CodexSessionRecord,
  ) => {
    handleOpenSessionTarget(event, session, 'rollout');
  };

  const handleCloseSessionLocationPicker = () => {
    if (openingSessionLocation) return;
    setSessionLocationTarget(null);
    setSessionLocationError(null);
  };

  const locationDialog = useDialogControls(Boolean(sessionLocationTarget), handleCloseSessionLocationPicker, !openingSessionLocation);

  const handleCopySessionId = async (event: MouseEvent<HTMLButtonElement>, sessionId: string) => {
    event.preventDefault();
    event.stopPropagation();

    try {
      await navigator.clipboard.writeText(sessionId);
      setCopiedSessionId(sessionId);
      if (copyResetTimerRef.current !== null) {
        window.clearTimeout(copyResetTimerRef.current);
      }
      copyResetTimerRef.current = window.setTimeout(() => {
        setCopiedSessionId((current) => (current === sessionId ? null : current));
        copyResetTimerRef.current = null;
      }, 1200);
    } catch (error) {
      console.error('Failed to copy session id:', error);
      setMessage({
        text: t('common.shared.export.copyFailed', '复制失败，请手动复制'),
        tone: 'error',
      });
    }
  };

  const sessionNames = useMemo(
    () => new Map(sessions.map((session) => [session.sessionId, session.title])),
    [sessions],
  );

  return (
    <section className="codex-session-manager">
      {sessionView === 'usage' ? (
        <CodexSessionUsagePanel
          onBack={() => setSessionView('list')}
          sessionNames={sessionNames}
        />
      ) : null}
      {sessionView === 'list' ? (
      <>
      <CodexSessionUsageSummary onOpenDetail={() => setSessionView('usage')} />
      <div className="codex-session-manager__header">
        <div className="codex-session-manager__search">
          <label className="codex-session-search-field">
            <div className="codex-session-search-field__control">
              <Search size={14} />
              <input
                type="text"
                aria-label={t('codex.sessionManager.search.titlePlaceholder')}
                value={titleSearchInput}
                onChange={(event) => setTitleSearchInput(event.target.value)}
                placeholder={t('codex.sessionManager.search.titlePlaceholder', '按标题搜索')}
                disabled={loading}
              />
            </div>
          </label>
          <button
            className="btn btn-secondary codex-session-manager__search-button"
            type="button"
            onClick={handleClearSearch}
            disabled={loading || (!hasSearchInput && !hasAppliedSearch)}
          >
            <X size={14} />
            {t('codex.sessionManager.search.clear', '清空')}
          </button>
          <SingleSelectDropdown
            className="codex-session-manager__kind-filter"
            value={sessionKindFilter}
            disabled={loading}
            options={sessionKindOptions}
            onChange={(value) => setSessionKindFilter(value as CodexSessionKindFilter)}
            ariaLabel={t('codex.sessionManager.kindFilter', '会话类型')}
            menuWidth={160}
            menuMaxHeight={220}
          />
        </div>
        <div className="codex-session-manager__actions">
          <div className="codex-session-manager__action-group is-maintenance">
            <QuickActions variant="tools" scope="codex.sessions.tools">
              <button data-quick="refresh"
                className="btn btn-secondary codex-session-manager__action-button"
                type="button"
                onClick={() => void handleRefresh()}
                disabled={loading || deleting || syncing || syncingToInstance || repairingVisibility}
              >
                <RefreshCw size={14} className={loading ? 'icon-spin' : undefined} />
                {t('common.refresh', '刷新')}
              </button>
              <button data-quick="sync"
                className="btn btn-secondary codex-session-manager__action-button"
                type="button"
                onClick={() => void handleSyncSessions()}
                disabled={syncing || syncingToInstance || repairingVisibility || deleting || loading}
                title={t('codex.sessionManager.actions.syncSessions', '同步会话')}
              >
                <ArrowLeftRight size={14} className={syncing ? 'icon-spin' : undefined} />
                {t('codex.sessionManager.actions.syncSessions', '同步会话')}
              </button>
              <button data-quick="import"
                className="btn btn-secondary codex-session-manager__action-button"
                type="button"
                onClick={() => void handleOpenImportModal()}
                disabled={loading || syncing || syncingToInstance || repairingVisibility || deleting || exporting || importing || loadingImportPreview}
              >
                <Upload size={14} className={loadingImportPreview ? 'icon-spin' : undefined} />
                {t('codex.sessionManager.actions.importSessions', '导入会话')}
              </button>
              <button data-quick="visibility"
                className="btn btn-secondary codex-session-manager__action-button"
                type="button"
                onClick={() => handleOpenRepair('visibility')}
                disabled={repairingVisibility || loading || deleting || syncing || syncingToInstance || exporting}
              >
                <Eye size={14} />
                {t('codex.sessionManager.actions.repairVisibility', '修复可见性')}
              </button>
              <button data-quick="index"
                className="btn btn-secondary codex-session-manager__action-button"
                type="button"
                onClick={() => handleOpenRepair('history')}
                disabled={repairingVisibility || loading || deleting || syncing || syncingToInstance || exporting}
              >
                <Wrench size={14} />
                {t('codex.sessionManager.actions.repairIndex')}
              </button>
              <button data-quick="trash"
                className="btn btn-secondary codex-session-manager__action-button"
                type="button"
                onClick={() => void handleOpenRestoreModal()}
                disabled={loading || syncing || syncingToInstance || repairingVisibility || deleting || restoring || purgingTrash}
              >
                <Trash2 size={14} />
                {t('codex.sessionManager.actions.trash', '废纸篓')}
              </button>
            </QuickActions>
          </div>
          <SessionNavigator groups={groupedSessions} headings={folderHeadings}
              expanded={expandedGroups} setExpanded={setExpandedGroups} resolveLabel={resolveGroupLabel} />
          {allSessionIds.length > 0 && (
            <div className="codex-session-manager__action-group is-selection">
              <button
                className="btn btn-secondary codex-session-manager__action-button"
                type="button"
                onClick={toggleAllSessions}
                disabled={loading || allSessionIds.length === 0}
                title={
                  allSessionsSelected
                    ? t('codex.sessionManager.actions.clearSelectedSessions', '取消全选')
                    : t('codex.sessionManager.actions.selectAllSessions', '全选全部会话')
                }
                aria-label={
                  allSessionsSelected
                    ? t('codex.sessionManager.actions.clearSelectedSessions', '取消全选')
                    : t('codex.sessionManager.actions.selectAllSessions', '全选全部会话')
                }
              >
                {allSessionsSelected ? <X size={14} /> : <Check size={14} />}
                <span className="codex-session-manager__selection-toggle-label" aria-hidden="true">
                  <span style={{ visibility: allSessionsSelected ? 'hidden' : 'visible' }}>
                    {t('codex.sessionManager.actions.selectAllSessions', '全选全部会话')}
                  </span>
                  <span style={{ visibility: allSessionsSelected ? 'visible' : 'hidden' }}>
                    {t('codex.sessionManager.actions.clearSelectedSessions', '取消全选')}
                  </span>
                </span>
              </button>
              {(selectedIds.length > 0) && <QuickActions variant="tools" scope="codex.sessions.selection">
                <button data-quick="copy"
                  className="btn btn-secondary codex-session-manager__action-button"
                  type="button"
                  onClick={() => void handleOpenSyncTargetModal()}
                  disabled={syncing || syncingToInstance || repairingVisibility || deleting || loading || exporting || selectedIds.length === 0}
                >
                  <Copy size={14} className={syncingToInstance ? 'icon-spin' : undefined} />
                  {t('codex.sessionManager.actions.copyToInstance', '复制到实例')}
                  <span className="codex-session-manager__action-count" style={{ minWidth: `${String(allSessionIds.length).length + 2}ch` }}>
                    ({selectedIds.length})
                  </span>
                </button>
                <button data-quick="export"
                  className="btn btn-secondary codex-session-manager__action-button"
                  type="button"
                  onClick={() => void handleExportSessions()}
                  disabled={syncing || syncingToInstance || repairingVisibility || deleting || loading || loadingExportPreview || exporting || selectedIds.length === 0}
                >
                  <Download size={14} className={loadingExportPreview || exporting ? 'icon-spin' : undefined} />
                  {t('codex.sessionManager.actions.exportSessions', '导出会话')}
                  <span className="codex-session-manager__action-count" style={{ minWidth: `${String(allSessionIds.length).length + 2}ch` }}>
                    ({selectedIds.length})
                  </span>
                </button>
                <button data-quick="delete" data-quick-menu
                  className="btn btn-danger codex-session-manager__action-button"
                  type="button"
                  onClick={() => void handleMoveToTrash()}
                  disabled={deleting || loading || syncing || syncingToInstance || repairingVisibility || selectedIds.length === 0}
                >
                  <Trash2 size={14} />
                  {t('codex.sessionManager.actions.moveToTrash', '移到废纸篓')}
                  <span className="codex-session-manager__action-count" style={{ minWidth: `${String(allSessionIds.length).length + 2}ch` }}>
                    ({selectedIds.length})
                  </span>
                </button>
              </QuickActions>}
            </div>
          )}
        </div>
      </div>

      {message ? (
        <div className={`message-bar ${message.tone === 'error' ? 'error' : 'success'}`}>{message.text}</div>
      ) : null}

      {transfer.task && !transfer.open && (
        <SessionTransferSummary task={transfer.task} onClose={transfer.close} onReopen={transfer.reopen} />
      )}

      {loading && sessions.length === 0 ? (
        <div className="empty-state">
          <h3>{t('common.loading', '加载中...')}</h3>
        </div>
      ) : null}

      {!loading && groupedSessions.length === 0 ? (
        <div className="empty-state codex-session-manager__empty">
          <Folder size={42} className="empty-icon" />
          <h3>
            {hasAppliedSearch
              ? t('codex.sessionManager.empty.searchTitle', '未找到匹配会话')
              : t('codex.sessionManager.empty.title', '还没有可管理的会话')}
          </h3>
          <p>
            {hasAppliedSearch
              ? t('codex.sessionManager.empty.searchDesc', '请调整标题关键词后再试。')
              : t('codex.sessionManager.empty.desc', '当前实例集合中还没有发现会话记录。')}
          </p>
        </div>
      ) : null}

      {groupedSessions.length > 0 ? (
        <div className="codex-session-manager__list">
          {groupedSessions.map((group) => {
            const groupSessionIds = group.sessions.map((item) => item.sessionId);
            const allSelected = groupSessionIds.every((id) => selectedIdSet.has(id));
            const isExpanded = expandedGroups.includes(group.cwd);
            const isTokenStatsLoading = loadingTokenGroupSet.has(group.cwd);
            return (
              <section className="codex-session-folder" key={group.cwd}>
                <div className="codex-session-folder__row">
                  <div className="codex-session-folder__left">
                    <button
                      className="codex-session-folder__expand"
                      type="button"
                      onClick={() => toggleGroupExpanded(group.cwd)}
                      aria-label={
                        isExpanded
                          ? t('codex.sessionManager.actions.collapse', '收起')
                          : t('codex.sessionManager.actions.expand', '展开')
                      }
                    >
                      {isExpanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                    </button>
                    <input
                      className="codex-session-folder__checkbox"
                      type="checkbox"
                      checked={allSelected && groupSessionIds.length > 0}
                      onChange={() => toggleGroupSelection(groupSessionIds)}
                    />
                    <Folder size={16} className="codex-session-folder__icon" />
                    <button
                      className="codex-session-folder__label"
                      ref={node => {
                        if (node) folderHeadings.current.set(group.cwd, node);
                        else folderHeadings.current.delete(group.cwd);
                      }}
                      aria-expanded={isExpanded}
                      type="button"
                      onClick={() => toggleGroupExpanded(group.cwd)}
                      title={group.cwd}
                    >
                      {resolveGroupLabel(group.cwd, group.projectName)}
                    </button>
                    <span className="workspace-folder-count">{group.sessions.length}</span>
                  </div>
                  <span className="codex-session-folder__time">
                    {formatRelativeTime(group.latestUpdatedAt, isZh)}
                  </span>
                </div>
                {isExpanded ? (
                  <div className="codex-session-folder__children">
                    {group.sessions.map((session) => {
                      const hasRunningLocation = session.locations.some((location) => location.running);
                      const tokenText = formatTokenStats(tokenStatsBySessionId[session.sessionId]);
                      return (
                        <div className="codex-session-row" key={session.sessionId}>
                          <label className="codex-session-row__left">
                            <input
                              className="codex-session-row__checkbox"
                              type="checkbox"
                              checked={selectedIdSet.has(session.sessionId)}
                              onChange={() => toggleSession(session.sessionId)}
                            />
                            <div className="codex-session-row__content">
                              <span className="codex-session-row__title" title={session.title}>
                                {session.title || t('codex.sessionManager.untitled', '未命名会话')}
                              </span>
                              <span className="codex-session-row__meta">
                                {session.locations.map((location) => location.instanceName).join(' / ')}
                                {hasRunningLocation
                                  ? t('codex.sessionManager.locationRunning', '（运行中）')
                                  : ''}
                              </span>
                              <span className="codex-session-row__meta codex-session-row__session-id" title={session.sessionId}>
                                {t('codex.sessionManager.labels.sessionId', '会话 ID')}: {formatSessionId(session.sessionId)}
                              </span>
                            </div>
                          </label>
                          <div className="codex-session-row__right">
                            <button
                              className={`codex-session-row__copy-button${copiedSessionId === session.sessionId ? ' is-copied' : ''}`}
                              type="button"
                              onClick={(event) => void handleCopySessionId(event, session.sessionId)}
                              title={t('codex.sessionManager.actions.copySessionId', '复制会话 ID')}
                              aria-label={t('codex.sessionManager.actions.copySessionId', '复制会话 ID')}
                            >
                              {copiedSessionId === session.sessionId ? <Check size={14} /> : <Copy size={14} />}
                            </button>
                            <button
                              className="codex-session-row__copy-button"
                              type="button"
                              onClick={(event) => void handleOpenSessionLocation(event, session)}
                              title={t('codex.sessionManager.actions.openLocation', '打开位置')}
                              aria-label={t('codex.sessionManager.actions.openLocation', '打开位置')}
                            >
                              <FolderOpen size={14} />
                            </button>
                            <button
                              className="codex-session-row__copy-button"
                              type="button"
                              onClick={(event) => void handleOpenSessionRollout(event, session)}
                              title={t('codex.sessionManager.actions.openRollout', '打开会话文件')}
                              aria-label={t('codex.sessionManager.actions.openRollout', '打开会话文件')}
                            >
                              <FileText size={14} />
                            </button>
                            {tokenText ? (
                              <span className="codex-session-row__tokens" title={t('codex.sessionManager.labels.tokenUsage', 'Token使用')}>
                                {tokenText}
                              </span>
                            ) : null}
                            {!tokenText && isTokenStatsLoading ? (
                              <span className="codex-session-row__tokens" title={t('common.loading', '加载中...')}>
                                <RefreshCw size={12} className="icon-spin" />
                              </span>
                            ) : null}
                            <span className="codex-session-row__time">
                              {formatRelativeTime(session.updatedAt, isZh)}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : null}
              </section>
            );
          })}
        </div>
      ) : null}
      </>
      ) : null}

      {showSyncTargetModal ? (
        <div className="modal-overlay">
          <div {...targetDialog} aria-labelledby="codex-session-target-title" className="modal codex-session-target-modal" onClick={(event) => event.stopPropagation()}>
            <div className="modal-header">
              <h2 id="codex-session-target-title">{t('codex.sessionManager.targetModal.title', '复制到实例')}</h2>
              <button
                className="modal-close"
                type="button"
                onClick={handleCloseSyncTargetModal}
                disabled={syncingToInstance}
                aria-label={t('common.close', '关闭')}
              >
                <X size={18} />
              </button>
            </div>
            <div className="modal-body">
              <ModalErrorMessage message={syncTargetModalError} scrollKey={syncTargetModalErrorScrollKey} />
              <p className="codex-session-target-modal__hint">
                {t(
                  'codex.sessionManager.targetModal.hint',
                  '会把所选会话的 rollout、session_index 条目和会话文件时间补到目标实例，并触发官方 Codex 重建会话索引；已有同 ID 会话会自动跳过。',
                )}
              </p>
              <label className="codex-session-target-modal__field">
                <span>{t('codex.sessionManager.targetModal.targetInstance', '目标实例')}</span>
                <SingleSelectDropdown
                  className="codex-session-target-modal__select"
                  value={syncTargetInstanceId}
                  options={targetInstanceOptions}
                  onChange={(value) => {
                    setSyncTargetInstanceId(value);
                    setSyncTargetModalError(null);
                  }}
                  disabled={syncingToInstance}
                  ariaLabel={t('codex.sessionManager.targetModal.targetInstance', '目标实例')}
                  menuMaxHeight={240}
                />
              </label>
              <div className="codex-session-target-modal__summary">
                <span>
                  {t('codex.sessionManager.targetModal.selectedCount', {
                    defaultValue: '已选择 {{count}} 条会话',
                    count: selectedIds.length,
                  })}
                </span>
                {syncTargetInstance ? (
                  <span>
                    {t('codex.sessionManager.targetModal.existingCount', {
                      defaultValue: '目标已存在 {{count}} 条',
                      count: syncTargetExistingCount,
                    })}
                  </span>
                ) : null}
              </div>
            </div>
            <div className="modal-footer">
              <button
                className="btn btn-secondary"
                type="button"
                onClick={handleCloseSyncTargetModal}
                disabled={syncingToInstance}
              >
                {t('common.cancel', '取消')}
              </button>
              <button
                className="btn btn-primary"
                type="button"
                onClick={() => void handleSyncSelectedToInstance()}
                disabled={syncingToInstance || !syncTargetInstanceId || selectedIds.length === 0}
              >
                <Copy size={14} className={syncingToInstance ? 'icon-spin' : undefined} />
                {t('codex.sessionManager.targetModal.confirm', '复制会话')}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {exportPreview.dialog && (
        <CodexSessionExportDialog
          {...exportPreview.dialog}
          isZh={isZh}
          exporting={exporting}
          onClose={exportPreview.close}
          onConfirm={handleConfirmExportSessions}
        />
      )}

      {importFlow.dialog && (
        <CodexSessionImportDialog
          state={importFlow.dialog}
          orderedInstances={orderedInstances}
          onClose={importFlow.close}
          onTarget={importFlow.changeTarget}
          onImport={handleImportSelectedSessions}
        />
      )}

      {transfer.task && transfer.open && (
        <SessionTransferDialog task={transfer.task} onClose={transfer.close} />
      )}

      <CodexSessionVisibilityRepairModal
        open={repairDialogKind !== null}
        repairKind={repairDialogKind ?? 'visibility'}
        selectedSessionIds={selectedIds}
        totalSessionCount={allSessionIds.length}
        onClose={() => setRepairDialogKind(null)}
        onRunningChange={setRepairingVisibility}
        onRepaired={() => loadSessions()}
      />

      {showRestoreModal ? (
        <div className="modal-overlay">
          <div {...restoreDialog} aria-labelledby="codex-session-restore-title" className="modal codex-session-restore-modal" onClick={(event) => event.stopPropagation()}>
            <div className="modal-header">
              <h2 id="codex-session-restore-title">{t('codex.sessionManager.restoreModal.title', '废纸篓')}</h2>
              <button
                className="modal-close"
                type="button"
                onClick={handleCloseRestoreModal}
                disabled={restoring || purgingTrash}
                aria-label={t('common.close', '关闭')}
              >
                <X size={18} />
              </button>
            </div>
            <div className="modal-body">
              <ModalErrorMessage message={restoreModalError} scrollKey={restoreModalErrorScrollKey} />
              {loadingTrash ? (
                <div className="codex-session-restore-modal__empty">
                  <h3>{t('common.loading', '加载中...')}</h3>
                </div>
              ) : null}
              {!loadingTrash && trashedSessions.length === 0 ? (
                <div className="codex-session-restore-modal__empty">
                  <Folder size={36} className="empty-icon" />
                  <h3>{t('codex.sessionManager.restoreModal.emptyTitle', '废纸篓里还没有会话')}</h3>
                  <p>{t('codex.sessionManager.restoreModal.emptyDesc', '已移到废纸篓的会话会显示在这里。')}</p>
                </div>
              ) : null}
              {!loadingTrash && trashedSessions.length > 0 ? (
                <>
                  <div className="codex-session-restore-modal__summary">
                    <span>
                      {t('codex.sessionManager.restoreModal.summary', '共 {{count}} 条，{{size}}', {
                        count: trashedSessions.length,
                        size: formatBytes(trashTotalSizeBytes),
                      })}
                    </span>
                    <span>
                      {t('codex.sessionManager.restoreModal.selectedSummary', '已选 {{count}} 条，{{size}}', {
                        count: selectedTrashIds.length,
                        size: formatBytes(selectedTrashSizeBytes),
                      })}
                    </span>
                  </div>
                  <div className="codex-session-restore-actions">
                    <button
                      className="btn btn-secondary"
                      type="button"
                      onClick={toggleAllTrashedSessions}
                      disabled={trashBusy}
                    >
                      {allTrashSelected
                        ? t('codex.sessionManager.restoreModal.clearSelected', '取消选择')
                        : t('codex.sessionManager.restoreModal.selectAll', '全选')}
                    </button>
                    <button
                      className="btn btn-danger"
                      type="button"
                      onClick={() => void handleEmptySessionTrash()}
                      disabled={trashBusy || trashedSessions.length === 0}
                    >
                      <Trash2 size={14} className={purgingTrash && selectedTrashIds.length === 0 ? 'icon-spin' : undefined} />
                      {t('codex.sessionManager.restoreModal.emptyTrash', '清空废纸篓')}
                    </button>
                  </div>
                  <p className="codex-session-restore-modal__hint">
                    {t(
                      'codex.sessionManager.restoreModal.hint',
                      '废纸篓中的会话可以恢复到原实例，也可以永久删除以释放磁盘空间。',
                    )}
                  </p>
                  <div className="codex-session-restore-list">
                    {trashedSessions.map((session) => (
                      <div className="codex-session-restore-row" key={session.sessionId}>
                        <div className="codex-session-restore-row__left">
                          <input
                            className="codex-session-row__checkbox"
                            type="checkbox"
                            checked={selectedTrashIdSet.has(session.sessionId)}
                            disabled={trashBusy}
                            onChange={() => toggleTrashedSession(session.sessionId)}
                          />
                          <div className="codex-session-restore-row__content">
                            <span className="codex-session-restore-row__title" title={session.title}>
                              {session.title || t('codex.sessionManager.untitled', '未命名会话')}
                            </span>
                            <span className="codex-session-restore-row__meta">
                              {session.locations.map((location) => location.instanceName).join(' / ')}
                            </span>
                            <span className="codex-session-restore-row__meta">
                              {t('codex.sessionManager.restoreModal.itemSize', '大小 {{size}}', {
                                size: formatBytes(session.sizeBytes ?? 0),
                              })}
                            </span>
                            <span className="codex-session-restore-row__meta codex-session-restore-row__cwd">
                              {session.cwd}
                            </span>
                          </div>
                        </div>
                        <div className="codex-session-restore-row__side">
                          <span className="codex-session-row__time">
                            {formatRelativeTime(session.deletedAt, isZh)}
                          </span>
                          <button
                            className="btn btn-danger codex-session-restore-row__delete"
                            type="button"
                            onClick={() => void handleDeleteTrashedSessions([session.sessionId])}
                            disabled={trashBusy}
                          >
                            <Trash2 size={13} />
                            {t('codex.sessionManager.restoreModal.deleteOne', '永久删除')}
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </>
              ) : null}
            </div>
            <div className="modal-footer">
              <button
                className="btn btn-secondary"
                type="button"
                onClick={handleCloseRestoreModal}
                disabled={restoring || purgingTrash}
              >
                {t('common.cancel', '取消')}
              </button>
              <button
                className="btn btn-danger"
                type="button"
                onClick={() => void handleDeleteTrashedSessions(selectedTrashIds)}
                disabled={trashBusy || selectedTrashIds.length === 0}
              >
                <Trash2 size={14} className={purgingTrash && selectedTrashIds.length > 0 ? 'icon-spin' : undefined} />
                {t('codex.sessionManager.restoreModal.deleteSelected', '永久删除选中')} ({selectedTrashIds.length})
              </button>
              <button
                className="btn btn-primary"
                type="button"
                onClick={() => void handleRestoreFromTrash()}
                disabled={trashBusy || selectedTrashIds.length === 0}
              >
                <RotateCcw size={14} className={restoring ? 'icon-spin' : undefined} />
                {t('codex.sessionManager.restoreModal.restoreAction', '恢复选中会话')} ({selectedTrashIds.length})
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {sessionLocationTarget ? (
        <div className="modal-overlay">
          <div
            {...locationDialog} aria-labelledby="codex-session-location-title" className="modal codex-session-location-modal"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="modal-header">
              <h2 id="codex-session-location-title">{t('codex.sessionManager.locationPicker.title', '选择实例')}</h2>
              <button
                className="modal-close"
                type="button"
                onClick={handleCloseSessionLocationPicker}
                disabled={openingSessionLocation}
                aria-label={t('common.close', '关闭')}
              >
                <X size={18} />
              </button>
            </div>
            <div className="modal-body">
              <ModalErrorMessage
                message={sessionLocationError}
                scrollKey={sessionLocationErrorScrollKey}
              />
              <p className="codex-session-location-modal__hint">
                {sessionLocationTarget.action === 'rollout'
                  ? t(
                      'codex.sessionManager.locationPicker.rolloutHint',
                      '该会话存在于多个实例，请选择要打开会话文件的实例：',
                    )
                  : t(
                      'codex.sessionManager.locationPicker.hint',
                      '该会话存在于多个实例，请选择要打开文件所在位置的实例：',
                    )}
              </p>
              <div className="codex-session-location-modal__list">
                {sessionLocationTarget.session.locations.map((location) => (
                  <button
                    key={location.instanceId}
                    className="codex-session-location-modal__option"
                    type="button"
                    onClick={() =>
                      void openSessionAtInstance(
                        sessionLocationTarget.session,
                        sessionLocationTarget.action,
                        location.instanceId,
                        true,
                      )
                    }
                    disabled={openingSessionLocation}
                  >
                    <span className="codex-session-location-modal__option-name">
                      {location.instanceName}
                    </span>
                    {location.running ? (
                      <span className="codex-session-location-modal__option-badge">
                        {t('codex.sessionManager.locationPicker.running', '运行中')}
                      </span>
                    ) : null}
                  </button>
                ))}
              </div>
            </div>
            <div className="modal-footer">
              <button
                className="btn btn-secondary"
                type="button"
                onClick={handleCloseSessionLocationPicker}
                disabled={openingSessionLocation}
              >
                {t('common.cancel', '取消')}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
