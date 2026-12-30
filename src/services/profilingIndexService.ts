/**
 * Frontend IPC client for the unified incremental profiling index (`profiling_index.sqlite`).
 *
 * Guarantees:
 * - Zero fake/demo data fallback on error or non-Tauri environments.
 * - Memory cache keyed by `agentId|rangeDays|project|model|schemaVersion|metricVersion`.
 * - Monotonic request sequence guard so rapid Agent/filter switches never render stale data.
 */

import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import {
  formatExactInt,
  formatLargeNumber,
  formatPctSafe,
  formatTokensSafe,
  type DataFidelity,
  type MetricCredibility,
  type MetricValueState,
} from '../utils/profilingFormat';

export const PROFILING_PROGRESS_EVENT = 'profiling:index-progress';
export const UNASSIGNED_PROJECT_KEY = '__unassigned__';

export interface AnnotatedMetric<T> {
  value: T | null;
  credibility: MetricCredibility;
  state: MetricValueState;
  note?: string;
}

export interface ProfilingQueryRequest {
  agentId: string;
  rangeDays: 7 | 30 | 90;
  project?: string | null;
  model?: string | null;
  startDay?: string | null;
  endDay?: string | null;
}

export interface ProfilingSyncRequest {
  priorityAgent?: string | null;
  rebuild?: boolean;
  force?: boolean;
  rangeDays?: number | null;
}

export interface AgentCoverageStatus {
  agentId: string;
  totalFiles: number;
  indexedFiles: number;
  partialFiles: number;
  deferredFiles: number;
  failedFiles: number;
  sessionsCount: number;
  hasTokens: boolean;
  hasBehavior: boolean;
  dataFidelity: DataFidelity;
  earliestEventMs: number | null;
  latestEventMs: number | null;
}

export interface ProfilingIndexStatus {
  schemaVersion: number;
  metricVersion: number;
  totalFiles: number;
  indexedFiles: number;
  partialFiles: number;
  deferredFiles: number;
  failedFiles: number;
  verifiedRecentDays: number;
  isIndexing: boolean;
  isPaused: boolean;
  authorized: boolean;
  indexSizeBytes: number;
  lastUpdatedAtMs: number;
  priorityAgent: string | null;
  agents: AgentCoverageStatus[];
  lastError?: string;
}

export interface ProfilingProgressEvent {
  status: ProfilingIndexStatus;
  phase: string;
  currentAgent: string | null;
  processedInRun: number;
}

export interface DailyPoint {
  day: string;
  sessions: number;
  prompts: number;
  turns: number;
  toolCalls: number;
  toolErrors: number;
  activeDurationMs: number;
  inputTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  estimatedUsd: number;
  cacheSavingsUsd: number;
}

export interface HourWeekdayCell {
  weekday: number;
  hour: number;
  tokens: number;
  prompts: number;
  turns: number;
  activeDurationMs: number;
}

export type PricingStatus = 'priced' | 'explicit_free' | 'unpriced';

export type ProjectTrust =
  | 'explicit'
  | 'workspace_db'
  | 'repo_root'
  | 'inferred'
  | 'unassigned';

export interface ModelSlice {
  model: string;
  tokens: number;
  estimatedUsd: number;
  turns: number;
  sharePct: number;
  pricingStatus?: PricingStatus;
  pricingSource?: string;
  cacheReadMultiplier?: number;
  cacheWriteMultiplier?: number;
}

export interface ProjectSlice {
  project: string;
  sessions: number;
  prompts: number;
  tokens: number;
  estimatedUsd: number;
  activeDurationMs: number;
  sharePct: number;
  isUnassigned?: boolean;
  projectTrust?: ProjectTrust;
}

export interface ProjectAgentCell {
  project: string;
  agentId: string;
  sessions: number;
  prompts: number;
  tokens: number;
  isUnassigned?: boolean;
}

export interface AgentSlice {
  agentId: string;
  sessions: number;
  prompts: number;
  turns: number;
  toolCalls: number;
  toolSucceeded?: number;
  toolErrors: number;
  toolUnknown?: number;
  toolOutcomeCoveragePct?: number;
  toolErrorRatePct?: number | null;
  userAborts: number;
  subagentCalls: number;
  mcpCalls: number;
  planModeUses: number;
  totalTokens: number;
  pricedTokens?: number;
  unpricedTokens?: number;
  freeTokens?: number;
  pricingCoveragePct?: number;
  estimatedUsd: number;
  activeDurationMs: number;
  dataFidelity: DataFidelity;
  sharePct: number;
}

