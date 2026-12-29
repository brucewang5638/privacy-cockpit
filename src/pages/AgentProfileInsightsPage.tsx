import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArrowLeft,
  Bot,
  BriefcaseBusiness,
  Fingerprint,
  Gauge,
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
import { DEMO_AGENT_ACCOUNTS } from '../services/agentPrivacyProfiles';
import { useVaultAccounts } from '../services/songsongVaultService';
import { subscribeAmbient } from '../services/songsongAmbient';
import type { AnalyticsRangeDays } from '../services/sessionAnalyticsService';
import {
  loadObjectProfileSnapshot,
  type ObjectProfileFilters,
  type ObjectProfileSnapshot,
  type ProfileTabId,
} from '../services/objectProfilingService';
import { useAgentTreeStore } from '../stores/useAgentTreeStore';
import { useSelfPrivacyStore } from '../stores/useSelfPrivacyStore';
import { readChartPalette, type ChartPalette } from '../components/charts/EChartBox';
import { Eli5Tip } from '../components/common/Eli5Tip';
import { OverviewProfileTab } from '../components/profiling/OverviewProfileTab';
import { ValueCostTab } from '../components/profiling/ValueCostTab';
import { UsageResourceTab } from '../components/profiling/UsageResourceTab';
import { WorkOutcomeTab } from '../components/profiling/WorkOutcomeTab';
import { CollabEfficiencyTab } from '../components/profiling/CollabEfficiencyTab';
import { HabitPersonalityTab } from '../components/profiling/HabitPersonalityTab';
import { GrowthReviewTab } from '../components/profiling/GrowthReviewTab';
import { DiagnosisOptimizeTab } from '../components/profiling/DiagnosisOptimizeTab';
import './AgentProfileInsightsPage.css';

const RANGE_OPTIONS: Array<{ value: AnalyticsRangeDays; label: string }> = [
  { value: 7, label: '7 天' },
  { value: 30, label: '30 天' },
  { value: 90, label: '90 天' },
];

const PROFILE_TABS: Array<{ id: ProfileTabId; label: string; icon: ReactNode }> = [
  { id: 'overview', label: '综合画像', icon: <LayoutDashboard size={13} /> },
  { id: 'value', label: '价值与成本', icon: <Wallet size={13} /> },
  { id: 'usage', label: '用量与资源', icon: <Gauge size={13} /> },
  { id: 'work', label: '工作与成果', icon: <BriefcaseBusiness size={13} /> },
  { id: 'collab', label: '协作与效率', icon: <Bot size={13} /> },
  { id: 'habits', label: '行为与习惯', icon: <Fingerprint size={13} /> },
  { id: 'growth', label: '成长与回顾', icon: <TrendingUp size={13} /> },
  { id: 'diagnosis', label: '诊断与优化', icon: <Stethoscope size={13} /> },
];

