import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArrowLeft,
  Bot,
  BriefcaseBusiness,
  Fingerprint,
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
import { useAgentTreeStore } from '../stores/useAgentTreeStore';
import { useSelfPrivacyStore } from '../stores/useSelfPrivacyStore';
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
  { id: 'overview', label: '综合画像', icon: <LayoutDashboard size={13} /> },
  { id: 'usage-cost', label: '用量与成本', icon: <Wallet size={13} /> },
  { id: 'projects', label: '项目与执行活动', icon: <BriefcaseBusiness size={13} /> },
  { id: 'collab', label: '协作方式', icon: <Bot size={13} /> },
  { id: 'habits', label: '行为与习惯', icon: <Fingerprint size={13} /> },
  { id: 'growth', label: '成长与回顾', icon: <TrendingUp size={13} /> },
  { id: 'diagnosis', label: '异常诊断', icon: <Stethoscope size={13} /> },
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
      agentId === 'all' ? '全部对象' : getPlatformLabel(agentId as PlatformId, t),
    [t],
  );

  const platformLabel = resolveAgentLabel(selectedAgent);
  const scopeTitle = selectedAgent === 'all' ? '对象刻画中心' : `${platformLabel} 对象刻画`;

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
        setQueryError('当前为非桌面端环境，仅在桌面端读取本地真实日志索引（无模拟数据）。');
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
        setQueryError(err instanceof Error ? err.message : String(err));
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
                title="返回全部对象"
                aria-label="返回全部对象"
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
            <Eli5Tip text="所有分析均在本地完成，默认不保存对话正文、完整命令和代码内容。每项数据都会标明是实测、计算还是估算。" />
            {currentIndexData ? (
              <DataFidelityBadge fidelity={currentIndexData.dataFidelity} />
            ) : (
              <span className="dt-tag">{loading ? '读取缓存中…' : '本地真实日志'}</span>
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
            <button
              type="button"
              className={`dt-btn oc-semantic-btn${localSemanticEnabled ? ' is-on' : ''}`}
              onClick={() =>
                void setConsentPref('localSemanticAnalysisEnabled', !localSemanticEnabled)
              }
              title="开启后仅在本地分析任务主题与协作风格；关闭后只做基础频次统计"
            >
              <span className="oc-sem-dot" aria-hidden="true" />
              <span>本地语义</span>
            </button>

            <div className="dt-seg" role="tablist" aria-label="时间跨度">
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
            <span className="oc-scope-label">对象：</span>
            <button
              type="button"
              className={`oc-scope-chip${selectedAgent === 'all' ? ' is-active' : ''}`}
              onClick={() => setSelectedAgent('all')}
            >
              全部对象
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
              className="oc-select"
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
            </select>

            <select
              className="oc-select"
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

      {/* 7-View Horizontal Sub-Navigation */}
      <nav className="oc-subnav" aria-label="对象刻画视图">
        <div className="oc-shell-inner oc-subnav-inner">
          {PROFILE_VIEWS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              className={`oc-subnav-btn${activeView === tab.id ? ' is-active' : ''}`}
              aria-current={activeView === tab.id ? 'page' : undefined}
              onClick={() => setActiveView(tab.id)}
            >
              <span className="oc-subnav-icon">{tab.icon}</span>
              <span>{tab.label}</span>
            </button>
          ))}
        </div>
      </nav>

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
                  ? '点一下按钮，即可开启「对象刻画」'
                  : consentState === 'corrupt'
                    ? '授权文件已损坏，本地统计已自动暂停'
                    : consentState === 'read_error'
                      ? '授权文件读取失败，本地统计已自动暂停'
                      : '本地统计当前处于关闭状态'}
              </span>
              <span className="oc-pill is-warn">
                {consentState === 'uninitialized' ? '等待授权' : '本地统计已关闭'}
              </span>
            </div>
            <p className="oc-body-text">
              对象刻画默认关闭且绝不上传云端。未授权期间禁止扫描本地日志；恢复授权后默认不补采暂停期间的数据。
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
                {consentSyncing ? '正在开启…' : '开启本地对象刻画'}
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
              <span className="oc-pill is-err">无模拟数据回退</span>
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
                正在读取当前对象的本地统计结果，请稍候。
              </p>
            </section>
          ) : null
        )}

        <footer className="oc-footer-bar">
          <span>
            默认不持久化对话正文、完整命令和代码内容；指标均独立标注「实测 / 计算 / 估算 / 暂不可用」可信度。
          </span>
          <button type="button" className="dt-btn" onClick={() => onNavigate('overview')}>
            去账号库看实时额度
          </button>
        </footer>
      </div>
    </div>
  );
}
