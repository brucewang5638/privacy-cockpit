import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  FolderOpen,
  HardDrive,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { EChartsCoreOption } from 'echarts/core';
import type { PlatformId } from '../types/platform';
import { useTranslation } from 'react-i18next';
import { getPlatformLabel, renderPlatformIcon } from '../utils/platformMeta';
import { isTauriRuntime } from '../services/privacyShieldService';
import {
  cleanAgentDataTargets,
  clearAcpCache,
  deleteOrphanInstances,
  formatBytes,
  openAgentDataPath,
  scanAcpCache,
  scanAgentDataOverview,
  scanOrphanInstances,
  type AgentCleanupReport,
  type AgentDataOverview,
  type AgentStorageEntry,
  type CleanableTarget,
} from '../services/dataManagerService';
import { EChartBox } from '../components/charts/EChartBox';
import { Eli5Tip } from '../components/common/Eli5Tip';
import { useAgentTreeStore } from '../stores/useAgentTreeStore';
import './DataManagerPage.css';

interface DataManagerPageProps {
  agentId?: PlatformId | 'all' | 'songsong_desk';
  onSelectAgent?: (id: PlatformId | 'all') => void;
}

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
  const [overview, setOverview] = useState<AgentDataOverview | null>(null);
  const [scanning, setScanning] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);
  const [expandedAgents, setExpandedAgents] = useState<Set<string>>(new Set());
  const [selectedTargetIds, setSelectedTargetIds] = useState<Set<string>>(new Set());
  const [lastReport, setLastReport] = useState<AgentCleanupReport | null>(null);

  // Confirm modal state
  const [pendingTargets, setPendingTargets] = useState<CleanableTarget[] | null>(null);
  const [confirmSessions, setConfirmSessions] = useState(false);

  // Songsong special maintenance state
  const [orphanInfo, setOrphanInfo] = useState<{ count: number; bytes: number; paths: string[] } | null>(null);
  const [acpInfo, setAcpInfo] = useState<{ previewId: string; bytes: number } | null>(null);
  const [specialBusy, setSpecialBusy] = useState(false);

  const inTauri = isTauriRuntime();

  const runScan = useCallback(async () => {
    setScanning(true);
    setNotice(null);
    try {
      const data = await scanAgentDataOverview();
      setOverview(data);
      if (data) {
        const defaults = new Set<string>();
        data.agents.forEach((a) =>
          a.cleanableTargets.forEach((t) => {
            if (t.safeByDefault) defaults.add(t.id);
          }),
        );
        setSelectedTargetIds(defaults);
      }
    } catch (err) {
      setNotice({ text: `扫描失败：${err instanceof Error ? err.message : String(err)}`, error: true });
    } finally {
      setScanning(false);
    }
  }, []);

  useEffect(() => {
    if (inTauri) void runScan();
  }, [inTauri, runScan]);

  const activeEntry: AgentStorageEntry | null = useMemo(() => {
    if (!overview || agentId === 'all') return null;
    return overview.agents.find((a) => a.agentId === agentId) ?? null;
  }, [agentId, overview]);

  const safeTargetsAll = useMemo(() => {
    if (!overview) return [];
    const scope = activeEntry ? [activeEntry] : overview.agents;
    return scope.flatMap((a) => a.cleanableTargets.filter((t) => t.safeByDefault));
  }, [activeEntry, overview]);

  const selectedTargetsForEntry = useMemo(() => {
    if (!activeEntry) return [];
    return activeEntry.cleanableTargets.filter((t) => selectedTargetIds.has(t.id));
  }, [activeEntry, selectedTargetIds]);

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
        axisLabel: {
          fontSize: 10,
          formatter: (v: number) => formatBytes(v),
        },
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

  const requestCleanup = (targets: CleanableTarget[]) => {
    if (targets.length === 0) return;
    setConfirmSessions(false);
    setPendingTargets(targets);
  };

  const executePendingCleanup = async () => {
    if (!pendingTargets || pendingTargets.length === 0) return;
    const hasSessions = pendingTargets.some((t) => t.category === 'sessions');
    setCleaning(true);
    try {
      const report = await cleanAgentDataTargets(
        pendingTargets.map((t) => t.id),
        hasSessions && confirmSessions,
      );
      setLastReport(report);
      setPendingTargets(null);
      setNotice({
        text: `清理完成：已释放 ${formatBytes(report.freedBytes)}，删除 ${report.deletedFiles} 个文件${
          report.skippedLocked > 0 ? `，跳过 ${report.skippedLocked} 个被占用/受保护文件` : ''
        }。`,
      });
      await runScan();
    } catch (err) {
      setNotice({ text: `清理失败：${err instanceof Error ? err.message : String(err)}`, error: true });
    } finally {
      setCleaning(false);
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
        setAcpInfo({
          previewId: res?.previewId ?? '',
          bytes: res?.totalBytes ?? 0,
        });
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
      await runScan();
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

  const friendlyAgentName =
    agentId === 'all'
      ? ''
      : agentId === 'songsong_desk'
        ? '松松工作台'
        : activeEntry?.name || getPlatformLabel(agentId, t);
  const title = agentId === 'all' ? '数据管理' : `${friendlyAgentName} · 数据管理`;
  const pendingBytes = (pendingTargets ?? []).reduce((s, t) => s + t.bytes, 0);
  const pendingHasSessions = (pendingTargets ?? []).some((t) => t.category === 'sessions');

  return (
    <div className="dt-page">
      <header className="dt-toolbar">
        <div className="dt-toolbar-left">
          <HardDrive size={15} aria-hidden="true" />
          <h1 className="dt-toolbar-title">{title}</h1>
          {overview && (
            <span className="dt-tag">{overview.agents.length} 个已检测 Agent</span>
          )}
          <Eli5Tip text="这里真实统计各 Agent 在本机的缓存、日志、临时文件、会话历史与核心配置占用。一键安全清理永远不会删除登录凭据、账号配置或项目代码。" />
        </div>
        <div className="dt-toolbar-right">
          {agentId !== 'all' && (
            <button type="button" className="dt-btn" onClick={() => handleSelectAgent('all')}>
              返回全部
            </button>
          )}
          <button
            type="button"
            className="dt-btn"
            disabled={!inTauri || scanning}
            onClick={() => void runScan()}
          >
            <RefreshCw size={13} className={scanning ? 'spin' : undefined} />
            <span>{scanning ? '扫描中…' : '重新扫描'}</span>
          </button>
          <button
            type="button"
            className="dt-btn-primary"
            disabled={!inTauri || scanning || safeTargetsAll.length === 0}
            onClick={() => requestCleanup(safeTargetsAll)}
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

      <div className="dt-body">
        {notice && (
          <div className={`dt-notice${notice.error ? ' is-error' : ''}`} role="status">
            <span>{notice.text}</span>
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

        <div className="dm-safety-bar">
          <ShieldCheck size={14} aria-hidden="true" />
          <span>
            安全白名单保护：<code>auth.json</code>、<code>settings.json</code>、<code>config.toml</code>、<code>state.vscdb</code>、DPAPI 凭据库与所有符号链接在 Rust 后端硬编码禁止删除。
          </span>
        </div>

        {!inTauri ? (
          <div className="dt-group">
            <div className="dt-row dm-empty-state">
              <HardDrive size={22} className="dm-empty-icon" aria-hidden="true" />
              <div>
                <strong>浏览器预览模式无法读取本机磁盘</strong>
                <p>请在 Windows 桌面端（松松工作台 .exe）中打开「数据管理」，查看全部 Agent 真实空间占用并执行安全清理（本页绝不展示伪造占用数据）。</p>
              </div>
            </div>
          </div>
        ) : !overview ? (
          <div className="dt-group">
            <div className="dt-row dm-empty-state">
              <span>{scanning ? '正在扫描本机全部 Agent 数据目录…' : '暂无扫描结果，请点击右上角「重新扫描」。'}</span>
            </div>
          </div>
        ) : agentId === 'all' ? (
          <>
            {/* 4 KPI Summary Cards */}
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

            {/* 2 ECharts Visualizations */}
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

            {/* All-Agent Storage Table */}
            <section className="dt-section">
              <div className="dt-section-head">
                <h2 className="dt-section-label">全部 Agent 数据占用明细（{overview.agents.length}）</h2>
              </div>
              <div className="dt-group dm-agent-list">
                {overview.agents.map((entry) => {
                  const iconId = mapAgentIdForIcon(entry.agentId);
                  const expanded = expandedAgents.has(entry.agentId);
                  const safeList = entry.cleanableTargets.filter((t) => t.safeByDefault);
                  const total = Math.max(1, entry.sizes.total);
                  return (
                    <div key={entry.agentId} className="dm-agent-item">
                      <div className="dm-agent-row">
                        <div className="dm-agent-name-col">
                          <span className="dm-agent-icon">
                            {iconId ? renderPlatformIcon(iconId, 16) : <HardDrive size={15} />}
                          </span>
                          <div>
                            <div className="dm-agent-name-line">
                              <strong>{entry.name}</strong>
                              <span className="dt-tag">{entry.roots.length} 目录</span>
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
                          <span className="dm-safe-pill">
                            可清 {formatBytes(entry.sizes.safeCleanable)}
                          </span>
                        </div>

                        <div className="dm-agent-act-col">
                          <button
                            type="button"
                            className="dt-btn"
                            disabled={safeList.length === 0}
                            onClick={() => requestCleanup(safeList)}
                          >
                            <Trash2 size={12} /> 安全清理
                          </button>
                          <button
                            type="button"
                            className="dt-btn-ghost"
                            onClick={() => toggleExpand(entry.agentId)}
                          >
                            <span>{expanded ? '收起' : '明细'}</span>
                            {expanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                          </button>
                        </div>
                      </div>

                      {expanded && (
                        <div className="dm-agent-expanded">
                          <div className="dm-roots-row">
                            {entry.roots.map((r) => (
                              <button
                                key={r}
                                type="button"
                                className="dt-btn dm-root-chip"
                                onClick={() => void handleOpenDir(r)}
                                title={r}
                              >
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
                                <div key={t.id} className="dm-target-row">
                                  <span className="dt-tag">{CATEGORY_LABEL[t.category] || t.category}</span>
                                  <span className="dm-target-label" title={t.path}>{t.label}</span>
                                  <span className="dm-target-size">{formatBytes(t.bytes)}</span>
                                  <button
                                    type="button"
                                    className="dt-btn-ghost"
                                    onClick={() => requestCleanup([t])}
                                  >
                                    清理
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

            {/* Songsong Desk Special Cleanup */}
            <section className="dt-section">
              <div className="dt-section-head">
                <h2 className="dt-section-label">松松工作台专项清理</h2>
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
                    <button type="button" className="dt-btn" disabled={specialBusy} onClick={() => void handleScanSpecial('orphan')}>
                      扫描
                    </button>
                    {orphanInfo && orphanInfo.count > 0 && (
                      <button type="button" className="dt-btn-primary" disabled={specialBusy} onClick={() => void handleCleanSpecial('orphan')}>
                        清理
                      </button>
                    )}
                  </div>
                </div>
                <div className="dt-row">
                  <div className="dt-row-info">
                    <span className="dt-row-label">ACP 代理缓存</span>
                    <span className="dt-row-desc">
                      {acpInfo
                        ? `检测到可清理 ACP 缓存 ${formatBytes(acpInfo.bytes)}`
                        : '扫描并清理无活跃会话引用的 ACP 运行缓存。'}
                    </span>
                  </div>
                  <div className="dt-row-control">
                    <button type="button" className="dt-btn" disabled={specialBusy} onClick={() => void handleScanSpecial('acp')}>
                      扫描
                    </button>
                    {acpInfo && acpInfo.bytes > 0 && (
                      <button type="button" className="dt-btn-primary" disabled={specialBusy} onClick={() => void handleCleanSpecial('acp')}>
                        清理
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </section>
          </>
        ) : (
          /* Single-Agent Drilldown View */
          activeEntry ? (
            <>
              <section className="dm-kpi-grid">
                <div className="dm-kpi-card">
                  <span>{activeEntry.name} 总占用</span>
                  <strong>{formatBytes(activeEntry.sizes.total)}</strong>
                </div>
                <div className="dm-kpi-card is-safe">
                  <span>可安全清理</span>
                  <strong>{formatBytes(activeEntry.sizes.safeCleanable)}</strong>
                </div>
                <div className="dm-kpi-card is-warn">
                  <span>会话与历史</span>
                  <strong>{formatBytes(activeEntry.sizes.sessions)}</strong>
                </div>
                <div className="dm-kpi-card">
                  <span>核心受保护数据</span>
                  <strong>{formatBytes(activeEntry.sizes.core)}</strong>
                </div>
              </section>

              <section className="dt-section">
                <div className="dt-section-head">
                  <h2 className="dt-section-label">数据目录（{activeEntry.roots.length}）</h2>
                </div>
                <div className="dt-group">
                  {activeEntry.roots.map((r) => (
                    <div key={r} className="dt-row">
                      <span className="dt-row-mono">{r}</span>
                      <button type="button" className="dt-btn" onClick={() => void handleOpenDir(r)}>
                        <FolderOpen size={12} /> 打开目录
                      </button>
                    </div>
                  ))}
                </div>
              </section>

              <section className="dt-section">
                <div className="dt-section-head">
                  <h2 className="dt-section-label">可清理条目（{activeEntry.cleanableTargets.length}）</h2>
                  <button
                    type="button"
                    className="dt-btn-primary"
                    disabled={selectedTargetsForEntry.length === 0}
                    onClick={() => requestCleanup(selectedTargetsForEntry)}
                  >
                    <Trash2 size={12} />
                    <span>
                      清理已选（{formatBytes(selectedTargetsForEntry.reduce((s, t) => s + t.bytes, 0))}）
                    </span>
                  </button>
                </div>
                <div className="dt-group">
                  {activeEntry.cleanableTargets.length === 0 ? (
                    <div className="dt-row">
                      <span className="dm-muted">未发现可清理条目。</span>
                    </div>
                  ) : (
                    activeEntry.cleanableTargets.map((t) => (
                      <label key={t.id} className="dt-row dm-check-row">
                        <input
                          type="checkbox"
                          checked={selectedTargetIds.has(t.id)}
                          onChange={() => toggleTarget(t.id)}
                        />
                        <div className="dt-row-info">
                          <span className="dt-row-label" style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                            <span className="dt-tag">{CATEGORY_LABEL[t.category] || t.category}</span>
                            <span>{t.label}</span>
                            {t.category === 'sessions' && (
                              <span className="dt-tag dm-warn-tag">谨慎：历史会话</span>
                            )}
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
              <div className="dt-row dm-empty-state">
                <span>未在本机检测到该 Agent 的数据目录。</span>
              </div>
            </div>
          )
        )}

        {lastReport && (
          <div className="dt-group dm-report-card">
            <strong>上次清理结果</strong>
            <span>
              释放 {formatBytes(lastReport.freedBytes)} · 删除 {lastReport.deletedFiles} 个文件 · 跳过被占用 {lastReport.skippedLocked} 个 · 拒绝受保护项 {lastReport.rejected} 个
            </span>
          </div>
        )}
      </div>

      {/* Confirmation Modal */}
      {pendingTargets && (
        <div
          className="ss-vault-backdrop"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !cleaning) setPendingTargets(null);
          }}
        >
          <div className="ss-vault-modal" role="dialog" aria-modal="true" aria-label="确认清理数据">
            <div className="ss-vault-modal-head">
              <strong>确认清理 {pendingTargets.length} 项数据</strong>
              <button type="button" className="ss-drawer-close" onClick={() => setPendingTargets(null)} aria-label="关闭">
                <X size={14} />
              </button>
            </div>
            <div className="ss-vault-modal-body">
              <p className="ss-vault-help">
                预计释放约 <strong>{formatBytes(pendingBytes)}</strong>。清理仅删除白名单内的缓存、日志或临时文件，<strong>绝不会删除登录凭据、账号配置或项目代码</strong>。
              </p>
              {pendingHasSessions && (
                <label className="dm-confirm-warn">
                  <input
                    type="checkbox"
                    checked={confirmSessions}
                    onChange={(e) => setConfirmSessions(e.target.checked)}
                  />
                  <AlertTriangle size={14} aria-hidden="true" />
                  <span>我确认包含「会话与历史」条目，理解清理后无法恢复对应本地历史记录。</span>
                </label>
              )}
              <div className="ss-vault-modal-foot">
                <button type="button" className="dt-btn" disabled={cleaning} onClick={() => setPendingTargets(null)}>
                  取消
                </button>
                <button
                  type="button"
                  className="dt-btn-primary"
                  disabled={cleaning || (pendingHasSessions && !confirmSessions)}
                  onClick={() => void executePendingCleanup()}
                >
                  {cleaning ? '清理中…' : '确认清理'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
