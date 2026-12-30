import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  ArrowLeft,
  Blocks,
  ChevronLeft,
  ChevronRight,
  Download,
  FileCode2,
  Globe2,
  Pin,
  PlugZap,
  Plus,
  Puzzle,
  RefreshCw,
  Search,
  Send,
  Server,
  Terminal,
  X,
} from 'lucide-react';
import type { PlatformId } from '../types/platform';
import { getPlatformLabel, renderPlatformIcon } from '../utils/platformMeta';
import { isTauriRuntime } from '../services/privacyShieldService';
import { useAgentTreeStore } from '../stores/useAgentTreeStore';
import { useCapabilityMetaStore } from '../stores/useCapabilityMetaStore';
import { useExtensionCoverage } from '../services/extensionCoverageService';
import { useSideNavEntries } from '../components/layout/useSideNavEntries';
import { useInventory, type Save } from '../components/client-extensions/useInventory';
import { reloadQueues, useReloadNotices } from '../components/client-extensions/reloadStore';
import {
  byPlatform,
  menuOrder,
  rowsFor,
  type Kind,
  type Row,
  type Target,
} from '../components/client-extensions/matrix';
import {
  CAPABILITY_CATEGORIES,
  suggestAlternativeQueries,
  type CapabilityCategoryId,
} from '../components/extensions/capabilityCatalog';
import {
  buildCapabilityItems,
  filterTargetsForAgent,
  rankAndFilterCapabilities,
  resolveAgentPlatformId,
  type CapabilityItem,
  type CapabilityKindFilter,
  type CapabilitySearchGroup,
  type CapabilitySortOrder,
  type CapabilityStatusFilter,
  type ExtensionOrigin,
} from '../components/extensions/extensionsModel';
import { ExtensionDetailDrawer } from '../components/extensions/ExtensionDetailDrawer';
import {
  ImportFromAgentModal,
  NativeDeployModal,
  NativeMcpEditorModal,
  NativeRemoveConfirmModal,
  NativeSkillImportModal,
  type McpEditorState,
} from '../components/extensions/ExtensionModals';
import { Eli5Tip } from '../components/common/Eli5Tip';
import './ExtensionsHubPage.css';

type ActiveModal =
  | { type: 'mcp'; editor: McpEditorState }
  | { type: 'skills'; initialTab?: 'local' | 'market' | 'repos'; initialQuery?: string }
  | { type: 'import_from_agent' }
  | { type: 'deploy'; items: CapabilityItem[]; replace?: boolean; sourceTargetId?: string; preselectCurrent?: boolean }
  | { type: 'remove'; kind: Kind; row: Row; site: Target | null };

const EMPTY_TARGETS: Target[] = [];
const PAGE_SIZE = 30;

