import type { PlatformId } from '../types/platform';
import {
  computePeakInfo,
  loadDeepAnalyticsSnapshot,
  type AnalyticsRangeDays,
  type DataFidelity,
  type DeepAnalyticsLoaders,
  type DeepAnalyticsSnapshot,
  type ModelUsageSlice,
  type ProjectUsageSlice,
  type SessionInsightRecord,
} from './sessionAnalyticsService';

export type ProfileTabId =
  | 'overview'
  | 'value'
  | 'usage'
  | 'work'
  | 'collab'
  | 'habits'
  | 'growth'
  | 'diagnosis';

export type ProfileScopeKind = 'all' | 'agent' | 'account';

export type PillarId = 'resource' | 'productivity' | 'behavior' | 'diagnosis';

export interface DimensionSummary {
  id: string;
  name: string;
  pillar: PillarId;
  pillarLabel: string;
  color: string;
  score: number;
  headline: string;
  evidenceCount: number;
  targetTab: ProfileTabId;
}

export interface SubscriptionRow {
  id?: string;
  platformId: PlatformId;
  name: string;
  plan: string;
  monthlyUsd: number;
  apiValueUsd: number;
  utilizationPct: number;
  status: '超值' | '适中' | '偏低' | '闲置';
  suggestion: string;
}

export interface ProjectCostRow {
  project: string;
  sessions: number;
  apiValueUsd: number;
  sharePct: number;
}

export interface CrossAgentTaskItem {
  id: string;
  title: string;
  project: string;
  agents: PlatformId[];
  sessionsCount: number;
  totalHours: number;
  estimatedUsd: number;
  interventions: number;
  outcome: '已验收' | '进行中' | '待复盘';
  steps: Array<{ agentLabel: string; role: string; summary: string }>;
}

export interface WorryFreeRow {
  id?: string;
  platformId: PlatformId;
  name: string;
  avgInterventions: number;
  sampleSize: number;
  firstPassPct: number;
  autonomousStepsPerPrompt: number;
  color: string;
}

export interface DivisionMatrixRow {
  taskType: string;
  values: number[];
}

export interface TraitAxis {
  id: string;
  left: string;
  right: string;
  value: number;
  evidence: string;
}

export interface GrowthMilestone {
  date: string;
  title: string;
  detail: string;
}

export interface EvolutionPoint {
  month: string;
  interventionsPerTask: number;
  firstPassPct: number;
  complexTaskSharePct: number;
}

export interface AnomalyItem {
  id: string;
  type: '超长上下文' | '重复读取' | '失败循环' | '模型不匹配' | '账号闲置';
  severity: 'warn' | 'err' | 'info';
  title: string;
  target: string;
  summary: string;
  evidence: string;
  suggestion: string;
}

export interface OpportunityItem {
  id: string;
  category: '自动化机会' | '知识沉淀' | '提示词优化' | '模型选择' | '工作流沉淀' | '订阅优化';
  title: string;
  detail: string;
  impactLabel: string;
}

export interface ObjectProfileFilters {
  project: string;
  taskId: string;
  model: string;
}

