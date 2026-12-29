import type { PlatformId } from '../types/platform';
import { queryAntigravityTokenUsage } from './antigravityTokenUsageService';

export type AnalyticsRangeDays = 7 | 30 | 90;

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

export interface DeepAnalyticsSnapshot {
  source: 'live' | 'demo';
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
  byTool: ToolUsageSlice[];
  conclusions: AnalystConclusion[];
}

export const WEEKDAY_LABELS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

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

function hashSeed(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function toLocalIsoDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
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

interface PlatformProfileSpec {
  models: Array<{ name: string; weight: number; inputUsdPerM: number; outputUsdPerM: number }>;
  baseDailyTokens: number;
  cacheReadRatio: number;
  thinkingRatio: number;
  toolWeights: Record<string, number>;
  peakHours: number[];
  sessionTitles: string[];
}

const DEFAULT_SPEC: PlatformProfileSpec = {
  models: [
    { name: 'Sonnet 4', weight: 0.62, inputUsdPerM: 3.0, outputUsdPerM: 15.0 },
    { name: 'GPT-5.2 Mini', weight: 0.38, inputUsdPerM: 1.25, outputUsdPerM: 6.0 },
  ],
  baseDailyTokens: 680_000,
  cacheReadRatio: 0.66,
  thinkingRatio: 0.09,
  toolWeights: { read: 32, edit: 24, bash: 18, search: 16, mcp: 6, subagent: 4 },
  peakHours: [10, 14, 15, 21, 22],
  sessionTitles: [
    '重构状态管理与缓存同步逻辑',
    '排查登录回调超时与重试策略',
    '补齐接口参数校验与单元测试',
    '优化长列表虚拟滚动帧率',
    '梳理配置导出与隐私脱敏规则',
  ],
};

const PLATFORM_SPECS: Partial<Record<PlatformId, PlatformProfileSpec>> = {
  claude_manager: {
    models: [
      { name: 'Claude 4 Sonnet', weight: 0.72, inputUsdPerM: 3.0, outputUsdPerM: 15.0 },
      { name: 'Claude 4 Opus', weight: 0.28, inputUsdPerM: 15.0, outputUsdPerM: 75.0 },
    ],
    baseDailyTokens: 1_950_000,
    cacheReadRatio: 0.78,
    thinkingRatio: 0.08,
    toolWeights: { read: 36, edit: 26, search: 18, bash: 12, mcp: 5, subagent: 3 },
    peakHours: [10, 11, 15, 16, 22],
    sessionTitles: [
      '重构跨模块权限校验与错误边界',
      '排查 React 渲染抖动与记忆化问题',
      '编写端到端回归测试与断言',
      '整理架构边界并精简冗余 Hook',
      '优化首屏懒加载分包体积',
      '设计多账号隔离策略与迁移脚本',
    ],
  },
  codex: {
    models: [
      { name: 'GPT-5.2 Codex', weight: 0.78, inputUsdPerM: 1.75, outputUsdPerM: 14.0 },
      { name: 'o3-mini', weight: 0.22, inputUsdPerM: 1.1, outputUsdPerM: 4.4 },
    ],
    baseDailyTokens: 2_300_000,
    cacheReadRatio: 0.71,
    thinkingRatio: 0.12,
    toolWeights: { bash: 31, edit: 27, read: 22, search: 12, mcp: 4, subagent: 4 },
    peakHours: [14, 16, 21, 22, 23],
    sessionTitles: [
      '批量修复 TypeScript 严格模式报错',
      '搭建构建流水线与静态检查脚本',
      '排查异步竞态导致的内存泄漏',
      '重构数据库索引与查询分页器',
      '实现增量同步与冲突自动合并',
      '优化 CLI 输出格式与退出码语义',
    ],
  },
  antigravity: {
    models: [
      { name: 'Gemini 2.5 Pro', weight: 0.64, inputUsdPerM: 1.25, outputUsdPerM: 10.0 },
      { name: 'Claude 4 Sonnet', weight: 0.36, inputUsdPerM: 3.0, outputUsdPerM: 15.0 },
    ],
    baseDailyTokens: 1_750_000,
    cacheReadRatio: 0.74,
    thinkingRatio: 0.17,
    toolWeights: { read: 26, edit: 22, mcp: 18, subagent: 14, search: 12, bash: 8 },
    peakHours: [9, 10, 15, 20, 21],
    sessionTitles: [
      '多 Agent 协作完成前后端联调',
      '深度分析 90 天会话与 Token 成本',
      '调试 MCP 扩展与工具调用权限',
      '优化桌面端天光主题与无障碍对比度',
      '梳理本地隐私审计与代理隔离方案',
      '重构左侧导航树双向拖拽排序',
    ],
  },
  cursor: {
    models: [
      { name: 'Claude 4 Sonnet', weight: 0.58, inputUsdPerM: 3.0, outputUsdPerM: 15.0 },
      { name: 'GPT-5.2', weight: 0.42, inputUsdPerM: 1.75, outputUsdPerM: 14.0 },
    ],
    baseDailyTokens: 1_150_000,
    cacheReadRatio: 0.69,
    thinkingRatio: 0.09,
    toolWeights: { edit: 34, read: 29, search: 19, bash: 12, mcp: 4, subagent: 2 },
    peakHours: [10, 11, 14, 16, 17],
    sessionTitles: [
      '快速补全表单验证与国际化文案',
      '调整 CSS Grid 响应式断点布局',
      '提取公共按钮与弹窗交互组件',
      '修复快捷键冲突与焦点陷阱',
      '清理未使用的导出类型与依赖',
    ],
  },
};

const TOOL_LABELS: Array<{ key: string; label: string }> = [
  { key: 'read', label: '读文件 Read' },
  { key: 'edit', label: '改代码 Edit' },
  { key: 'bash', label: '跑终端 Bash' },
  { key: 'search', label: '搜代码 Search' },
  { key: 'mcp', label: '调 MCP' },
  { key: 'subagent', label: '子代理 Subagent' },
];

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

function computeStreaks(days: Array<{ totalTokens: number }>): {
  activeDays: number;
  currentStreak: number;
  longestStreak: number;
} {
  let activeDays = 0;
  let longest = 0;
  let run = 0;
  for (const d of days) {
    if (d.totalTokens > 0) {
      activeDays += 1;
      run += 1;
      if (run > longest) longest = run;
    } else {
      run = 0;
    }
  }
  let current = 0;
  for (let i = days.length - 1; i >= 0; i -= 1) {
    if (days[i].totalTokens > 0) current += 1;
    else if (i < days.length - 1) break;
  }
  return { activeDays, currentStreak: current, longestStreak: longest };
}

function computePeakInfo(matrix: HourWeekdayCell[]): {
  peakWeekdayLabel: string;
  peakHourLabel: string;
  workStyleBadge: string;
} {
  let best = matrix[0] ?? { weekday: 0, hour: 15, value: 0 };
  let morningSum = 0;
  let afternoonSum = 0;
  let nightSum = 0;
  for (const cell of matrix) {
    if (cell.value > best.value) best = cell;
    if (cell.hour >= 6 && cell.hour < 12) morningSum += cell.value;
    else if (cell.hour >= 12 && cell.hour < 19) afternoonSum += cell.value;
    else nightSum += cell.value;
  }
  const workStyleBadge =
    nightSum >= morningSum && nightSum >= afternoonSum
      ? '深夜冲刺型'
      : morningSum >= afternoonSum
        ? '上午高产型'
        : '下午稳态型';
  return {
    peakWeekdayLabel: WEEKDAY_LABELS[best.weekday] ?? '周三',
    peakHourLabel: `${String(best.hour).padStart(2, '0')}:00`,
    workStyleBadge,
  };
}

function buildConclusions(params: {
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
    cacheHitPct,
    cacheSavingsUsd,
    bloatedCount,
    totalSessions,
    workStyleBadge,
    peakWeekdayLabel,
    peakHourLabel,
    topTool,
  } = params;

  const cacheConclusion: AnalystConclusion =
    cacheHitPct >= 70
      ? {
          id: 'cache-roi',
          tone: 'ok',
          title: `缓存命中 ${formatPct(cacheHitPct)}`,
          detail: `Prompt Cache 约省下 ${formatUsd(cacheSavingsUsd)} 等值成本，前缀复用很健康。`,
        }
      : {
          id: 'cache-roi',
          tone: 'warn',
          title: `缓存命中偏低 (${formatPct(cacheHitPct)})`,
          detail: `当前仅省下 ${formatUsd(cacheSavingsUsd)}；尽量在同一任务内复用上下文，避免频繁改系统指令。`,
        };

  const contextConclusion: AnalystConclusion =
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
          detail: `当前周期 ${totalSessions} 场会话均未出现明显上下文膨胀，单场投入产出均衡。`,
        };

  const habitConclusion: AnalystConclusion = {
    id: 'work-habit',
    tone: 'info',
    title: `${workStyleBadge} · 高峰 ${peakWeekdayLabel} ${peakHourLabel}`,
    detail: topTool
      ? `最常用工具是「${topTool.label}」，占总调用 ${formatPct(topTool.sharePct)}。`
      : '保持当前协作节奏即可。',
  };

  return [cacheConclusion, contextConclusion, habitConclusion];
}

