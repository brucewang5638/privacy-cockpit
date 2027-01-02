import { displayError } from '../utils/displayError';
import { DesktopTabs } from '../components/DesktopTabs';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArrowLeft,
  Bot,
  BriefcaseBusiness,
  Fingerprint,
  Info,
  LayoutDashboard,
  RefreshCw,
  ScanFace,
  Stethoscope,
  TrendingUp,
  Wallet,
} from 'lucide-react';
import type { Page } from '../types/navigation';
import type { PlatformId } from '../types/platform';
import { getPlatformLabel, renderPlatformIcon } from '../utils/platformMeta';
import { subscribeAmbient } from '../services/songsongAmbient';
import {
  StaleProfilingRequestGuard,
  UNASSIGNED_PROJECT_KEY,
  getCachedProfilingQuery,
  isProfilingResponseForScope,
  isTauriRuntime,
  pauseProfilingIndexSync,
  queryProfilingIndex,
  startProfilingIndexSync,
  subscribeProfilingProgress,
  type ProfilingIndexStatus,
  type ProfilingQueryResponse,
  type ProfilingViewId,
} from '../services/profilingIndexService';
import { useAgentTreeStore } from '../stores/shell/useAgentTreeStore';
import { useSelfPrivacyStore } from '../stores/privacy/useSelfPrivacyStore';
import { readChartPalette, type ChartPalette } from '../components/charts/EChartBox';
import { Eli5Tip } from '../components/common/Eli5Tip';
import {
  AgentUnverifiedBanner,
  AgentVerificationBadge,
} from '../components/common/AgentVerificationBadge';
import { OverviewProfileTab } from '../components/profiling/OverviewProfileTab';
import { UsageCostView } from '../components/profiling/UsageCostView';
import { ProjectActivityView } from '../components/profiling/ProjectActivityView';
import { CollabStyleView } from '../components/profiling/CollabStyleView';
import { HabitRhythmView } from '../components/profiling/HabitRhythmView';
import { GrowthReviewView } from '../components/profiling/GrowthReviewView';
import { DiagnosisView } from '../components/profiling/DiagnosisView';
import {
  IndexHealthyPill,
  IndexStatusBanner,
  isIndexHealthyAndComplete,
} from '../components/profiling/shared/IndexStatusBanner';
import { DataFidelityBadge } from '../components/profiling/shared/MetricBadge';
import './AgentProfileInsightsPage.css';

const RANGE_OPTIONS: Array<{ value: 7 | 30 | 90; label: string }> = [
  { value: 7, label: '7 天' },
  { value: 30, label: '30 天' },
  { value: 90, label: '90 天' },
];

/**
 * Expert-approved 7 independent analysis views.
 */
const PROFILE_VIEWS: Array<{ id: ProfilingViewId; label: string; icon: ReactNode }> = [
  { id: 'overview', label: '使用概览', icon: <LayoutDashboard size={13} /> },
  { id: 'usage-cost', label: '用量费用', icon: <Wallet size={13} /> },
  { id: 'projects', label: '项目活动', icon: <BriefcaseBusiness size={13} /> },
  { id: 'collab', label: '协作方式', icon: <Bot size={13} /> },
  { id: 'habits', label: '使用习惯', icon: <Fingerprint size={13} /> },
  { id: 'growth', label: '变化趋势', icon: <TrendingUp size={13} /> },
  { id: 'diagnosis', label: '问题排查', icon: <Stethoscope size={13} /> },
];