export interface ToolCategorySlice {
  toolCategory: string;
  calls: number;
  succeeded?: number;
  errors: number;
  unknownOutcomes?: number;
  outcomeCoveragePct?: number;
  errorRatePct: number;
  knownErrorRatePct?: number | null;
  sharePct: number;
}

export interface SessionSummaryRow {
  fileKey: string;
  agentId: string;
  sessionId: string;
  titleRedacted: string;
  primaryProject: string | null;
  matchedProject?: string | null;
  projectTrust?: ProjectTrust;
  primaryModel: string | null;
  matchedModel?: string | null;
  startedAtMs: number | null;
  endedAtMs: number | null;
  activeDurationMs: number;
  turns: number;
  userPrompts: number;
  toolCalls: number;
  toolErrors: number;
  userAborts: number;
  compactionCount: number;
  totalTokens: number;
  lifetimeTotalTokens?: number;
  lifetimeTurns?: number;
  isCrossWindow?: boolean;
  isFilteredSubset?: boolean;
  isChildThread?: boolean;
  cacheHitPct: number;
  estimatedUsd: number;
  dataFidelity: DataFidelity;
}

export interface DiagnosticRow {
  id: string;
  fileKey: string;
  agentId: string;
  sessionId: string;
  project?: string;
  model?: string;
  kind: string;
  severity: string;
  detectedAtMs: number;
  count: number;
  evidenceJson: Record<string, unknown>;
}

export interface WindowAggregates {
  activeDays: AnnotatedMetric<number>;
  sessions: AnnotatedMetric<number>;
  mainSessions?: AnnotatedMetric<number>;
  childSessions?: AnnotatedMetric<number>;
  prompts: AnnotatedMetric<number>;
  turns: AnnotatedMetric<number>;
  totalTokens: AnnotatedMetric<number>;
  inputTokens: AnnotatedMetric<number>;
  outputTokens: AnnotatedMetric<number>;
  thinkingTokens: AnnotatedMetric<number>;
  cacheReadTokens: AnnotatedMetric<number>;
  cacheWriteTokens: AnnotatedMetric<number>;
  cacheHitPct: AnnotatedMetric<number>;
  estimatedUsd: AnnotatedMetric<number>;
  cacheSavingsUsd: AnnotatedMetric<number>;
  pricedTokens?: AnnotatedMetric<number>;
  unpricedTokens?: AnnotatedMetric<number>;
  freeTokens?: AnnotatedMetric<number>;
  pricingCoveragePct?: AnnotatedMetric<number>;
  unpricedModelCount?: number;
  unpricedModels?: string[];
  toolCalls: AnnotatedMetric<number>;
  toolSucceeded?: AnnotatedMetric<number>;
  toolErrors: AnnotatedMetric<number>;
  toolUnknown?: AnnotatedMetric<number>;
  orphanToolResults?: number;
  toolOutcomeCoveragePct?: AnnotatedMetric<number>;
  toolErrorRatePct: AnnotatedMetric<number>;
  avgToolCallsPerPrompt: AnnotatedMetric<number>;
  avgPromptsPerSession: AnnotatedMetric<number>;
  medianTurnsPerSession?: AnnotatedMetric<number>;
  medianPromptsPerSession?: AnnotatedMetric<number>;
  medianToolsPerSession?: AnnotatedMetric<number>;
  medianTokensPerSession?: AnnotatedMetric<number>;
  medianActiveDurationMs?: AnnotatedMetric<number>;
  fileReads: AnnotatedMetric<number>;
  fileEdits: AnnotatedMetric<number>;
  commandsRun: AnnotatedMetric<number>;
  testsRun: AnnotatedMetric<number>;
  docsWritten: AnnotatedMetric<number>;
  subagentCalls: AnnotatedMetric<number>;
  mcpCalls: AnnotatedMetric<number>;
  planModeUses: AnnotatedMetric<number>;
  userAborts: AnnotatedMetric<number>;
  compactionCount: AnnotatedMetric<number>;
  activeDurationMs: AnnotatedMetric<number>;
  distinctProjects: AnnotatedMetric<number>;
  unassignedProjectTokens?: number;
  unassignedProjectSessions?: number;
  projectAttributionCoveragePct?: number;
  projectSwitches: AnnotatedMetric<number>;
  maxConcurrentAgents: AnnotatedMetric<number>;
  concurrentAgentMinutes: AnnotatedMetric<number>;
  shortSessions: AnnotatedMetric<number>;
  longSessions: AnnotatedMetric<number>;
}

export interface PeriodDelta {
  current: number | null;
  previous: number | null;
  deltaAbs: number | null;
  deltaPct: number | null;
  state: MetricValueState;
}