export interface ObjectProfileSnapshot {
  source: 'live' | 'empty';
  hasData: boolean;
  dataFidelity: DataFidelity;
  scopeKind: ProfileScopeKind;
  selectedAgent: PlatformId | 'all';
  selectedAccountId: string | null;
  scopeKey: string;
  scopeNote?: string;
  rangeDays: AnalyticsRangeDays;
  scopeLabel: string;
  deep: DeepAnalyticsSnapshot;
  availableProjects: string[];
  availableTasks: Array<{ id: string; title: string }>;
  availableModels: string[];
  dimensions12: DimensionSummary[];
  coreFindings: Array<{
    id: string;
    label: '读懂我' | '提醒我' | '帮助我';
    tone: 'info' | 'warn' | 'ok';
    title: string;
    detail: string;
    targetTab: ProfileTabId;
  }>;
  valueCost: {
    monthlySubUsd: number;
    annualSubUsd: number;
    apiEquivalentUsd: number;
    paybackMultiple: number;
    costPerSessionUsd: number;
    idleSubCount: number;
    subscriptions: SubscriptionRow[];
    projectCosts: ProjectCostRow[];
    overlaps: Array<{ pair: string; overlapPct: number; note: string }>;
  };
  intensity: {
    levelBadge: '深度协作型' | '稳健日常型' | '轻度探索型' | '暂无数据';
    dailyPrompts: number;
    dailyActiveHours: number;
    currentStreak: number;
    longestStreak: number;
    selfHistoryPercentile: number;
    firstUsedDate: string;
    monthlyTrend: Array<{ month: string; promptsPerDay: number; activeHours: number }>;
  };
  usageResource: {
    burnVelocityPerDay: number;
    peakDayDate: string;
    peakDayTokens: number;
    interruptCount: number;
    underusedAccountNote: string;
  };
  workOutcome: {
    projectsCount: number;
    filesModified: number;
    commandsRun: number;
    testsRun: number;
    commitsLinked: number;
    docsGenerated: number;
    linesAdded: number;
    linesDeleted: number;
    addedSharePct: number;
    funnel: {
      activityFiles: number;
      outputCommits: number;
      verifiedTasks: number;
      revertedRatePct: number;
      discussOnlyPct: number;
    };
    domains: Array<{ name: string; sharePct: number; trend: '上升' | '持平' | '下降' }>;
    focusShiftSummary: string;
    tasks: CrossAgentTaskItem[];
  };
  collabEfficiency: {
    avgToolCallsPerPrompt: number;
    avgInterventionsPerTask: number;
    firstPassRatePct: number;
    reworkRatePct: number;
    selfRecoveryRatePct: number;
    avgAutonomousMinutes: number;
    aiWorryFree: WorryFreeRow[];
    divisionColumns: string[];
    divisionMatrix: DivisionMatrixRow[];
    divisionRoles: Array<{ role: string; agent: string; summary: string; color: string }>;
  };
  habitPersonality: {
    peakActiveWindow: string;
    peakActiveDay: string;
    peakEfficientWindow: string;
    dailyProjectSwitches: number;
    parallelAgentsAvg: number;
    shortVsLongTaskRatio: string;
    personalityTitle: string;
    personalitySubtitle: string;
    styleCandidates: Array<{ title: string; desc: string }>;
    traits: TraitAxis[];
  };
  growth: {
    milestones: GrowthMilestone[];
    evolutionSeries: EvolutionPoint[];
  };
  diagnosisOptimize: {
    featuredAnomaly: {
      title: string;
      caseTitle: string;
      repeatCommands: number;
      similarErrors: number;
      durationMinutes: number;
      steps: Array<'fail' | 'other' | 'ok'>;
      suggestion: string;
    } | null;
    anomalies: AnomalyItem[];
    opportunities: OpportunityItem[];
  };
}

export const PILLAR_META: Record<PillarId, { label: string; color: string }> = {
  resource: { label: '资源与价值', color: '#16a34a' },
  productivity: { label: '工作与生产力', color: '#3783df' },
  behavior: { label: '行为与成长', color: '#9470d8' },
  diagnosis: { label: '诊断与决策', color: '#db922e' },
};

function recomputeModelsFromSessions(sessions: SessionInsightRecord[]): ModelUsageSlice[] {
  const map = new Map<string, { totalTokens: number; estimatedUsd: number }>();
  for (const s of sessions) {
    if (!s.model || s.model === '—') continue;
    const prev = map.get(s.model) ?? { totalTokens: 0, estimatedUsd: 0 };
    prev.totalTokens += s.totalTokens;
    prev.estimatedUsd += s.estimatedUsd;
    map.set(s.model, prev);
  }
  const total = Array.from(map.values()).reduce((sum, x) => sum + x.totalTokens, 0);
  return Array.from(map.entries())
    .map(([model, v]) => ({
      model,
      totalTokens: v.totalTokens,
      estimatedUsd: v.estimatedUsd,
      sharePct: total > 0 ? Number(((v.totalTokens / total) * 100).toFixed(1)) : 0,
    }))
    .sort((a, b) => b.totalTokens - a.totalTokens);
}