export function ExtensionsHubPage({
  initialKind = 'all',
}: {
  initialKind?: CapabilityKindFilter;
}) {
  const { t } = useTranslation();
  const inTauri = isTauriRuntime();

  const [kindFilter, setKindFilter] = useState<CapabilityKindFilter>(initialKind);
  const [originTab, setOriginTab] = useState<ExtensionOrigin>('user');
  const [categoryFilter, setCategoryFilter] = useState<CapabilityCategoryId | 'all'>('all');
  const [statusFilter, setStatusFilter] = useState<CapabilityStatusFilter>('all');
  const [sortOrder, setSortOrder] = useState<CapabilitySortOrder>('recommended');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const [checkedUids, setCheckedUids] = useState<string[]>([]);
  const [drawerUid, setDrawerUid] = useState<string | null>(null);
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const [modal, setModal] = useState<ActiveModal | null>(null);
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);

  const selectedAgent = useAgentTreeStore((s) => s.selectedAgent);
  const setSelectedAgent = useAgentTreeStore((s) => s.setSelectedAgent);
  const metaByUid = useCapabilityMetaStore((s) => s.metaByUid);
  const coverage = useExtensionCoverage();
  const { sidebarMenuEntries, moreMenuEntries } = useSideNavEntries();

  const mcpInv = useInventory('mcp');
  const skillsInv = useInventory('skills');
  const mcpReloadNotices = useReloadNotices((s) => s.mcp);
  const skillsReloadNotices = useReloadNotices((s) => s.skills);

  const prevAgentRef = useRef(selectedAgent);
  const addMenuRef = useRef<HTMLDivElement>(null);
  const filterMenuRef = useRef<HTMLDivElement>(null);
  const isScopedAgent = selectedAgent !== 'all';
  const selectedAgentLabel =
    selectedAgent !== 'all' ? getPlatformLabel(selectedAgent, t) : '';

  useEffect(() => {
    setKindFilter(initialKind);
  }, [initialKind]);

  // Clear cross-page selection when switching Agent scope and notify user clearly
  useEffect(() => {
    if (prevAgentRef.current !== selectedAgent) {
      prevAgentRef.current = selectedAgent;
      setDrawerUid(null);
      setOriginTab('user');
      setStatusFilter('all');
      setPage(0);
      setCheckedUids((prev) => {
        if (prev.length > 0) {
          setNotice({
            text: `已切换工具范围，原已选的 ${prev.length} 项已清空。`,
          });
        }
        return [];
      });
      if (reloadFailedTargetIds.size === 0) {
        reloadQueues.mcp.dismiss();
        reloadQueues.skills.dismiss();
      }
    }
  }, [selectedAgent]);

  useEffect(() => {
    setPage(0);
    // Auto-dismiss stale non-error reload banners when typing a new search
    if (query.trim() && reloadFailedTargetIds.size === 0 && (mcpReloadNotices.size > 0 || skillsReloadNotices.size > 0)) {
      reloadQueues.mcp.dismiss();
      reloadQueues.skills.dismiss();
    }
  }, [kindFilter, originTab, categoryFilter, statusFilter, sortOrder, query]);

  useEffect(() => {
    if (!addMenuOpen && !filterOpen) return;
    const onDown = (e: MouseEvent) => {
      if (addMenuOpen && addMenuRef.current && !addMenuRef.current.contains(e.target as Node)) {
        setAddMenuOpen(false);
      }
      if (filterOpen && filterMenuRef.current && !filterMenuRef.current.contains(e.target as Node)) {
        setFilterOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [addMenuOpen, filterOpen]);

  const mcpTargets = mcpInv.data?.targets ?? EMPTY_TARGETS;
  const skillTargets = skillsInv.data?.targets ?? EMPTY_TARGETS;
  const allTargetsMerged = useMemo(() => {
    const map = new Map<string, Target>();
    for (const site of [...skillTargets, ...mcpTargets]) {
      map.set(site.targetId, site);
    }
    return [...map.values()];
  }, [skillTargets, mcpTargets]);

  const columns = useMemo(() => {
    const order = menuOrder(sidebarMenuEntries, moreMenuEntries);
    const mcpCols = byPlatform(mcpTargets, 'mcp', order);
    const skCols = byPlatform(skillTargets, 'skills', order);
    const seen = new Set<string>();
    const combined = [...mcpCols, ...skCols].filter((c) => {
      if (seen.has(c.key)) return false;
      seen.add(c.key);
      return true;
    });
    return combined.map((col) =>
      col.key === 'plugin_cache' ? { ...col, title: '插件自带缓存' } : col,
    );
  }, [mcpTargets, skillTargets, sidebarMenuEntries, moreMenuEntries]);

  const mcpRows = useMemo(() => rowsFor(mcpInv.data, 'name'), [mcpInv.data]);
  const skillRows = useMemo(() => rowsFor(skillsInv.data, 'platforms'), [skillsInv.data]);

  const reloadFailedTargetIds = useMemo(() => {
    const set = new Set<string>();
    for (const [tid, list] of mcpReloadNotices.entries()) {
      if (list.some((x) => x.state === 'failed')) set.add(tid);
    }
    for (const [tid, list] of skillsReloadNotices.entries()) {
      if (list.some((x) => x.state === 'failed')) set.add(tid);
    }
    return set;
  }, [mcpReloadNotices, skillsReloadNotices]);

  const allItems = useMemo(
    () =>
      buildCapabilityItems({
        mcpRows,
        skillRows,
        mcpTargets,
        skillTargets,
        columns,
        selectedAgent,
        selectedAgentLabel,
        userMetaByUid: metaByUid,
        reloadFailedTargetIds,
      }),
    [
      mcpRows,
      skillRows,
      mcpTargets,
      skillTargets,
      columns,
      selectedAgent,
      selectedAgentLabel,
      metaByUid,
      reloadFailedTargetIds,
    ],
  );

  const userItems = useMemo(
    () => allItems.filter((i) => i.origin === 'user'),
    [allItems],
  );
  const builtinItems = useMemo(
    () => allItems.filter((i) => i.origin === 'builtin'),
    [allItems],
  );

  const attentionCount = useMemo(
    () => userItems.filter((i) => i.status.needsAttention).length,
    [userItems],
  );
  const diffCount = useMemo(
    () => userItems.filter((i) => i.hasMeaningfulDiff).length,
    [userItems],
  );

  const activeOriginPool = originTab === 'user' ? userItems : builtinItems;
  const scopedPool = useMemo(
    () =>
      isScopedAgent
        ? activeOriginPool.filter((i) => i.isActiveInScope || i.status.needsAttention)
        : activeOriginPool,
    [activeOriginPool, isScopedAgent],
  );

  // Always reflect the selected tool's real inventory count (never jumps from 45 to 155 on search!)
  const scopeCounts = useMemo(() => {
    const base = isScopedAgent
      ? userItems.filter((i) => i.isActiveInScope || i.status.needsAttention)
      : userItems;
    const skills = base.filter((i) => i.kind === 'skills').length;
    const mcp = base.filter((i) => i.kind === 'mcp').length;
    return { all: base.length, skills, mcp };
  }, [userItems, isScopedAgent]);

  const activeFilterCount =
    Number(originTab !== 'user') +
    Number(categoryFilter !== 'all') +
    Number(statusFilter !== 'all');

  const otherAgentSources = useMemo(() => {
    if (!isScopedAgent) return [];
    const excluded = resolveAgentPlatformId(selectedAgent);
    const map = new Map<string, { id: string; label: string; count: number }>();
    for (const item of userItems) {
      if (item.isActiveInScope) continue;
      for (const chip of item.coveredAgents) {
        if (chip.platformId === excluded) continue;
        const prev = map.get(chip.platformId);
        if (prev) prev.count++;
        else map.set(chip.platformId, { id: chip.platformId, label: chip.displayName, count: 1 });
      }
    }
    return [...map.values()].sort((a, b) => b.count - a.count);
  }, [isScopedAgent, selectedAgent, userItems]);

  const filteredItems = useMemo(
    () =>
      rankAndFilterCapabilities({
        items: allItems,
        kindFilter,
        originTab,
        categoryFilter,
        statusFilter,
        sortOrder,
        query,
        isScopedAgent,
      }),
    [
      allItems,
      kindFilter,
      originTab,
      categoryFilter,
      statusFilter,
      sortOrder,
      query,
      isScopedAgent,
    ],
  );

  const suggestions = useMemo(
    () => (query.trim() && filteredItems.length === 0 ? suggestAlternativeQueries(query) : []),
    [query, filteredItems.length],
  );

  const totalPages = Math.max(1, Math.ceil(filteredItems.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages - 1);
  const displayedItems = useMemo(
    () => filteredItems.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE),
    [filteredItems, safePage],
  );

  const groupedDisplay = useMemo(() => {
    const hasQuery = query.trim().length > 0;
    if (!isScopedAgent || !hasQuery) {
      return [
        {
          key: 'main',
          label:
            originTab === 'builtin'
              ? `工具自带（${filteredItems.length}）`
              : isScopedAgent
                ? `${selectedAgentLabel} 能力（${filteredItems.length}）`
                : `全部能力（${filteredItems.length}）`,
          items: displayedItems,
          isFirst: true,
        },
      ];
    }

    const defs: Array<{ key: CapabilitySearchGroup; label: string }> = [
      { key: 'other_tools', label: '其他工具可添加' },
      { key: 'current', label: `${selectedAgentLabel} 已有` },
      { key: 'library', label: '仅本机库' },
      { key: 'builtin', label: '工具自带' },
    ];
    const out: Array<{
      key: string;
      label: string;
      items: CapabilityItem[];
      maxScore: number;
      isFirst: boolean;
    }> = [];
    for (const def of defs) {
      const groupItems = displayedItems.filter((i) => i.searchGroup === def.key);
      const totalInGroup = filteredItems.filter((i) => i.searchGroup === def.key).length;
      if (groupItems.length > 0) {
        const maxScore = Math.max(...groupItems.map((i) => i.searchScore ?? 0));
        out.push({
          key: def.key,
          label: `${def.label}（${totalInGroup}）`,
          items: groupItems,
          maxScore,
          isFirst: false,
        });
      }
    }
    // Order groups by highest relevance score so a top cross-tool match isn't buried
    out.sort((a, b) => b.maxScore - a.maxScore);
    if (out.length > 0) out[0].isFirst = true;
    return out;
  }, [
    isScopedAgent,
    query,
    originTab,
    selectedAgentLabel,
    filteredItems,
    displayedItems,
  ]);

  const drawerItem = useMemo(
    () => (drawerUid ? allItems.find((i) => i.uid === drawerUid) ?? null : null),
    [drawerUid, allItems],
  );

  const checkedItems = useMemo(() => {
    const set = new Set(checkedUids);
    return allItems.filter((i) => set.has(i.uid));
  }, [allItems, checkedUids]);

  const reading = mcpInv.reading || skillsInv.reading;
  const busy = mcpInv.busy || skillsInv.busy;
  const scanError = mcpInv.error || skillsInv.error;
  const hasLoadedOnce = Boolean(mcpInv.data || skillsInv.data);
  const scanFailedWithoutData = Boolean(scanError && !hasLoadedOnce);
  const hasReloadBanner = mcpReloadNotices.size > 0 || skillsReloadNotices.size > 0;
  const reloadFailed = reloadFailedTargetIds.size > 0;

  const saveKind = useCallback(
    (kind: Kind, run: Parameters<Save>[0], inDialog = false) =>
      kind === 'mcp' ? mcpInv.save(run, inDialog) : skillsInv.save(run, inDialog),
    [mcpInv.save, skillsInv.save],
  );

  const refreshBoth = useCallback(async () => {
    await Promise.all([mcpInv.refresh(), skillsInv.refresh()]);
    coverage.reload();
  }, [mcpInv.refresh, skillsInv.refresh, coverage.reload]);

  const showNotice = useCallback((text: string, isErr = false) => {
    setNotice({ text, error: isErr });
  }, []);

  const clearErrors = () => {
    setNotice(null);
    mcpInv.clearError();
    skillsInv.clearError();
  };

  const clearDialogErrors = () => {
    mcpInv.clearDialogError();
    skillsInv.clearDialogError();
  };

  const toggleChecked = (uid: string) => {
    setCheckedUids((prev) =>
      prev.includes(uid) ? prev.filter((x) => x !== uid) : [...prev, uid],
    );
  };

  const toggleSelectPage = () => {
    const pageIds = displayedItems.map((i) => i.uid);
    const allPageSelected =
      pageIds.length > 0 && pageIds.every((id) => checkedUids.includes(id));
    if (allPageSelected) {
      const set = new Set(pageIds);
      setCheckedUids((prev) => prev.filter((id) => !set.has(id)));
    } else {
      setCheckedUids((prev) => [...new Set([...prev, ...pageIds])]);
    }
  };

  const resetFilters = () => {
    setQuery('');
    setCategoryFilter('all');
    setStatusFilter('all');
    setKindFilter('all');
    setOriginTab('user');
  };

  const closeModal = () => {
    clearDialogErrors();
    setModal(null);
  };

  const handlePrimaryAction = (item: CapabilityItem) => {
    if (item.status.needsAttention) {
      setDrawerUid(item.uid);
      return;
    }
    const isGlobalSearchInstalled =
      !isScopedAgent && query.trim().length > 0 && item.row.activeCount > 0;
    if ((isScopedAgent && item.isActiveInScope) || isGlobalSearchInstalled) {
      setDrawerUid(item.uid);
      return;
    }
    if (isScopedAgent) {
      clearDialogErrors();
      setModal({
        type: 'deploy',
        items: [item],
        replace: false,
        preselectCurrent: true,
      });
      return;
    }
    clearDialogErrors();
    setModal({
      type: 'deploy',
      items: [item],
      replace: false,
    });
  };

  const activeDialogError = mcpInv.dialogError || skillsInv.dialogError;

  const defaultScopedClient = useMemo(() => {
    if (!isScopedAgent) return null;
    const candidates = [
      ...filterTargetsForAgent(mcpTargets, selectedAgent, 'mcp'),
      ...filterTargetsForAgent(skillTargets, selectedAgent, 'skills'),
    ];
    const unique = new Map<string, Target>();
    for (const c of candidates) unique.set(c.targetId, c);
    const list = [...unique.values()].sort(
      (a, b) => Number(b.isDefaultInstance) - Number(a.isDefaultInstance),
    );
    return list[0] ?? null;
  }, [isScopedAgent, mcpTargets, skillTargets, selectedAgent]);

  const defaultScopedClientLabel = defaultScopedClient
    ? defaultScopedClient.displayName
    : selectedAgentLabel;

  const scopedPreselectIds = useMemo(() => {
    if (!defaultScopedClient) return [];
    return [defaultScopedClient.targetId];
  }, [defaultScopedClient]);

  return (
    <div className="dt-page">
      {/* Compact 46px Native Toolbar */}
      <header className="dt-toolbar">
        <div className="dt-toolbar-left">
          {isScopedAgent ? (
            <button
              type="button"
              className="dt-btn dt-btn-icon"
              title="返回全部工具"
              aria-label="返回全部工具"
              onClick={() => setSelectedAgent('all')}
            >
              <ArrowLeft size={14} />
            </button>
          ) : (
            <Puzzle size={15} aria-hidden="true" />
          )}
          {isScopedAgent && renderPlatformIcon(selectedAgent, 16)}
          <h1 className="dt-toolbar-title">
            {isScopedAgent ? selectedAgentLabel : '技能与 MCP'}
          </h1>
          {inTauri && !scanFailedWithoutData && (
            <span className="dt-tag">
              已有 {scopeCounts.all} 项 · {scopeCounts.skills} 技能 {scopeCounts.mcp} MCP
            </span>
          )}
          {inTauri && !scanFailedWithoutData && attentionCount > 0 && (
            <button
              type="button"
              className="ex-pill is-warn ex-toolbar-alert"
              onClick={() => {
                setOriginTab('user');
                setStatusFilter((prev) => (prev === 'attention' ? 'all' : 'attention'));
              }}
            >
              <AlertTriangle size={11} />
              <span>待处理 {attentionCount}</span>
            </button>
          )}
          <Eli5Tip text="技能教 AI 怎么做一件事，MCP 让 AI 连接并操作外部服务。输入中文用途就能一起找到，点条目即可看怎么用和复制示例。" />
        </div>

        <div className="dt-toolbar-right">
          <button
            type="button"
            className="dt-btn dt-btn-icon"
            title={reading ? '扫描中…' : '刷新'}
            aria-label="刷新"
            disabled={!inTauri || reading || busy}
            onClick={() => {
              clearErrors();
              void refreshBoth();
            }}
          >
            <RefreshCw size={14} className={reading ? 'ex-spin' : undefined} />
          </button>

          {isScopedAgent && inTauri && otherAgentSources.length > 0 && (
            <button
              type="button"
              className="dt-btn"
              disabled={busy}
              onClick={() => {
                clearDialogErrors();
                setModal({ type: 'import_from_agent' });
              }}
            >
              <Download size={13} />
              <span>从其他工具添加</span>
            </button>
          )}

          <div className="ex-add-menu-wrap" ref={addMenuRef}>
            <button
              type="button"
              className="dt-btn-primary"
              disabled={!inTauri || busy}
              onClick={() => setAddMenuOpen((v) => !v)}
            >
              <Plus size={13} />
              <span>添加</span>
            </button>
            {addMenuOpen && (
              <div className="ex-add-menu" role="menu">
                {isScopedAgent && otherAgentSources.length > 0 && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setAddMenuOpen(false);
                      clearDialogErrors();
                      setModal({ type: 'import_from_agent' });
                    }}
                  >
                    <Download size={13} />
                    <span>从其他工具添加</span>
                  </button>
                )}
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setAddMenuOpen(false);
                    clearDialogErrors();
                    setModal({ type: 'skills', initialTab: 'local' });
                  }}
                >
                  <Blocks size={13} />
                  <span>导入技能</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setAddMenuOpen(false);
                    clearDialogErrors();
                    setModal({ type: 'mcp', editor: { create: true } });
                  }}
                >
                  <PlugZap size={13} />
                  <span>连接 MCP 服务</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Main Content Body (No 4-cell KPI strip) */}
      <div className="dt-body">
        {(notice || scanError) && (
          <div
            className={`dt-notice${notice?.error || scanError ? ' is-error' : ''}`}
            role="status"
          >
            <span>{notice?.text || scanError}</span>
            <div className="ex-inline-actions">
              {scanError && inTauri && (
                <button
                  type="button"
                  className="dt-btn ex-mini-btn"
                  onClick={() => {
                    clearErrors();
                    void refreshBoth();
                  }}
                >
                  重新扫描
                </button>
              )}
              <button
                type="button"
                className="dt-btn-ghost dt-btn-icon"
                aria-label="关闭提示"
                onClick={clearErrors}
              >
                <X size={13} />
              </button>
            </div>
          </div>
        )}

        {hasReloadBanner && (
          <div className={`dt-notice${reloadFailed ? ' is-error' : ''}`} role="status">
            <span>
              {reloadFailed
                ? '配置已保存，但部分工具自动刷新失败，请手动重载或重启对应客户端。'
                : '配置已保存，已通知相关 AI 工具刷新（不支持热刷新的工具重启后生效）。'}
            </span>
            <div className="ex-inline-actions">
              {reloadFailed && (
                <button
                  type="button"
                  className="dt-btn ex-mini-btn"
                  onClick={() => {
                    reloadQueues.mcp.retry();
                    reloadQueues.skills.retry();
                  }}
                >
                  重试刷新
                </button>
              )}
              <button
                type="button"
                className="dt-btn-ghost dt-btn-icon"
                aria-label="关闭提示"
                onClick={() => {
                  reloadQueues.mcp.dismiss();
                  reloadQueues.skills.dismiss();
                }}
              >
                <X size={13} />
              </button>
            </div>
          </div>
        )}

        {!inTauri ? (
          <div className="dt-group">
            <div className="dt-row ex-empty-state">
              <Puzzle size={22} className="ex-empty-icon" aria-hidden="true" />
              <div>
                <strong>当前环境无法访问本机配置</strong>
                <p>请在松松工作台桌面端打开本页，查看真实的本机技能与 MCP 服务。</p>
              </div>
            </div>
          </div>
        ) : scanFailedWithoutData ? (
          <div className="dt-group">
            <div className="dt-row ex-empty-state">
              <AlertTriangle size={22} className="ex-empty-icon" />
              <div>
                <strong>读取本机配置失败</strong>
                <p>未展示空数量以免误导。请检查配置文件权限或点击重新扫描。</p>
              </div>
              <button
                type="button"
                className="dt-btn-primary"
                onClick={() => {
                  clearErrors();
                  void refreshBoth();
                }}
              >
                重新扫描
              </button>
            </div>
          </div>
        ) : (
          <>
            {/* Single-Row Unified Search & Filter Bar */}
            <div className="ex-filter-bar ex-filter-single-row">
              <div className="ex-search-wrap">
                <Search size={13} className="ex-search-icon" aria-hidden="true" />
                <input
                  type="search"
                  className="ex-search-input"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="搜索用途、名称或命令，如：审代码、查 PR、Blender…"
                  aria-label="搜索技能或 MCP 服务"
                />
              </div>

              <div className="dt-segmented ex-no-shrink" role="tablist" aria-label="类型筛选">
                {(
                  [
                    ['all', '全部'],
                    ['skills', '技能'],
                    ['mcp', 'MCP 服务'],
                  ] as const
                ).map(([k, lbl]) => (
                  <button
                    key={k}
                    type="button"
                    role="tab"
                    aria-selected={kindFilter === k}
                    className={`dt-seg-btn${kindFilter === k ? ' is-active' : ''}`}
                    onClick={() => setKindFilter(k)}
                  >
                    {lbl}
                  </button>
                ))}
              </div>

              <div className="ex-add-menu-wrap ex-no-shrink" ref={filterMenuRef}>
                <button
                  type="button"
                  className={`dt-btn${activeFilterCount > 0 ? ' is-filter-active' : ''}`}
                  onClick={() => setFilterOpen((v) => !v)}
                >
                  <span>筛选</span>
                  {activeFilterCount > 0 && (
                    <span className="ex-filter-badge">{activeFilterCount}</span>
                  )}
                </button>
                {filterOpen && (
                  <div className="ex-filter-popover" role="dialog" aria-label="筛选条件">
                    <div className="ex-field">
                      <span>来源</span>
                      <div className="dt-segmented">
                        <button
                          type="button"
                          className={`dt-seg-btn${originTab === 'user' ? ' is-active' : ''}`}
                          onClick={() => setOriginTab('user')}
                        >
                          我的
                        </button>
                        <button
                          type="button"
                          className={`dt-seg-btn${originTab === 'builtin' ? ' is-active' : ''}`}
                          onClick={() => setOriginTab('builtin')}
                        >
                          工具自带 ({builtinItems.length})
                        </button>
                      </div>
                    </div>
                    <label className="ex-field">
                      <span>用途分类</span>
                      <select
                        className="ex-select"
                        value={categoryFilter}
                        onChange={(e) => setCategoryFilter(e.target.value as CapabilityCategoryId | 'all')}
                      >
                        <option value="all">全部分类</option>
                        {CAPABILITY_CATEGORIES.map((cat) => (
                          <option key={cat.id} value={cat.id}>
                            {cat.label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="ex-field">
                      <span>状态</span>
                      <select
                        className="ex-select"
                        value={statusFilter}
                        onChange={(e) => setStatusFilter(e.target.value as CapabilityStatusFilter)}
                      >
                        <option value="all">全部状态</option>
                        <option value="installed">已添加</option>
                        {isScopedAgent && <option value="available_elsewhere">可从其他工具添加</option>}
                        <option value="library_only">仅本机库</option>
                        {attentionCount > 0 && <option value="attention">待处理 ({attentionCount})</option>}
                        {diffCount > 0 && <option value="diff">配置不同 ({diffCount})</option>}
                      </select>
                    </label>
                    {activeFilterCount > 0 && (
                      <button
                        type="button"
                        className="dt-btn-ghost ex-mini-btn"
                        style={{ alignSelf: 'flex-end' }}
                        onClick={() => {
                          setOriginTab('user');
                          setCategoryFilter('all');
                          setStatusFilter('all');
                        }}
                      >
                        重置筛选
                      </button>
                    )}
                  </div>
                )}
              </div>

              <select
                className="ex-select ex-no-shrink"
                aria-label="排序方式"
                value={sortOrder}
                onChange={(e) => setSortOrder(e.target.value as CapabilitySortOrder)}
              >
                <option value="recommended">{query.trim() ? '按相关性排序' : '默认推荐'}</option>
                <option value="platforms">覆盖工具最多</option>
                <option value="name">按名称 A–Z</option>
              </select>
            </div>

            {originTab === 'builtin' && (
              <div className="ex-origin-note">
                这里集中存放 AI 工具内置、插件缓存或工作台自带的只读内容，不混入「我的」列表。如需在其他工具中使用，点击右侧「添加到其他工具」即可。
              </div>
            )}

            {/* Cross-page Mixed Batch Bar */}
            {checkedItems.length > 0 && (
              <div className="ex-batch-bar">
                <span>
                  已选 {checkedItems.length} 项（跨页选择已保留 ·{' '}
                  {checkedItems.filter((i) => i.kind === 'skills').length} 技能 /{' '}
                  {checkedItems.filter((i) => i.kind === 'mcp').length} MCP）
                </span>
                <div className="ex-inline-actions">
                  <button
                    type="button"
                    className="dt-btn-primary ex-mini-btn"
                    disabled={busy}
                    onClick={() => {
                      clearDialogErrors();
                      setModal({ type: 'deploy', items: checkedItems, replace: false });
                    }}
                  >
                    <Send size={12} />
                    <span>添加到其他工具</span>
                  </button>
                  <button
                    type="button"
                    className="dt-btn-ghost ex-mini-btn"
                    onClick={() => setCheckedUids([])}
                  >
                    清空选择
                  </button>
                </div>
              </div>
            )}

            {/* Main List / Empty / Zero-Result States */}
            {!hasLoadedOnce && reading ? (
              <div className="dt-group">
                <div className="dt-row ex-empty-state">
                  <RefreshCw size={16} className="ex-spin" />
                  <span>正在扫描本机技能与 MCP 服务…</span>
                </div>
              </div>
            ) : userItems.length === 0 && builtinItems.length === 0 ? (
              /* Scene D: Empty machine */
              <div className="ex-empty-cards">
                <button
                  type="button"
                  className="ex-empty-card"
                  onClick={() => {
                    clearDialogErrors();
                    setModal({ type: 'skills', initialTab: 'local' });
                  }}
                >
                  <Blocks size={20} />
                  <strong>导入技能</strong>
                  <span>教 AI 按固定方法做事，例如「按检查清单审查本地代码改动」。</span>
                </button>
                <button
                  type="button"
                  className="ex-empty-card"
                  onClick={() => {
                    clearDialogErrors();
                    setModal({ type: 'mcp', editor: { create: true } });
                  }}
                >
                  <PlugZap size={20} />
                  <strong>连接 MCP 服务</strong>
                  <span>让 AI 读取或操作外部工具，例如「读取指定 GitHub PR 的改动」。</span>
                </button>
              </div>
            ) : isScopedAgent &&
              !query.trim() &&
              originTab === 'user' &&
              statusFilter === 'all' &&
              scopedPool.length === 0 ? (
              /* Scene D: New empty AI tool with reusable items elsewhere */
              <div className="dt-group">
                <div className="dt-row ex-empty-state">
                  <Download size={22} className="ex-empty-icon" />
                  <div>
                    <strong>{selectedAgentLabel} 还没有添加任何技能或 MCP</strong>
                    <p>
                      {otherAgentSources.length > 0
                        ? `可直接从 ${otherAgentSources.map((s) => `${s.label}（${s.count}）`).join('、')} 挑选复用，跳过已共享项目并保留原有差异。`
                        : '可以从本机导入技能或连接 MCP 服务开始。'}
                    </p>
                  </div>
                  <div className="ex-inline-actions">
                    {otherAgentSources.length > 0 ? (
                      <button
                        type="button"
                        className="dt-btn-primary"
                        onClick={() => {
                          clearDialogErrors();
                          setModal({ type: 'import_from_agent' });
                        }}
                      >
                        <Download size={13} />
                        <span>从其他工具添加</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="dt-btn-primary"
                        onClick={() => {
                          clearDialogErrors();
                          setModal({ type: 'skills', initialTab: 'local' });
                        }}
                      >
                        <Plus size={13} />
                        <span>导入技能</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ) : filteredItems.length === 0 ? (
              /* Scene D: Zero search hits */
              <div className="dt-group">
                <div className="dt-row ex-empty-state">
                  <Search size={20} className="ex-empty-icon" />
                  <div>
                    <strong>
                      {query.trim()
                        ? `本地未找到与「${query.trim()}」直接匹配的能力（0 条）`
                        : '当前筛选条件下没有条目'}
                    </strong>
                    <p>
                      你可以清除筛选、查看全部工具、从文件导入，或手动去外部市场搜索（发送关键词前会再次提示）。
                    </p>
                    {suggestions.length > 0 && (
                      <div className="ex-suggest-row">
                        <span>想改搜相关词吗？</span>
                        {suggestions.map((sug) => (
                          <button
                            key={sug}
                            type="button"
                            className="ex-cat-chip"
                            onClick={() => setQuery(sug)}
                          >
                            改搜「{sug}」
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="ex-inline-actions">
                    {query.trim() && (
                      <button type="button" className="dt-btn" onClick={() => setQuery('')}>
                        清空搜索
                      </button>
                    )}
                    {isScopedAgent && (
                      <button
                        type="button"
                        className="dt-btn"
                        onClick={() => setSelectedAgent('all')}
                      >
                        查看全部工具
                      </button>
                    )}
                    <button
                      type="button"
                      className="dt-btn"
                      onClick={() => {
                        clearDialogErrors();
                        setModal({ type: 'skills', initialTab: 'local' });
                      }}
                    >
                      从文件导入
                    </button>
                    {query.trim() && (
                      <button
                        type="button"
                        className="dt-btn-primary"
                        onClick={() => {
                          clearDialogErrors();
                          setModal({
                            type: 'skills',
                            initialTab: 'market',
                            initialQuery: query.trim(),
                          });
                        }}
                      >
                        去市场搜索「{query.trim()}」
                      </button>
                    )}
                    {!query.trim() && (
                      <button type="button" className="dt-btn" onClick={resetFilters}>
                        重置筛选
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ) : (
              <>
                {groupedDisplay.map((group) => (
                  <section key={group.key} className="dt-section">
                    <div className="dt-section-head">
                      {group.isFirst ? (
                        <label className="ex-select-all">
                          <input
                            type="checkbox"
                            className="ex-checkbox"
                            checked={
                              displayedItems.length > 0 &&
                              displayedItems.every((i) => checkedUids.includes(i.uid))
                            }
                            onChange={toggleSelectPage}
                          />
                          <span className="dt-section-label">{group.label}</span>
                        </label>
                      ) : (
                        <span className="dt-section-label">{group.label}</span>
                      )}
                      {group.isFirst && (
                        <span className="dt-row-desc">
                          点击条目查看怎么用、可复制示例与各工具状态
                        </span>
                      )}
                    </div>

                    <div className="dt-group ex-list">
                      {group.items.map((item) => {
                        const checked = checkedUids.includes(item.uid);
                        const isMcp = item.kind === 'mcp';
                        const preview = item.mcpPreview;
                        const RowIcon = item.row.entry.isBuiltin
                          ? PlugZap
                          : preview?.kind === 'local_cmd'
                            ? Terminal
                            : preview?.kind === 'local_http'
                              ? Server
                              : preview?.kind === 'remote_http'
                                ? Globe2
                                : FileCode2;

                        const statusToneClass =
                          item.status.tone === 'safe'
                            ? 'is-safe'
                            : item.status.tone === 'info'
                              ? 'is-info'
                              : item.status.tone === 'warn'
                                ? 'is-warn'
                                : item.status.tone === 'err'
                                  ? 'is-err'
                                  : 'is-muted';

                        const globalCoverageLine = !isScopedAgent
                          ? item.coveredClients.length > 0
                            ? `${item.coveredClients.map((c) => c.displayName).slice(0, 3).join('、')}${
                                item.coveredClients.length > 3
                                  ? ` 等 ${item.coveredClients.length} 个客户端`
                                  : ''
                              }${item.isSharedInScope ? ' · 共用一份' : ''}`
                            : item.row.entry.inLibrary
                              ? '仅本机库 · 尚未添加到任何 AI'
                              : ''
                          : '';

                        const isGlobalSearchInstalled =
                          !isScopedAgent && query.trim().length > 0 && item.row.activeCount > 0;
                        const isUnverifiedMcpHere =
                          isMcp &&
                          (item.status.kind === 'configured_unverified' ||
                            item.status.kind === 'needs_auth');

                        const primaryLabel = item.status.needsAttention
                          ? item.status.nextActionLabel || '去处理'
                          : isScopedAgent
                            ? item.isActiveInScope
                              ? isUnverifiedMcpHere
                                ? '查看验证步骤'
                                : '看用法'
                              : `预览添加至 ${defaultScopedClientLabel}`
                            : isGlobalSearchInstalled
                              ? isUnverifiedMcpHere
                                ? '查看验证步骤'
                                : '看用法'
                              : item.status.kind === 'library_only'
                                ? '选择工具'
                                : '添加到其他工具';

                        const isPrimaryAccent =
                          item.status.needsAttention ||
                          (isScopedAgent && !item.isActiveInScope) ||
                          item.status.kind === 'library_only';

                        return (
                          <div
                            key={item.uid}
                            className={`ex-item${checked ? ' is-checked' : ''}${
                              !query.trim() && isScopedAgent && !item.isActiveInScope && !item.status.needsAttention
                                ? ' is-inactive'
                                : ''
                            }`}
                          >
                            <input
                              type="checkbox"
                              className="ex-checkbox"
                              checked={checked}
                              aria-label={`选择 ${item.displayTitle}`}
                              onChange={() => toggleChecked(item.uid)}
                            />

                            <button
                              type="button"
                              className="ex-item-main"
                              onClick={() => setDrawerUid(item.uid)}
                            >
                              <span className="ex-item-icon">
                                <RowIcon size={16} />
                              </span>
                              <div className="ex-item-info">
                                {/* Line 1: Purpose title + original name + type + concise honest status */}
                                <div className="ex-title-line">
                                  {item.pinned && (
                                    <Pin size={11} className="ex-pin-icon" aria-label="已置顶" />
                                  )}
                                  <strong className="ex-item-title">{item.displayTitle}</strong>
                                  {item.zhTitle && item.zhTitle !== item.rawName && (
                                    <span className="ex-raw-name">{item.rawName}</span>
                                  )}
                                  <span className="dt-tag">{isMcp ? 'MCP' : '技能'}</span>
                                  <span className={`ex-pill ${statusToneClass}`}>
                                    {item.status.label}
                                  </span>
                                  {item.origin === 'builtin' && item.builtinSourceLabel && (
                                    <span className="dt-tag">{item.builtinSourceLabel}</span>
                                  )}
                                  {item.hasMeaningfulDiff && (
                                    <span className="ex-pill is-warn">配置不同</span>
                                  )}
                                </div>

                                {/* Line 2: One-sentence purpose + concise coverage */}
                                <span className="ex-item-sub" title={item.summary}>
                                  {item.summary}
                                  {globalCoverageLine && (
                                    <span className="ex-sub-meta"> · {globalCoverageLine}</span>
                                  )}
                                </span>
                              </div>
                            </button>

                            {/* Right: AT MOST ONE primary action */}
                            <div className="ex-item-right">
                              <button
                                type="button"
                                className={
                                  isPrimaryAccent
                                    ? 'dt-btn-primary ex-mini-btn'
                                    : 'dt-btn ex-mini-btn'
                                }
                                disabled={busy}
                                onClick={() => handlePrimaryAction(item)}
                              >
                                {primaryLabel}
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                ))}

                {totalPages > 1 && (
                  <div className="ex-pager">
                    <span className="dt-row-desc">
                      第 {safePage * PAGE_SIZE + 1}–
                      {Math.min((safePage + 1) * PAGE_SIZE, filteredItems.length)} 条，共{' '}
                      {filteredItems.length} 条
                    </span>
                    <div className="ex-inline-actions">
                      <button
                        type="button"
                        className="dt-btn ex-mini-btn"
                        disabled={safePage === 0}
                        onClick={() => setPage((p) => Math.max(0, p - 1))}
                      >
                        <ChevronLeft size={13} />
                        <span>上一页</span>
                      </button>
                      <span className="dt-row-desc">
                        {safePage + 1} / {totalPages}
                      </span>
                      <button
                        type="button"
                        className="dt-btn ex-mini-btn"
                        disabled={safePage + 1 >= totalPages}
                        onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
                      >
                        <span>下一页</span>
                        <ChevronRight size={13} />
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}
          </>
        )}
      </div>

      {/* Detail Drawer (usage-first) */}
      <ExtensionDetailDrawer
        item={drawerItem}
        targets={allTargetsMerged}
        columns={columns}
        scopedAgentId={isScopedAgent ? selectedAgent : undefined}
        scopedAgentLabel={isScopedAgent ? selectedAgentLabel : undefined}
        busy={busy}
        saveKind={saveKind}
        onClose={() => setDrawerUid(null)}
        onEditMcp={(editor) => {
          clearDialogErrors();
          setModal({ type: 'mcp', editor });
        }}
        onRequestRemove={(kind, row, site) => {
          clearDialogErrors();
          setModal({ type: 'remove', kind, row, site });
        }}
        onOpenDeploy={(deployItems, replace, sourceTargetId) => {
          clearDialogErrors();
          setModal({ type: 'deploy', items: deployItems, replace, sourceTargetId });
        }}
        onJumpAgent={(pid) => {
          setDrawerUid(null);
          setSelectedAgent(pid as PlatformId);
        }}
        onNotice={showNotice}
      />

      {/* Modals */}
      {modal?.type === 'mcp' && (
        <NativeMcpEditorModal
          editor={modal.editor}
          targets={mcpTargets}
          columns={columns}
          busy={mcpInv.busy}
          error={mcpInv.dialogError}
          clearError={mcpInv.clearDialogError}
          save={mcpInv.save}
          onClose={closeModal}
        />
      )}

      {modal?.type === 'skills' && (
        <NativeSkillImportModal
          initialTab={modal.initialTab}
          initialQuery={modal.initialQuery}
          busy={skillsInv.busy}
          error={skillsInv.dialogError}
          clearError={skillsInv.clearDialogError}
          save={skillsInv.save}
          onClose={closeModal}
        />
      )}

      {modal?.type === 'import_from_agent' && isScopedAgent && (
        <ImportFromAgentModal
          destAgentId={selectedAgent}
          destAgentLabel={selectedAgentLabel}
          allItems={allItems}
          allMcpTargets={mcpTargets}
          allSkillTargets={skillTargets}
          allMcpRows={mcpRows}
          allSkillRows={skillRows}
          columns={columns}
          busy={busy}
          error={activeDialogError}
          saveKind={saveKind}
          onRefreshBoth={refreshBoth}
          onOpenUsage={(uid) => setDrawerUid(uid)}
          onClose={closeModal}
        />
      )}

      {modal?.type === 'deploy' && (
        <NativeDeployModal
          items={modal.items}
          allItems={allItems}
          initialTargetIds={modal.preselectCurrent ? scopedPreselectIds : []}
          replace={modal.replace}
          sourceTargetId={modal.sourceTargetId}
          allMcpTargets={mcpTargets}
          allSkillTargets={skillTargets}
          allMcpRows={mcpRows}
          allSkillRows={skillRows}
          columns={columns}
          busy={busy}
          error={activeDialogError}
          saveKind={saveKind}
          onRefreshBoth={refreshBoth}
          onOpenUsage={(uid) => setDrawerUid(uid)}
          onClose={closeModal}
          onApplied={() => setCheckedUids([])}
        />
      )}

      {modal?.type === 'remove' && (
        <NativeRemoveConfirmModal
          kind={modal.kind}
          row={modal.row}
          site={modal.site}
          targets={modal.kind === 'mcp' ? mcpTargets : skillTargets}
          columns={columns}
          busy={modal.kind === 'mcp' ? mcpInv.busy : skillsInv.busy}
          error={modal.kind === 'mcp' ? mcpInv.dialogError : skillsInv.dialogError}
          save={modal.kind === 'mcp' ? mcpInv.save : skillsInv.save}
          onClose={closeModal}
        />
      )}
    </div>
  );
}
