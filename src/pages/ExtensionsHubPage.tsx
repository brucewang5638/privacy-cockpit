import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  ArrowLeft,
  Blocks,
  Check,
  ChevronLeft,
  ChevronRight,
  FileCode2,
  FolderOpen,
  Globe2,
  PlugZap,
  Plus,
  Power,
  Puzzle,
  RefreshCw,
  Search,
  Send,
  Server,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import type { PlatformId } from '../types/platform';
import { getPlatformLabel, renderPlatformIcon } from '../utils/platformMeta';
import { isTauriRuntime } from '../services/privacyShieldService';
import { openAgentDataPath } from '../services/dataManagerService';
import * as api from '../services/clientExtensionsService';
import { useAgentTreeStore } from '../stores/useAgentTreeStore';
import { useExtensionCoverage } from '../services/extensionCoverageService';
import { useSideNavEntries } from '../components/layout/useSideNavEntries';
import { useInventory } from '../components/client-extensions/useInventory';
import { reloadQueues, useReloadNotices } from '../components/client-extensions/reloadStore';
import {
  buildPlan,
  byPlatform,
  menuOrder,
  rowsFor,
  unknownServer,
  type Kind,
  type Row,
  type SkillOrder,
  type Target,
} from '../components/client-extensions/matrix';
import { targetName, targetPath } from '../components/client-extensions/Elements';
import {
  classifyExtensionOrigin,
  cleanDisplayPath,
  computeExtensionsKpis,
  filterExtensionRows,
  filterTargetsForAgent,
  getBuiltinSourceLabel,
  getMcpEndpointPreview,
  getRowAgentChips,
  getRowOtherAgentChips,
  isRowActiveInTargets,
  parentDirOf,
  sortExtensionRows,
  splitRowsByScopedStatus,
  type ExtensionOrigin,
  type ExtensionStatusFilter,
  type ExtensionTransportFilter,
} from '../components/extensions/extensionsModel';
import { ExtensionDetailDrawer } from '../components/extensions/ExtensionDetailDrawer';
import {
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
  | { type: 'skills' }
  | { type: 'deploy'; rows: Row[]; replace?: boolean; sourceTargetId?: string }
  | { type: 'remove'; row: Row; site: Target | null };

const EMPTY_TARGETS: Target[] = [];
const PAGE_SIZE = 30;

export function ExtensionsHubPage({ initialKind = 'mcp' }: { initialKind?: Kind }) {
  const { t } = useTranslation();
  const inTauri = isTauriRuntime();
  const [kind, setKind] = useState<Kind>(initialKind);
  const [originTab, setOriginTab] = useState<ExtensionOrigin>('user');
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<ExtensionStatusFilter>('all');
  const [transportFilter, setTransportFilter] = useState<ExtensionTransportFilter>('all');
  const [skillOrder, setSkillOrder] = useState<SkillOrder>('platforms');
  const [page, setPage] = useState(0);
  const [checkedIds, setCheckedIds] = useState<string[]>([]);
  const [drawerRowId, setDrawerRowId] = useState<string | null>(null);
  const [showScopedPaths, setShowScopedPaths] = useState(false);
  const [modal, setModal] = useState<ActiveModal | null>(null);
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);

  const selectedAgent = useAgentTreeStore((s) => s.selectedAgent);
  const setSelectedAgent = useAgentTreeStore((s) => s.setSelectedAgent);
  const coverage = useExtensionCoverage();
  const { sidebarMenuEntries, moreMenuEntries } = useSideNavEntries();

  const { data, reading, busy, error, dialogError, refresh, save, clearDialogError, clearError } =
    useInventory(kind);
  const reloadNotices = useReloadNotices((s) => s[kind]);

  const isMcp = kind === 'mcp';
  const isScopedAgent = selectedAgent !== 'all';

  useEffect(() => {
    setOriginTab('user');
    setCheckedIds([]);
    setDrawerRowId(null);
    setShowScopedPaths(false);
    setTransportFilter('all');
    setStatusFilter('all');
    setPage(0);
  }, [kind, selectedAgent]);

  useEffect(() => {
    setPage(0);
  }, [originTab, query, statusFilter, transportFilter, skillOrder]);

  useEffect(() => {
    setKind(initialKind);
  }, [initialKind]);

  const allTargets = data?.targets ?? EMPTY_TARGETS;
  const columns = useMemo(
    () =>
      byPlatform(allTargets, kind, menuOrder(sidebarMenuEntries, moreMenuEntries)).map((col) =>
        col.key === 'plugin_cache' ? { ...col, title: '插件自带缓存' } : col,
      ),
    [allTargets, kind, sidebarMenuEntries, moreMenuEntries],
  );

  const rawRows = useMemo(() => rowsFor(data, isMcp ? 'name' : skillOrder), [data, isMcp, skillOrder]);

  const { userRows, builtinRows } = useMemo(() => {
    const user: Row[] = [];
    const builtin: Row[] = [];
    for (const row of rawRows) {
      if (classifyExtensionOrigin(row, allTargets, kind) === 'user') {
        user.push(row);
      } else {
        builtin.push(row);
      }
    }
    return {
      userRows: sortExtensionRows(user, kind, skillOrder),
      builtinRows: sortExtensionRows(builtin, kind, skillOrder),
    };
  }, [rawRows, allTargets, kind, skillOrder]);

  const activeOriginRows = originTab === 'user' ? userRows : builtinRows;

  const scopedTargets = useMemo(
    () => filterTargetsForAgent(allTargets, selectedAgent, kind),
    [allTargets, selectedAgent, kind],
  );

  const kpis = useMemo(
    () =>
      computeExtensionsKpis({
        kind,
        userRows,
        builtinRows,
        allTargets,
        scopedTargets,
        isScopedAgent,
      }),
    [kind, userRows, builtinRows, allTargets, scopedTargets, isScopedAgent],
  );

  const filteredRows = useMemo(
    () =>
      filterExtensionRows({
        rows: activeOriginRows,
        query,
        statusFilter: originTab === 'builtin' ? 'all' : statusFilter,
        transportFilter: isMcp ? transportFilter : 'all',
        scopedTargets: isScopedAgent ? scopedTargets : null,
      }),
    [activeOriginRows, originTab, query, statusFilter, transportFilter, isMcp, isScopedAgent, scopedTargets],
  );

  const scopedSplit = useMemo(
    () =>
      isScopedAgent && statusFilter === 'all' && originTab === 'user'
        ? splitRowsByScopedStatus(filteredRows, scopedTargets)
        : null,
    [isScopedAgent, statusFilter, originTab, filteredRows, scopedTargets],
  );

  const orderedRows = useMemo(
    () =>
      scopedSplit
        ? [...scopedSplit.activeInScope, ...scopedSplit.inactiveInScope]
        : filteredRows,
    [scopedSplit, filteredRows],
  );

  const totalPages = Math.max(1, Math.ceil(orderedRows.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages - 1);
  const displayedRows = useMemo(
    () => orderedRows.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE),
    [orderedRows, safePage],
  );

  const displayedActiveSet = useMemo(() => {
    if (!scopedSplit) return null;
    return new Set(scopedSplit.activeInScope.map((r) => r.id));
  }, [scopedSplit]);

  const displayedGroups = useMemo(() => {
    if (!scopedSplit || !displayedActiveSet) {
      return [
        {
          key: 'all',
          label:
            originTab === 'builtin'
              ? `工具自带（${filteredRows.length}）`
              : isScopedAgent
                ? `${getPlatformLabel(selectedAgent, t)}（${filteredRows.length}）`
                : `我的列表（${filteredRows.length}）`,
          rows: displayedRows,
          isFirst: true,
        },
      ];
    }
    const agentLabel = selectedAgent !== 'all' ? getPlatformLabel(selectedAgent, t) : '';
    const activeRows = displayedRows.filter((r) => displayedActiveSet.has(r.id));
    const inactiveRows = displayedRows.filter((r) => !displayedActiveSet.has(r.id));
    const groups: Array<{
      key: string;
      label: string;
      rows: Row[];
      isFirst: boolean;
    }> = [];
    if (activeRows.length > 0) {
      groups.push({
        key: 'active',
        label: `${agentLabel} ${isMcp ? '已开启' : '已安装'}（${scopedSplit.activeInScope.length}）`,
        rows: activeRows,
        isFirst: true,
      });
    }
    if (inactiveRows.length > 0) {
      groups.push({
        key: 'inactive',
        label: `${agentLabel} ${isMcp ? '未开启' : '未安装'}（${scopedSplit.inactiveInScope.length}）`,
        rows: inactiveRows,
        isFirst: groups.length === 0,
      });
    }
    return groups;
  }, [
    scopedSplit,
    displayedActiveSet,
    displayedRows,
    originTab,
    filteredRows.length,
    isScopedAgent,
    selectedAgent,
    t,
    isMcp,
  ]);

  const drawerRow = useMemo(
    () => (drawerRowId ? rawRows.find((r) => r.id === drawerRowId) ?? null : null),
    [drawerRowId, rawRows],
  );

  const selectedRows = useMemo(() => {
    const idSet = new Set(checkedIds);
    return filteredRows.filter((r) => idSet.has(r.id));
  }, [checkedIds, filteredRows]);

  const activeCoverage =
    selectedAgent !== 'all' ? coverage.byAgent[selectedAgent] : undefined;

  const mcpCount = coverage.mcpTotal || (isMcp ? userRows.length : 0);
  const skillsCount = coverage.skillsTotal || (!isMcp ? userRows.length : 0);

  const showNotice = useCallback((text: string, isErr = false) => {
    setNotice({ text, error: isErr });
  }, []);

  const handleOpenAdd = () => {
    clearDialogError();
    setModal(isMcp ? { type: 'mcp', editor: { create: true } } : { type: 'skills' });
  };

  const handleRefresh = () => {
    setNotice(null);
    void refresh();
    coverage.reload();
  };

  const handleQuickEnable = async (row: Row, site: Target) => {
    const plan = buildPlan([row], [site], new Map(), false);
    if (plan.shared.length || plan.missing.length || plan.unavailable) {
      clearDialogError();
      setModal({ type: 'deploy', rows: [row], replace: false });
      return;
    }
    await save(() => (isMcp ? api.syncMcp(plan.mcp) : api.syncSkill(plan.skills)));
  };

  const handleOpenTargetDir = async (rawPath: string | null | undefined) => {
    const dir = parentDirOf(rawPath);
    if (!dir) return;
    try {
      await openAgentDataPath(dir);
    } catch (err) {
      showNotice(`无法打开目录：${err instanceof Error ? err.message : String(err)}`, true);
    }
  };

  const toggleChecked = (id: string) => {
    setCheckedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const toggleSelectAll = () => {
    if (selectedRows.length === displayedRows.length && displayedRows.length > 0) {
      setCheckedIds([]);
    } else {
      setCheckedIds(displayedRows.map((r) => r.id));
    }
  };

  const resetFilters = () => {
    setQuery('');
    setStatusFilter('all');
    setTransportFilter('all');
  };

  const closeModal = () => {
    clearDialogError();
    setModal(null);
  };

  const hasReloadBanner = reloadNotices.size > 0;
  const reloadFailed = [...reloadNotices.values()].some((arr) =>
    arr.some((x) => x.state === 'failed'),
  );

  return (
    <div className="dt-page">
      {/* Native 46px Window Toolbar */}
      <header className="dt-toolbar">
        <div className="dt-toolbar-left">
          {isScopedAgent ? (
            <button
              type="button"
              className="dt-btn dt-btn-icon"
              title="返回全部"
              aria-label="返回全部"
              onClick={() => setSelectedAgent('all')}
            >
              <ArrowLeft size={14} />
            </button>
          ) : (
            <Puzzle size={15} aria-hidden="true" />
          )}
          {isScopedAgent && renderPlatformIcon(selectedAgent, 16)}
          <h1 className="dt-toolbar-title">
            {isScopedAgent
              ? `${getPlatformLabel(selectedAgent, t)} · 技能与 MCP`
              : '技能与 MCP'}
          </h1>
          <span className="dt-tag">
            {isScopedAgent && activeCoverage
              ? `${activeCoverage.mcpInstalled} 个 MCP · ${activeCoverage.skillsInstalled} 个技能`
              : `${mcpCount} 个 MCP · ${skillsCount} 个技能`}
          </span>
          <Eli5Tip text="MCP 是给 AI 用的外接工具，Skills 是给 AI 看的操作说明书。默认只显示你自己安装或启用的内容，工具内置与插件自带的单独放在「工具自带」里。" />
        </div>

        <div className="dt-toolbar-right">
          <button
            type="button"
            className="dt-btn"
            disabled={!inTauri || reading || busy}
            onClick={handleRefresh}
          >
            <RefreshCw size={13} className={reading ? 'ex-spin' : undefined} />
            <span>{reading ? '读取中…' : '刷新'}</span>
          </button>
          <button
            type="button"
            className="dt-btn-primary"
            disabled={!inTauri || busy}
            onClick={handleOpenAdd}
          >
            <Plus size={13} />
            <span>{isMcp ? '添加工具 (MCP)' : '添加技能'}</span>
          </button>
        </div>
      </header>

      {/* Native Underline Sub-Tab Bar */}
      <nav className="ex-tabs" aria-label="扩展类型">
        <button
          type="button"
          className={`ex-tab-btn${isMcp ? ' is-active' : ''}`}
          aria-current={isMcp ? 'page' : undefined}
          onClick={() => setKind('mcp')}
        >
          <PlugZap size={13} />
          <span>MCP 服务</span>
          {mcpCount > 0 && <span className="dt-tag">{mcpCount}</span>}
        </button>
        <button
          type="button"
          className={`ex-tab-btn${!isMcp ? ' is-active' : ''}`}
          aria-current={!isMcp ? 'page' : undefined}
          onClick={() => setKind('skills')}
        >
          <Blocks size={13} />
          <span>Skills 技能</span>
          {skillsCount > 0 && <span className="dt-tag">{skillsCount}</span>}
        </button>
      </nav>

      {/* Native Scrollable Content Body */}
      <div className="dt-body">
        {(notice || error) && (
          <div
            className={`dt-notice${notice?.error || error ? ' is-error' : ''}`}
            role="status"
          >
            <span>{notice?.text || error}</span>
            <button
              type="button"
              className="dt-btn-ghost dt-btn-icon"
              aria-label="关闭提示"
              onClick={() => {
                setNotice(null);
                clearError();
              }}
            >
              <X size={13} />
            </button>
          </div>
        )}

        {hasReloadBanner && (
          <div className={`dt-notice${reloadFailed ? ' is-error' : ''}`} role="status">
            <span>
              {reloadFailed
                ? '配置已保存，但部分客户端自动刷新失败，重启对应软件即可生效。'
                : '配置已保存，已通知相关 AI 工具刷新（不支持热刷新的工具重启后生效）。'}
            </span>
            <div className="ex-inline-actions">
              {reloadFailed && (
                <button
                  type="button"
                  className="dt-btn ex-mini-btn"
                  onClick={reloadQueues[kind].retry}
                >
                  重试
                </button>
              )}
              <button
                type="button"
                className="dt-btn-ghost dt-btn-icon"
                aria-label="关闭提示"
                onClick={reloadQueues[kind].dismiss}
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
                <strong>浏览器预览模式无法读取本机 MCP 与 Skills 配置</strong>
                <p>请在桌面端打开本页，查看真实的本机配置与开关状态。</p>
              </div>
            </div>
          </div>
        ) : (
          <>
            {/* 4-Cell Native Hairline KPI Strip (clean user counts only) */}
            <section className="dt-kpi-strip" aria-label="概览统计">
              <div className="dt-kpi-cell">
                <span className="dt-kpi-label">
                  {isMcp ? '我的 MCP 服务' : '我的技能'}
                </span>
                <span className="dt-kpi-value">{kpis.total}</span>
                <span className="dt-kpi-sub">仅统计你安装或启用的内容</span>
              </div>

              <div className="dt-kpi-cell">
                <span className="dt-kpi-label">
                  {isScopedAgent
                    ? isMcp
                      ? '当前工具已开启'
                      : '当前工具已安装'
                    : isMcp
                      ? '已开启'
                      : '已安装'}
                </span>
                <span
                  className="dt-kpi-value"
                  style={{ color: kpis.activeCount > 0 ? 'var(--dt-ok)' : undefined }}
                >
                  {kpis.activeCount}
                </span>
                <span className="dt-kpi-sub">
                  已接入 {kpis.detectedTargetCount} 个 AI 工具
                </span>
              </div>

              {isMcp ? (
                <div className="dt-kpi-cell">
                  <span className="dt-kpi-label">联网服务</span>
                  <span className="dt-kpi-value">{kpis.remoteCount}</span>
                  <span className="dt-kpi-sub">仅统计连接外网的服务（不含本机端口）</span>
                </div>
              ) : (
                <button
                  type="button"
                  className={`dt-kpi-cell ex-kpi-btn${originTab === 'builtin' ? ' is-active-info' : ''}`}
                  onClick={() => setOriginTab((p) => (p === 'builtin' ? 'user' : 'builtin'))}
                >
                  <span className="dt-kpi-label">工具自带</span>
                  <span className="dt-kpi-value">{kpis.builtinCount}</span>
                  <span className="dt-kpi-sub">
                    {originTab === 'builtin' ? '点击切回「我的」' : '内置与插件自带，点击查看'}
                  </span>
                </button>
              )}

              <button
                type="button"
                className={`dt-kpi-cell ex-kpi-btn${statusFilter === 'diff' ? ' is-active' : ''}`}
                onClick={() => {
                  setOriginTab('user');
                  setStatusFilter((prev) => (prev === 'diff' ? 'all' : 'diff'));
                }}
              >
                <span className="dt-kpi-label">
                  {isMcp ? '多端不一致' : '内容不一致'}
                </span>
                <span
                  className="dt-kpi-value"
                  style={{ color: kpis.diffCount > 0 ? 'var(--dt-warn)' : undefined }}
                >
                  {kpis.diffCount}
                </span>
                <span className="dt-kpi-sub">
                  {kpis.diffCount > 0 ? '点击查看并统一配置' : '各工具配置保持一致'}
                </span>
              </button>
            </section>

            {/* Scoped Agent Config Paths (collapsible) */}
            {isScopedAgent && scopedTargets.length > 0 && (
              <section className="dt-section">
                <div className="dt-section-head">
                  <h2 className="dt-section-label">
                    {getPlatformLabel(selectedAgent, t)} 配置文件位置（{scopedTargets.length}）
                  </h2>
                  <button
                    type="button"
                    className="dt-btn-ghost ex-mini-btn"
                    onClick={() => setShowScopedPaths((v) => !v)}
                  >
                    <span>{showScopedPaths ? '收起配置文件路径' : '查看配置文件路径'}</span>
                  </button>
                </div>
                {showScopedPaths && (
                  <div className="dt-group">
                    {scopedTargets.map((site) => {
                      const rawPath = targetPath(site, kind);
                      const displayPath = cleanDisplayPath(rawPath);
                      const ro = isMcp ? site.mcpReadOnly : site.skillsReadOnly;
                      return (
                        <div key={site.targetId} className="dt-row">
                          <div className="dt-row-info">
                            <div className="ex-title-line">
                              <span className="dt-row-label">{targetName(site, columns)}</span>
                              {ro && <span className="dt-tag">只读</span>}
                              {!site.detected && <span className="dt-tag">未检测到</span>}
                            </div>
                            <span className="dt-row-mono" title={site.readError || displayPath}>
                              {site.readError || displayPath || '—'}
                            </span>
                          </div>
                          {rawPath && (
                            <button
                              type="button"
                              className="dt-btn ex-mini-btn"
                              onClick={() => void handleOpenTargetDir(rawPath)}
                            >
                              <FolderOpen size={12} />
                              <span>打开目录</span>
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            )}

            {/* Filter & Origin Bar */}
            <div className="ex-filter-bar">
              <div className="dt-segmented" role="tablist" aria-label="来源分类">
                <button
                  type="button"
                  role="tab"
                  aria-selected={originTab === 'user'}
                  className={`dt-seg-btn${originTab === 'user' ? ' is-active' : ''}`}
                  onClick={() => setOriginTab('user')}
                >
                  我的 {userRows.length}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={originTab === 'builtin'}
                  className={`dt-seg-btn${originTab === 'builtin' ? ' is-active' : ''}`}
                  onClick={() => setOriginTab('builtin')}
                >
                  工具自带 {builtinRows.length}
                </button>
              </div>

              <div className="ex-search-wrap">
                <Search size={13} className="ex-search-icon" aria-hidden="true" />
                <input
                  type="search"
                  className="ex-search-input"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={isMcp ? '搜索服务名、命令或网址…' : '搜索技能名或简介…'}
                  aria-label="搜索"
                />
              </div>

              {originTab === 'user' && (
                <div className="dt-segmented" role="tablist" aria-label="状态筛选">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={statusFilter === 'all'}
                    className={`dt-seg-btn${statusFilter === 'all' ? ' is-active' : ''}`}
                    onClick={() => setStatusFilter('all')}
                  >
                    全部
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={statusFilter === 'active'}
                    className={`dt-seg-btn${statusFilter === 'active' ? ' is-active' : ''}`}
                    onClick={() => setStatusFilter('active')}
                  >
                    {isMcp ? '已开启' : '已安装'}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={statusFilter === 'inactive'}
                    className={`dt-seg-btn${statusFilter === 'inactive' ? ' is-active' : ''}`}
                    onClick={() => setStatusFilter('inactive')}
                  >
                    {isMcp ? '未开启' : '未安装'}
                  </button>
                </div>
              )}

              {isMcp ? (
                <select
                  className="ex-select"
                  aria-label="按运行方式筛选"
                  value={transportFilter}
                  onChange={(e) => setTransportFilter(e.target.value as ExtensionTransportFilter)}
                >
                  <option value="all">全部方式</option>
                  <option value="local_cmd">本机程序</option>
                  <option value="local_http">本机服务</option>
                  <option value="remote_http">联网服务</option>
                </select>
              ) : (
                <select
                  className="ex-select"
                  aria-label="技能排序"
                  value={skillOrder}
                  onChange={(e) => setSkillOrder(e.target.value as SkillOrder)}
                >
                  <option value="platforms">常用优先</option>
                  <option value="installed">已安装优先</option>
                  <option value="name">按名称 A–Z</option>
                </select>
              )}

              {originTab === 'user' && kpis.diffCount > 0 && (
                <button
                  type="button"
                  className={`dt-btn ex-diff-btn${statusFilter === 'diff' ? ' is-active' : ''}`}
                  onClick={() =>
                    setStatusFilter((prev) => (prev === 'diff' ? 'all' : 'diff'))
                  }
                >
                  <AlertTriangle size={12} />
                  <span>不一致 {kpis.diffCount}</span>
                </button>
              )}
            </div>

            {originTab === 'builtin' && (
              <div className="ex-origin-note">
                这里集中存放 AI 工具内置、插件缓存或工作台自带的只读内容，默认不混入「我的」列表。如需给其他 AI 使用，点击右侧「同步到其他工具」即可。
              </div>
            )}

            {/* Batch Action Bar */}
            {selectedRows.length > 0 && (
              <div className="ex-batch-bar">
                <span>已选 {selectedRows.length} 项</span>
                <div className="ex-inline-actions">
                  <button
                    type="button"
                    className="dt-btn-primary ex-mini-btn"
                    disabled={busy}
                    onClick={() => {
                      clearDialogError();
                      setModal({ type: 'deploy', rows: selectedRows, replace: false });
                    }}
                  >
                    <Send size={12} />
                    <span>批量同步到其他工具</span>
                  </button>
                  <button
                    type="button"
                    className="dt-btn-ghost ex-mini-btn"
                    onClick={() => setCheckedIds([])}
                  >
                    取消选择
                  </button>
                </div>
              </div>
            )}

            {/* Main Native List */}
            {isScopedAgent && scopedTargets.length === 0 ? (
              <div className="dt-group">
                <div className="dt-row ex-empty-state">
                  <Puzzle size={22} className="ex-empty-icon" />
                  <div>
                    <strong>
                      暂未检测到 {getPlatformLabel(selectedAgent, t)} 的本地配置
                    </strong>
                    <p>请先安装并打开一次该客户端，再点击右上角「刷新」。</p>
                  </div>
                  <button
                    type="button"
                    className="dt-btn"
                    onClick={() => setSelectedAgent('all')}
                  >
                    返回全部
                  </button>
                </div>
              </div>
            ) : !data && reading ? (
              <div className="dt-group">
                <div className="dt-row ex-empty-state">
                  <RefreshCw size={16} className="ex-spin" />
                  <span>正在读取本机 {isMcp ? 'MCP 服务' : 'Skills 技能'} 配置…</span>
                </div>
              </div>
            ) : activeOriginRows.length === 0 ? (
              <div className="dt-group">
                <div className="dt-row ex-empty-state">
                  {isMcp ? (
                    <PlugZap size={22} className="ex-empty-icon" />
                  ) : (
                    <Blocks size={22} className="ex-empty-icon" />
                  )}
                  <div>
                    <strong>
                      {originTab === 'user'
                        ? `还没有你自己的 ${isMcp ? 'MCP 工具' : 'Skills 技能'}`
                        : '没有检测到工具自带或插件缓存项目'}
                    </strong>
                    <p>
                      {originTab === 'user'
                        ? '点击右上角按钮添加，或切到「工具自带」里同步到其他工具。'
                        : '当前所有项目都已在「我的」列表中管理。'}
                    </p>
                  </div>
                  {originTab === 'user' && (
                    <button type="button" className="dt-btn-primary" onClick={handleOpenAdd}>
                      <Plus size={13} />
                      <span>{isMcp ? '添加工具 (MCP)' : '添加技能'}</span>
                    </button>
                  )}
                </div>
              </div>
            ) : filteredRows.length === 0 ? (
              <div className="dt-group">
                <div className="dt-row ex-empty-state">
                  <Search size={20} className="ex-empty-icon" />
                  <div>
                    <strong>没有匹配当前筛选条件的条目</strong>
                    <p>试试更换搜索词或清空筛选条件。</p>
                  </div>
                  <button type="button" className="dt-btn" onClick={resetFilters}>
                    重置筛选
                  </button>
                </div>
              </div>
            ) : (
              <>
                {displayedGroups.map((group) => (
                  <section key={group.key} className="dt-section">
                    <div className="dt-section-head">
                      {group.isFirst ? (
                        <label className="ex-select-all">
                          <input
                            type="checkbox"
                            className="ex-checkbox"
                            checked={
                              selectedRows.length === displayedRows.length &&
                              displayedRows.length > 0
                            }
                            onChange={toggleSelectAll}
                          />
                          <span className="dt-section-label">{group.label}</span>
                        </label>
                      ) : (
                        <span className="dt-section-label">{group.label}</span>
                      )}
                      {group.isFirst && (
                        <span className="dt-row-desc">
                          {isMcp
                            ? '点击条目查看完整命令、联网情况与各 AI 状态'
                            : '点击条目查看技能说明书与各 AI 状态'}
                        </span>
                      )}
                    </div>

                    <div className="dt-group ex-list">
                      {group.rows.map((row) => {
                        const checked = checkedIds.includes(row.id);
                        const mcpEntry = 'serverId' in row.entry ? row.entry : null;
                        const preview = mcpEntry
                          ? getMcpEndpointPreview(mcpEntry.canonicalSpec)
                          : null;
                        const chips = !isScopedAgent
                          ? getRowAgentChips(row, allTargets)
                          : [];
                        const otherChips = isScopedAgent
                          ? getRowOtherAgentChips(row, allTargets, selectedAgent)
                          : [];
                        const activeHere = isScopedAgent
                          ? isRowActiveInTargets(row, scopedTargets)
                          : row.activeCount > 0;
                        const builtinLabel =
                          originTab === 'builtin'
                            ? getBuiltinSourceLabel(row, allTargets)
                            : '';
                        const RowIcon = row.entry.isBuiltin
                          ? PlugZap
                          : preview?.kind === 'local_cmd'
                            ? Terminal
                            : preview?.kind === 'local_http'
                              ? Server
                              : preview?.kind === 'remote_http'
                                ? Globe2
                                : FileCode2;

                        return (
                          <div
                            key={row.id}
                            className={`ex-item${checked ? ' is-checked' : ''}${!activeHere ? ' is-inactive' : ''}`}
                          >
                            <input
                              type="checkbox"
                              className="ex-checkbox"
                              checked={checked}
                              aria-label={`选择 ${row.title}`}
                              onChange={() => toggleChecked(row.id)}
                            />

                            <button
                              type="button"
                              className="ex-item-main"
                              onClick={() => setDrawerRowId(row.id)}
                            >
                              <span className="ex-item-icon">
                                <RowIcon size={16} />
                              </span>
                              <div className="ex-item-info">
                                <div className="ex-title-line">
                                  <strong className="ex-item-title">{row.title}</strong>
                                  {isScopedAgent && originTab === 'user' && (
                                    activeHere ? (
                                      <span className="ex-pill is-safe">
                                        ● {isMcp ? '已开启' : '已安装'}
                                      </span>
                                    ) : (
                                      <span className="ex-pill is-muted">
                                        {isMcp ? '未开启' : '未安装'}
                                      </span>
                                    )
                                  )}
                                  {preview && (
                                    <span
                                      className={`ex-pill ${
                                        preview.kind === 'remote_http'
                                          ? 'is-info'
                                          : preview.kind === 'local_http'
                                            ? 'is-local-svc'
                                            : 'is-safe'
                                      }`}
                                    >
                                      {preview.badge}
                                    </span>
                                  )}
                                  {originTab === 'builtin' && builtinLabel && (
                                    <span className="dt-tag">{builtinLabel}</span>
                                  )}
                                  {originTab === 'user' && !row.entry.isBuiltin && row.entry.inLibrary && (
                                    <span className="dt-tag">公共库</span>
                                  )}
                                  {row.differs && originTab === 'user' && (
                                    <span className="ex-pill is-warn">
                                      <AlertTriangle size={10} /> 不一致
                                    </span>
                                  )}
                                </div>
                                <span
                                  className="ex-item-sub"
                                  title={cleanDisplayPath(
                                    preview ? preview.fullSummary : row.entry.description || '',
                                  )}
                                >
                                  {preview
                                    ? preview.summary
                                    : row.entry.description || '点击查看技能说明书'}
                                </span>
                                {isScopedAgent && otherChips.length > 0 && (
                                  <div className="ex-other-agents">
                                    <span>{activeHere ? '也用于：' : '已用于：'}</span>
                                    {otherChips.slice(0, 3).map((chip) => (
                                      <button
                                        key={chip.platformId}
                                        type="button"
                                        className={`ex-agent-chip ex-agent-chip-sm${chip.conflict ? ' is-warn' : ''}`}
                                        title={`查看 ${chip.displayName}`}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          setSelectedAgent(chip.platformId as PlatformId);
                                        }}
                                      >
                                        {renderPlatformIcon(chip.platformId as PlatformId, 11)}
                                        <span>{chip.displayName}</span>
                                      </button>
                                    ))}
                                    {otherChips.length > 3 && (
                                      <span className="dt-tag">+{otherChips.length - 3}</span>
                                    )}
                                  </div>
                                )}
                              </div>
                            </button>

                            {/* Right Column */}
                            <div className="ex-item-right">
                              {!isScopedAgent ? (
                                <>
                                  <div className="ex-agent-chips">
                                    {chips.length === 0 ? (
                                      <span className="ex-chip-empty">
                                        {originTab === 'builtin' ? '未同步' : '未开启'}
                                      </span>
                                    ) : (
                                      chips.slice(0, 4).map((chip) => (
                                        <button
                                          key={chip.platformId}
                                          type="button"
                                          className={`ex-agent-chip${chip.conflict ? ' is-warn' : ''}`}
                                          title={
                                            chip.conflict
                                              ? `${chip.displayName}（配置与其他 AI 不一致，点击查看）`
                                              : `查看 ${chip.displayName}`
                                          }
                                          onClick={() =>
                                            setSelectedAgent(chip.platformId as PlatformId)
                                          }
                                        >
                                          {renderPlatformIcon(chip.platformId as PlatformId, 12)}
                                          <span>{chip.displayName}</span>
                                        </button>
                                      ))
                                    )}
                                    {chips.length > 4 && (
                                      <span className="dt-tag">+{chips.length - 4}</span>
                                    )}
                                  </div>

                                  <div className="ex-item-actions">
                                    <button
                                      type="button"
                                      className="dt-btn ex-mini-btn"
                                      disabled={busy}
                                      onClick={() => {
                                        clearDialogError();
                                        setModal({ type: 'deploy', rows: [row], replace: row.differs });
                                      }}
                                    >
                                      <Send size={11} />
                                      <span>{row.differs ? '同步统一' : '同步到其他工具'}</span>
                                    </button>
                                    <button
                                      type="button"
                                      className="dt-btn-ghost ex-mini-btn"
                                      onClick={() => setDrawerRowId(row.id)}
                                    >
                                      详情
                                    </button>
                                  </div>
                                </>
                              ) : (
                                <div className="ex-scoped-controls">
                                  {scopedTargets.map((site) => {
                                    const placement = row.sites.get(site.targetId);
                                    const locked = isMcp ? site.mcpReadOnly : site.skillsReadOnly;
                                    const unknown = Boolean(
                                      site.readError || unknownServer(placement),
                                    );
                                    const siteLabel =
                                      scopedTargets.length > 1
                                        ? targetName(site, columns)
                                        : '';
                                    const inherited =
                                      placement && 'skillPath' in placement
                                        ? placement.inheritedFrom
                                        : null;

                                    if (unknown) {
                                      return (
                                        <span key={site.targetId} className="ex-pill is-err">
                                          解析异常
                                        </span>
                                      );
                                    }

                                    if (isMcp && placement && 'enabled' in placement) {
                                      return (
                                        <div key={site.targetId} className="ex-site-ctrl">
                                          {siteLabel && (
                                            <span className="dt-row-desc">{siteLabel}</span>
                                          )}
                                          {locked ? (
                                            placement.enabled ? (
                                              <span className="ex-pill is-safe">
                                                <Check size={11} /> 已开启
                                              </span>
                                            ) : (
                                              <span className="dt-tag">只读</span>
                                            )
                                          ) : placement.enabled ? (
                                            <button
                                              type="button"
                                              className="dt-btn ex-mini-btn ex-remove-btn"
                                              aria-label={`关闭 ${targetName(site, columns)} · ${row.title}`}
                                              disabled={busy}
                                              onClick={() => {
                                                void save(() =>
                                                  api.toggleMcp({
                                                    serverId: row.id,
                                                    targetId: site.targetId,
                                                    enabled: false,
                                                  }),
                                                );
                                              }}
                                            >
                                              <Power size={11} />
                                              <span>关闭</span>
                                            </button>
                                          ) : (
                                            <button
                                              type="button"
                                              className="dt-btn-primary ex-mini-btn"
                                              aria-label={`开启 ${targetName(site, columns)} · ${row.title}`}
                                              disabled={busy}
                                              onClick={() => {
                                                void save(() =>
                                                  api.toggleMcp({
                                                    serverId: row.id,
                                                    targetId: site.targetId,
                                                    enabled: true,
                                                  }),
                                                );
                                              }}
                                            >
                                              <Plus size={11} />
                                              <span>开启</span>
                                            </button>
                                          )}
                                        </div>
                                      );
                                    }

                                    if (!isMcp && placement) {
                                      return (
                                        <div key={site.targetId} className="ex-site-ctrl">
                                          {siteLabel && (
                                            <span className="dt-row-desc">{siteLabel}</span>
                                          )}
                                          {locked ? (
                                            <span className="ex-pill is-safe">
                                              <Check size={11} /> 已装
                                            </span>
                                          ) : (
                                            <button
                                              type="button"
                                              className="dt-btn ex-mini-btn ex-remove-btn"
                                              disabled={busy}
                                              onClick={() => {
                                                clearDialogError();
                                                setModal({
                                                  type: 'remove',
                                                  row,
                                                  site: inherited
                                                    ? allTargets.find((x) => x.targetId === inherited) ?? site
                                                    : site,
                                                });
                                              }}
                                            >
                                              <Trash2 size={11} />
                                              <span>移除</span>
                                            </button>
                                          )}
                                        </div>
                                      );
                                    }

                                    if (locked) {
                                      return (
                                        <span key={site.targetId} className="dt-tag">
                                          {siteLabel ? `${siteLabel} · ` : ''}只读
                                        </span>
                                      );
                                    }

                                    return (
                                      <button
                                        key={site.targetId}
                                        type="button"
                                        className="dt-btn-primary ex-mini-btn"
                                        disabled={busy}
                                        onClick={() => void handleQuickEnable(row, site)}
                                      >
                                        <Plus size={11} />
                                        <span>
                                          {siteLabel ? `${siteLabel} ` : ''}
                                          {isMcp ? '开启' : '安装'}
                                        </span>
                                      </button>
                                    );
                                  })}
                                  <button
                                    type="button"
                                    className="dt-btn-ghost ex-mini-btn"
                                    onClick={() => setDrawerRowId(row.id)}
                                  >
                                    详情
                                  </button>
                                </div>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                ))}

                {/* Clean Pagination */}
                {totalPages > 1 && (
                  <div className="ex-pager">
                    <span className="dt-row-desc">
                      第 {safePage * PAGE_SIZE + 1}–{Math.min((safePage + 1) * PAGE_SIZE, orderedRows.length)} 条，共 {orderedRows.length} 条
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

      {/* Native Detail Drawer */}
      <ExtensionDetailDrawer
        kind={kind}
        row={drawerRow}
        targets={allTargets.filter((t) => (isMcp ? t.supportsMcp : t.supportsSkills))}
        columns={columns}
        busy={busy}
        save={save}
        onClose={() => setDrawerRowId(null)}
        onEditMcp={(editor) => {
          clearDialogError();
          setModal({ type: 'mcp', editor });
        }}
        onRequestRemove={(row, site) => {
          clearDialogError();
          setModal({ type: 'remove', row, site });
        }}
        onOpenDeploy={(deployRows, replace, sourceTargetId) => {
          clearDialogError();
          setModal({ type: 'deploy', rows: deployRows, replace, sourceTargetId });
        }}
        onJumpAgent={(pid) => {
          setDrawerRowId(null);
          setSelectedAgent(pid as PlatformId);
        }}
        onNotice={showNotice}
      />

      {/* Native Modals */}
      {modal?.type === 'mcp' && (
        <NativeMcpEditorModal
          editor={modal.editor}
          targets={allTargets}
          columns={columns}
          busy={busy}
          error={dialogError}
          clearError={clearDialogError}
          save={save}
          onClose={closeModal}
        />
      )}

      {modal?.type === 'skills' && (
        <NativeSkillImportModal
          busy={busy}
          error={dialogError}
          clearError={clearDialogError}
          save={save}
          onClose={closeModal}
        />
      )}

      {modal?.type === 'deploy' && (
        <NativeDeployModal
          kind={kind}
          rows={modal.rows}
          initialTargetIds={
            isScopedAgent
              ? scopedTargets
                  .filter((t) => !(isMcp ? t.mcpReadOnly : t.skillsReadOnly))
                  .map((t) => t.targetId)
              : []
          }
          replace={modal.replace}
          sourceTargetId={modal.sourceTargetId}
          targets={allTargets}
          columns={columns}
          busy={busy}
          error={dialogError}
          save={save}
          onClose={closeModal}
          onApplied={() => setCheckedIds([])}
        />
      )}

      {modal?.type === 'remove' && (
        <NativeRemoveConfirmModal
          kind={kind}
          row={modal.row}
          site={modal.site}
          targets={allTargets}
          columns={columns}
          busy={busy}
          error={dialogError}
          save={save}
          onClose={closeModal}
        />
      )}
    </div>
  );
}