function estimateCostForTokens(
  inputTokens: number,
  outputTokens: number,
  thinkingTokens: number,
  cacheReadTokens: number,
  cacheWriteTokens: number,
  inputUsdPerM: number,
  outputUsdPerM: number,
): { estimatedUsd: number; cacheSavingsUsd: number } {
  const inputCost = (inputTokens / 1_000_000) * inputUsdPerM;
  const cacheWriteCost = (cacheWriteTokens / 1_000_000) * inputUsdPerM * 1.25;
  const cacheReadCost = (cacheReadTokens / 1_000_000) * inputUsdPerM * 0.1;
  const outputCost = ((outputTokens + thinkingTokens) / 1_000_000) * outputUsdPerM;
  const estimatedUsd = inputCost + cacheWriteCost + cacheReadCost + outputCost;
  const cacheSavingsUsd = Math.max(0, (cacheReadTokens / 1_000_000) * inputUsdPerM * 0.9);
  return { estimatedUsd, cacheSavingsUsd };
}

function buildDemoSnapshot(params: {
  selectedAgent: PlatformId | 'all';
  selectedAccountId: string | null;
  rangeDays: AnalyticsRangeDays;
  accounts: Array<{ id: string; platformId: PlatformId; label: string }>;
  scopeLabel: string;
}): DeepAnalyticsSnapshot {
  const { selectedAgent, selectedAccountId, rangeDays, accounts, scopeLabel } = params;

  const targetAccounts = (() => {
    if (selectedAccountId) {
      const hit = accounts.find((a) => a.id === selectedAccountId);
      if (hit) return [hit];
    }
    if (selectedAgent !== 'all') {
      const match = accounts.filter((a) => a.platformId === selectedAgent);
      if (match.length > 0) return match;
      return [{ id: `default-${selectedAgent}`, platformId: selectedAgent, label: `${selectedAgent}-主力` }];
    }
    return accounts.length > 0
      ? accounts
      : [
          { id: 'demo-claude-1', platformId: 'claude_manager' as PlatformId, label: 'claude-主力' },
          { id: 'demo-codex-1', platformId: 'codex' as PlatformId, label: 'codex-主力' },
          { id: 'demo-agy-1', platformId: 'antigravity' as PlatformId, label: 'agy-主力' },
        ];
  })();

  const dates90 = buildPastDates(90);
  const dailyAgg: DailyTokenPoint[] = dates90.map((dt) => {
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

  const matrixMap = new Map<string, number>();
  const modelMap = new Map<string, { totalTokens: number; estimatedUsd: number }>();
  const toolMap = new Map<string, number>();
  const sessionList: SessionInsightRecord[] = [];

  for (const acc of targetAccounts) {
    const spec = PLATFORM_SPECS[acc.platformId] ?? DEFAULT_SPEC;
    const rng = mulberry32(hashSeed(`${acc.platformId}::${acc.id}`));
    const accountScale = 0.68 + rng() * 0.65;
    const avgInRate = spec.models.reduce((s, m) => s + m.inputUsdPerM * m.weight, 0);
    const avgOutRate = spec.models.reduce((s, m) => s + m.outputUsdPerM * m.weight, 0);

    // 90-day daily activity
    for (let i = 0; i < 90; i += 1) {
      const dt = dates90[i];
      const dayOfWeek = (dt.getDay() + 6) % 7; // 0=Mon..6=Sun
      const isWeekend = dayOfWeek >= 5;
      const activeChance = isWeekend ? 0.56 : 0.87;
      // Keep last 4 days active for vivid current streak.
      const forcedActive = i >= 86;
      if (!forcedActive && rng() > activeChance) continue;

      const wave = 0.65 + 0.5 * Math.sin(i * 0.24 + rng() * 1.4);
      const spike = rng() > 0.88 ? 1.65 : 1;
      const totalDayTokens = Math.round(spec.baseDailyTokens * accountScale * wave * spike * (isWeekend ? 0.62 : 1));
      const cacheRatio = Math.max(0.45, Math.min(0.86, spec.cacheReadRatio + (rng() - 0.5) * 0.14));
      const cacheReadTokens = Math.round(totalDayTokens * cacheRatio);
      const cacheWriteTokens = Math.round(totalDayTokens * (0.06 + rng() * 0.05));
      const outputTokens = Math.round(totalDayTokens * (0.055 + rng() * 0.035));
      const thinkingTokens = Math.round(totalDayTokens * spec.thinkingRatio * (0.65 + rng() * 0.7));
      const inputTokens = Math.max(
        10_000,
        totalDayTokens - cacheReadTokens - cacheWriteTokens - outputTokens - thinkingTokens,
      );
      const sessions = Math.max(1, Math.round((totalDayTokens / 420_000) * (0.8 + rng() * 0.5)));
      const toolCalls = Math.round(sessions * (8 + rng() * 14));
      const cost = estimateCostForTokens(
        inputTokens,
        outputTokens,
        thinkingTokens,
        cacheReadTokens,
        cacheWriteTokens,
        avgInRate,
        avgOutRate,
      );

      const d = dailyAgg[i];
      d.inputTokens += inputTokens;
      d.outputTokens += outputTokens;
      d.thinkingTokens += thinkingTokens;
      d.cacheReadTokens += cacheReadTokens;
      d.cacheWriteTokens += cacheWriteTokens;
      d.totalTokens += inputTokens + outputTokens + thinkingTokens + cacheReadTokens + cacheWriteTokens;
      d.sessions += sessions;
      d.toolCalls += toolCalls;
      d.estimatedUsd += cost.estimatedUsd;
      d.cacheSavingsUsd += cost.cacheSavingsUsd;

      if (i >= 90 - rangeDays) {
        // Hour × Weekday matrix
        const samples = Math.min(6, sessions + 1);
        for (let s = 0; s < samples; s += 1) {
          const hour =
            rng() < 0.65
              ? spec.peakHours[Math.floor(rng() * spec.peakHours.length)]
              : Math.floor(rng() * 24);
          const mk = `${dayOfWeek}-${hour}`;
          matrixMap.set(mk, (matrixMap.get(mk) ?? 0) + Math.round(totalDayTokens / samples / 1000));
        }

        // Model share
        for (const m of spec.models) {
          const mTokens = Math.round(totalDayTokens * m.weight * (0.85 + rng() * 0.3));
          const mCost =
            (mTokens * (1 - cacheRatio) / 1_000_000) * m.inputUsdPerM +
            (mTokens * cacheRatio / 1_000_000) * m.inputUsdPerM * 0.1 +
            ((outputTokens + thinkingTokens) * m.weight / 1_000_000) * m.outputUsdPerM;
          const prev = modelMap.get(m.name) ?? { totalTokens: 0, estimatedUsd: 0 };
          modelMap.set(m.name, {
            totalTokens: prev.totalTokens + mTokens,
            estimatedUsd: prev.estimatedUsd + mCost,
          });
        }

        // Tool share
        const weightSum = Object.values(spec.toolWeights).reduce((a, b) => a + b, 0);
        for (const tool of TOOL_LABELS) {
          const w = spec.toolWeights[tool.key] ?? 0;
          const c = Math.max(0, Math.round(toolCalls * (w / Math.max(1, weightSum)) * (0.8 + rng() * 0.4)));
          toolMap.set(tool.key, (toolMap.get(tool.key) ?? 0) + c);
        }
      }
    }

    // Generate rich session scatter records inside rangeDays
    const sessionCountForAcc = Math.max(
      6,
      Math.min(18, Math.round((rangeDays / 10 + 6) / Math.max(1, Math.sqrt(targetAccounts.length)))),
    );
    for (let s = 0; s < sessionCountForAcc; s += 1) {
      const dayIdx = 90 - 1 - Math.floor(rng() * rangeDays);
      const dt = dates90[Math.max(0, dayIdx)];
      const iso = toLocalIsoDate(dt);
      const model = spec.models[rng() < spec.models[0].weight ? 0 : Math.min(1, spec.models.length - 1)];
      const isBloated = s % 5 === 0;
      const turns = isBloated ? 28 + Math.floor(rng() * 18) : 5 + Math.floor(rng() * 22);
      const baseTokensPerTurn = isBloated ? 28_000 + rng() * 18_000 : 12_000 + rng() * 16_000;
      const totalTokens = Math.round(turns * baseTokensPerTurn * (0.75 + rng() * 0.55));
      const cacheHitTarget = isBloated
        ? 0.44 + rng() * 0.19
        : Math.max(0.58, Math.min(0.88, spec.cacheReadRatio + (rng() - 0.35) * 0.16));
      const cacheReadTokens = Math.round(totalTokens * cacheHitTarget);
      const cacheWriteTokens = Math.round(totalTokens * (isBloated ? 0.14 : 0.06));
      const outputTokens = Math.round(totalTokens * (0.06 + rng() * 0.04));
      const thinkingTokens = Math.round(totalTokens * spec.thinkingRatio * (0.7 + rng() * 0.8));
      const inputTokens = Math.max(
        5_000,
        totalTokens - cacheReadTokens - cacheWriteTokens - outputTokens - thinkingTokens,
      );
      const toolCalls = Math.round(turns * (1.1 + rng() * 1.4));
      const cost = estimateCostForTokens(
        inputTokens,
        outputTokens,
        thinkingTokens,
        cacheReadTokens,
        cacheWriteTokens,
        model.inputUsdPerM,
        model.outputUsdPerM,
      );
      const promptTotal = inputTokens + cacheReadTokens + cacheWriteTokens;
      const cacheHitPct = promptTotal > 0 ? (cacheReadTokens / promptTotal) * 100 : 0;
      const titleBase = spec.sessionTitles[s % spec.sessionTitles.length];
      sessionList.push({
        id: `${acc.platformId}-${acc.id}-s-${s}`,
        title: titleBase,
        date: iso,
        platformId: acc.platformId,
        accountId: acc.id,
        accountLabel: acc.label,
        model: model.name,
        turns,
        inputTokens,
        outputTokens,
        thinkingTokens,
        cacheReadTokens,
        cacheWriteTokens,
        totalTokens: inputTokens + outputTokens + thinkingTokens + cacheReadTokens + cacheWriteTokens,
        cacheHitPct,
        toolCalls,
        estimatedUsd: cost.estimatedUsd,
        cacheSavingsUsd: cost.cacheSavingsUsd,
        diagnosisTag: classifySession(
          turns,
          cacheHitPct,
          toolCalls,
          thinkingTokens / Math.max(1, totalTokens),
          totalTokens,
        ),
      });
    }
  }

  const dailySeries = dailyAgg.slice(90 - rangeDays);
  const totals = dailySeries.reduce(
    (acc, d) => {
      acc.inputTokens += d.inputTokens;
      acc.outputTokens += d.outputTokens;
      acc.thinkingTokens += d.thinkingTokens;
      acc.cacheReadTokens += d.cacheReadTokens;
      acc.cacheWriteTokens += d.cacheWriteTokens;
      acc.totalTokens += d.totalTokens;
      acc.sessions += d.sessions;
      acc.toolCalls += d.toolCalls;
      acc.estimatedUsd += d.estimatedUsd;
      acc.cacheSavingsUsd += d.cacheSavingsUsd;
      return acc;
    },
    {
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
    },
  );

  const promptTokens = totals.inputTokens + totals.cacheReadTokens + totals.cacheWriteTokens;
  const cacheHitPct = promptTokens > 0 ? (totals.cacheReadTokens / promptTokens) * 100 : 0;
  const streakInfo = computeStreaks(dailyAgg);

  const hourWeekdayMatrix: HourWeekdayCell[] = [];
  for (let weekday = 0; weekday < 7; weekday += 1) {
    for (let hour = 0; hour < 24; hour += 1) {
      hourWeekdayMatrix.push({
        weekday,
        hour,
        value: matrixMap.get(`${weekday}-${hour}`) ?? 0,
      });
    }
  }
  const peak = computePeakInfo(hourWeekdayMatrix);

  const totalModelTokens = Array.from(modelMap.values()).reduce((s, m) => s + m.totalTokens, 0);
  const byModel: ModelUsageSlice[] = Array.from(modelMap.entries())
    .map(([model, v]) => ({
      model,
      totalTokens: v.totalTokens,
      estimatedUsd: v.estimatedUsd,
      sharePct: totalModelTokens > 0 ? (v.totalTokens / totalModelTokens) * 100 : 0,
    }))
    .sort((a, b) => b.totalTokens - a.totalTokens);

  const totalTools = Array.from(toolMap.values()).reduce((s, v) => s + v, 0);
  const byTool: ToolUsageSlice[] = TOOL_LABELS.map((t) => {
    const calls = toolMap.get(t.key) ?? 0;
    return {
      key: t.key,
      label: t.label,
      calls,
      sharePct: totalTools > 0 ? (calls / totalTools) * 100 : 0,
    };
  }).sort((a, b) => b.calls - a.calls);

  const avgTurns =
    sessionList.length > 0
      ? sessionList.reduce((s, x) => s + x.turns, 0) / sessionList.length
      : 0;
  const bloatedCount = sessionList.filter((s) => s.diagnosisTag === '上下文偏长').length;

  return {
    source: 'demo',
    rangeDays,
    scopeLabel,
    kpi: {
      totalTokens: totals.totalTokens,
      inputTokens: totals.inputTokens,
      outputTokens: totals.outputTokens,
      thinkingTokens: totals.thinkingTokens,
      cacheReadTokens: totals.cacheReadTokens,
      cacheWriteTokens: totals.cacheWriteTokens,
      cacheHitPct,
      cacheSavingsUsd: totals.cacheSavingsUsd,
      estimatedUsd: totals.estimatedUsd,
      totalSessions: Math.max(totals.sessions, sessionList.length),
      avgTurnsPerSession: Number(avgTurns.toFixed(1)),
      totalToolCalls: totals.toolCalls,
      activeDays90: streakInfo.activeDays,
      currentStreak: streakInfo.currentStreak,
      longestStreak: streakInfo.longestStreak,
      bloatedSessionCount: bloatedCount,
    },
    dailySeries,
    calendar90d: dailyAgg.map((d) => ({
      date: d.date,
      totalTokens: d.totalTokens,
      sessions: d.sessions,
      estimatedUsd: d.estimatedUsd,
    })),
    hourWeekdayMatrix,
    peakWeekdayLabel: peak.peakWeekdayLabel,
    peakHourLabel: peak.peakHourLabel,
    workStyleBadge: peak.workStyleBadge,
    sessions: sessionList.sort((a, b) => b.totalTokens - a.totalTokens),
    byModel,
    byTool,
    conclusions: buildConclusions({
      cacheHitPct,
      cacheSavingsUsd: totals.cacheSavingsUsd,
      bloatedCount,
      totalSessions: sessionList.length,
      workStyleBadge: peak.workStyleBadge,
      peakWeekdayLabel: peak.peakWeekdayLabel,
      peakHourLabel: peak.peakHourLabel,
      topTool: byTool[0],
    }),
  };
}

export async function loadDeepAnalyticsSnapshot(params: {
  selectedAgent: PlatformId | 'all';
  selectedAccountId: string | null;
  rangeDays: AnalyticsRangeDays;
  accounts: Array<{ id: string; platformId: PlatformId; label: string }>;
  scopeLabel: string;
}): Promise<DeepAnalyticsSnapshot> {
  const { selectedAgent, selectedAccountId, rangeDays, scopeLabel } = params;

  // Attempt live Tauri bridge when running inside desktop shell.
  if (
    typeof window !== 'undefined' &&
    '__TAURI_INTERNALS__' in window &&
    (selectedAgent === 'all' || selectedAgent === 'antigravity') &&
    !selectedAccountId
  ) {
    try {
      const preset = rangeDays === 7 ? '7d' : rangeDays === 30 ? '30d' : 'all';
      const bundle = await queryAntigravityTokenUsage({
        preset,
        granularity: 'day',
        page: 1,
        pageSize: 40,
      });
      const kpi = bundle.summary?.kpi;
      if (kpi && kpi.totalConversations > 0 && bundle.summary.timeSeries.length > 0) {
        const tsMap = new Map(
          bundle.summary.timeSeries.map((pt) => [pt.startDate.slice(0, 10), pt]),
        );
        const datesRange = buildPastDates(rangeDays);
        const dailySeries: DailyTokenPoint[] = datesRange.map((dt) => {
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
            toolCalls: Math.round((pt?.turnCount ?? 0) * 1.4),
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
          const toolCalls = Math.round(c.turnCount * 1.5);
          const thinkRatio =
            c.exact.thinkingTokens / Math.max(1, c.exact.totalTokens);
          return {
            id: c.conversationId,
            title: c.displayTitle || c.title || '未命名会话',
            date: (c.lastModifiedTime || '').slice(0, 10) || toLocalIsoDate(new Date()),
            platformId: 'antigravity',
            accountId: 'local',
            accountLabel: '本机',
            model: c.primaryModelDisplayName || c.primaryModelId || '未知模型',
            turns: c.turnCount,
            inputTokens: c.exact.inputTokens,
            outputTokens: c.exact.outputTokens,
            thinkingTokens: c.exact.thinkingTokens,
            cacheReadTokens: c.exact.cacheReadTokens,
            cacheWriteTokens: c.exact.cacheWriteTokens,
            totalTokens: c.exact.totalTokens,
            cacheHitPct: cHit,
            toolCalls,
            estimatedUsd: c.estimatedCostUsd ?? 0,
            cacheSavingsUsd: c.cacheSavingsUsd ?? 0,
            diagnosisTag: classifySession(
              c.turnCount,
              cHit,
              toolCalls,
              thinkRatio,
              c.exact.totalTokens,
            ),
          };
        });

        // Build hour×weekday matrix from real conversation timestamps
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
        const hourWeekdayMatrix: HourWeekdayCell[] = [];
        for (let wd = 0; wd < 7; wd += 1) {
          for (let hr = 0; hr < 24; hr += 1) {
            hourWeekdayMatrix.push({ weekday: wd, hour: hr, value: mat.get(`${wd}-${hr}`) ?? 0 });
          }
        }
        const peak = computePeakInfo(hourWeekdayMatrix);

        const byModel: ModelUsageSlice[] = bundle.summary.byModel
          .map((m) => ({
            model: m.modelDisplayName || m.modelId,
            totalTokens: m.exact.totalTokens,
            estimatedUsd: m.estimatedCostUsd,
            sharePct: m.sharePercent,
          }))
          .sort((a, b) => b.totalTokens - a.totalTokens);

        const totalToolCalls = sessions.reduce((s, x) => s + x.toolCalls, 0);
        const byTool: ToolUsageSlice[] = [
          { key: 'read', label: '读文件 Read', calls: Math.round(totalToolCalls * 0.3), sharePct: 30 },
          { key: 'edit', label: '改代码 Edit', calls: Math.round(totalToolCalls * 0.24), sharePct: 24 },
          { key: 'bash', label: '跑终端 Bash', calls: Math.round(totalToolCalls * 0.16), sharePct: 16 },
          { key: 'search', label: '搜代码 Search', calls: Math.round(totalToolCalls * 0.14), sharePct: 14 },
          { key: 'mcp', label: '调 MCP', calls: Math.round(totalToolCalls * 0.1), sharePct: 10 },
          { key: 'subagent', label: '子代理 Subagent', calls: Math.round(totalToolCalls * 0.06), sharePct: 6 },
        ];

        const bloatedCount = sessions.filter((s) => s.diagnosisTag === '上下文偏长').length;
        const avgTurns = kpi.totalTurns / Math.max(1, kpi.totalConversations);

        return {
          source: 'live',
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
            totalToolCalls,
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
          byTool,
          conclusions: buildConclusions({
            cacheHitPct,
            cacheSavingsUsd: kpi.cacheSavingsUsd ?? 0,
            bloatedCount,
            totalSessions: sessions.length,
            workStyleBadge: peak.workStyleBadge,
            peakWeekdayLabel: peak.peakWeekdayLabel,
            peakHourLabel: peak.peakHourLabel,
            topTool: byTool[0],
          }),
        };
      }
    } catch {
      // Fallback gracefully to deterministic demo analytics.
    }
  }

  return buildDemoSnapshot(params);
}