function recomputeProjectsFromSessions(sessions: SessionInsightRecord[]): ProjectUsageSlice[] {
  const map = new Map<string, { sessions: number; totalTokens: number; estimatedUsd: number }>();
  for (const s of sessions) {
    const project = s.project?.trim();
    if (!project) continue;
    const prev = map.get(project) ?? { sessions: 0, totalTokens: 0, estimatedUsd: 0 };
    prev.sessions += 1;
    prev.totalTokens += s.totalTokens;
    prev.estimatedUsd += s.estimatedUsd;
    map.set(project, prev);
  }
  const totalTok = Array.from(map.values()).reduce((sum, x) => sum + x.totalTokens, 0);
  const totalSess = Array.from(map.values()).reduce((sum, x) => sum + x.sessions, 0);
  return Array.from(map.entries())
    .map(([project, v]) => {
      const denom = totalTok > 0 ? totalTok : Math.max(1, totalSess);
      const numer = totalTok > 0 ? v.totalTokens : v.sessions;
      return {
        project,
        sessions: v.sessions,
        totalTokens: v.totalTokens,
        estimatedUsd: v.estimatedUsd,
        sharePct: Number(((numer / denom) * 100).toFixed(1)),
      };
    })
    .sort((a, b) => (b.totalTokens - a.totalTokens) || (b.sessions - a.sessions));
}

function recomputeFilteredSnapshot(
  deep: DeepAnalyticsSnapshot,
  activeProject: string,
  activeModel: string,
): DeepAnalyticsSnapshot {
  if (activeProject === 'all' && activeModel === 'all') return deep;

  const filteredSessions = deep.sessions.filter((s) => {
    if (activeProject !== 'all' && s.project !== activeProject) return false;
    if (activeModel !== 'all' && s.model !== activeModel) return false;
    return true;
  });

  const totalTokens = filteredSessions.reduce((s, x) => s + x.totalTokens, 0);
  const inputTokens = filteredSessions.reduce((s, x) => s + x.inputTokens, 0);
  const outputTokens = filteredSessions.reduce((s, x) => s + x.outputTokens, 0);
  const thinkingTokens = filteredSessions.reduce((s, x) => s + x.thinkingTokens, 0);
  const cacheReadTokens = filteredSessions.reduce((s, x) => s + x.cacheReadTokens, 0);
  const cacheWriteTokens = filteredSessions.reduce((s, x) => s + x.cacheWriteTokens, 0);
  const cacheSavingsUsd = filteredSessions.reduce((s, x) => s + x.cacheSavingsUsd, 0);
  const estimatedUsd = filteredSessions.reduce((s, x) => s + x.estimatedUsd, 0);
  const promptTokens = inputTokens + cacheReadTokens + cacheWriteTokens;
  const cacheHitPct = promptTokens > 0 ? (cacheReadTokens / promptTokens) * 100 : 0;
  const totalTurns = filteredSessions.reduce((s, x) => s + x.turns, 0);
  const bloatedSessionCount = filteredSessions.filter(
    (x) => x.diagnosisTag === '上下文偏长',
  ).length;

  const byDay = new Map<string, SessionInsightRecord[]>();
  for (const s of filteredSessions) {
    const arr = byDay.get(s.date) ?? [];
    arr.push(s);
    byDay.set(s.date, arr);
  }
  const dailySeries = deep.dailySeries.map((pt) => {
    const rows = byDay.get(pt.date);
    if (!rows || rows.length === 0) {
      return {
        ...pt,
        inputTokens: 0,
        outputTokens: 0,
        thinkingTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        totalTokens: 0,
        sessions: 0,
        toolCalls: 0,
        estimatedUsd: 0,
        cacheSavingsUsd: 0,
      };
    }
    return {
      ...pt,
      inputTokens: rows.reduce((s, x) => s + x.inputTokens, 0),
      outputTokens: rows.reduce((s, x) => s + x.outputTokens, 0),
      thinkingTokens: rows.reduce((s, x) => s + x.thinkingTokens, 0),
      cacheReadTokens: rows.reduce((s, x) => s + x.cacheReadTokens, 0),
      cacheWriteTokens: rows.reduce((s, x) => s + x.cacheWriteTokens, 0),
      totalTokens: rows.reduce((s, x) => s + x.totalTokens, 0),
      sessions: rows.length,
      toolCalls: rows.reduce((s, x) => s + x.toolCalls, 0),
      estimatedUsd: rows.reduce((s, x) => s + x.estimatedUsd, 0),
      cacheSavingsUsd: rows.reduce((s, x) => s + x.cacheSavingsUsd, 0),
    };
  });

  const byModel = recomputeModelsFromSessions(filteredSessions);
  const byProject = recomputeProjectsFromSessions(filteredSessions);
  const peak =
    filteredSessions.length > 0
      ? computePeakInfo(deep.hourWeekdayMatrix)
      : { peakWeekdayLabel: '—', peakHourLabel: '—', workStyleBadge: '暂无数据' };

  return {
    ...deep,
    hasData: filteredSessions.length > 0,
    sessions: filteredSessions,
    dailySeries,
    byModel,
    byProject,
    peakWeekdayLabel: peak.peakWeekdayLabel,
    peakHourLabel: peak.peakHourLabel,
    workStyleBadge: peak.workStyleBadge,
    kpi: {
      ...deep.kpi,
      totalTokens,
      inputTokens,
      outputTokens,
      thinkingTokens,
      cacheReadTokens,
      cacheWriteTokens,
      cacheHitPct,
      cacheSavingsUsd,
      estimatedUsd,
      totalSessions: filteredSessions.length,
      avgTurnsPerSession:
        filteredSessions.length > 0
          ? Number((totalTurns / filteredSessions.length).toFixed(1))
          : 0,
      bloatedSessionCount,
    },
  };
}