export function AgentProfileInsightsPage({
  onNavigate,
}: {
  onNavigate: (page: Page) => void;
}) {
  const { t } = useTranslation();
  const selectedAgent = useAgentTreeStore((s) => s.selectedAgent);
  const selectedAccountId = useAgentTreeStore((s) => s.selectedAccountId);
  const setSelectedAgent = useAgentTreeStore((s) => s.setSelectedAgent);
  const selectAccount = useAgentTreeStore((s) => s.selectAccount);

  const vaultAll = useVaultAccounts('all');
  const [activeTab, setActiveTab] = useState<ProfileTabId>('overview');
  const [rangeDays, setRangeDays] = useState<AnalyticsRangeDays>(30);
  const [filters, setFilters] = useState<ObjectProfileFilters>({
    project: 'all',
    taskId: 'all',
    model: 'all',
  });
  const basicUsageStatsEnabled = useSelfPrivacyStore((s) => s.basicUsageStatsEnabled);
  const localSemanticEnabled = useSelfPrivacyStore((s) => s.localSemanticAnalysisEnabled);
  const consentState = useSelfPrivacyStore((s) => s.consentState);
  const consentSyncing = useSelfPrivacyStore((s) => s.consentSyncing);
  const consentError = useSelfPrivacyStore((s) => s.consentError);
  const hydrateConsentFromBackend = useSelfPrivacyStore((s) => s.hydrateConsentFromBackend);
  const setConsentPref = useSelfPrivacyStore((s) => s.setConsentPref);

  const [profile, setProfile] = useState<ObjectProfileSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [palette, setPalette] = useState<ChartPalette>(readChartPalette);

  useEffect(() => {
    void hydrateConsentFromBackend();
  }, [hydrateConsentFromBackend]);

  useEffect(() => {
    return subscribeAmbient(() => {
      window.requestAnimationFrame(() => setPalette(readChartPalette()));
    });
  }, []);

  const toggleLocalSemantic = () => {
    void setConsentPref('localSemanticAnalysisEnabled', !localSemanticEnabled);
  };

  const allAccounts = useMemo(() => {
    const out: Array<{ id: string; platformId: PlatformId; label: string }> = [];
    vaultAll.items.forEach((acc) => {
      out.push({ id: acc.id, platformId: acc.platformId, label: acc.label });
    });
    DEMO_AGENT_ACCOUNTS.forEach((demo) => {
      if (!out.some((x) => x.platformId === demo.platformId)) {
        out.push({ id: demo.id, platformId: demo.platformId, label: demo.label });
      }
    });
    return out;
  }, [vaultAll.items]);

  const scopedAccounts = useMemo(() => {
    if (selectedAgent === 'all') return allAccounts;
    const match = allAccounts.filter((a) => a.platformId === selectedAgent);
    return match.length > 0
      ? match
      : [
          {
            id: `default-${selectedAgent}`,
            platformId: selectedAgent,
            label: `${getPlatformLabel(selectedAgent, t)}-默认账号`,
          },
        ];
  }, [allAccounts, selectedAgent, t]);

  const activeAccount = useMemo(() => {
    if (!selectedAccountId) return null;
    return (
      scopedAccounts.find((a) => a.id === selectedAccountId) ??
      allAccounts.find((a) => a.id === selectedAccountId) ??
      null
    );
  }, [allAccounts, scopedAccounts, selectedAccountId]);

  const scopeTitle = activeAccount
    ? `${activeAccount.label}`
    : selectedAgent === 'all'
      ? '对象刻画中心'
      : `${getPlatformLabel(selectedAgent, t)} 对象刻画`;

  const loadProfile = useCallback(async () => {
    if (!basicUsageStatsEnabled) {
      setProfile(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const next = await loadObjectProfileSnapshot({
        selectedAgent,
        selectedAccountId: activeAccount?.id ?? null,
        rangeDays,
        accounts: allAccounts,
        scopeLabel: scopeTitle,
        filters,
        localSemanticEnabled,
      });
      setProfile(next);
    } finally {
      setLoading(false);
    }
  }, [
    activeAccount?.id,
    allAccounts,
    basicUsageStatsEnabled,
    filters,
    localSemanticEnabled,
    rangeDays,
    scopeTitle,
    selectedAgent,
  ]);

  useEffect(() => {
    void loadProfile();
  }, [loadProfile]);

  const hasExtraFilters =
    filters.project !== 'all' || filters.taskId !== 'all' || filters.model !== 'all';

  return (
    <div className="dt-page">
      <header className="dt-toolbar">
        <div className="dt-toolbar-left">
          {selectedAgent !== 'all' ? (
            <button
              type="button"
              className="dt-btn dt-btn-icon"
              title="返回全部对象"
              aria-label="返回全部对象"
              onClick={() => {
                if (activeAccount) selectAccount(selectedAgent, null);
                else setSelectedAgent('all');
              }}
            >
              <ArrowLeft size={14} />
            </button>
          ) : (
            <ScanFace size={16} style={{ color: 'var(--dt-accent)', flexShrink: 0 }} />
          )}
          {selectedAgent !== 'all' && renderPlatformIcon(selectedAgent, 16)}
          <h1 className="dt-toolbar-title">{scopeTitle}</h1>
          <Eli5Tip text="读懂我 · 记录我 · 分析我 · 提醒我 · 帮助我。从 12 个维度认识你与 AI 的协作关系，支持跨 Agent、账号、项目、任务与模型多对象联动分析。" />
          <span className="dt-tag">
            {profile?.source === 'live' ? '本地真实日志' : '演示刻画样本'}
          </span>
        </div>

        <div className="dt-toolbar-right">
          <button
            type="button"
            className={`dt-btn oc-semantic-btn${localSemanticEnabled ? ' is-on' : ''}`}
            onClick={toggleLocalSemantic}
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
            onClick={() => void loadProfile()}
          >
            <RefreshCw size={13} className={loading ? 'spin' : undefined} />
            <span>刷新</span>
          </button>
        </div>
      </header>

      {/* Global Object Selector Bar */}
      <div className="oc-scope-bar" aria-label="全局对象选择器">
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
              <button
                type="button"
                className={`oc-scope-chip${!activeAccount ? ' is-active' : ''}`}
                onClick={() => selectAccount(selectedAgent, null)}
              >
                {getPlatformLabel(selectedAgent, t)}
              </button>
            </>
          )}
          {activeAccount && (
            <>
              <span className="oc-scope-sep">/</span>
              <span className="oc-scope-chip is-active">{activeAccount.label}</span>
            </>
          )}
        </div>

        <div className="oc-scope-filters">
          <select
            className="oc-select"
            aria-label="按项目筛选"
            value={filters.project}
            onChange={(e) => setFilters((f) => ({ ...f, project: e.target.value }))}
          >
            <option value="all">全部项目</option>
            {(profile?.availableProjects ?? []).map((p) => (
              <option key={p} value={p}>{p}</option>
            ))}
          </select>

          <select
            className="oc-select"
            aria-label="按任务筛选"
            value={filters.taskId}
            onChange={(e) => setFilters((f) => ({ ...f, taskId: e.target.value }))}
          >
            <option value="all">全部任务</option>
            {(profile?.availableTasks ?? []).map((tk) => (
              <option key={tk.id} value={tk.id}>{tk.title}</option>
            ))}
          </select>

          <select
            className="oc-select"
            aria-label="按模型筛选"
            value={filters.model}
            onChange={(e) => setFilters((f) => ({ ...f, model: e.target.value }))}
          >
            <option value="all">全部模型</option>
            {(profile?.availableModels ?? []).map((m) => (
              <option key={m} value={m}>{m}</option>
            ))}
          </select>

          {hasExtraFilters && (
            <button
              type="button"
              className="dt-btn-ghost"
              onClick={() => setFilters({ project: 'all', taskId: 'all', model: 'all' })}
            >
              重置
            </button>
          )}
        </div>
      </div>

      {/* 8-View Horizontal Sub-Navigation */}
      <nav className="oc-subnav" aria-label="对象刻画视图">
        {PROFILE_TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            className={`oc-subnav-btn${activeTab === tab.id ? ' is-active' : ''}`}
            aria-current={activeTab === tab.id ? 'page' : undefined}
            onClick={() => setActiveTab(tab.id)}
          >
            <span className="oc-subnav-icon">{tab.icon}</span>
            <span>{tab.label}</span>
          </button>
        ))}
      </nav>

      <div className="dt-body">
        {selectedAgent !== 'all' && scopedAccounts.length > 0 && (
          <div className="oc-account-strip">
            <button
              type="button"
              className={`dt-seg-btn oc-acc-pill${!activeAccount ? ' is-active' : ''}`}
              onClick={() => selectAccount(selectedAgent, null)}
            >
              全部 {scopedAccounts.length} 个账号
            </button>
            {scopedAccounts.map((acc) => (
              <button
                key={acc.id}
                type="button"
                className={`dt-seg-btn oc-acc-pill${activeAccount?.id === acc.id ? ' is-active' : ''}`}
                onClick={() => selectAccount(selectedAgent, acc.id)}
              >
                {acc.label}
              </button>
            ))}
          </div>
        )}

        {!basicUsageStatsEnabled && (
          <section className="dt-group oc-card" role="status" aria-label="数据采集已暂停">
            <div className="oc-card-head">
              <span className="oc-card-title">
                {consentState === 'uninitialized'
                  ? '首次使用需要你确认本地用量统计授权'
                  : consentState === 'corrupt'
                    ? '隐私授权文件已损坏，采集已自动暂停'
                    : consentState === 'read_error'
                      ? '隐私授权文件读取失败，采集已自动暂停'
                      : '基础用量统计已在「隐私防护 → 自身隐私」中关闭'}
              </span>
              <span className="oc-pill is-warn">
                {consentState === 'uninitialized' ? '等待授权' : '已停止采集'}
              </span>
            </div>
            <p className="oc-body-text">
              对象刻画中心默认关闭且不会上传任何数据到云端。仅在你明确同意后，才会在本机读取和聚合会话统计数据。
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
                onClick={() => void setConsentPref('basicUsageStatsEnabled', true)}
              >
                {consentSyncing ? '正在保存授权…' : '允许本地统计'}
              </button>
              <button type="button" className="dt-btn" onClick={() => onNavigate('privacy-shield')}>
                去隐私防护管理授权
              </button>
            </div>
          </section>
        )}

        {basicUsageStatsEnabled && profile && (
          <>
            {activeTab === 'overview' && (
              <OverviewProfileTab profile={profile} palette={palette} onSelectTab={setActiveTab} />
            )}
            {activeTab === 'value' && (
              <ValueCostTab profile={profile} palette={palette} />
            )}
            {activeTab === 'usage' && (
              <UsageResourceTab profile={profile} palette={palette} />
            )}
            {activeTab === 'work' && (
              <WorkOutcomeTab profile={profile} palette={palette} />
            )}
            {activeTab === 'collab' && (
              <CollabEfficiencyTab profile={profile} palette={palette} />
            )}
            {activeTab === 'habits' && (
              <HabitPersonalityTab
                profile={profile}
                palette={palette}
                localSemanticEnabled={localSemanticEnabled}
              />
            )}
            {activeTab === 'growth' && (
              <GrowthReviewTab profile={profile} palette={palette} />
            )}
            {activeTab === 'diagnosis' && (
              <DiagnosisOptimizeTab profile={profile} />
            )}
          </>
        )}

        <footer className="oc-footer-bar">
          <span>
            {profile?.source === 'live'
              ? '当前展示基于本机真实会话日志汇总；涉及语义分类均在本地完成。'
              : '当前为浏览器演示刻画样本；不虚构任何「超过全球 X% 用户」榜单。接入桌面端真实日志后自动切换。'}
          </span>
          <button type="button" className="dt-btn" onClick={() => onNavigate('overview')}>
            去账号库看实时额度
          </button>
        </footer>
      </div>
    </div>
  );
}