export interface GrowthComparison {
  previousWindowDays: number;
  previousWindowStartDay: string;
  previousWindowEndDay: string;
  previousWindowCovered: boolean;
  previousCoverageGapDays: number;
  previousMissingDays?: number;
  currentLeadingEmptyDays?: number;
  hasPauseGapInPrevious?: boolean;
  previousCoverageNote?: string;
  activeDays: PeriodDelta;
  sessions: PeriodDelta;
  totalTokens: PeriodDelta;
  avgToolCallsPerPrompt: PeriodDelta;
  toolErrorRatePct: PeriodDelta;
  subagentCalls: PeriodDelta;
  distinctProjects: PeriodDelta;
}

export interface ProfilingQueryResponse {
  schemaVersion: number;
  metricVersion: number;
  agentId: string;
  rangeDays: number;
  projectFilter: string | null;
  modelFilter: string | null;
  windowStartDay: string;
  windowEndDay: string;
  dataFidelity: DataFidelity;
  status: ProfilingIndexStatus;
  current: WindowAggregates;
  growth: GrowthComparison;
  dailySeries: DailyPoint[];
  previousDailySeries: DailyPoint[];
  calendar90d: DailyPoint[];
  hourWeekdayMatrix: HourWeekdayCell[];
  weekdaySessions: number;
  weekendSessions: number;
  weekdayPrompts?: number;
  weekendPrompts?: number;
  weekdayTurns?: number;
  weekendTurns?: number;
  totalDiagnosticsCount?: number;
  diagnosticSessionCount?: number;
  currentStreakDays: number;
  longestStreakDays: number;
  availableProjects: string[];
  availableModels: string[];
  byModel: ModelSlice[];
  byProject: ProjectSlice[];
  projectAgentMatrix: ProjectAgentCell[];
  byAgent: AgentSlice[];
  byToolCategory: ToolCategorySlice[];
  topSessions: SessionSummaryRow[];
  diagnostics: DiagnosticRow[];
  earliestRecordMs: number | null;
  queryElapsedMs: number;
}

export type ProfilingViewId =
  | 'overview'
  | 'usage-cost'
  | 'projects'
  | 'collab'
  | 'habits'
  | 'growth'
  | 'diagnosis';

export function buildProfilingCacheKey(
  req: ProfilingQueryRequest,
  schemaVersion = 1,
  metricVersion = 1,
): string {
  const agent = (req.agentId || 'all').trim() || 'all';
  const project = (req.project || 'all').trim() || 'all';
  const model = (req.model || 'all').trim() || 'all';
  const rangePart = req.startDay && req.endDay ? `|${req.startDay}~${req.endDay}` : '';
  return `${agent}|${req.rangeDays}|${project}|${model}${rangePart}|s${schemaVersion}|m${metricVersion}`;
}

export function isProfilingResponseForScope(
  resp: ProfilingQueryResponse | null,
  scope: {
    agentId: string;
    rangeDays: number;
    project: string;
    model: string;
    startDay?: string | null;
    endDay?: string | null;
  },
): resp is ProfilingQueryResponse {
  if (!resp) return false;
  const baseMatch =
    resp.agentId === scope.agentId &&
    resp.rangeDays === scope.rangeDays &&
    (resp.projectFilter ?? 'all') === scope.project &&
    (resp.modelFilter ?? 'all') === scope.model;
  if (!baseMatch) return false;
  if (scope.startDay && scope.endDay) {
    return resp.windowStartDay === scope.startDay && resp.windowEndDay === scope.endDay;
  }
  return true;
}