export function AgentProfileInsightsPage({
  onNavigate,
}: {
  onNavigate: (page: Page) => void;
}) {
  const { t } = useTranslation();
  const selectedAgent = useAgentTreeStore((s) => s.selectedAgent);
  const setSelectedAgent = useAgentTreeStore((s) => s.setSelectedAgent);

  const [activeView, setActiveView] = useState<ProfilingViewId>('overview');
  const [rangeDays, setRangeDays] = useState<7 | 30 | 90>(30);
  const [projectFilter, setProjectFilter] = useState<string>('all');
  const [modelFilter, setModelFilter] = useState<string>('all');

  const basicUsageStatsEnabled = useSelfPrivacyStore((s) => s.basicUsageStatsEnabled);
  const localSemanticEnabled = useSelfPrivacyStore((s) => s.localSemanticAnalysisEnabled);
  const consentState = useSelfPrivacyStore((s) => s.consentState);
  const consentSyncing = useSelfPrivacyStore((s) => s.consentSyncing);
  const consentError = useSelfPrivacyStore((s) => s.consentError);
  const hydrateConsentFromBackend = useSelfPrivacyStore((s) => s.hydrateConsentFromBackend);
  const setConsentPref = useSelfPrivacyStore((s) => s.setConsentPref);
  const setUnifiedLocalAnalytics = useSelfPrivacyStore((s) => s.setUnifiedLocalAnalytics);

  const [indexData, setIndexData] = useState<ProfilingQueryResponse | null>(null);
  const [indexStatus, setIndexStatus] = useState<ProfilingIndexStatus | null>(null);
  const [queryError, setQueryError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const [palette, setPalette] = useState<ChartPalette>(readChartPalette);
  const [infoOpen, setInfoOpen] = useState(false);

  const guardRef = useRef(new StaleProfilingRequestGuard());
  const indexStatusRef = useRef<ProfilingIndexStatus | null>(null);
  const lastProgressRefreshRef = useRef(0);
  indexStatusRef.current = indexStatus;

  useEffect(() => {
    void hydrateConsentFromBackend();
  }, [hydrateConsentFromBackend]);

  useEffect(() => {
    return subscribeAmbient(() => {
      window.requestAnimationFrame(() => setPalette(readChartPalette()));
    });
  }, []);

  const resolveAgentLabel = useCallback(
    (agentId: string) =>
      agentId === 'all' ? '全部平台' : getPlatformLabel(agentId as PlatformId, t),
    [t],
  );

  const platformLabel = resolveAgentLabel(selectedAgent);
  const scopeTitle = selectedAgent === 'all' ? '对象刻画' : `${platformLabel} 对象刻画`;

  useEffect(() => {
    setProjectFilter('all');
    setModelFilter('all');
  }, [selectedAgent]);

  const runIndexQuery = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (!basicUsageStatsEnabled) {
        guardRef.current.invalidate();
        setIndexData(null);
        setIndexStatus(null);
        setQueryError(null);
        setLoading(false);
        return;
      }

      if (!isTauriRuntime()) {
        setIndexData(null);
        setQueryError('请在桌面应用中查看本机的使用记录。');
        setLoading(false);
        return;
      }

      const req = {
        agentId: selectedAgent,
        rangeDays,
        project: projectFilter === 'all' ? null : projectFilter,
        model: modelFilter === 'all' ? null : modelFilter,
      };

      const cached = getCachedProfilingQuery(req);
      if (cached) {
        setIndexData(cached);
        setIndexStatus(cached.status);
      } else if (!opts?.silent) {
        setIndexData((prev) =>
          isProfilingResponseForScope(prev, {
            agentId: selectedAgent,
            rangeDays,
            project: projectFilter,
            model: modelFilter,
          })
            ? prev
            : null,
        );
      }

      const token = guardRef.current.next();
      if (!opts?.silent && !cached) {
        setLoading(true);
      }
      setQueryError(null);

      try {
        const resp = await queryProfilingIndex(req);
        if (!guardRef.current.isLatest(token)) return;
        setIndexData(resp);
        setIndexStatus(resp.status);
      } catch (err) {
        if (!guardRef.current.isLatest(token)) return;
        setQueryError(displayError(err));
      } finally {
        if (guardRef.current.isLatest(token)) {
          setLoading(false);
        }
      }
    },
    [basicUsageStatsEnabled, modelFilter, projectFilter, rangeDays, selectedAgent],
  );

  // Cache-first SQLite index query on scope/filter/range changes.
  useEffect(() => {
    void runIndexQuery();
  }, [runIndexQuery]);

  // Trigger background incremental sync on mount / consent enable only (decoupled from switching).
  useEffect(() => {
    if (!basicUsageStatsEnabled || !isTauriRuntime()) return;
    void startProfilingIndexSync({
      priorityAgent: selectedAgent === 'all' ? null : selectedAgent,
      rangeDays,
    })
      .then((status) => setIndexStatus(status))
      .catch(() => {
        // Error surface handled by query/status banner; never fabricate fallback data.
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [basicUsageStatsEnabled]);

  // Only reprioritize/backfill on switch when actively indexing or missing required coverage.
  useEffect(() => {
    if (!basicUsageStatsEnabled || !isTauriRuntime()) return;
    const st = indexStatusRef.current;
    if (!st) return;
    if (st.isIndexing || st.verifiedRecentDays < rangeDays) {
      void startProfilingIndexSync({
        priorityAgent: selectedAgent === 'all' ? null : selectedAgent,
        rangeDays,
      })
        .then((next) => setIndexStatus(next))
        .catch(() => {});
    }
  }, [basicUsageStatsEnabled, rangeDays, selectedAgent]);

  // Progressive UI updates while background index runs.
  useEffect(() => {
    if (!basicUsageStatsEnabled || !isTauriRuntime()) return;
    let active = true;
    let unlisten: (() => void) | null = null;
    void subscribeProfilingProgress((ev) => {
      if (!active) return;
      setIndexStatus(ev.status);
      const now = Date.now();
      const isMilestone =
        ev.phase === 'first_batch' || ev.phase === 'hot_complete' || ev.phase === 'complete';
      if (isMilestone || now - lastProgressRefreshRef.current >= 1200) {
        lastProgressRefreshRef.current = now;
        void runIndexQuery({ silent: true });
      }
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      active = false;
      unlisten?.();
    };
  }, [basicUsageStatsEnabled, runIndexQuery]);

  const handlePauseSync = () => {
    void pauseProfilingIndexSync().then(() => {
      setIndexStatus((prev) => (prev ? { ...prev, isIndexing: false, isPaused: true } : prev));
    });
  };

  const handleResumeSync = (force = false) => {
    if (!basicUsageStatsEnabled || !isTauriRuntime()) return;
    void startProfilingIndexSync({
      priorityAgent: selectedAgent === 'all' ? null : selectedAgent,
      rangeDays,
      force,
    }).then((status) => setIndexStatus(status));
  };

  const handleRebuildSync = () => {
    if (!basicUsageStatsEnabled || !isTauriRuntime()) return;
    void startProfilingIndexSync({
      priorityAgent: selectedAgent === 'all' ? null : selectedAgent,
      rangeDays,
      rebuild: true,
    }).then((status) => setIndexStatus(status));
  };

  const hasExtraFilters = projectFilter !== 'all' || modelFilter !== 'all';
  const scopeRenderKey = `${selectedAgent}:${rangeDays}:${projectFilter}:${modelFilter}`;
  const currentIndexData = isProfilingResponseForScope(indexData, {
    agentId: selectedAgent,
    rangeDays,
    project: projectFilter,
    model: modelFilter,
  })
    ? indexData
    : null;
  const effectiveStatus = indexStatus ?? currentIndexData?.status ?? null;
  const indexHealthy = isIndexHealthyAndComplete(effectiveStatus, rangeDays);

  return (
    <div className="dt-page oc-page">
      <header className="dt-toolbar">
        <div className="oc-shell-inner oc-toolbar-inner">
          <div className="dt-toolbar-left">
            {selectedAgent !== 'all' ? (
              <button
                type="button"
                className="dt-btn dt-btn-icon"
                title="返回全部平台"
                aria-label="返回全部平台"
                onClick={() => setSelectedAgent('all')}
              >
                <ArrowLeft size={14} />
              </button>
            ) : (
              <ScanFace size={16} style={{ color: 'var(--dt-accent)', flexShrink: 0 }} />
            )}
            {selectedAgent !== 'all' && renderPlatformIcon(selectedAgent, 16)}
            <h1 className="dt-toolbar-title">{scopeTitle}</h1>
            {selectedAgent !== 'all' && (
              <AgentVerificationBadge platformId={selectedAgent} variant="pill" />
            )}
            <Eli5Tip text="只在本机分析，默认不保存对话正文、完整命令或代码。" />
            {currentIndexData ? (
              <DataFidelityBadge fidelity={currentIndexData.dataFidelity} />
            ) : (
              <span className="dt-tag">{loading ? '读取中…' : '仅在本机'}</span>
            )}
            {basicUsageStatsEnabled && indexHealthy && effectiveStatus && (
              <IndexHealthyPill
                status={effectiveStatus}
                resolveAgentLabel={resolveAgentLabel}
                onSyncIncremental={handleResumeSync}
                onRebuild={handleRebuildSync}
              />
            )}
          </div>

          <div className="dt-toolbar-right">
            <div className="oc-health-wrap">
              <button
                type="button"
                className="dt-btn"
                aria-expanded={infoOpen}
                onClick={() => setInfoOpen((v) => !v)}
                title="查看统计范围和隐私设置"
              >
                <Info size={13} />
                <span>数据说明</span>
              </button>
              {infoOpen && (
                <div className="oc-health-popover oc-info-popover" role="dialog" aria-label="数据与隐私说明">
                  <div className="oc-health-pop-head">
                    <strong>本地分析与隐私说明</strong>
                    <span className="oc-card-meta">默认不保存对话正文</span>
                  </div>
                  <p className="oc-index-note" style={{ margin: 0 }}>
                    默认不保存对话正文、完整命令或代码。图表会注明数据是直接读取、计算还是估算的。
                  </p>
                  <div className="oc-info-toggle-row">
                    <div>
                      <div className="oc-cell-strong" style={{ fontSize: 12 }}>归纳对话主题</div>
                      <div className="oc-card-meta">开启后在本机归纳对话主题。关闭后只统计次数。</div>
                    </div>
                    <button
                      type="button"
                      className={`dt-btn oc-semantic-btn${localSemanticEnabled ? ' is-on' : ''}`}
                      onClick={() =>
                        void setConsentPref('localSemanticAnalysisEnabled', !localSemanticEnabled)
                      }
                    >
                      <span className="oc-sem-dot" aria-hidden="true" />
                      <span>{localSemanticEnabled ? '已开启' : '已关闭'}</span>
                    </button>
                  </div>
                  {currentIndexData && (
                    <div className="oc-info-meta-grid">
                      <span>查询耗时：{currentIndexData.queryElapsedMs}ms</span>
                      <span>统计时间：{currentIndexData.windowStartDay} ~ {currentIndexData.windowEndDay}</span>
                      <span>有价格的用量占比：{(currentIndexData.current.pricingCoveragePct?.value ?? 0).toFixed(1)}%</span>
                      <span>能确定项目的比例：{(currentIndexData.current.projectAttributionCoveragePct ?? 0).toFixed(1)}%</span>
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="dt-segmented" role="tablist" aria-label="时间跨度">
              {RANGE_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  role="tab"
                  aria-selected={rangeDays === opt.value}
                  className={`dt-seg-btn${rangeDays === opt.value ? ' is-active' : ''}`}
                  onClick={() => setRangeDays(opt.value)}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              className="dt-btn"
              disabled={loading}
              onClick={() => {
                void runIndexQuery();
                handleResumeSync(true);
              }}
            >
              <RefreshCw size={13} className={loading ? 'spin' : undefined} />
              <span>刷新</span>
            </button>
          </div>
        </div>
      </header>

      {/* Global Object & Filter Bar (All / Single Agent granularity only) */}
      <div className="oc-scope-bar" aria-label="全局对象选择器">
        <div className="oc-shell-inner oc-scope-inner">
          <div className="oc-scope-group">
            <span className="oc-scope-label">平台</span>
            <button
              type="button"
              className={`oc-scope-chip${selectedAgent === 'all' ? ' is-active' : ''}`}
              onClick={() => setSelectedAgent('all')}
            >
              全部平台
            </button>
            {selectedAgent !== 'all' && (
              <>
                <span className="oc-scope-sep">/</span>
                <span className="oc-scope-chip is-active">{platformLabel}</span>
              </>
            )}
          </div>

          <div className="oc-scope-filters">
            <select
              className="dt-select"
              aria-label="按项目筛选"
              value={projectFilter}
              onChange={(e) => setProjectFilter(e.target.value)}
            >
              <option value="all">全部项目</option>
              {(currentIndexData?.availableProjects ?? []).map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
              {((currentIndexData?.current.unassignedProjectSessions ?? 0) > 0 ||
                projectFilter === UNASSIGNED_PROJECT_KEY) && (
                <option value={UNASSIGNED_PROJECT_KEY}>未归属项目</option>
              )}
            </select>

            <select
              className="dt-select"
              aria-label="按模型筛选"
              value={modelFilter}
              onChange={(e) => setModelFilter(e.target.value)}
            >
              <option value="all">全部模型</option>
              {(currentIndexData?.availableModels ?? []).map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>

            {hasExtraFilters && (
              <button
                type="button"
                className="dt-btn-ghost"
                onClick={() => {
                  setProjectFilter('all');
                  setModelFilter('all');
                }}
              >
                重置
              </button>
            )}
          </div>
        </div>
      </div>

      <DesktopTabs<ProfilingViewId>
        label="对象刻画"
        tabs={PROFILE_VIEWS}
        value={activeView}
        onChange={setActiveView}
      />

      <div className="dt-body">
        {selectedAgent !== 'all' && <AgentUnverifiedBanner platformId={selectedAgent} />}

        {basicUsageStatsEnabled && (
          <IndexStatusBanner
            status={effectiveStatus}
            rangeDays={rangeDays}
            resolveAgentLabel={resolveAgentLabel}
            onPause={handlePauseSync}
            onResume={handleResumeSync}
            onRebuild={handleRebuildSync}
          />
        )}

        {!basicUsageStatsEnabled && (
          <section className="dt-group oc-card" role="status" aria-label="数据采集已暂停">
            <div className="oc-card-head">
              <span className="oc-card-title">
                {consentState === 'uninitialized'
                  ? '开启统计，看看 AI 用在哪儿'
                  : consentState === 'corrupt'
                    ? '授权文件已损坏，统计已暂停'
                    : consentState === 'read_error'
                      ? '读不到授权文件，统计已暂停'
                      : '开启统计，查看用量和趋势'}
              </span>
              <span className="oc-pill is-warn">
                {consentState === 'uninitialized' ? '等待授权' : '本地统计已关闭'}
              </span>
            </div>
            <p className="oc-body-text">
              开启后，松松只在本机读取和分析使用记录。关闭时不读取，再开启时默认跳过这段时间。
            </p>
            {consentError && (
              <p className="oc-body-text" role="alert" style={{ color: 'var(--dt-err, #e5484d)' }}>
                同步失败：{consentError}
              </p>
            )}
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="dt-btn-primary"
                disabled={consentSyncing}
                onClick={() => void setUnifiedLocalAnalytics(true)}
              >
                {consentSyncing ? '正在开启…' : '开启本机统计'}
              </button>
              <button type="button" className="dt-btn" onClick={() => onNavigate('settings')}>
                去设置管理
              </button>
            </div>
          </section>
        )}

        {basicUsageStatsEnabled && queryError && (
          <section className="dt-group oc-card" role="alert" aria-label="画像查询异常">
            <div className="oc-card-head">
              <span className="oc-card-title">数据读取异常</span>
              <span className="oc-pill is-err">暂无数据</span>
            </div>
            <p className="oc-body-text">{queryError}</p>
            <div>
              <button type="button" className="dt-btn" onClick={() => void runIndexQuery()}>
                重试查询
              </button>
            </div>
          </section>
        )}

        {basicUsageStatsEnabled && !queryError && (
          currentIndexData ? (
            <>
              {activeView === 'overview' && (
                <OverviewProfileTab
                  key={scopeRenderKey}
                  data={currentIndexData}
                  palette={palette}
                  resolveAgentLabel={resolveAgentLabel}
                  onSelectView={setActiveView}
                  onSelectAgent={(id) => setSelectedAgent(id as PlatformId | 'all')}
                  onSelectProject={(proj) => setProjectFilter(proj)}
                  onSelectModel={(model) => setModelFilter(model)}
                />
              )}
              {activeView === 'usage-cost' && (
                <UsageCostView
                  key={scopeRenderKey}
                  data={currentIndexData}
                  palette={palette}
                  resolveAgentLabel={resolveAgentLabel}
                  onSelectAgent={(id) => setSelectedAgent(id as PlatformId | 'all')}
                  onSelectProject={(proj) => setProjectFilter(proj)}
                  onSelectModel={(model) => setModelFilter(model)}
                />
              )}
              {activeView === 'projects' && (
                <ProjectActivityView
                  key={scopeRenderKey}
                  data={currentIndexData}
                  palette={palette}
                  resolveAgentLabel={resolveAgentLabel}
                  onSelectProject={(proj) => setProjectFilter(proj)}
                />
              )}
              {activeView === 'collab' && (
                <CollabStyleView
                  key={scopeRenderKey}
                  data={currentIndexData}
                  palette={palette}
                  resolveAgentLabel={resolveAgentLabel}
                  onSelectAgent={(id) => setSelectedAgent(id as PlatformId | 'all')}
                />
              )}
              {activeView === 'habits' && (
                <HabitRhythmView
                  key={scopeRenderKey}
                  data={currentIndexData}
                  palette={palette}
                />
              )}
              {activeView === 'growth' && (
                <GrowthReviewView
                  key={scopeRenderKey}
                  data={currentIndexData}
                  palette={palette}
                  resolveAgentLabel={resolveAgentLabel}
                />
              )}
              {activeView === 'diagnosis' && (
                <DiagnosisView
                  key={scopeRenderKey}
                  data={currentIndexData}
                  resolveAgentLabel={resolveAgentLabel}
                  onSelectProject={(proj) => setProjectFilter(proj)}
                />
              )}
            </>
          ) : loading ? (
            <section className="dt-group oc-card" role="status">
              <div className="oc-card-head">
                <span className="oc-card-title">正在加载「{scopeTitle}」数据…</span>
                <span className="oc-pill is-info">加载中</span>
              </div>
              <p className="oc-body-text">
                正在读取本机记录…
              </p>
            </section>
          ) : null
        )}

        <footer className="oc-footer-bar">
          <span>
            默认不保存对话正文、完整命令或代码。估算值仅供参考。
          </span>
          <button type="button" className="dt-btn" onClick={() => onNavigate('overview')}>
            查看账号额度
          </button>
        </footer>
      </div>
    </div>
  );
}