export async function loadObjectProfileSnapshot(params: {
  selectedAgent: PlatformId | 'all';
  selectedAccountId: string | null;
  rangeDays: AnalyticsRangeDays;
  accounts: Array<{ id: string; platformId: PlatformId; label: string }>;
  scopeLabel: string;
  platformLabel?: string;
  accountLabel?: string | null;
  filters: ObjectProfileFilters;
  localSemanticEnabled: boolean;
  loaders?: DeepAnalyticsLoaders;
  deepOverride?: DeepAnalyticsSnapshot;
}): Promise<ObjectProfileSnapshot> {
  const {
    selectedAgent,
    selectedAccountId,
    rangeDays,
    accounts,
    scopeLabel,
    platformLabel,
    accountLabel,
    filters,
    loaders,
    deepOverride,
  } = params;

  const scopeKind: ProfileScopeKind = selectedAccountId
    ? 'account'
    : selectedAgent === 'all'
      ? 'all'
      : 'agent';
  const scopeKey = `${selectedAgent}:${selectedAccountId ?? 'all'}`;

  const deep =
    deepOverride ??
    (await loadDeepAnalyticsSnapshot({
      selectedAgent,
      selectedAccountId,
      rangeDays,
      accounts,
      scopeLabel,
      platformLabel,
      accountLabel,
      loaders,
    }));

  const availableProjects = deep.byProject.map((p) => p.project);
  const availableModels = deep.byModel.map((m) => m.model);

  // Ignore stale filters that do not belong to the currently selected left-tree object.
  const activeProject =
    filters.project !== 'all' && availableProjects.includes(filters.project)
      ? filters.project
      : 'all';
  const activeModel =
    filters.model !== 'all' && availableModels.includes(filters.model)
      ? filters.model
      : 'all';

  const effectiveDeep = recomputeFilteredSnapshot(deep, activeProject, activeModel);

  const hasData = effectiveDeep.hasData;
  const dataFidelity: DataFidelity = hasData ? effectiveDeep.dataFidelity : 'empty';
  const isTokenLevel = dataFidelity === 'tokens_and_sessions';
  const apiEquivalentUsd = effectiveDeep.kpi.estimatedUsd;
  const costPerSessionUsd =
    isTokenLevel && effectiveDeep.kpi.totalSessions > 0
      ? Number((apiEquivalentUsd / effectiveDeep.kpi.totalSessions).toFixed(2))
      : 0;

  const dailyPrompts =
    hasData && effectiveDeep.kpi.avgTurnsPerSession > 0
      ? Math.round(
          (effectiveDeep.kpi.totalSessions * effectiveDeep.kpi.avgTurnsPerSession) /
            Math.max(1, rangeDays),
        )
      : hasData
        ? Number((effectiveDeep.kpi.totalSessions / Math.max(1, rangeDays)).toFixed(1))
        : 0;

  const levelBadge: ObjectProfileSnapshot['intensity']['levelBadge'] = !hasData
    ? '暂无数据'
    : isTokenLevel
      ? dailyPrompts >= 90
        ? '深度协作型'
        : dailyPrompts >= 35
          ? '稳健日常型'
          : '轻度探索型'
      : effectiveDeep.kpi.totalSessions >= 30
        ? '深度协作型'
        : effectiveDeep.kpi.totalSessions >= 10
          ? '稳健日常型'
          : '轻度探索型';

  const earliestDate = effectiveDeep.sessions.reduce<string | null>((min, s) => {
    if (!s.date) return min;
    return !min || s.date < min ? s.date : min;
  }, null);

  const peakDay = [...effectiveDeep.dailySeries].sort(
    (a, b) => (b.totalTokens - a.totalTokens) || (b.sessions - a.sessions),
  )[0];
  const peakDayTokens = peakDay?.totalTokens ?? 0;
  const peakDaySessions = peakDay?.sessions ?? 0;
  const peakDayDate =
    peakDay && (peakDayTokens > 0 || peakDaySessions > 0) ? peakDay.date : '—';

  const anomalies: AnomalyItem[] = [];
  if (isTokenLevel && effectiveDeep.kpi.bloatedSessionCount > 0) {
    const worst = effectiveDeep.sessions.find((s) => s.diagnosisTag === '上下文偏长');
    anomalies.push({
      id: `ano-context-${scopeKey}`,
      type: '超长上下文',
      severity: 'warn',
      title: `发现 ${effectiveDeep.kpi.bloatedSessionCount} 场上下文偏长会话`,
      target: worst?.title ?? `${scopeLabel} 长对话会话`,
      summary: '后期单轮上下文体积较大，缓存命中率可能开始回落。',
      evidence: worst
        ? `单场 ${worst.turns} 轮，缓存命中 ${worst.cacheHitPct.toFixed(1)}%。`
        : `共 ${effectiveDeep.kpi.bloatedSessionCount} 场超过阈值。`,
      suggestion: '阶段性任务验收后新开会话，或先总结状态再续接。',
    });
  }

  const projectCosts: ProjectCostRow[] = effectiveDeep.byProject.map((p) => ({
    project: p.project,
    sessions: p.sessions,
    apiValueUsd: p.estimatedUsd,
    sharePct: p.sharePct,
  }));

  const milestones: GrowthMilestone[] = [];
  if (hasData) {
    if (earliestDate) {
      milestones.push({
        date: earliestDate,
        title: `${scopeLabel} · 最早本地记录`,
        detail: `本周期在「${scopeLabel}」内最早可追溯的会话日期。`,
      });
    }
    if (peakDayDate !== '—') {
      milestones.push({
        date: peakDayDate,
        title: `${scopeLabel} · 活跃峰值日`,
        detail: isTokenLevel
          ? `当天消耗 ${(peakDayTokens / 1000).toFixed(1)}K Token（${peakDaySessions} 场会话）。`
          : `当天记录到 ${peakDaySessions} 场本地会话。`,
      });
    }
    milestones.push({
      date: `近 ${rangeDays} 天`,
      title: `累计 ${effectiveDeep.kpi.totalSessions} 场真实会话`,
      detail:
        effectiveDeep.byProject.length > 0
          ? `关联 ${effectiveDeep.byProject.length} 个项目：${effectiveDeep.byProject
              .slice(0, 3)
              .map((p) => p.project)
              .join('、')}。`
          : `连续活跃 ${effectiveDeep.kpi.currentStreak} 天，最长连击 ${effectiveDeep.kpi.longestStreak} 天。`,
    });
  }

  const topAgent = effectiveDeep.byAgent[0];
  const topModel = effectiveDeep.byModel[0];
  const topProject = effectiveDeep.byProject[0];

  const dimensions12: DimensionSummary[] = [
    {
      id: 'd1',
      name: '经济价值',
      pillar: 'resource',
      pillarLabel: '资源与价值',
      color: PILLAR_META.resource.color,
      score: 0,
      headline: isTokenLevel ? `等价 $${apiEquivalentUsd.toFixed(2)}` : hasData ? '仅会话记录' : '待采集',
      evidenceCount: isTokenLevel ? effectiveDeep.kpi.totalSessions : 0,
      targetTab: 'value',
    },
    {
      id: 'd2',
      name: '使用强度',
      pillar: 'resource',
      pillarLabel: '资源与价值',
      color: PILLAR_META.resource.color,
      score: hasData
        ? Math.min(100, Math.round(isTokenLevel ? dailyPrompts * 1.2 : effectiveDeep.kpi.totalSessions * 3))
        : 0,
      headline: hasData
        ? effectiveDeep.kpi.avgTurnsPerSession > 0
          ? `日均 ${dailyPrompts} 轮`
          : `近 ${rangeDays} 天 ${effectiveDeep.kpi.totalSessions} 场`
        : '待采集',
      evidenceCount: hasData ? rangeDays : 0,
      targetTab: 'growth',
    },
    {
      id: 'd3',
      name: '资源掌控',
      pillar: 'resource',
      pillarLabel: '资源与价值',
      color: PILLAR_META.resource.color,
      score: isTokenLevel ? Math.round(effectiveDeep.kpi.cacheHitPct) : 0,
      headline: isTokenLevel ? `缓存命中 ${effectiveDeep.kpi.cacheHitPct.toFixed(0)}%` : hasData ? '仅会话记录' : '待采集',
      evidenceCount: isTokenLevel ? effectiveDeep.dailySeries.length : 0,
      targetTab: 'usage',
    },
    {
      id: 'd4',
      name: '工作成果',
      pillar: 'productivity',
      pillarLabel: '工作与生产力',
      color: PILLAR_META.productivity.color,
      score: hasData ? Math.min(100, 35 + effectiveDeep.byProject.length * 12) : 0,
      headline: hasData
        ? `${effectiveDeep.byProject.length} 个项目 · ${effectiveDeep.kpi.totalSessions} 场`
        : '待采集',
      evidenceCount: hasData ? effectiveDeep.byProject.length : 0,
      targetTab: 'work',
    },
    {
      id: 'd5',
      name: '协作效率',
      pillar: 'productivity',
      pillarLabel: '工作与生产力',
      color: PILLAR_META.productivity.color,
      score: 0,
      headline: '待采集',
      evidenceCount: 0,
      targetTab: 'collab',
    },
    {
      id: 'd6',
      name: '任务偏好',
      pillar: 'productivity',
      pillarLabel: '工作与生产力',
      color: PILLAR_META.productivity.color,
      score: topProject ? Math.min(100, Math.round(topProject.sharePct)) : 0,
      headline: topProject ? `主力 ${topProject.project}` : '待采集',
      evidenceCount: effectiveDeep.byProject.length,
      targetTab: 'work',
    },
    {
      id: 'd7',
      name: '行为习惯',
      pillar: 'behavior',
      pillarLabel: '行为与成长',
      color: PILLAR_META.behavior.color,
      score: hasData && effectiveDeep.peakHourLabel !== '—' ? 70 : 0,
      headline:
        hasData && effectiveDeep.peakHourLabel !== '—'
          ? `高峰 ${effectiveDeep.peakHourLabel}`
          : '待采集',
      evidenceCount: hasData ? effectiveDeep.sessions.length : 0,
      targetTab: 'habits',
    },
    {
      id: 'd8',
      name: '协作性格',
      pillar: 'behavior',
      pillarLabel: '行为与成长',
      color: PILLAR_META.behavior.color,
      score: 0,
      headline: '待采集',
      evidenceCount: 0,
      targetTab: 'habits',
    },
    {
      id: 'd9',
      name: '成长轨迹',
      pillar: 'behavior',
      pillarLabel: '行为与成长',
      color: PILLAR_META.behavior.color,
      score: hasData ? Math.min(100, effectiveDeep.kpi.activeDays90 * 2) : 0,
      headline: hasData ? `活跃 ${effectiveDeep.kpi.activeDays90} 天` : '待采集',
      evidenceCount: milestones.length,
      targetTab: 'growth',
    },
    {
      id: 'd10',
      name: '工具依赖',
      pillar: 'diagnosis',
      pillarLabel: '诊断与决策',
      color: PILLAR_META.diagnosis.color,
      score:
        scopeKind === 'all' && topAgent
          ? Math.min(100, Math.round(topAgent.sharePct))
          : topModel
            ? Math.min(100, Math.round(topModel.sharePct))
            : hasData
              ? 50
              : 0,
      headline:
        scopeKind === 'all' && topAgent
          ? `主力 ${topAgent.label}`
          : topModel
            ? `主力 ${topModel.model}`
            : hasData
              ? `${effectiveDeep.kpi.totalSessions} 场本地会话`
              : '待采集',
      evidenceCount:
        scopeKind === 'all' ? effectiveDeep.byAgent.length : effectiveDeep.byModel.length,
      targetTab: 'collab',
    },
    {
      id: 'd11',
      name: '异常诊断',
      pillar: 'diagnosis',
      pillarLabel: '诊断与决策',
      color: PILLAR_META.diagnosis.color,
      score: isTokenLevel ? Math.max(0, 100 - anomalies.length * 15) : 0,
      headline: isTokenLevel ? `发现 ${anomalies.length} 处` : hasData ? '仅会话记录' : '待采集',
      evidenceCount: anomalies.length,
      targetTab: 'diagnosis',
    },
    {
      id: 'd12',
      name: '优化潜力',
      pillar: 'diagnosis',
      pillarLabel: '诊断与决策',
      color: PILLAR_META.diagnosis.color,
      score: 0,
      headline: '待采集',
      evidenceCount: 0,
      targetTab: 'diagnosis',
    },
  ];

  const coreFindings: ObjectProfileSnapshot['coreFindings'] = hasData
    ? [
        {
          id: `f-usage-${scopeKey}`,
          label: '读懂我',
          tone: 'info',
          title:
            scopeKind === 'all' && effectiveDeep.byAgent.length > 0
              ? `已聚合 ${effectiveDeep.byAgent.length} 个 Agent · 活跃 ${effectiveDeep.kpi.activeDays90} 天`
              : `${scopeLabel} · ${effectiveDeep.workStyleBadge}`,
          detail:
            scopeKind === 'all' && effectiveDeep.byAgent.length > 0
              ? `已聚合 ${effectiveDeep.byAgent
                  .slice(0, 4)
                  .map((a) => a.label)
                  .join('、')} 共 ${effectiveDeep.kpi.totalSessions} 场本机会话，连续活跃 ${effectiveDeep.kpi.currentStreak} 天。`
              : `当前范围读取到 ${effectiveDeep.kpi.totalSessions} 场本地会话${
                  topProject ? `，最常用于「${topProject.project}」` : ''
                }${topModel ? `，主力模型 ${topModel.model}` : ''}。`,
          targetTab: 'usage',
        },
        ...(anomalies.length > 0
          ? [
              {
                id: `f-remind-${scopeKey}`,
                label: '提醒我' as const,
                tone: 'warn' as const,
                title: `发现 ${anomalies.length} 处超长上下文会话`,
                detail: anomalies[0].evidence,
                targetTab: 'diagnosis' as ProfileTabId,
              },
            ]
          : []),
        isTokenLevel
          ? {
              id: `f-cache-${scopeKey}`,
              label: '帮助我',
              tone: effectiveDeep.kpi.cacheHitPct >= 70 ? 'ok' : 'warn',
              title: `缓存命中率 ${effectiveDeep.kpi.cacheHitPct.toFixed(1)}%`,
              detail:
                effectiveDeep.kpi.cacheHitPct >= 70
                  ? '当前前缀缓存复用良好，可继续保持单任务聚焦。'
                  : '建议同一任务复用上下文，减少频繁切换系统提示词。',
              targetTab: 'usage',
            }
          : {
              id: `f-project-${scopeKey}`,
              label: '帮助我',
              tone: 'ok',
              title:
                effectiveDeep.byProject.length > 0
                  ? `聚焦 ${effectiveDeep.byProject.length} 个项目`
                  : `近 ${rangeDays} 天活跃 ${effectiveDeep.kpi.activeDays90} 天`,
              detail:
                effectiveDeep.byProject.length > 0
                  ? `最集中项目：${effectiveDeep.byProject
                      .slice(0, 2)
                      .map((p) => `${p.project}（${p.sessions} 场）`)
                      .join('、')}。`
                  : '该平台当前仅读取到会话频次与时间，未含 Token 费用明细。',
              targetTab: 'value',
            },
      ]
    : [];

  return {
    source: effectiveDeep.source,
    hasData,
    dataFidelity,
    scopeKind,
    selectedAgent,
    selectedAccountId,
    scopeKey,
    scopeNote: effectiveDeep.scopeNote,
    rangeDays,
    scopeLabel,
    deep: effectiveDeep,
    availableProjects,
    availableTasks: [],
    availableModels,
    dimensions12,
    coreFindings,
    valueCost: {
      monthlySubUsd: 0,
      annualSubUsd: 0,
      apiEquivalentUsd,
      paybackMultiple: 0,
      costPerSessionUsd,
      idleSubCount: 0,
      subscriptions: [],
      projectCosts,
      overlaps: [],
    },
    intensity: {
      levelBadge,
      dailyPrompts,
      dailyActiveHours: 0,
      currentStreak: effectiveDeep.kpi.currentStreak,
      longestStreak: effectiveDeep.kpi.longestStreak,
      selfHistoryPercentile: 0,
      firstUsedDate: earliestDate ?? '—',
      monthlyTrend: [],
    },
    usageResource: {
      burnVelocityPerDay: isTokenLevel
        ? Math.round(effectiveDeep.kpi.totalTokens / Math.max(1, rangeDays))
        : 0,
      peakDayDate,
      peakDayTokens,
      interruptCount: 0,
      underusedAccountNote: '',
    },
    workOutcome: {
      projectsCount: effectiveDeep.byProject.length,
      filesModified: 0,
      commandsRun: 0,
      testsRun: 0,
      commitsLinked: 0,
      docsGenerated: 0,
      linesAdded: 0,
      linesDeleted: 0,
      addedSharePct: 0,
      funnel: {
        activityFiles: 0,
        outputCommits: 0,
        verifiedTasks: 0,
        revertedRatePct: 0,
        discussOnlyPct: 0,
      },
      domains: [],
      focusShiftSummary: '',
      tasks: [],
    },
    collabEfficiency: {
      avgToolCallsPerPrompt: 0,
      avgInterventionsPerTask: 0,
      firstPassRatePct: 0,
      reworkRatePct: 0,
      selfRecoveryRatePct: 0,
      avgAutonomousMinutes: 0,
      aiWorryFree: [],
      divisionColumns: [],
      divisionMatrix: [],
      divisionRoles: [],
    },
    habitPersonality: {
      peakActiveWindow: effectiveDeep.peakHourLabel,
      peakActiveDay: effectiveDeep.peakWeekdayLabel,
      peakEfficientWindow: '—',
      dailyProjectSwitches: 0,
      parallelAgentsAvg: 0,
      shortVsLongTaskRatio: '—',
      personalityTitle: hasData ? effectiveDeep.workStyleBadge : '暂无画像数据',
      personalitySubtitle: hasData
        ? isTokenLevel
          ? `${scopeLabel} · 基于本机真实会话时间与用量汇总`
          : `${scopeLabel} · 基于本机真实会话文件时间与项目汇总`
        : `暂未读取到「${scopeLabel}」的本机真实会话日志`,
      styleCandidates: [],
      traits: [],
    },
    growth: {
      milestones,
      evolutionSeries: [],
    },
    diagnosisOptimize: {
      featuredAnomaly: null,
      anomalies,
      opportunities: [],
    },
  };
}