export function isTauriRuntime(): boolean {
  return (
    typeof window !== 'undefined' &&
    Boolean((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__)
  );
}

const queryCache = new Map<string, ProfilingQueryResponse>();
const MAX_CACHE_ENTRIES = 64;

export function getCachedProfilingQuery(req: ProfilingQueryRequest): ProfilingQueryResponse | null {
  if (req.startDay || req.endDay) {
    // Drilldown queries always query SQLite directly so outer cache stays clean.
    return null;
  }
  const baseKey = buildProfilingCacheKey(req);
  const direct = queryCache.get(baseKey);
  if (direct) return direct;
  const prefix = `${(req.agentId || 'all').trim()}|${req.rangeDays}|${(req.project || 'all').trim()}|${(req.model || 'all').trim()}|s`;
  for (const [k, v] of queryCache.entries()) {
    if (k.startsWith(prefix)) return v;
  }
  return null;
}

export function setCachedProfilingQuery(resp: ProfilingQueryResponse): void {
  const key = buildProfilingCacheKey(
    {
      agentId: resp.agentId,
      rangeDays: (resp.rangeDays === 7 || resp.rangeDays === 90 ? resp.rangeDays : 30) as 7 | 30 | 90,
      project: resp.projectFilter ?? 'all',
      model: resp.modelFilter ?? 'all',
    },
    resp.schemaVersion,
    resp.metricVersion,
  );
  if (queryCache.has(key)) {
    queryCache.delete(key);
  } else if (queryCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = queryCache.keys().next().value;
    if (oldest) queryCache.delete(oldest);
  }
  queryCache.set(key, resp);
}

export function clearProfilingQueryCache(): void {
  queryCache.clear();
}

export class StaleProfilingRequestGuard {
  private seq = 0;

  next(): number {
    this.seq += 1;
    return this.seq;
  }

  isLatest(token: number): boolean {
    return token === this.seq;
  }

  invalidate(): void {
    this.seq += 1;
  }
}

export async function queryProfilingIndex(
  request: ProfilingQueryRequest,
  fetcher: (req: ProfilingQueryRequest) => Promise<ProfilingQueryResponse> = (req) =>
    invoke<ProfilingQueryResponse>('profiling_query_index', { request: req }),
): Promise<ProfilingQueryResponse> {
  const resp = await fetcher(request);
  if (!request.startDay && !request.endDay) {
    setCachedProfilingQuery(resp);
  }
  return resp;
}

export async function getProfilingIndexStatus(): Promise<ProfilingIndexStatus> {
  return invoke<ProfilingIndexStatus>('profiling_get_index_status');
}

export async function startProfilingIndexSync(
  request?: ProfilingSyncRequest,
): Promise<ProfilingIndexStatus> {
  return invoke<ProfilingIndexStatus>('profiling_start_index_sync', { request: request ?? null });
}

export async function pauseProfilingIndexSync(): Promise<void> {
  await invoke('profiling_pause_index_sync');
}

export async function clearProfilingIndex(): Promise<void> {
  await invoke('profiling_clear_index');
  clearProfilingQueryCache();
}

export async function subscribeProfilingProgress(
  handler: (event: ProfilingProgressEvent) => void,
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  return listen<ProfilingProgressEvent>(PROFILING_PROGRESS_EVENT, (ev) => {
    handler(ev.payload);
  });
}

export interface OverviewCrossInsight {
  label: string;
  text: string;
  tone: 'accent' | 'ok' | 'warn' | 'muted';
}

export interface KeyChangeInsight {
  id: string;
  title: string;
  detail: string;
  tone: 'good' | 'bad' | 'accent' | 'muted';
  targetView: ProfilingViewId;
}

export interface OverviewDiscovery {
  id: string;
  title: string;
  detail: string;
  tone: 'accent' | 'ok' | 'warn' | 'muted';
  targetView: ProfilingViewId;
  actionLabel: string;
}

export interface SeriesBucketPoint extends DailyPoint {
  label: string;
  startDay: string;
  endDay: string;
  dayCount: number;
}

/**
 * Group a daily series into ~7-day buckets for readable 90-day trend views.
 */
export function aggregateWeeklySeries(points: DailyPoint[]): SeriesBucketPoint[] {
  if (points.length === 0) return [];
  const buckets: SeriesBucketPoint[] = [];
  for (let i = 0; i < points.length; i += 7) {
    const slice = points.slice(i, i + 7);
    const first = slice[0];
    const last = slice[slice.length - 1];
    const acc: SeriesBucketPoint = {
      day: first.day,
      label: `${first.day.slice(5)}~${last.day.slice(5)}`,
      startDay: first.day,
      endDay: last.day,
      dayCount: slice.length,
      sessions: 0,
      prompts: 0,
      turns: 0,
      toolCalls: 0,
      toolErrors: 0,
      activeDurationMs: 0,
      inputTokens: 0,
      outputTokens: 0,
      thinkingTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      totalTokens: 0,
      estimatedUsd: 0,
      cacheSavingsUsd: 0,
    };
    for (const pt of slice) {
      acc.sessions += pt.sessions;
      acc.prompts += pt.prompts;
      acc.turns += pt.turns;
      acc.toolCalls += pt.toolCalls;
      acc.toolErrors += pt.toolErrors;
      acc.activeDurationMs += pt.activeDurationMs;
      acc.inputTokens += pt.inputTokens;
      acc.outputTokens += pt.outputTokens;
      acc.thinkingTokens += pt.thinkingTokens;
      acc.cacheReadTokens += pt.cacheReadTokens;
      acc.cacheWriteTokens += pt.cacheWriteTokens;
      acc.totalTokens += pt.totalTokens;
      acc.estimatedUsd += pt.estimatedUsd;
      acc.cacheSavingsUsd += pt.cacheSavingsUsd;
    }
    buckets.push(acc);
  }
  return buckets;
}

/**
 * Cross-metric factual portrait builder for the Overview view.
 * Avoids repeating raw KPI counts and never outputs deterministic growth claims
 * when the previous equal-length window is not fully covered.
 */
export function buildFactualOverviewSummary(
  resp: ProfilingQueryResponse,
  resolveAgentLabel: (id: string) => string,
): {
  title: string;
  bullets: OverviewCrossInsight[];
} {
  const sessions = resp.current.sessions.value ?? 0;
  const activeAgents = resp.byAgent.filter((a) => a.sessions > 0);
  const totalSessionsFromAgents = activeAgents.reduce((s, a) => s + a.sessions, 0) || sessions;
  const totalTokensFromAgents =
    activeAgents.reduce((s, a) => s + a.totalTokens, 0) || (resp.current.totalTokens.value ?? 0);

  if (sessions === 0) {
    return {
      title: resp.status.isIndexing
        ? '正在整理你的本机 AI 使用记录…'
        : `近 ${resp.rangeDays} 天内暂无符合当前筛选条件的记录`,
      bullets: [
        {
          label: '数据状态',
          text: resp.status.isIndexing
            ? '首批会话分析完成后将自动呈现跨指标画像与行为发现。'
            : '无模拟数据填充；可切换其他时间跨度或查看全部对象。',
          tone: 'muted',
        },
      ],
    };
  }

  // Strictly separate HUMAN prompt schedule from AI background turns (never fallback prompts -> turns!)
  let totalPrompts = 0;
  let nightPrompts = 0;
  let totalTurns = 0;
  let nightTurns = 0;
  for (const cell of resp.hourWeekdayMatrix) {
    totalPrompts += cell.prompts;
    totalTurns += cell.turns;
    if (cell.hour >= 19 || cell.hour <= 2) {
      nightPrompts += cell.prompts;
      nightTurns += cell.turns;
    }
  }
  const nightSharePct = totalPrompts > 0 ? (nightPrompts / totalPrompts) * 100 : null;
  const aiNightTurnSharePct = totalTurns > 0 ? (nightTurns / totalTurns) * 100 : null;

  const bySessions = [...activeAgents].sort((a, b) => b.sessions - a.sessions);
  const leadAgent = bySessions[0];
  const bullets: OverviewCrossInsight[] = [];

  // Title anchored on real user prompt rhythm (clean grammar for both `all` and single Agent)
  const timePhrase =
    nightSharePct !== null && nightSharePct >= 50
      ? '夜间（19:00–03:00）发指令较集中'
      : nightSharePct !== null && nightSharePct >= 30
        ? '晚间发指令活跃度较高'
        : nightSharePct !== null
          ? '发指令主要集中在日间时段'
          : aiNightTurnSharePct !== null && aiNightTurnSharePct >= 50
            ? 'AI 在夜间持续运行轮次较多'
            : `近 ${resp.rangeDays} 天协作记录摘要`;
  const title =
    resp.agentId === 'all' && leadAgent
      ? `你以 ${resolveAgentLabel(leadAgent.agentId)} 为日常主力，${timePhrase}`
      : `${resolveAgentLabel(resp.agentId)}：${timePhrase}`;

  // Bullet 1: Explicit session share vs token share distinction
  if (resp.agentId === 'all' && leadAgent && totalSessionsFromAgents > 0) {
    const leadSessShare = (leadAgent.sessions / totalSessionsFromAgents) * 100;
    const leadTokShare =
      totalTokensFromAgents > 0 ? (leadAgent.totalTokens / totalTokensFromAgents) * 100 : 0;
    bullets.push({
      label: '日常主力',
      text: `${resolveAgentLabel(leadAgent.agentId)} 承担了 ${leadSessShare.toFixed(1)}% 的会话（${leadAgent.sessions} / ${totalSessionsFromAgents} 场），占总 Token 处理量的 ${leadTokShare.toFixed(1)}%。`,
      tone: 'accent',
    });
  }

  // Bullet 2: High-concentration agent discovery (e.g. Claude few sessions, high token ratio)
  if (resp.agentId === 'all' && totalSessionsFromAgents > 0 && totalTokensFromAgents > 0) {
    const concentrated = activeAgents
      .map((a) => {
        const sPct = (a.sessions / totalSessionsFromAgents) * 100;
        const tPct = (a.totalTokens / totalTokensFromAgents) * 100;
        return { a, sPct, tPct, ratio: sPct > 0 ? tPct / sPct : 0 };
      })
      .filter((x) => x.a.agentId !== leadAgent?.agentId && x.ratio >= 2.2 && x.tPct >= 5)
      .sort((x, y) => y.ratio - x.ratio)[0];
    if (concentrated) {
      bullets.push({
        label: '高度集中',
        text: `${resolveAgentLabel(concentrated.a.agentId)} 仅占 ${concentrated.sPct.toFixed(1)}% 会话（${concentrated.a.sessions} 场），却贡献了 ${concentrated.tPct.toFixed(1)}% 的 Token 处理量，多为长上下文深度任务。`,
        tone: 'warn',
      });
    }
  }

  // Bullet 3: Human prompt schedule vs AI background turns (no conflation)
  const avgTools = resp.current.avgToolCallsPerPrompt.value;
  const cacheHit = resp.current.cacheHitPct.value;
  if (avgTools !== null && avgTools > 0) {
    const scheduleText =
      nightSharePct !== null && aiNightTurnSharePct !== null && aiNightTurnSharePct - nightSharePct >= 15
        ? `（你夜间发指令 ${nightSharePct.toFixed(0)}%，AI 夜间运行 ${aiNightTurnSharePct.toFixed(0)}% 轮次）`
        : nightSharePct !== null
          ? `（仅按你的发指令时间统计，夜间约 ${nightSharePct.toFixed(0)}%）`
          : '';
    const cacheText =
      cacheHit !== null && cacheHit > 0
        ? `；缓存读取命中 ${formatPctSafe(cacheHit, 1)}`
        : '';
    bullets.push({
      label: '协作深度',
      text: `平均每条指令触发 ${avgTools.toFixed(1)} 次工具调用${scheduleText}${cacheText}。`,
      tone: 'ok',
    });
  }

  // Bullet 4: Period comparison ONLY when 100% covered
  if (resp.growth.previousWindowCovered) {
    const tokPct = resp.growth.totalTokens.deltaPct;
    const sessPct = resp.growth.sessions.deltaPct;
    if (tokPct !== null && sessPct !== null) {
      const relation =
        tokPct > sessPct + 8
          ? '单场会话平均消耗明显上升'
          : sessPct > tokPct + 8
            ? '单场会话趋于精简'
            : '两者增速基本同步';
      bullets.push({
        label: '周期变化',
        text: `对比上一周期（${resp.growth.previousWindowStartDay} 至 ${resp.growth.previousWindowEndDay}），Token ${tokPct >= 0 ? '增长' : '下降'} ${Math.abs(tokPct).toFixed(1)}%，会话 ${sessPct >= 0 ? '增长' : '下降'} ${Math.abs(sessPct).toFixed(1)}%，${relation}。`,
        tone: 'accent',
      });
    }
  } else if (resp.growth.previousCoverageNote) {
    bullets.push({
      label: '历史覆盖',
      text: resp.growth.previousCoverageNote,
      tone: 'muted',
    });
  }

  return { title, bullets: bullets.slice(0, 4) };
}

/**
 * Distill at most 3 high-signal, clickable discoveries strictly grounded in current-window facts.
 * Never pads with empty filler when evidence is insufficient.
 */
export function buildOverviewDiscoveries(
  resp: ProfilingQueryResponse,
  resolveAgentLabel: (id: string) => string,
): OverviewDiscovery[] {
  const candidates: Array<{ score: number; item: OverviewDiscovery }> = [];
  const sessions = resp.current.sessions.value ?? 0;
  if (sessions === 0) return [];

  // 1. Human vs AI off-hours execution split
  let totalPrompts = 0;
  let nightPrompts = 0;
  let totalTurns = 0;
  let nightTurns = 0;
  for (const c of resp.hourWeekdayMatrix) {
    totalPrompts += c.prompts;
    totalTurns += c.turns;
    if (c.hour >= 19 || c.hour <= 2) {
      nightPrompts += c.prompts;
      nightTurns += c.turns;
    }
  }
  if (totalPrompts >= 5 && totalTurns >= 20) {
    const pNight = (nightPrompts / totalPrompts) * 100;
    const tNight = (nightTurns / totalTurns) * 100;
    if (tNight - pNight >= 15) {
      candidates.push({
        score: 88 + (tNight - pNight),
        item: {
          id: 'ai-night-bg',
          title: '存在让 AI 跨夜间连续运行的行为',
          detail: `你仅在夜间发出 ${pNight.toFixed(0)}% 的指令，但 AI 有 ${tNight.toFixed(0)}% 的执行轮次落在 19:00–03:00。`,
          tone: 'accent',
          targetView: 'habits',
          actionLabel: '查看作息分布',
        },
      });
    }
  }

  // 2. Top-2 project concentration
  const assignedProjects = resp.byProject.filter((p) => !p.isUnassigned && p.project !== UNASSIGNED_PROJECT_KEY);
  const totalTok = resp.byProject.reduce((s, p) => s + p.tokens, 0);
  if (assignedProjects.length >= 3 && totalTok > 0) {
    const top2 = assignedProjects.slice(0, 2);
    const share = (top2.reduce((s, p) => s + p.tokens, 0) / totalTok) * 100;
    if (share >= 60) {
      candidates.push({
        score: 82 + (share - 60) * 0.5,
        item: {
          id: 'project-focus',
          title: `投入高度集中在 ${top2[0].project} 等 2 个项目`,
          detail: `前两大项目占当前范围 Token 处理量的 ${share.toFixed(1)}%。`,
          tone: 'ok',
          targetView: 'projects',
          actionLabel: '查看项目活动',
        },
      });
    }
  }

  // 3. Cross-agent division anomaly (prompts share vs tool share)
  if (resp.agentId === 'all' && resp.byAgent.length >= 2) {
    const totP = resp.byAgent.reduce((s, a) => s + a.prompts, 0);
    const totT = resp.byAgent.reduce((s, a) => s + a.toolCalls, 0);
    if (totP >= 20 && totT >= 50) {
      const highTool = resp.byAgent
        .map((a) => ({ a, pPct: (a.prompts / totP) * 100, tPct: (a.toolCalls / totT) * 100 }))
        .filter((x) => x.pPct >= 5 && x.tPct - x.pPct >= 12)
        .sort((x, y) => (y.tPct - y.pPct) - (x.tPct - x.pPct))[0];
      if (highTool) {
        candidates.push({
          score: 80 + (highTool.tPct - highTool.pPct),
          item: {
            id: 'agent-tool-intensity',
            title: `${resolveAgentLabel(highTool.a.agentId)} 记录了更高的单指令调用强度`,
            detail: `仅占 ${highTool.pPct.toFixed(1)}% 用户指令，却记录了 ${highTool.tPct.toFixed(1)}% 的工具调用（各平台日志粒度可能不同）。`,
            tone: 'accent',
            targetView: 'collab',
            actionLabel: '对比协作方式',
          },
        });
      }
    }
  }

  // 4. Priority diagnostics worth reviewing
  const priorityDiag = resp.diagnostics.filter((d) => d.kind === 'repeated_failure' || d.kind === 'high_abort_rate');
  if (priorityDiag.length > 0) {
    const uniqSessions = new Set(priorityDiag.map((d) => d.fileKey)).size;
    candidates.push({
      score: 92,
      item: {
        id: 'priority-review',
        title: `${uniqSessions} 场会话出现连续失败或高频中止`,
        detail: `共检测到 ${priorityDiag.length} 条优先复盘线索，可结合原始统计证据查看是否值得优化。`,
        tone: 'warn',
        targetView: 'diagnosis',
        actionLabel: '去值得复盘',
      },
    });
  }

  // 5. Longest streak
  if (resp.longestStreakDays >= 7 && candidates.length < 3) {
    candidates.push({
      score: 65,
      item: {
        id: 'streak-highlight',
        title: `近 90 天最长连续活跃 ${formatExactInt(resp.longestStreakDays)} 天`,
        detail: `当前连续活跃 ${formatExactInt(resp.currentStreakDays)} 天，已形成较稳定的协作节奏。`,
        tone: 'ok',
        targetView: 'habits',
        actionLabel: '查看活跃日历',
      },
    });
  }

  // 6. Unpriced models coverage caution
  if ((resp.current.unpricedModelCount ?? 0) > 0 && (resp.current.unpricedTokens?.value ?? 0) > 0) {
    const cov = resp.current.pricingCoveragePct?.value ?? 0;
    candidates.push({
      score: 76,
      item: {
        id: 'pricing-gap',
        title: `${resp.current.unpricedModelCount} 个模型暂无参考定价`,
        detail: `当前仅计入已覆盖价格的 ${cov.toFixed(1)}% Token；未覆盖模型不会被按 $0 计算。`,
        tone: 'muted',
        targetView: 'usage-cost',
        actionLabel: '查看计价覆盖',
      },
    });
  }

  return candidates
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map((x) => x.item);
}

/**
 * Distill 3–5 highest-signal period changes instead of repeating 7 raw KPI deltas.
 */
export function buildKeyChangeInsights(resp: ProfilingQueryResponse): KeyChangeInsight[] {
  const g = resp.growth;
  if (!g.previousWindowCovered) {
    return [
      {
        id: 'coverage-gap',
        title: '上一等长周期尚未完整覆盖',
        detail:
          g.previousCoverageNote ||
          `当前需要完整覆盖 ${g.previousWindowStartDay} 至 ${g.previousWindowEndDay} 才能计算确定性环比结论。`,
        tone: 'muted',
        targetView: 'growth',
      },
    ];
  }

  const insights: Array<{ score: number; item: KeyChangeInsight }> = [];

  if (g.totalTokens.deltaPct !== null && g.sessions.deltaPct !== null) {
    const diff = g.totalTokens.deltaPct - g.sessions.deltaPct;
    if (Math.abs(diff) >= 5) {
      insights.push({
        score: Math.abs(diff) + 20,
        item: {
          id: 'tokens-per-session',
          title: diff > 0 ? '单次会话消耗上升' : '单次会话趋于轻量',
          detail: `Token 变化 ${g.totalTokens.deltaPct >= 0 ? '+' : ''}${g.totalTokens.deltaPct.toFixed(1)}% vs 会话变化 ${g.sessions.deltaPct >= 0 ? '+' : ''}${g.sessions.deltaPct.toFixed(1)}%。`,
          tone: diff > 0 ? 'accent' : 'good',
          targetView: 'usage-cost',
        },
      });
    }
  }

  if (g.subagentCalls.deltaPct !== null && Math.abs(g.subagentCalls.deltaAbs ?? 0) >= 3) {
    const pct = g.subagentCalls.deltaPct;
    insights.push({
      score: Math.min(90, Math.abs(pct)),
      item: {
        id: 'subagent-shift',
        title: pct > 0 ? '子代理协作明显增多' : '子代理调用减少',
        detail: `本期 ${formatLargeNumber(g.subagentCalls.current)} 次（较上期 ${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%）。`,
        tone: pct > 0 ? 'accent' : 'muted',
        targetView: 'collab',
      },
    });
  }

  if (g.toolErrorRatePct.deltaAbs !== null && Math.abs(g.toolErrorRatePct.deltaAbs) >= 0.3) {
    const improved = g.toolErrorRatePct.deltaAbs < 0;
    insights.push({
      score: Math.abs(g.toolErrorRatePct.deltaAbs) * 18 + 15,
      item: {
        id: 'tool-stability',
        title: improved ? '工具执行更加稳定' : '工具报错率有所抬升',
        detail: `报错率从 ${(g.toolErrorRatePct.previous ?? 0).toFixed(1)}% 变为 ${(g.toolErrorRatePct.current ?? 0).toFixed(1)}%（${g.toolErrorRatePct.deltaAbs > 0 ? '+' : ''}${g.toolErrorRatePct.deltaAbs.toFixed(1)} pp）。`,
        tone: improved ? 'good' : 'bad',
        targetView: 'diagnosis',
      },
    });
  }

  if (g.distinctProjects.deltaAbs !== null && g.distinctProjects.deltaAbs !== 0) {
    const up = g.distinctProjects.deltaAbs > 0;
    insights.push({
      score: Math.abs(g.distinctProjects.deltaAbs) * 8 + 12,
      item: {
        id: 'project-scope',
        title: up ? '活跃项目范围扩大' : '精力更集中于少数项目',
        detail: `涉及项目从 ${formatLargeNumber(g.distinctProjects.previous)} 个变为 ${formatLargeNumber(g.distinctProjects.current)} 个。`,
        tone: up ? 'accent' : 'good',
        targetView: 'projects',
      },
    });
  }

  if (g.avgToolCallsPerPrompt.deltaPct !== null && Math.abs(g.avgToolCallsPerPrompt.deltaPct) >= 8) {
    const up = g.avgToolCallsPerPrompt.deltaPct > 0;
    insights.push({
      score: Math.abs(g.avgToolCallsPerPrompt.deltaPct),
      item: {
        id: 'autonomy-depth',
        title: up ? '单指令自主工具链拉长' : '交互趋于短平快',
        detail: `每条指令均值从 ${(g.avgToolCallsPerPrompt.previous ?? 0).toFixed(1)} 次变为 ${(g.avgToolCallsPerPrompt.current ?? 0).toFixed(1)} 次（含 ${formatTokensSafe(resp.current.totalTokens.value)} 总处理 Token）。`,
        tone: 'accent',
        targetView: 'collab',
      },
    });
  }

  return insights
    .sort((a, b) => b.score - a.score)
    .slice(0, 5)
    .map((x) => x.item);
}
