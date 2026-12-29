import { invoke } from '@tauri-apps/api/core';
import type { PlatformId } from '../types/platform';
import type { DashboardBundleResponse } from '../types/antigravityTokenUsage';
import type { CodexSessionUsageReport, CodexSessionUsageRequest } from '../types/codex';
import type { T3CodeUsageSummary } from '../types/t3codeUsage';
import { queryAntigravityTokenUsage } from './antigravityTokenUsageService';
import { querySessionUsage, querySessionUsageRequests } from './codexInstanceService';
import { buildT3codeUsageQuery, getT3codeUsageSummary } from './t3codeUsageService';
import { matchesAgentScope } from './vault/vaultScanHelpers';

export type AnalyticsRangeDays = 7 | 30 | 90;

export type DataFidelity = 'tokens_and_sessions' | 'sessions_only' | 'empty';

export type SessionDiagnosisTag =
  | '上下文偏长'
  | '缓存高效'
  | '工具密集'
  | '思考重度'
  | '轻量快问';

export interface DailyTokenPoint {
  date: string; // YYYY-MM-DD
  label: string; // MM-DD
  inputTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  sessions: number;
  toolCalls: number;
  estimatedUsd: number;
  cacheSavingsUsd: number;
}

export interface SessionInsightRecord {
  id: string;
  title: string;
  date: string; // YYYY-MM-DD
  platformId: PlatformId;
  accountId: string;
  accountLabel: string;
  project?: string;
  sizeBytes?: number;
  model: string;
  turns: number;
  inputTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  cacheHitPct: number;
  toolCalls: number;
  estimatedUsd: number;
  cacheSavingsUsd: number;
  diagnosisTag: SessionDiagnosisTag;
}

export interface ToolUsageSlice {
  key: string;
  label: string;
  calls: number;
  sharePct: number;
}

export interface ModelUsageSlice {
  model: string;
  totalTokens: number;
  estimatedUsd: number;
  sharePct: number;
}

export interface ProjectUsageSlice {
  project: string;
  sessions: number;
  totalTokens: number;
  estimatedUsd: number;
  sharePct: number;
}

export interface AgentUsageSlice {
  platformId: PlatformId;
  label: string;
  sessions: number;
  totalTokens: number;
  estimatedUsd: number;
  sharePct: number;
}

export interface HourWeekdayCell {
  weekday: number; // 0 = 周一 .. 6 = 周日
  hour: number; // 0 .. 23
  value: number;
}

export interface AnalystConclusion {
  id: string;
  tone: 'ok' | 'warn' | 'info';
  title: string;
  detail: string;
}

export interface DiskSessionItem {
  sessionId: string;
  agentId: string;
  title: string;
  workspacePath?: string | null;
  updatedAtMs?: number | null;
  sizeBytes?: number;
  messageCount?: number | null;
}

export interface DiskSessionListResponse {
  agentId: string;
  agentName: string;
  totalCount: number;
  totalBytes: number;
  sessions: DiskSessionItem[];
  note?: string | null;
}

export interface DeepAnalyticsLoaders {
  queryAntigravity?: (params: {
    preset: '7d' | '30d' | 'all';
    granularity: 'day';
    page: number;
    pageSize: number;
    accountId?: string;
  }) => Promise<DashboardBundleResponse | null>;
  queryCodexReport?: (params: {
    fromTimestamp: number;
    toTimestamp: number;
    instanceId?: string;
    includeProjects?: boolean;
  }) => Promise<CodexSessionUsageReport | null>;
  queryCodexRequests?: (params: {
    fromTimestamp: number;
    toTimestamp: number;
    instanceId?: string;
  }) => Promise<CodexSessionUsageRequest[]>;
  queryT3codeSummary?: (rangeDays: AnalyticsRangeDays) => Promise<T3CodeUsageSummary | null>;
  listDiskSessions?: (agentId: string) => Promise<DiskSessionListResponse | null>;
}

export interface DeepAnalyticsSnapshot {
  source: 'live' | 'empty';
  hasData: boolean;
  dataFidelity: DataFidelity;
  scopeNote?: string;
  rangeDays: AnalyticsRangeDays;
  scopeLabel: string;
  kpi: {
    totalTokens: number;
    inputTokens: number;
    outputTokens: number;
    thinkingTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    cacheHitPct: number;
    cacheSavingsUsd: number;
    estimatedUsd: number;
    totalSessions: number;
    avgTurnsPerSession: number;
    totalToolCalls: number;
    activeDays90: number;
    currentStreak: number;
    longestStreak: number;
    bloatedSessionCount: number;
  };
  dailySeries: DailyTokenPoint[];
  calendar90d: Array<{ date: string; totalTokens: number; sessions: number; estimatedUsd: number }>;
  hourWeekdayMatrix: HourWeekdayCell[];
  peakWeekdayLabel: string;
  peakHourLabel: string;
  workStyleBadge: string;
  sessions: SessionInsightRecord[];
  byModel: ModelUsageSlice[];
  byProject: ProjectUsageSlice[];
  byAgent: AgentUsageSlice[];
  byTool: ToolUsageSlice[];
  conclusions: AnalystConclusion[];
}

export const WEEKDAY_LABELS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

const DISK_SESSION_AGENT_LABELS: Array<{ platformId: PlatformId; label: string }> = [
  { platformId: 'claude_manager', label: 'Claude' },
  { platformId: 'cursor', label: 'Cursor' },
  { platformId: 'github-copilot', label: 'GitHub Copilot' },
  { platformId: 'windsurf', label: 'Devin' },
  { platformId: 'kiro', label: 'Kiro' },
  { platformId: 'gemini_desktop', label: 'Gemini' },
  { platformId: 'trae', label: 'Trae' },
  { platformId: 'codebuddy', label: 'CodeBuddy' },
  { platformId: 'workbuddy', label: 'WorkBuddy' },
  { platformId: 'qoder', label: 'Qoder' },
  { platformId: 'zed', label: 'Zed' },
  { platformId: 'zcode', label: 'ZCode' },
];

export function resolveDiskSessionAgentId(platformId: PlatformId): string | null {
  switch (platformId) {
    case 'antigravity':
    case 'antigravity_ide':
      return 'antigravity';
    case 'trae':
    case 'trae_solo':
    case 'trae_cn':
    case 'trae_solo_cn':
      return 'trae';
    case 'codebuddy':
    case 'codebuddy_cn':
      return 'codebuddy';
    case 'workbuddy':
    case 'workbuddy_ai':
      return 'workbuddy';
    case 'qoder':
    case 'qoder_cn':
      return 'qoder';
    case 'codex':
    case 'claude_manager':
    case 'cursor':
    case 'github-copilot':
    case 'windsurf':
    case 'kiro':
    case 'gemini_desktop':
    case 'zed':
    case 'zcode':
      return platformId;
    default:
      return null;
  }
}

export function formatCompactTokens(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0';
  if (value >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(2)}B`;
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}K`;
  return String(Math.round(value));
}

export function formatUsd(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '$0.00';
  if (value >= 100) return `$${value.toFixed(0)}`;
  if (value >= 10) return `$${value.toFixed(1)}`;
  return `$${value.toFixed(2)}`;
}

export function formatPct(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0%';
  return `${value.toFixed(1)}%`;
}

function toLocalIsoDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function toDateFromEpoch(ts: number): Date {
  return ts < 1_000_000_000_000 ? new Date(ts * 1000) : new Date(ts);
}

function extractProjectName(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw.trim().replace(/[/\\]+$/, '');
  if (!cleaned) return undefined;
  const withoutScheme = cleaned.replace(/^file:\/\//i, '');
  const parts = withoutScheme.split(/[/\\]+/).filter(Boolean);
  const last = parts[parts.length - 1];
  return last && last.length > 0 ? last : undefined;
}

function buildPastDates(days: number): Date[] {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const out: Date[] = [];
  for (let i = days - 1; i >= 0; i -= 1) {
    const dt = new Date(today);
    dt.setDate(today.getDate() - i);
    out.push(dt);
  }
  return out;
}

function emptyMatrix(): HourWeekdayCell[] {
  const out: HourWeekdayCell[] = [];
  for (let wd = 0; wd < 7; wd += 1) {
    for (let hr = 0; hr < 24; hr += 1) {
      out.push({ weekday: wd, hour: hr, value: 0 });
    }
  }
  return out;
}

function buildMatrixFromMap(mat: Map<string, number>): HourWeekdayCell[] {
  const out: HourWeekdayCell[] = [];
  for (let wd = 0; wd < 7; wd += 1) {
    for (let hr = 0; hr < 24; hr += 1) {
      out.push({ weekday: wd, hour: hr, value: mat.get(`${wd}-${hr}`) ?? 0 });
    }
  }
  return out;
}

function classifySession(
  turns: number,
  cacheHitPct: number,
  toolCalls: number,
  thinkingRatio: number,
  totalTokens: number,
): SessionDiagnosisTag {
  if ((turns >= 26 && cacheHitPct < 66) || (turns >= 32 && totalTokens > 650_000)) {
    return '上下文偏长';
  }
  if (toolCalls >= 30) return '工具密集';
  if (thinkingRatio >= 0.16) return '思考重度';
  if (cacheHitPct >= 75) return '缓存高效';
  return '轻量快问';
}

export function computeStreaks(days: Array<{ totalTokens: number; sessions?: number }>): {
  activeDays: number;
  currentStreak: number;
  longestStreak: number;
} {
  let activeDays = 0;
  let longest = 0;
  let run = 0;
  const isActive = (d: { totalTokens: number; sessions?: number }) =>
    d.totalTokens > 0 || (d.sessions ?? 0) > 0;
  for (const d of days) {
    if (isActive(d)) {
      activeDays += 1;
      run += 1;
      if (run > longest) longest = run;
    } else {
      run = 0;
    }
  }
  let current = 0;
  for (let i = days.length - 1; i >= 0; i -= 1) {
    if (isActive(days[i])) current += 1;
    else if (i < days.length - 1) break;
  }
  return { activeDays, currentStreak: current, longestStreak: longest };
}

export function computePeakInfo(matrix: HourWeekdayCell[]): {
  peakWeekdayLabel: string;
  peakHourLabel: string;
  workStyleBadge: string;
} {
  let best: HourWeekdayCell | null = null;
  let morningSum = 0;
  let afternoonSum = 0;
  let nightSum = 0;
  for (const cell of matrix) {
    if (cell.value > 0 && (!best || cell.value > best.value)) {
      best = cell;
    }
    if (cell.hour >= 6 && cell.hour < 12) morningSum += cell.value;
    else if (cell.hour >= 12 && cell.hour < 19) afternoonSum += cell.value;
    else nightSum += cell.value;
  }
  if (!best) {
    return {
      peakWeekdayLabel: '—',
      peakHourLabel: '—',
      workStyleBadge: '暂无数据',
    };
  }
  const workStyleBadge =
    nightSum >= morningSum && nightSum >= afternoonSum
      ? '深夜冲刺型'
      : morningSum >= afternoonSum
        ? '上午高产型'
        : '下午稳态型';
  return {
    peakWeekdayLabel: WEEKDAY_LABELS[best.weekday] ?? '—',
    peakHourLabel: `${String(best.hour).padStart(2, '0')}:00`,
    workStyleBadge,
  };
}

function buildConclusions(params: {
  dataFidelity: DataFidelity;
  cacheHitPct: number;
  cacheSavingsUsd: number;
  bloatedCount: number;
  totalSessions: number;
  workStyleBadge: string;
  peakWeekdayLabel: string;
  peakHourLabel: string;
  topTool: ToolUsageSlice | undefined;
}): AnalystConclusion[] {
  const {
    dataFidelity,
    cacheHitPct,
    cacheSavingsUsd,
    bloatedCount,
    totalSessions,
    workStyleBadge,
    peakWeekdayLabel,
    peakHourLabel,
    topTool,
  } = params;

  if (totalSessions <= 0) return [];
  const out: AnalystConclusion[] = [];

  if (dataFidelity === 'tokens_and_sessions') {
    out.push(
      cacheHitPct >= 70
        ? {
            id: 'cache-roi',
            tone: 'ok',
            title: `缓存命中 ${formatPct(cacheHitPct)}`,
            detail: `Prompt Cache 约省下 ${formatUsd(cacheSavingsUsd)} 等值成本，前缀复用健康。`,
          }
        : {
            id: 'cache-roi',
            tone: 'warn',
            title: `缓存命中偏低 (${formatPct(cacheHitPct)})`,
            detail: `当前仅省下 ${formatUsd(cacheSavingsUsd)}；尽量在同一任务内复用上下文，避免频繁改动系统指令。`,
          },
    );

    out.push(
      bloatedCount > 0
        ? {
            id: 'context-bloat',
            tone: 'warn',
            title: `发现 ${bloatedCount} 场上下文偏长会话`,
            detail: `占全部 ${totalSessions} 场会话的 ${Math.round((bloatedCount / Math.max(1, totalSessions)) * 100)}%，超过 26 轮且缓存衰减时建议新开会话或压缩。`,
          }
        : {
            id: 'context-bloat',
            tone: 'ok',
            title: '会话长度控制得当',
            detail: `当前周期 ${totalSessions} 场会话均未出现明显上下文膨胀。`,
          },
    );
  }

  if (peakWeekdayLabel !== '—' && peakHourLabel !== '—') {
    out.push({
      id: 'work-habit',
      tone: 'info',
      title: `${workStyleBadge} · 高峰 ${peakWeekdayLabel} ${peakHourLabel}`,
      detail: topTool
        ? `最常用工具是「${topTool.label}」，占总调用 ${formatPct(topTool.sharePct)}。`
        : '基于本机真实会话时间统计。',
    });
  }
  return out;
}

function aggregateProjectsFromSessions(sessions: SessionInsightRecord[]): ProjectUsageSlice[] {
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
  return finalizeProjectSlices(Array.from(map.entries()).map(([project, v]) => ({ project, ...v })));
}

function finalizeProjectSlices(
  raw: Array<{ project: string; sessions: number; totalTokens: number; estimatedUsd: number }>,
): ProjectUsageSlice[] {
  if (raw.length === 0) return [];
  const totalTok = raw.reduce((s, x) => s + x.totalTokens, 0);
  const totalSess = raw.reduce((s, x) => s + x.sessions, 0);
  return raw
    .map((x) => {
      const denom = totalTok > 0 ? totalTok : Math.max(1, totalSess);
      const numer = totalTok > 0 ? x.totalTokens : x.sessions;
      return {
        ...x,
        sharePct: Number(((numer / denom) * 100).toFixed(1)),
      };
    })
    .sort((a, b) => (b.totalTokens - a.totalTokens) || (b.sessions - a.sessions));
}

function finalizeModelSlices(
  raw: Array<{ model: string; totalTokens: number; estimatedUsd: number }>,
): ModelUsageSlice[] {
  if (raw.length === 0) return [];
  const total = raw.reduce((s, x) => s + x.totalTokens, 0);
  return raw
    .map((x) => ({
      ...x,
      sharePct: total > 0 ? Number(((x.totalTokens / total) * 100).toFixed(1)) : 0,
    }))
    .sort((a, b) => b.totalTokens - a.totalTokens);
}

function finalizeAgentSlices(
  raw: Array<{ platformId: PlatformId; label: string; sessions: number; totalTokens: number; estimatedUsd: number }>,
): AgentUsageSlice[] {
  if (raw.length === 0) return [];
  const totalTok = raw.reduce((s, x) => s + x.totalTokens, 0);
  const totalSess = raw.reduce((s, x) => s + x.sessions, 0);
  return raw
    .map((x) => {
      const denom = totalTok > 0 ? totalTok : Math.max(1, totalSess);
      const numer = totalTok > 0 ? x.totalTokens : x.sessions;
      return {
        ...x,
        sharePct: Number(((numer / denom) * 100).toFixed(1)),
      };
    })
    .sort((a, b) => (b.totalTokens - a.totalTokens) || (b.sessions - a.sessions));
}

export function buildEmptySnapshot(params: {
  rangeDays: AnalyticsRangeDays;
  scopeLabel: string;
  scopeNote?: string;
}): DeepAnalyticsSnapshot {
  const { rangeDays, scopeLabel, scopeNote } = params;
  const dailySeries: DailyTokenPoint[] = buildPastDates(rangeDays).map((dt) => {
    const iso = toLocalIsoDate(dt);
    return {
      date: iso,
      label: iso.slice(5),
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
  });
  const calendar90d = buildPastDates(90).map((dt) => ({
    date: toLocalIsoDate(dt),
    totalTokens: 0,
    sessions: 0,
    estimatedUsd: 0,
  }));
  return {
    source: 'empty',
    hasData: false,
    dataFidelity: 'empty',
    scopeNote,
    rangeDays,
    scopeLabel,
    kpi: {
      totalTokens: 0,
      inputTokens: 0,
      outputTokens: 0,
      thinkingTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      cacheHitPct: 0,
      cacheSavingsUsd: 0,
      estimatedUsd: 0,
      totalSessions: 0,
      avgTurnsPerSession: 0,
      totalToolCalls: 0,
      activeDays90: 0,
      currentStreak: 0,
      longestStreak: 0,
      bloatedSessionCount: 0,
    },
    dailySeries,
    calendar90d,
    hourWeekdayMatrix: emptyMatrix(),
    peakWeekdayLabel: '—',
    peakHourLabel: '—',
    workStyleBadge: '暂无数据',
    sessions: [],
    byModel: [],
    byProject: [],
    byAgent: [],
    byTool: [],
    conclusions: [],
  };
}

export function mapAntigravityBundleToSnapshot(
  bundle: DashboardBundleResponse,
  options: {
    rangeDays: AnalyticsRangeDays;
    scopeLabel: string;
    accountId?: string | null;
    accountLabel?: string | null;
  },
): DeepAnalyticsSnapshot {
  const { rangeDays, scopeLabel, accountId, accountLabel } = options;
  const kpi = bundle.summary?.kpi;
  if (!kpi || (kpi.totalConversations <= 0 && bundle.conversations.items.length <= 0)) {
    return buildEmptySnapshot({ rangeDays, scopeLabel });
  }

  const tsMap = new Map(
    (bundle.summary.timeSeries ?? []).map((pt) => [pt.startDate.slice(0, 10), pt]),
  );
  const dailySeries: DailyTokenPoint[] = buildPastDates(rangeDays).map((dt) => {
    const iso = toLocalIsoDate(dt);
    const pt = tsMap.get(iso);
    const inputTokens = pt?.exact.inputTokens ?? 0;
    const outputTokens = pt?.exact.outputTokens ?? 0;
    const thinkingTokens = pt?.exact.thinkingTokens ?? 0;
    const cacheReadTokens = pt?.exact.cacheReadTokens ?? 0;
    const cacheWriteTokens = pt?.exact.cacheWriteTokens ?? 0;
    const totalTokens =
      pt?.exact.totalTokens ??
      inputTokens + outputTokens + thinkingTokens + cacheReadTokens + cacheWriteTokens;
    return {
      date: iso,
      label: iso.slice(5),
      inputTokens,
      outputTokens,
      thinkingTokens,
      cacheReadTokens,
      cacheWriteTokens,
      totalTokens,
      sessions: pt?.conversationCount ?? 0,
      toolCalls: 0,
      estimatedUsd: pt?.estimatedCostUsd ?? 0,
      cacheSavingsUsd: 0,
    };
  });

  const heatMapByDate = new Map(
    (bundle.summary.heatmap ?? []).map((h) => [h.date.slice(0, 10), h]),
  );
  const calendar90d = buildPastDates(90).map((dt) => {
    const iso = toLocalIsoDate(dt);
    const h = heatMapByDate.get(iso);
    return {
      date: iso,
      totalTokens: h?.totalTokens ?? 0,
      sessions: h?.conversationCount ?? 0,
      estimatedUsd: h?.estimatedCostUsd ?? 0,
    };
  });
  const streakInfo = computeStreaks(calendar90d);

  const promptTokens =
    kpi.exact.inputTokens + kpi.exact.cacheReadTokens + kpi.exact.cacheWriteTokens;
  const cacheHitPct =
    promptTokens > 0 ? (kpi.exact.cacheReadTokens / promptTokens) * 100 : 0;

  const sessions: SessionInsightRecord[] = bundle.conversations.items.map((c) => {
    const prompt =
      c.exact.inputTokens + c.exact.cacheReadTokens + c.exact.cacheWriteTokens;
    const cHit = prompt > 0 ? (c.exact.cacheReadTokens / prompt) * 100 : 0;
    const thinkRatio =
      c.exact.thinkingTokens / Math.max(1, c.exact.totalTokens);
    const project = c.workspaceName?.trim() || extractProjectName(c.workspacePath);
    return {
      id: `ag:${c.conversationId}`,
      title: c.displayTitle || c.title || '未命名会话',
      date: (c.lastModifiedTime || '').slice(0, 10) || toLocalIsoDate(new Date()),
      platformId: 'antigravity',
      accountId: accountId || 'local',
      accountLabel: accountLabel || '本机',
      project,
      model: c.primaryModelDisplayName || c.primaryModelId || '未知模型',
      turns: c.turnCount,
      inputTokens: c.exact.inputTokens,
      outputTokens: c.exact.outputTokens,
      thinkingTokens: c.exact.thinkingTokens,
      cacheReadTokens: c.exact.cacheReadTokens,
      cacheWriteTokens: c.exact.cacheWriteTokens,
      totalTokens: c.exact.totalTokens,
      cacheHitPct: cHit,
      toolCalls: 0,
      estimatedUsd: c.estimatedCostUsd ?? 0,
      cacheSavingsUsd: c.cacheSavingsUsd ?? 0,
      diagnosisTag: classifySession(
        c.turnCount,
        cHit,
        0,
        thinkRatio,
        c.exact.totalTokens,
      ),
    };
  });

  const mat = new Map<string, number>();
  for (const c of bundle.conversations.items) {
    const d = new Date(c.lastModifiedTime);
    if (!Number.isNaN(d.getTime())) {
      const wd = (d.getDay() + 6) % 7;
      const hr = d.getHours();
      const mk = `${wd}-${hr}`;
      mat.set(mk, (mat.get(mk) ?? 0) + Math.max(1, Math.round(c.exact.totalTokens / 1000)));
    }
  }
  const hourWeekdayMatrix = buildMatrixFromMap(mat);
  const peak = computePeakInfo(hourWeekdayMatrix);

  const byModel = finalizeModelSlices(
    (bundle.summary.byModel ?? []).map((m) => ({
      model: m.modelDisplayName || m.modelId,
      totalTokens: m.exact.totalTokens,
      estimatedUsd: m.estimatedCostUsd,
    })),
  );

  const byWorkspaceRaw = (bundle.summary.byWorkspace ?? [])
    .map((ws) => ({
      project: ws.workspaceName?.trim() || extractProjectName(ws.workspacePath) || '',
      sessions: ws.conversationCount,
      totalTokens: ws.exact.totalTokens,
      estimatedUsd: ws.estimatedCostUsd,
    }))
    .filter((x) => x.project.length > 0);
  const byProject =
    byWorkspaceRaw.length > 0
      ? finalizeProjectSlices(byWorkspaceRaw)
      : aggregateProjectsFromSessions(sessions);

  const byAgent = finalizeAgentSlices([
    {
      platformId: 'antigravity',
      label: 'Antigravity',
      sessions: kpi.totalConversations,
      totalTokens: kpi.exact.totalTokens,
      estimatedUsd: kpi.estimatedCostUsd ?? 0,
    },
  ]);

  const bloatedCount = sessions.filter((s) => s.diagnosisTag === '上下文偏长').length;
  const avgTurns = kpi.totalTurns / Math.max(1, kpi.totalConversations);

  return {
    source: 'live',
    hasData: true,
    dataFidelity: 'tokens_and_sessions',
    rangeDays,
    scopeLabel,
    kpi: {
      totalTokens: kpi.exact.totalTokens,
      inputTokens: kpi.exact.inputTokens,
      outputTokens: kpi.exact.outputTokens,
      thinkingTokens: kpi.exact.thinkingTokens,
      cacheReadTokens: kpi.exact.cacheReadTokens,
      cacheWriteTokens: kpi.exact.cacheWriteTokens,
      cacheHitPct,
      cacheSavingsUsd: kpi.cacheSavingsUsd ?? 0,
      estimatedUsd: kpi.estimatedCostUsd ?? 0,
      totalSessions: kpi.totalConversations,
      avgTurnsPerSession: Number(avgTurns.toFixed(1)),
      totalToolCalls: 0,
      activeDays90: streakInfo.activeDays,
      currentStreak: streakInfo.currentStreak,
      longestStreak: streakInfo.longestStreak,
      bloatedSessionCount: bloatedCount,
    },
    dailySeries,
    calendar90d,
    hourWeekdayMatrix,
    peakWeekdayLabel: peak.peakWeekdayLabel,
    peakHourLabel: peak.peakHourLabel,
    workStyleBadge: peak.workStyleBadge,
    sessions: sessions.sort((a, b) => b.totalTokens - a.totalTokens),
    byModel,
    byProject,
    byAgent,
    byTool: [],
    conclusions: buildConclusions({
      dataFidelity: 'tokens_and_sessions',
      cacheHitPct,
      cacheSavingsUsd: kpi.cacheSavingsUsd ?? 0,
      bloatedCount,
      totalSessions: sessions.length,
      workStyleBadge: peak.workStyleBadge,
      peakWeekdayLabel: peak.peakWeekdayLabel,
      peakHourLabel: peak.peakHourLabel,
      topTool: undefined,
    }),
  };
}

export function mapCodexReportToSnapshot(
  report: CodexSessionUsageReport,
  requests: CodexSessionUsageRequest[],
  options: {
    rangeDays: AnalyticsRangeDays;
    scopeLabel: string;
    accountId?: string | null;
    accountLabel?: string | null;
  },
): DeepAnalyticsSnapshot {
  const { rangeDays, scopeLabel, accountId, accountLabel } = options;
  const totals = report.totals;
  if (
    totals.totalTokens <= 0 &&
    totals.requestCount <= 0 &&
    requests.length === 0
  ) {
    return buildEmptySnapshot({ rangeDays, scopeLabel });
  }

  // Group request rows into session insight records
  const sessionAgg = new Map<
    string,
    {
      title: string;
      date: string;
      latestTs: number;
      project?: string;
      model: string;
      turns: number;
      inputTokens: number;
      cacheReadTokens: number;
      outputTokens: number;
      estimatedUsd: number;
      instanceId: string;
      instanceName: string;
    }
  >();

  const mat = new Map<string, number>();
  for (const req of requests) {
    const dt = toDateFromEpoch(req.timestamp);
    const validDt = !Number.isNaN(dt.getTime());
    const date = validDt ? toLocalIsoDate(dt) : toLocalIsoDate(new Date());
    if (validDt) {
      const wd = (dt.getDay() + 6) % 7;
      const hr = dt.getHours();
      const mk = `${wd}-${hr}`;
      const tok = req.inputTokens + req.cachedInputTokens + req.outputTokens;
      mat.set(mk, (mat.get(mk) ?? 0) + Math.max(1, Math.round(tok / 1000)));
    }
    const existing = sessionAgg.get(req.sessionId);
    const project = extractProjectName(req.projectPath);
    if (!existing) {
      sessionAgg.set(req.sessionId, {
        title: req.sessionTitle || '未命名 Codex 会话',
        date,
        latestTs: req.timestamp,
        project,
        model: req.model || '未知模型',
        turns: 1,
        inputTokens: req.inputTokens,
        cacheReadTokens: req.cachedInputTokens,
        outputTokens: req.outputTokens,
        estimatedUsd: req.estimatedCostUsd ?? 0,
        instanceId: req.instanceId,
        instanceName: req.instanceName,
      });
    } else {
      existing.turns += 1;
      existing.inputTokens += req.inputTokens;
      existing.cacheReadTokens += req.cachedInputTokens;
      existing.outputTokens += req.outputTokens;
      existing.estimatedUsd += req.estimatedCostUsd ?? 0;
      if (req.timestamp >= existing.latestTs) {
        existing.latestTs = req.timestamp;
        existing.date = date;
      }
      if (!existing.project && project) existing.project = project;
    }
  }

  // Fallback hour matrix from report.byHour when no per-request timestamps exist
  if (mat.size === 0 && Array.isArray(report.byHour)) {
    for (const row of report.byHour) {
      const match = row.key.match(/(\d{4}-\d{2}-\d{2})[T\s](\d{2})/);
      if (!match) continue;
      const d = new Date(`${match[1]}T${match[2]}:00:00`);
      if (Number.isNaN(d.getTime())) continue;
      const wd = (d.getDay() + 6) % 7;
      const hr = Number(match[2]);
      const mk = `${wd}-${hr}`;
      mat.set(mk, (mat.get(mk) ?? 0) + Math.max(1, Math.round(row.totalTokens / 1000)));
    }
  }

  const sessions: SessionInsightRecord[] = Array.from(sessionAgg.entries()).map(([sid, s]) => {
    const prompt = s.inputTokens + s.cacheReadTokens;
    const totalTokens = s.inputTokens + s.cacheReadTokens + s.outputTokens;
    const cacheHitPct = prompt > 0 ? (s.cacheReadTokens / prompt) * 100 : 0;
    return {
      id: `codex:${sid}`,
      title: s.title,
      date: s.date,
      platformId: 'codex',
      accountId: accountId || s.instanceId || 'local',
      accountLabel: accountLabel || s.instanceName || 'Codex',
      project: s.project,
      model: s.model,
      turns: s.turns,
      inputTokens: s.inputTokens,
      outputTokens: s.outputTokens,
      thinkingTokens: 0,
      cacheReadTokens: s.cacheReadTokens,
      cacheWriteTokens: 0,
      totalTokens,
      cacheHitPct,
      toolCalls: 0,
      estimatedUsd: s.estimatedUsd,
      cacheSavingsUsd: 0,
      diagnosisTag: classifySession(s.turns, cacheHitPct, 0, 0, totalTokens),
    };
  });

  const dayMap = new Map(
    (report.byDay ?? []).map((d) => [d.key.slice(0, 10), d]),
  );
  const dailySeries: DailyTokenPoint[] = buildPastDates(rangeDays).map((dt) => {
    const iso = toLocalIsoDate(dt);
    const d = dayMap.get(iso);
    return {
      date: iso,
      label: iso.slice(5),
      inputTokens: d?.inputTokens ?? 0,
      outputTokens: d?.outputTokens ?? 0,
      thinkingTokens: 0,
      cacheReadTokens: d?.cachedInputTokens ?? 0,
      cacheWriteTokens: 0,
      totalTokens: d?.totalTokens ?? 0,
      sessions: d ? Math.max(1, d.requestCount > 0 ? sessions.filter((s) => s.date === iso).length || 1 : 0) : 0,
      toolCalls: 0,
      estimatedUsd: d?.estimatedCostUsd ?? 0,
      cacheSavingsUsd: 0,
    };
  });

  const calendar90d = buildPastDates(90).map((dt) => {
    const iso = toLocalIsoDate(dt);
    const d = dayMap.get(iso);
    return {
      date: iso,
      totalTokens: d?.totalTokens ?? 0,
      sessions: d ? Math.max(1, sessions.filter((s) => s.date === iso).length || 1) : 0,
      estimatedUsd: d?.estimatedCostUsd ?? 0,
    };
  });
  const streakInfo = computeStreaks(calendar90d);
  const hourWeekdayMatrix = buildMatrixFromMap(mat);
  const peak = computePeakInfo(hourWeekdayMatrix);

  const byModel = finalizeModelSlices(
    (report.byModel ?? []).map((m) => ({
      model: m.label || m.key,
      totalTokens: m.totalTokens,
      estimatedUsd: m.estimatedCostUsd ?? 0,
    })),
  );

  const rawProjects = (report.byProject ?? [])
    .map((p) => ({
      project: extractProjectName(p.label || p.key) || p.label || p.key,
      sessions: Math.max(1, sessions.filter((s) => s.project === (extractProjectName(p.label || p.key) || p.label || p.key)).length || 1),
      totalTokens: p.totalTokens,
      estimatedUsd: p.estimatedCostUsd ?? 0,
    }))
    .filter((p) => p.project && p.project !== 'unknown');
  const byProject =
    rawProjects.length > 0
      ? finalizeProjectSlices(rawProjects)
      : aggregateProjectsFromSessions(sessions);

  const totalSessions = Math.max(sessions.length, report.byDay.filter((d) => d.requestCount > 0).length);
  const byAgent = finalizeAgentSlices([
    {
      platformId: 'codex',
      label: 'Codex',
      sessions: totalSessions,
      totalTokens: totals.totalTokens,
      estimatedUsd: totals.estimatedCostUsd ?? 0,
    },
  ]);

  const promptTokens = totals.inputTokens + totals.cachedInputTokens;
  const cacheHitPct = promptTokens > 0 ? (totals.cachedInputTokens / promptTokens) * 100 : 0;
  const bloatedCount = sessions.filter((s) => s.diagnosisTag === '上下文偏长').length;
  const avgTurns =
    sessions.length > 0
      ? totals.requestCount / Math.max(1, sessions.length)
      : totals.requestCount;

  return {
    source: 'live',
    hasData: true,
    dataFidelity: 'tokens_and_sessions',
    rangeDays,
    scopeLabel,
    kpi: {
      totalTokens: totals.totalTokens,
      inputTokens: totals.inputTokens,
      outputTokens: totals.outputTokens,
      thinkingTokens: 0,
      cacheReadTokens: totals.cachedInputTokens,
      cacheWriteTokens: 0,
      cacheHitPct,
      cacheSavingsUsd: 0,
      estimatedUsd: totals.estimatedCostUsd ?? 0,
      totalSessions,
      avgTurnsPerSession: Number(avgTurns.toFixed(1)),
      totalToolCalls: 0,
      activeDays90: streakInfo.activeDays,
      currentStreak: streakInfo.currentStreak,
      longestStreak: streakInfo.longestStreak,
      bloatedSessionCount: bloatedCount,
    },
    dailySeries,
    calendar90d,
    hourWeekdayMatrix,
    peakWeekdayLabel: peak.peakWeekdayLabel,
    peakHourLabel: peak.peakHourLabel,
    workStyleBadge: peak.workStyleBadge,
    sessions: sessions.sort((a, b) => b.totalTokens - a.totalTokens),
    byModel,
    byProject,
    byAgent,
    byTool: [],
    conclusions: buildConclusions({
      dataFidelity: 'tokens_and_sessions',
      cacheHitPct,
      cacheSavingsUsd: 0,
      bloatedCount,
      totalSessions: sessions.length || totalSessions,
      workStyleBadge: peak.workStyleBadge,
      peakWeekdayLabel: peak.peakWeekdayLabel,
      peakHourLabel: peak.peakHourLabel,
      topTool: undefined,
    }),
  };
}

export function mapT3codeSummaryToSnapshot(
  summary: T3CodeUsageSummary,
  options: {
    rangeDays: AnalyticsRangeDays;
    scopeLabel: string;
  },
): DeepAnalyticsSnapshot {
  const { rangeDays, scopeLabel } = options;
  if (!summary.buckets || summary.buckets.length === 0) {
    return buildEmptySnapshot({ rangeDays, scopeLabel });
  }

  const dayMap = new Map<string, DailyTokenPoint>();
  const modelMap = new Map<string, { totalTokens: number; estimatedUsd: number }>();
  const mat = new Map<string, number>();
  const sessionGroup = new Map<string, SessionInsightRecord>();

  let inputTokens = 0;
  let outputTokens = 0;
  let thinkingTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let estimatedUsd = 0;
  let cacheSavingsUsd = 0;
  let totalRecords = 0;
  let totalSessions = 0;

  for (const b of summary.buckets) {
    const day = b.day.slice(0, 10);
    const tok =
      b.totals.uncachedInputTokens +
      b.totals.cachedInputTokens +
      b.totals.cacheCreationTokens +
      b.totals.outputTokens +
      b.totals.reasoningTokens;

    inputTokens += b.totals.uncachedInputTokens;
    outputTokens += b.totals.outputTokens;
    thinkingTokens += b.totals.reasoningTokens;
    cacheReadTokens += b.totals.cachedInputTokens;
    cacheWriteTokens += b.totals.cacheCreationTokens;
    estimatedUsd += b.costUsd;
    cacheSavingsUsd += b.cacheSavingsUsd;
    totalRecords += b.records;
    totalSessions += b.sessions;

    const prevDay = dayMap.get(day) ?? {
      date: day,
      label: day.slice(5),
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
    prevDay.inputTokens += b.totals.uncachedInputTokens;
    prevDay.outputTokens += b.totals.outputTokens;
    prevDay.thinkingTokens += b.totals.reasoningTokens;
    prevDay.cacheReadTokens += b.totals.cachedInputTokens;
    prevDay.cacheWriteTokens += b.totals.cacheCreationTokens;
    prevDay.totalTokens += tok;
    prevDay.sessions += b.sessions;
    prevDay.estimatedUsd += b.costUsd;
    prevDay.cacheSavingsUsd += b.cacheSavingsUsd;
    dayMap.set(day, prevDay);

    const modelName = b.model || b.provider || '未知模型';
    const prevModel = modelMap.get(modelName) ?? { totalTokens: 0, estimatedUsd: 0 };
    prevModel.totalTokens += tok;
    prevModel.estimatedUsd += b.costUsd;
    modelMap.set(modelName, prevModel);

    if (b.hourStart) {
      const dt = new Date(b.hourStart);
      if (!Number.isNaN(dt.getTime())) {
        const wd = (dt.getDay() + 6) % 7;
        const hr = dt.getHours();
        const mk = `${wd}-${hr}`;
        mat.set(mk, (mat.get(mk) ?? 0) + Math.max(1, Math.round(tok / 1000)));
      }
    }

    const sKey = `${day}|${modelName}`;
    const prevS = sessionGroup.get(sKey);
    if (!prevS) {
      const prompt = b.totals.uncachedInputTokens + b.totals.cachedInputTokens + b.totals.cacheCreationTokens;
      const hit = prompt > 0 ? (b.totals.cachedInputTokens / prompt) * 100 : 0;
      sessionGroup.set(sKey, {
        id: `t3code:${sKey}`,
        title: `T3 Code · ${modelName}`,
        date: day,
        platformId: 't3code',
        accountId: 'local',
        accountLabel: 'T3 Code',
        model: modelName,
        turns: b.records,
        inputTokens: b.totals.uncachedInputTokens,
        outputTokens: b.totals.outputTokens,
        thinkingTokens: b.totals.reasoningTokens,
        cacheReadTokens: b.totals.cachedInputTokens,
        cacheWriteTokens: b.totals.cacheCreationTokens,
        totalTokens: tok,
        cacheHitPct: hit,
        toolCalls: 0,
        estimatedUsd: b.costUsd,
        cacheSavingsUsd: b.cacheSavingsUsd,
        diagnosisTag: classifySession(b.records, hit, 0, tok > 0 ? b.totals.reasoningTokens / tok : 0, tok),
      });
    } else {
      prevS.turns += b.records;
      prevS.inputTokens += b.totals.uncachedInputTokens;
      prevS.outputTokens += b.totals.outputTokens;
      prevS.thinkingTokens += b.totals.reasoningTokens;
      prevS.cacheReadTokens += b.totals.cachedInputTokens;
      prevS.cacheWriteTokens += b.totals.cacheCreationTokens;
      prevS.totalTokens += tok;
      prevS.estimatedUsd += b.costUsd;
      prevS.cacheSavingsUsd += b.cacheSavingsUsd;
      const prompt = prevS.inputTokens + prevS.cacheReadTokens + prevS.cacheWriteTokens;
      prevS.cacheHitPct = prompt > 0 ? (prevS.cacheReadTokens / prompt) * 100 : 0;
      prevS.diagnosisTag = classifySession(
        prevS.turns,
        prevS.cacheHitPct,
        0,
        prevS.totalTokens > 0 ? prevS.thinkingTokens / prevS.totalTokens : 0,
        prevS.totalTokens,
      );
    }
  }

  const totalTokens = inputTokens + outputTokens + thinkingTokens + cacheReadTokens + cacheWriteTokens;
  const dailySeries: DailyTokenPoint[] = buildPastDates(rangeDays).map((dt) => {
    const iso = toLocalIsoDate(dt);
    return (
      dayMap.get(iso) ?? {
        date: iso,
        label: iso.slice(5),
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
      }
    );
  });

  const calendar90d = buildPastDates(90).map((dt) => {
    const iso = toLocalIsoDate(dt);
    const d = dayMap.get(iso);
    return {
      date: iso,
      totalTokens: d?.totalTokens ?? 0,
      sessions: d?.sessions ?? 0,
      estimatedUsd: d?.estimatedUsd ?? 0,
    };
  });
  const streakInfo = computeStreaks(calendar90d);
  const hourWeekdayMatrix = buildMatrixFromMap(mat);
  const peak = computePeakInfo(hourWeekdayMatrix);
  const sessions = Array.from(sessionGroup.values()).sort((a, b) => b.totalTokens - a.totalTokens);
  const byModel = finalizeModelSlices(
    Array.from(modelMap.entries()).map(([model, v]) => ({ model, ...v })),
  );
  const byAgent = finalizeAgentSlices([
    {
      platformId: 't3code',
      label: 'T3 Code',
      sessions: Math.max(1, totalSessions || sessions.length),
      totalTokens,
      estimatedUsd,
    },
  ]);

  const promptTokens = inputTokens + cacheReadTokens + cacheWriteTokens;
  const cacheHitPct = promptTokens > 0 ? (cacheReadTokens / promptTokens) * 100 : 0;
  const bloatedCount = sessions.filter((s) => s.diagnosisTag === '上下文偏长').length;

  return {
    source: 'live',
    hasData: totalTokens > 0 || totalSessions > 0,
    dataFidelity: 'tokens_and_sessions',
    rangeDays,
    scopeLabel,
    kpi: {
      totalTokens,
      inputTokens,
      outputTokens,
      thinkingTokens,
      cacheReadTokens,
      cacheWriteTokens,
      cacheHitPct,
      cacheSavingsUsd,
      estimatedUsd,
      totalSessions: Math.max(1, totalSessions || sessions.length),
      avgTurnsPerSession: Number((totalRecords / Math.max(1, totalSessions || sessions.length)).toFixed(1)),
      totalToolCalls: 0,
      activeDays90: streakInfo.activeDays,
      currentStreak: streakInfo.currentStreak,
      longestStreak: streakInfo.longestStreak,
      bloatedSessionCount: bloatedCount,
    },
    dailySeries,
    calendar90d,
    hourWeekdayMatrix,
    peakWeekdayLabel: peak.peakWeekdayLabel,
    peakHourLabel: peak.peakHourLabel,
    workStyleBadge: peak.workStyleBadge,
    sessions,
    byModel,
    byProject: [],
    byAgent,
    byTool: [],
    conclusions: buildConclusions({
      dataFidelity: 'tokens_and_sessions',
      cacheHitPct,
      cacheSavingsUsd,
      bloatedCount,
      totalSessions: sessions.length,
      workStyleBadge: peak.workStyleBadge,
      peakWeekdayLabel: peak.peakWeekdayLabel,
      peakHourLabel: peak.peakHourLabel,
      topTool: undefined,
    }),
  };
}

export function mapDiskSessionsToSnapshot(
  response: DiskSessionListResponse,
  options: {
    platformId: PlatformId;
    platformLabel: string;
    rangeDays: AnalyticsRangeDays;
    scopeLabel: string;
  },
): DeepAnalyticsSnapshot {
  const { platformId, platformLabel, rangeDays, scopeLabel } = options;
  const allItems = response.sessions ?? [];
  if (allItems.length === 0) {
    return buildEmptySnapshot({ rangeDays, scopeLabel });
  }

  const rangeDates = buildPastDates(rangeDays);
  const rangeStartMs = rangeDates[0].getTime();
  const calDates = buildPastDates(90);
  const calDayCounts = new Map<string, number>();
  const rangeDayCounts = new Map<string, number>();
  const mat = new Map<string, number>();

  const sessionsInWindow: SessionInsightRecord[] = [];
  for (const item of allItems) {
    const ms = item.updatedAtMs ?? null;
    const dt = ms != null ? new Date(ms) : null;
    const validDt = dt != null && !Number.isNaN(dt.getTime());
    const iso = validDt ? toLocalIsoDate(dt) : toLocalIsoDate(new Date());
    if (validDt) {
      calDayCounts.set(iso, (calDayCounts.get(iso) ?? 0) + 1);
      if (dt.getTime() >= rangeStartMs) {
        rangeDayCounts.set(iso, (rangeDayCounts.get(iso) ?? 0) + 1);
        const wd = (dt.getDay() + 6) % 7;
        const hr = dt.getHours();
        const mk = `${wd}-${hr}`;
        mat.set(mk, (mat.get(mk) ?? 0) + 1);
      }
    }

    if (!validDt || dt.getTime() >= rangeStartMs) {
      sessionsInWindow.push({
        id: `${platformId}:${item.sessionId}`,
        title: item.title || item.sessionId || '未命名会话',
        date: iso,
        platformId,
        accountId: 'local',
        accountLabel: platformLabel,
        project: extractProjectName(item.workspacePath),
        sizeBytes: item.sizeBytes ?? 0,
        model: '—',
        turns: item.messageCount ?? 0,
        inputTokens: 0,
        outputTokens: 0,
        thinkingTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        totalTokens: 0,
        cacheHitPct: 0,
        toolCalls: 0,
        estimatedUsd: 0,
        cacheSavingsUsd: 0,
        diagnosisTag: '轻量快问',
      });
    }
  }

  const dailySeries: DailyTokenPoint[] = rangeDates.map((dt) => {
    const iso = toLocalIsoDate(dt);
    return {
      date: iso,
      label: iso.slice(5),
      inputTokens: 0,
      outputTokens: 0,
      thinkingTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      totalTokens: 0,
      sessions: rangeDayCounts.get(iso) ?? 0,
      toolCalls: 0,
      estimatedUsd: 0,
      cacheSavingsUsd: 0,
    };
  });

  const calendar90d = calDates.map((dt) => {
    const iso = toLocalIsoDate(dt);
    return {
      date: iso,
      totalTokens: 0,
      sessions: calDayCounts.get(iso) ?? 0,
      estimatedUsd: 0,
    };
  });

  const streakInfo = computeStreaks(calendar90d);
  const hasData = sessionsInWindow.length > 0 || streakInfo.activeDays > 0;
  if (!hasData) {
    return buildEmptySnapshot({ rangeDays, scopeLabel });
  }

  const hourWeekdayMatrix = buildMatrixFromMap(mat);
  const peak = computePeakInfo(hourWeekdayMatrix);
  const byProject = aggregateProjectsFromSessions(sessionsInWindow);
  const totalTurns = sessionsInWindow.reduce((s, x) => s + x.turns, 0);
  const byAgent = finalizeAgentSlices([
    {
      platformId,
      label: platformLabel,
      sessions: sessionsInWindow.length,
      totalTokens: 0,
      estimatedUsd: 0,
    },
  ]);

  return {
    source: 'live',
    hasData: true,
    dataFidelity: 'sessions_only',
    scopeNote:
      '当前已读取到本机真实会话文件，该平台日志未包含 Token 与费用明细，已展示真实会话频次、活跃作息与关联项目。',
    rangeDays,
    scopeLabel,
    kpi: {
      totalTokens: 0,
      inputTokens: 0,
      outputTokens: 0,
      thinkingTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      cacheHitPct: 0,
      cacheSavingsUsd: 0,
      estimatedUsd: 0,
      totalSessions: sessionsInWindow.length,
      avgTurnsPerSession:
        sessionsInWindow.length > 0
          ? Number((totalTurns / sessionsInWindow.length).toFixed(1))
          : 0,
      totalToolCalls: 0,
      activeDays90: streakInfo.activeDays,
      currentStreak: streakInfo.currentStreak,
      longestStreak: streakInfo.longestStreak,
      bloatedSessionCount: 0,
    },
    dailySeries,
    calendar90d,
    hourWeekdayMatrix,
    peakWeekdayLabel: peak.peakWeekdayLabel,
    peakHourLabel: peak.peakHourLabel,
    workStyleBadge: peak.workStyleBadge,
    sessions: sessionsInWindow.sort((a, b) => (b.date.localeCompare(a.date)) || (b.turns - a.turns)),
    byModel: [],
    byProject,
    byAgent,
    byTool: [],
    conclusions: buildConclusions({
      dataFidelity: 'sessions_only',
      cacheHitPct: 0,
      cacheSavingsUsd: 0,
      bloatedCount: 0,
      totalSessions: sessionsInWindow.length,
      workStyleBadge: peak.workStyleBadge,
      peakWeekdayLabel: peak.peakWeekdayLabel,
      peakHourLabel: peak.peakHourLabel,
      topTool: undefined,
    }),
  };
}

export function mergeDeepAnalyticsSnapshots(
  snapshots: DeepAnalyticsSnapshot[],
  options: {
    rangeDays: AnalyticsRangeDays;
    scopeLabel: string;
  },
): DeepAnalyticsSnapshot {
  const { rangeDays, scopeLabel } = options;
  const active = snapshots.filter((s) => s.hasData);
  if (active.length === 0) {
    return buildEmptySnapshot({ rangeDays, scopeLabel });
  }
  if (active.length === 1) {
    return {
      ...active[0],
      rangeDays,
      scopeLabel,
    };
  }

  const hasTokenData = active.some((s) => s.dataFidelity === 'tokens_and_sessions');
  const dataFidelity: DataFidelity = hasTokenData ? 'tokens_and_sessions' : 'sessions_only';

  const dayMap = new Map<string, DailyTokenPoint>();
  const calMap = new Map<string, { date: string; totalTokens: number; sessions: number; estimatedUsd: number }>();
  const mat = new Map<string, number>();
  const modelMap = new Map<string, { totalTokens: number; estimatedUsd: number }>();
  const projectMap = new Map<string, { sessions: number; totalTokens: number; estimatedUsd: number }>();
  const agentMap = new Map<
    PlatformId,
    { platformId: PlatformId; label: string; sessions: number; totalTokens: number; estimatedUsd: number }
  >();
  const allSessions: SessionInsightRecord[] = [];

  let totalTokens = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let thinkingTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let cacheSavingsUsd = 0;
  let estimatedUsd = 0;
  let totalSessions = 0;
  let weightedTurns = 0;
  let totalToolCalls = 0;
  let bloatedSessionCount = 0;

  for (const snap of active) {
    totalTokens += snap.kpi.totalTokens;
    inputTokens += snap.kpi.inputTokens;
    outputTokens += snap.kpi.outputTokens;
    thinkingTokens += snap.kpi.thinkingTokens;
    cacheReadTokens += snap.kpi.cacheReadTokens;
    cacheWriteTokens += snap.kpi.cacheWriteTokens;
    cacheSavingsUsd += snap.kpi.cacheSavingsUsd;
    estimatedUsd += snap.kpi.estimatedUsd;
    totalSessions += snap.kpi.totalSessions;
    weightedTurns += snap.kpi.avgTurnsPerSession * snap.kpi.totalSessions;
    totalToolCalls += snap.kpi.totalToolCalls;
    bloatedSessionCount += snap.kpi.bloatedSessionCount;

    for (const d of snap.dailySeries) {
      const prev = dayMap.get(d.date) ?? {
        date: d.date,
        label: d.label,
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
      prev.inputTokens += d.inputTokens;
      prev.outputTokens += d.outputTokens;
      prev.thinkingTokens += d.thinkingTokens;
      prev.cacheReadTokens += d.cacheReadTokens;
      prev.cacheWriteTokens += d.cacheWriteTokens;
      prev.totalTokens += d.totalTokens;
      prev.sessions += d.sessions;
      prev.toolCalls += d.toolCalls;
      prev.estimatedUsd += d.estimatedUsd;
      prev.cacheSavingsUsd += d.cacheSavingsUsd;
      dayMap.set(d.date, prev);
    }

    for (const c of snap.calendar90d) {
      const prev = calMap.get(c.date) ?? { date: c.date, totalTokens: 0, sessions: 0, estimatedUsd: 0 };
      prev.totalTokens += c.totalTokens;
      prev.sessions += c.sessions;
      prev.estimatedUsd += c.estimatedUsd;
      calMap.set(c.date, prev);
    }

    for (const cell of snap.hourWeekdayMatrix) {
      if (cell.value > 0) {
        const mk = `${cell.weekday}-${cell.hour}`;
        mat.set(mk, (mat.get(mk) ?? 0) + cell.value);
      }
    }

    for (const m of snap.byModel) {
      const prev = modelMap.get(m.model) ?? { totalTokens: 0, estimatedUsd: 0 };
      prev.totalTokens += m.totalTokens;
      prev.estimatedUsd += m.estimatedUsd;
      modelMap.set(m.model, prev);
    }

    for (const p of snap.byProject) {
      const prev = projectMap.get(p.project) ?? { sessions: 0, totalTokens: 0, estimatedUsd: 0 };
      prev.sessions += p.sessions;
      prev.totalTokens += p.totalTokens;
      prev.estimatedUsd += p.estimatedUsd;
      projectMap.set(p.project, prev);
    }

    for (const a of snap.byAgent) {
      const prev = agentMap.get(a.platformId) ?? {
        platformId: a.platformId,
        label: a.label,
        sessions: 0,
        totalTokens: 0,
        estimatedUsd: 0,
      };
      prev.sessions += a.sessions;
      prev.totalTokens += a.totalTokens;
      prev.estimatedUsd += a.estimatedUsd;
      agentMap.set(a.platformId, prev);
    }

    allSessions.push(...snap.sessions);
  }

  const dailySeries = buildPastDates(rangeDays).map((dt) => {
    const iso = toLocalIsoDate(dt);
    return (
      dayMap.get(iso) ?? {
        date: iso,
        label: iso.slice(5),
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
      }
    );
  });

  const calendar90d = buildPastDates(90).map((dt) => {
    const iso = toLocalIsoDate(dt);
    return calMap.get(iso) ?? { date: iso, totalTokens: 0, sessions: 0, estimatedUsd: 0 };
  });
  const streakInfo = computeStreaks(calendar90d);
  const hourWeekdayMatrix = buildMatrixFromMap(mat);
  const peak = computePeakInfo(hourWeekdayMatrix);
  const promptTokens = inputTokens + cacheReadTokens + cacheWriteTokens;
  const cacheHitPct = promptTokens > 0 ? (cacheReadTokens / promptTokens) * 100 : 0;

  allSessions.sort(
    (a, b) =>
      (b.totalTokens - a.totalTokens) ||
      (b.turns - a.turns) ||
      b.date.localeCompare(a.date),
  );

  const byModel = finalizeModelSlices(
    Array.from(modelMap.entries()).map(([model, v]) => ({ model, ...v })),
  );
  const byProject = finalizeProjectSlices(
    Array.from(projectMap.entries()).map(([project, v]) => ({ project, ...v })),
  );
  const byAgent = finalizeAgentSlices(Array.from(agentMap.values()));

  const sessionsOnlyAgents = active
    .filter((s) => s.dataFidelity === 'sessions_only')
    .flatMap((s) => s.byAgent.map((a) => a.label));
  const scopeNote =
    sessionsOnlyAgents.length > 0 && hasTokenData
      ? `已汇总 ${byAgent.length} 个有本地日志的 Agent（其中 ${sessionsOnlyAgents.join('、')} 仅含会话记录，不含 Token 明细）。`
      : undefined;

  return {
    source: 'live',
    hasData: true,
    dataFidelity,
    scopeNote,
    rangeDays,
    scopeLabel,
    kpi: {
      totalTokens,
      inputTokens,
      outputTokens,
      thinkingTokens,
      cacheReadTokens,
      cacheWriteTokens,
      cacheHitPct,
      cacheSavingsUsd,
      estimatedUsd,
      totalSessions,
      avgTurnsPerSession:
        totalSessions > 0 ? Number((weightedTurns / totalSessions).toFixed(1)) : 0,
      totalToolCalls,
      activeDays90: streakInfo.activeDays,
      currentStreak: streakInfo.currentStreak,
      longestStreak: streakInfo.longestStreak,
      bloatedSessionCount,
    },
    dailySeries,
    calendar90d,
    hourWeekdayMatrix,
    peakWeekdayLabel: peak.peakWeekdayLabel,
    peakHourLabel: peak.peakHourLabel,
    workStyleBadge: peak.workStyleBadge,
    sessions: allSessions,
    byModel,
    byProject,
    byAgent,
    byTool: [],
    conclusions: buildConclusions({
      dataFidelity,
      cacheHitPct,
      cacheSavingsUsd,
      bloatedCount: bloatedSessionCount,
      totalSessions,
      workStyleBadge: peak.workStyleBadge,
      peakWeekdayLabel: peak.peakWeekdayLabel,
      peakHourLabel: peak.peakHourLabel,
      topTool: undefined,
    }),
  };
}

function defaultLoaders(): DeepAnalyticsLoaders {
  return {
    queryAntigravity: async (params) => {
      try {
        return await queryAntigravityTokenUsage(params);
      } catch {
        return null;
      }
    },
    queryCodexReport: async (params) => {
      try {
        return await querySessionUsage(params);
      } catch {
        return null;
      }
    },
    queryCodexRequests: async (params) => {
      try {
        const page = await querySessionUsageRequests(params, null);
        return page.rows ?? [];
      } catch {
        return [];
      }
    },
    queryT3codeSummary: async (rangeDays) => {
      try {
        const resp = await getT3codeUsageSummary(buildT3codeUsageQuery(undefined, rangeDays));
        return resp.summary ?? null;
      } catch {
        return null;
      }
    },
    listDiskSessions: async (agentId) => {
      try {
        return await invoke<DiskSessionListResponse>('agent_data_list_sessions', { agentId });
      } catch {
        return null;
      }
    },
  };
}

function rangeTimestampsSec(rangeDays: AnalyticsRangeDays): {
  fromTimestamp: number;
  toTimestamp: number;
} {
  const toSec = Math.floor(Date.now() / 1000);
  const fromSec = toSec - rangeDays * 86_400;
  return { fromTimestamp: fromSec, toTimestamp: toSec };
}

async function loadAntigravityScoped(
  loaders: DeepAnalyticsLoaders,
  options: {
    rangeDays: AnalyticsRangeDays;
    scopeLabel: string;
    accountId: string | null;
    accountLabel: string | null;
    allowDiskFallback: boolean;
  },
): Promise<DeepAnalyticsSnapshot> {
  const { rangeDays, scopeLabel, accountId, accountLabel, allowDiskFallback } = options;
  const preset = rangeDays === 7 ? '7d' : rangeDays === 30 ? '30d' : 'all';
  const bundle = await loaders.queryAntigravity?.({
    preset,
    granularity: 'day',
    page: 1,
    pageSize: 50,
    accountId: accountId ?? undefined,
  });
  if (bundle) {
    const mapped = mapAntigravityBundleToSnapshot(bundle, {
      rangeDays,
      scopeLabel,
      accountId,
      accountLabel,
    });
    if (mapped.hasData) return mapped;
  }
  if (accountId) {
    return buildEmptySnapshot({
      rangeDays,
      scopeLabel,
      scopeNote: '该账号下暂未归因到本机 Antigravity 会话日志。',
    });
  }
  if (allowDiskFallback && loaders.listDiskSessions) {
    const disk = await loaders.listDiskSessions('antigravity');
    if (disk) {
      return mapDiskSessionsToSnapshot(disk, {
        platformId: 'antigravity',
        platformLabel: 'Antigravity',
        rangeDays,
        scopeLabel,
      });
    }
  }
  return buildEmptySnapshot({ rangeDays, scopeLabel });
}

async function loadCodexScoped(
  loaders: DeepAnalyticsLoaders,
  options: {
    rangeDays: AnalyticsRangeDays;
    scopeLabel: string;
    accountId: string | null;
    accountLabel: string | null;
    allowDiskFallback: boolean;
  },
): Promise<DeepAnalyticsSnapshot> {
  const { rangeDays, scopeLabel, accountId, accountLabel, allowDiskFallback } = options;
  const { fromTimestamp, toTimestamp } = rangeTimestampsSec(rangeDays);

  if (accountId) {
    const baseReport = await loaders.queryCodexReport?.({
      fromTimestamp,
      toTimestamp,
      includeProjects: false,
    });
    const matched = baseReport?.instances?.find(
      (inst) =>
        inst.id === accountId ||
        (accountLabel && inst.name.toLowerCase() === accountLabel.toLowerCase()),
    );
    if (!matched) {
      return buildEmptySnapshot({
        rangeDays,
        scopeLabel,
        scopeNote: 'Codex 本机会话日志按实例目录记录，暂无法单独归因到该账号，请切换回 Codex 整体查看。',
      });
    }
    const [scopedReport, scopedReqs] = await Promise.all([
      loaders.queryCodexReport?.({
        fromTimestamp,
        toTimestamp,
        instanceId: matched.id,
        includeProjects: true,
      }),
      loaders.queryCodexRequests?.({
        fromTimestamp,
        toTimestamp,
        instanceId: matched.id,
      }),
    ]);
    if (scopedReport) {
      const mapped = mapCodexReportToSnapshot(scopedReport, scopedReqs ?? [], {
        rangeDays,
        scopeLabel,
        accountId,
        accountLabel,
      });
      if (mapped.hasData) return mapped;
    }
    return buildEmptySnapshot({
      rangeDays,
      scopeLabel,
      scopeNote: `该 Codex 实例（${matched.name}）在当前时间范围暂无会话日志。`,
    });
  }

  const [report, reqs] = await Promise.all([
    loaders.queryCodexReport?.({ fromTimestamp, toTimestamp, includeProjects: true }),
    loaders.queryCodexRequests?.({ fromTimestamp, toTimestamp }),
  ]);
  if (report) {
    const mapped = mapCodexReportToSnapshot(report, reqs ?? [], {
      rangeDays,
      scopeLabel,
    });
    if (mapped.hasData) return mapped;
  }
  if (allowDiskFallback && loaders.listDiskSessions) {
    const disk = await loaders.listDiskSessions('codex');
    if (disk) {
      return mapDiskSessionsToSnapshot(disk, {
        platformId: 'codex',
        platformLabel: 'Codex',
        rangeDays,
        scopeLabel,
      });
    }
  }
  return buildEmptySnapshot({ rangeDays, scopeLabel });
}

async function loadT3codeScoped(
  loaders: DeepAnalyticsLoaders,
  options: {
    rangeDays: AnalyticsRangeDays;
    scopeLabel: string;
    accountId: string | null;
  },
): Promise<DeepAnalyticsSnapshot> {
  const { rangeDays, scopeLabel, accountId } = options;
  if (accountId) {
    return buildEmptySnapshot({
      rangeDays,
      scopeLabel,
      scopeNote: 'T3 Code 本机日志暂不支持按单个账号拆分，请切换回 T3 Code 整体查看。',
    });
  }
  const summary = await loaders.queryT3codeSummary?.(rangeDays);
  if (summary) {
    const mapped = mapT3codeSummaryToSnapshot(summary, { rangeDays, scopeLabel });
    if (mapped.hasData) return mapped;
  }
  return buildEmptySnapshot({ rangeDays, scopeLabel });
}

export async function loadDeepAnalyticsSnapshot(params: {
  selectedAgent: PlatformId | 'all';
  selectedAccountId: string | null;
  rangeDays: AnalyticsRangeDays;
  accounts: Array<{ id: string; platformId: PlatformId; label: string }>;
  scopeLabel: string;
  platformLabel?: string;
  accountLabel?: string | null;
  loaders?: DeepAnalyticsLoaders;
}): Promise<DeepAnalyticsSnapshot> {
  const {
    selectedAgent,
    selectedAccountId,
    rangeDays,
    scopeLabel,
    platformLabel,
    accountLabel,
  } = params;

  const isTauri =
    typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
  if (!params.loaders && !isTauri) {
    return buildEmptySnapshot({ rangeDays, scopeLabel });
  }
  const loaders = params.loaders ?? defaultLoaders();

  if (selectedAgent === 'all') {
    const tasks: Array<Promise<DeepAnalyticsSnapshot>> = [
      loadAntigravityScoped(loaders, {
        rangeDays,
        scopeLabel: 'Antigravity',
        accountId: null,
        accountLabel: null,
        allowDiskFallback: true,
      }),
      loadCodexScoped(loaders, {
        rangeDays,
        scopeLabel: 'Codex',
        accountId: null,
        accountLabel: null,
        allowDiskFallback: true,
      }),
      loadT3codeScoped(loaders, {
        rangeDays,
        scopeLabel: 'T3 Code',
        accountId: null,
      }),
      ...DISK_SESSION_AGENT_LABELS.map(async ({ platformId, label }) => {
        const disk = await loaders.listDiskSessions?.(platformId);
        if (!disk) return buildEmptySnapshot({ rangeDays, scopeLabel: label });
        return mapDiskSessionsToSnapshot(disk, {
          platformId,
          platformLabel: label,
          rangeDays,
          scopeLabel: label,
        });
      }),
    ];
    const settled = await Promise.allSettled(tasks);
    const fulfilled = settled
      .filter((r): r is PromiseFulfilledResult<DeepAnalyticsSnapshot> => r.status === 'fulfilled')
      .map((r) => r.value);
    return mergeDeepAnalyticsSnapshots(fulfilled, { rangeDays, scopeLabel });
  }

  if (matchesAgentScope('antigravity', selectedAgent)) {
    return loadAntigravityScoped(loaders, {
      rangeDays,
      scopeLabel,
      accountId: selectedAccountId,
      accountLabel: accountLabel ?? null,
      allowDiskFallback: true,
    });
  }

  if (selectedAgent === 'codex') {
    return loadCodexScoped(loaders, {
      rangeDays,
      scopeLabel,
      accountId: selectedAccountId,
      accountLabel: accountLabel ?? null,
      allowDiskFallback: true,
    });
  }

  if (selectedAgent === 't3code') {
    return loadT3codeScoped(loaders, {
      rangeDays,
      scopeLabel,
      accountId: selectedAccountId,
    });
  }

  if (selectedAccountId) {
    return buildEmptySnapshot({
      rangeDays,
      scopeLabel,
      scopeNote: '该平台的本机会话文件暂不支持按单个账号拆分，请切换回该 Agent 整体查看。',
    });
  }

  const diskAgentId = resolveDiskSessionAgentId(selectedAgent);
  if (!diskAgentId) {
    return buildEmptySnapshot({
      rangeDays,
      scopeLabel,
      scopeNote: `${platformLabel || selectedAgent} 暂未接入本机会话日志采集。`,
    });
  }
  const disk = await loaders.listDiskSessions?.(diskAgentId);
  if (disk) {
    return mapDiskSessionsToSnapshot(disk, {
      platformId: selectedAgent,
      platformLabel: platformLabel || selectedAgent,
      rangeDays,
      scopeLabel,
    });
  }
  return buildEmptySnapshot({ rangeDays, scopeLabel });
}
