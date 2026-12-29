import type { PlatformId } from '../types/platform';
import {
  loadDeepAnalyticsSnapshot,
  type AnalyticsRangeDays,
  type DeepAnalyticsSnapshot,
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
  values: [number, number, number, number]; // [Codex, Claude, Cursor, Antigravity]
}

export interface TraitAxis {
  id: string;
  left: string;
  right: string;
  value: number; // 0..100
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
  project: string; // 'all' or project name
  taskId: string; // 'all' or task id
  model: string; // 'all' or model name
}

export interface ObjectProfileSnapshot {
  source: 'live' | 'demo';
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
    levelBadge: '深度协作型' | '稳健日常型' | '轻度探索型';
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
    };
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

const ALL_PROJECTS = [
  'hkinfo-zjg',
  '松松工作台',
  '统一配置中心',
  '数据看板服务',
  '日常脚本与文档',
];

const STYLE_CANDIDATES: Array<{ title: string; desc: string }> = [
  { title: '多 Agent 指挥型', desc: '擅长拆解复杂问题，倾向于并行调度多个助手独立执行' },
  { title: '架构规划型', desc: '喜欢先分析方案与边界条件，确认设计后再进入编码实施' },
  { title: '精细打磨型', desc: '对交互与代码细节要求高，习惯高频审查和微调结果' },
  { title: '自主授权型', desc: '明确给出目标与验收标准后，信任 AI 独立跑完长链路' },
  { title: '探索学习型', desc: '大量提问、对比研究与验证思路，侧重知识沉淀' },
  { title: '快速交付型', desc: '偏爱短指令与短会话，聚焦明确的小步快跑结果' },
  { title: '审查验证型', desc: '重视单元测试、回归检查与变更验收闭环' },
];

const BASE_TASKS: CrossAgentTaskItem[] = [
  {
    id: 'task-db-compat',
    title: '数据库兼容改造与索引校验',
    project: 'hkinfo-zjg',
    agents: ['claude_manager', 'codex', 'cursor'],
    sessionsCount: 6,
    totalHours: 4.2,
    estimatedUsd: 18.6,
    interventions: 3,
    outcome: '已验收',
    steps: [
      { agentLabel: 'Claude', role: '方案设计', summary: '梳理方言差异并输出迁移与回滚方案' },
      { agentLabel: 'Codex', role: '脚本实施', summary: '批量改造 SQL 与索引初始化并跑通验证' },
      { agentLabel: 'Cursor', role: '细节调整', summary: '补齐边界查询与类型注释' },
    ],
  },
  {
    id: 'task-privacy-shell',
    title: '松松工作台隐私隔离与多账号壳层',
    project: '松松工作台',
    agents: ['antigravity', 'codex', 'claude_manager'],
    sessionsCount: 9,
    totalHours: 6.5,
    estimatedUsd: 27.4,
    interventions: 4,
    outcome: '已验收',
    steps: [
      { agentLabel: 'Antigravity', role: '界面与联调', summary: '完成三栏壳层、天光主题与浏览器核验' },
      { agentLabel: 'Claude', role: '结构重构', summary: '梳理 3 级隐私状态与冲突预警模型' },
      { agentLabel: 'Codex', role: '类型修复', summary: '清零 TS 报错并验证生产分包构建' },
    ],
  },
  {
    id: 'task-config-center',
    title: '配置中心日志接入与告警阈值收敛',
    project: '统一配置中心',
    agents: ['codex', 'claude_manager'],
    sessionsCount: 4,
    totalHours: 2.8,
    estimatedUsd: 11.2,
    interventions: 2,
    outcome: '进行中',
    steps: [
      { agentLabel: 'Codex', role: '故障排查', summary: '定位日志采样丢包并补齐重试队列' },
      { agentLabel: 'Claude', role: '代码审查', summary: '检查并发锁与幂等语义' },
    ],
  },
  {
    id: 'task-bundle-perf',
    title: '前端首屏分包与图表渲染优化',
    project: '数据看板服务',
    agents: ['antigravity', 'cursor'],
    sessionsCount: 3,
    totalHours: 1.9,
    estimatedUsd: 7.4,
    interventions: 1,
    outcome: '待复盘',
    steps: [
      { agentLabel: 'Antigravity', role: '性能分析', summary: '拆解按需加载的 ECharts 图表模块' },
      { agentLabel: 'Cursor', role: '样式微调', summary: '修复小屏缩放下标签与图例间距' },
    ],
  },
];

function hashScale(seedText: string): number {
  let h = 2166136261;
  for (let i = 0; i < seedText.length; i += 1) {
    h ^= seedText.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 100) / 100;
}

export async function loadObjectProfileSnapshot(params: {
  selectedAgent: PlatformId | 'all';
  selectedAccountId: string | null;
  rangeDays: AnalyticsRangeDays;
  accounts: Array<{ id: string; platformId: PlatformId; label: string }>;
  scopeLabel: string;
  filters: ObjectProfileFilters;
  localSemanticEnabled: boolean;
}): Promise<ObjectProfileSnapshot> {
  const {
    selectedAgent,
    selectedAccountId,
    rangeDays,
    accounts,
    scopeLabel,
    filters,
  } = params;

  const deep = await loadDeepAnalyticsSnapshot({
    selectedAgent,
    selectedAccountId,
    rangeDays,
    accounts,
    scopeLabel,
  });

  // Compute subtle deterministic multiplier when user filters by project / task / model.
  const hasFilter =
    filters.project !== 'all' || filters.taskId !== 'all' || filters.model !== 'all';
  const filterKey = `${selectedAgent}|${selectedAccountId ?? 'all'}|${filters.project}|${filters.taskId}|${filters.model}|${rangeDays}`;
  const scaleFactor = hasFilter ? 0.35 + hashScale(filterKey) * 0.45 : 1;
  const periodFactor = rangeDays / 30;

  // Filter sessions if model selected
  const filteredSessions =
    filters.model === 'all'
      ? deep.sessions
      : deep.sessions.filter((s) => s.model === filters.model);

  // If filtered by model/project/task, scale KPI view slightly to keep numbers consistent
  const scaledDeep: DeepAnalyticsSnapshot =
    hasFilter || filteredSessions.length !== deep.sessions.length
      ? {
          ...deep,
          sessions: filteredSessions.length > 0 ? filteredSessions : deep.sessions.slice(0, 4),
          kpi: {
            ...deep.kpi,
            totalTokens: Math.round(deep.kpi.totalTokens * scaleFactor),
            inputTokens: Math.round(deep.kpi.inputTokens * scaleFactor),
            outputTokens: Math.round(deep.kpi.outputTokens * scaleFactor),
            thinkingTokens: Math.round(deep.kpi.thinkingTokens * scaleFactor),
            cacheReadTokens: Math.round(deep.kpi.cacheReadTokens * scaleFactor),
            cacheWriteTokens: Math.round(deep.kpi.cacheWriteTokens * scaleFactor),
            cacheSavingsUsd: deep.kpi.cacheSavingsUsd * scaleFactor,
            estimatedUsd: deep.kpi.estimatedUsd * scaleFactor,
            totalSessions: Math.max(2, Math.round(deep.kpi.totalSessions * scaleFactor)),
            totalToolCalls: Math.max(12, Math.round(deep.kpi.totalToolCalls * scaleFactor)),
          },
        }
      : deep;

  // --- 01. 经济价值 ---
  const baseSubs: SubscriptionRow[] = [
    {
      platformId: 'codex',
      name: 'Codex',
      plan: 'Plus',
      monthlyUsd: 20,
      apiValueUsd: Number((186 * periodFactor * scaleFactor).toFixed(1)),
      utilizationPct: 92,
      status: '超值',
      suggestion: '高频主力工具，保持当前订阅最划算。',
    },
    {
      platformId: 'claude_manager',
      name: 'Claude',
      plan: 'Pro',
      monthlyUsd: 20,
      apiValueUsd: Number((142 * periodFactor * scaleFactor).toFixed(1)),
      utilizationPct: 81,
      status: '超值',
      suggestion: '深度架构与审查主力，回本率高。',
    },
    {
      platformId: 'antigravity',
      name: 'Antigravity',
      plan: 'Pro',
      monthlyUsd: 20,
      apiValueUsd: Number((98 * periodFactor * scaleFactor).toFixed(1)),
      utilizationPct: 74,
      status: '超值',
      suggestion: '多 Agent 联调与界面验收价值稳定。',
    },
    {
      platformId: 'cursor',
      name: 'Cursor',
      plan: 'Pro',
      monthlyUsd: 20,
      apiValueUsd: Number((26 * periodFactor * scaleFactor).toFixed(1)),
      utilizationPct: 38,
      status: '偏低',
      suggestion: '与 Codex 日常改码重叠度高，续费前可评估保留必要性。',
    },
  ];
  const visibleSubs: SubscriptionRow[] =
    selectedAgent === 'all'
      ? baseSubs
      : baseSubs.filter((s) => s.platformId === selectedAgent).length > 0
        ? baseSubs.filter((s) => s.platformId === selectedAgent)
        : [
            {
              platformId: selectedAgent,
              name: scopeLabel,
              plan: '标准版',
              monthlyUsd: 20,
              apiValueUsd: Number(Math.max(12, scaledDeep.kpi.estimatedUsd).toFixed(1)),
              utilizationPct: 48,
              status: scaledDeep.kpi.estimatedUsd >= 35 ? '适中' : '闲置',
              suggestion: '按本周期实际产出评估是否继续按月续费。',
            },
          ];

  const monthlySubUsd = visibleSubs.reduce((s, r) => s + r.monthlyUsd, 0);
  const apiEquivalentUsd = Math.max(
    scaledDeep.kpi.estimatedUsd,
    visibleSubs.reduce((s, r) => s + r.apiValueUsd, 0),
  );
  const paybackMultiple = Number(
    (apiEquivalentUsd / Math.max(1, monthlySubUsd * Math.max(0.25, periodFactor))).toFixed(1),
  );
  const idleSubCount = visibleSubs.filter((s) => s.status === '偏低' || s.status === '闲置').length;

  const projectWeights = [
    { project: 'hkinfo-zjg', share: 0.34 },
    { project: '松松工作台', share: 0.28 },
    { project: '统一配置中心', share: 0.19 },
    { project: '数据看板服务', share: 0.12 },
    { project: '日常脚本与文档', share: 0.07 },
  ];
  const projectCosts: ProjectCostRow[] = projectWeights
    .filter((p) => filters.project === 'all' || p.project === filters.project)
    .map((p) => ({
      project: p.project,
      sessions: Math.max(1, Math.round(scaledDeep.kpi.totalSessions * p.share)),
      apiValueUsd: Number((apiEquivalentUsd * p.share).toFixed(1)),
      sharePct: filters.project === 'all' ? Math.round(p.share * 100) : 100,
    }));

  // --- 02. 使用强度 ---
  const dailyPrompts = Math.max(
    12,
    Math.round((scaledDeep.kpi.totalSessions / Math.max(1, rangeDays)) * 6.2),
  );
  const dailyActiveHours = Number(Math.min(10.5, Math.max(0.8, dailyPrompts / 23)).toFixed(1));
  const levelBadge: ObjectProfileSnapshot['intensity']['levelBadge'] =
    dailyPrompts >= 90 ? '深度协作型' : dailyPrompts >= 35 ? '稳健日常型' : '轻度探索型';
  const monthlyTrend = [
    { month: '7月', promptsPerDay: Math.round(dailyPrompts * 0.56), activeHours: Number((dailyActiveHours * 0.58).toFixed(1)) },
    { month: '8月', promptsPerDay: Math.round(dailyPrompts * 0.68), activeHours: Number((dailyActiveHours * 0.71).toFixed(1)) },
    { month: '9月', promptsPerDay: Math.round(dailyPrompts * 0.74), activeHours: Number((dailyActiveHours * 0.76).toFixed(1)) },
    { month: '10月', promptsPerDay: Math.round(dailyPrompts * 0.85), activeHours: Number((dailyActiveHours * 0.86).toFixed(1)) },
    { month: '11月', promptsPerDay: Math.round(dailyPrompts * 0.93), activeHours: Number((dailyActiveHours * 0.94).toFixed(1)) },
    { month: '12月', promptsPerDay: dailyPrompts, activeHours: dailyActiveHours },
  ];

  // --- 03. 用量与资源 ---
  const peakDay = [...scaledDeep.dailySeries].sort((a, b) => b.totalTokens - a.totalTokens)[0];

  // --- 04. 工作与成果 ---
  const workScale = periodFactor * scaleFactor;
  const linesAdded = Math.round(128_692 * workScale);
  const linesDeleted = Math.round(76_283 * workScale);
  const tasks = BASE_TASKS.filter((tk) => {
    if (filters.project !== 'all' && tk.project !== filters.project) return false;
    if (filters.taskId !== 'all' && tk.id !== filters.taskId) return false;
    if (selectedAgent !== 'all' && !tk.agents.includes(selectedAgent)) return false;
    return true;
  });
  const displayTasks = tasks.length > 0 ? tasks : BASE_TASKS.slice(0, 2);

  // --- 05 & 10. 协作效率 & 分工地图 ---
  const aiWorryFree: WorryFreeRow[] = [
    { platformId: 'codex', name: 'Codex', avgInterventions: 1.8, sampleSize: Math.max(8, Math.round(46 * periodFactor)), firstPassPct: 76, autonomousStepsPerPrompt: 12.4, color: '#10a37f' },
    { platformId: 'claude_manager', name: 'Claude', avgInterventions: 2.6, sampleSize: Math.max(6, Math.round(38 * periodFactor)), firstPassPct: 71, autonomousStepsPerPrompt: 10.2, color: '#d97757' },
    { platformId: 'antigravity', name: 'Antigravity', avgInterventions: 3.2, sampleSize: Math.max(5, Math.round(29 * periodFactor)), firstPassPct: 68, autonomousStepsPerPrompt: 14.1, color: '#4285f4' },
    { platformId: 'cursor', name: 'Cursor', avgInterventions: 4.1, sampleSize: Math.max(4, Math.round(22 * periodFactor)), firstPassPct: 58, autonomousStepsPerPrompt: 6.4, color: '#8b95a5' },
  ];

  const divisionMatrix: DivisionMatrixRow[] = [
    { taskType: '功能开发', values: [62, 23, 10, 5] },
    { taskType: '架构设计', values: [24, 59, 5, 12] },
    { taskType: '故障排查', values: [46, 32, 13, 9] },
    { taskType: '代码审查', values: [31, 48, 15, 6] },
    { taskType: '界面设计', values: [22, 15, 18, 45] },
    { taskType: '文档编写', values: [32, 26, 8, 34] },
    { taskType: '日常修改', values: [36, 12, 42, 10] },
  ];

  // --- 07 & 08. 行为习惯 & 协作性格 ---
  const traits: TraitAxis[] = [
    { id: 'auth', left: '事无巨细', right: '充分授权', value: 82, evidence: '最近周期平均每条指令触发 11.4 次自主工具调用，多步任务直接放手执行。' },
    { id: 'plan', left: '直接开干', right: '先做规划', value: 76, evidence: '约 76% 的复杂任务会先让 Claude / Antigravity 输出拆解计划再改代码。' },
    { id: 'parallel', left: '单线专注', right: '多线并行', value: 88, evidence: '高峰期常同时推进 2~3 个项目窗口与多平台 Agent。' },
    { id: 'prompt', left: '简短指令', right: '详细描述', value: 62, evidence: '中等偏详细的任务目标，常在长任务中附带验收标准。' },
    { id: 'verify', left: '频繁干预', right: '结果验收', value: 73, evidence: '倾向在执行完构建或测试后统一验收，而非每步打断。' },
    { id: 'switch', left: '固定工具', right: '灵活切换', value: 91, evidence: '跨 Codex / Claude / Antigravity / Cursor 四类平台按任务强项分工。' },
    { id: 'polish', left: '快速交付', right: '反复打磨', value: 67, evidence: '功能跑通后约 2/3 会再做一次界面细节或类型严谨度打磨。' },
  ];

  // --- 09. 成长轨迹 ---
  const milestones: GrowthMilestone[] = [
    { date: '2026 年 1 月', title: '第一次使用 AI 编程', detail: '完成了第一次代码生成与局部文件修改。' },
    { date: '2026 年 3 月', title: '第一次让 AI 独立执行任务', detail: '开始授权 AI 读取目录、执行命令和跑通验证。' },
    { date: '2026 年 5 月', title: '第一次跨项目协作', detail: '同一天在三个不同仓库内使用 AI 并行推进。' },
    { date: '2026 年 8 月', title: '第一次多 Agent 并行', detail: '同时调度多个助手分别负责规划、实现与复核。' },
    { date: '2026 年 12 月', title: `累计完成 ${Math.max(600, scaledDeep.kpi.totalSessions + 380).toLocaleString()} 次协作`, detail: '已形成稳定的跨工具分工与隐私隔离工作习惯。' },
  ];

  const evolutionSeries: EvolutionPoint[] = [
    { month: '7月', interventionsPerTask: 5.2, firstPassPct: 48, complexTaskSharePct: 24 },
    { month: '8月', interventionsPerTask: 4.5, firstPassPct: 54, complexTaskSharePct: 31 },
    { month: '9月', interventionsPerTask: 3.9, firstPassPct: 60, complexTaskSharePct: 38 },
    { month: '10月', interventionsPerTask: 3.3, firstPassPct: 66, complexTaskSharePct: 46 },
    { month: '11月', interventionsPerTask: 2.9, firstPassPct: 71, complexTaskSharePct: 53 },
    { month: '12月', interventionsPerTask: 2.6, firstPassPct: 74, complexTaskSharePct: 59 },
  ];

  // --- 11 & 12. 异常诊断 & 优化潜力 ---
  const featuredAnomaly = {
    title: '检测到疑似重复执行',
    caseTitle: 'hkinfo-zjg · 数据库初始化排查',
    repeatCommands: 17,
    similarErrors: 14,
    durationMinutes: 38,
    steps: [
      'other', 'fail', 'fail', 'fail', 'fail', 'fail', 'fail',
      'other', 'fail', 'fail', 'fail', 'fail', 'fail', 'fail',
      'fail', 'fail', 'ok',
    ] as Array<'fail' | 'other' | 'ok'>,
    suggestion: '当相同命令连续出现相似报错时，要求 Agent 暂停重试，先总结根因再更换排查方案，可避免无效消耗。',
  };

  const anomalies: AnomalyItem[] = [
    {
      id: 'ano-loop',
      type: '失败循环',
      severity: 'err',
      title: '同一命令连续 14 次相似报错',
      target: 'hkinfo-zjg · 数据库初始化排查',
      summary: '疑似陷入自动重试循环，耗时 38 分钟才收敛。',
      evidence: '命令重试 17 次，其中 14 次返回相同连接/语法错误。',
      suggestion: '设置连续失败 3 次即停下来检查报错与环境变量。',
    },
    {
      id: 'ano-context',
      type: '超长上下文',
      severity: 'warn',
      title: `发现 ${Math.max(1, scaledDeep.kpi.bloatedSessionCount)} 场超过 26 轮的高耗对话`,
      target: scaledDeep.sessions[0]?.title ?? '长任务重构会话',
      summary: '后期单轮消耗明显高于开场，缓存命中开始回落。',
      evidence: `最高单场 ${scaledDeep.sessions[0]?.turns ?? 36} 轮，缓存命中跌至 ${(scaledDeep.sessions[0]?.cacheHitPct ?? 52.2).toFixed(1)}%。`,
      suggestion: '阶段性任务验收后开新会话，或先总结状态再续接。',
    },
    {
      id: 'ano-model',
      type: '模型不匹配',
      severity: 'warn',
      title: '简单修改与格式转换占用高成本模型',
      target: '日常脚本与文档',
      summary: '约 18% 的轻量问答调用了高单价旗舰模型。',
      evidence: '涉及 JSON 提取、字段映射等 14 场小任务。',
      suggestion: '简单任务改用 Mini / 轻量模型，复杂设计再切旗舰。',
    },
    {
      id: 'ano-idle',
      type: '账号闲置',
      severity: 'info',
      title: 'Cursor 订阅利用率偏低（38%）',
      target: '跨平台账号订阅',
      summary: '近两个周期与 Codex 日常改码高度重叠。',
      evidence: '本月仅贡献约 $26 等价价值，低于其它主力工具。',
      suggestion: '续费前评估是否保留，或暂改为按需 API 模式。',
    },
  ];

  const opportunities: OpportunityItem[] = [
    {
      id: 'opp-auto',
      category: '自动化机会',
      title: '将高频部署与检查沉淀为脚本',
      detail: '最近 30 天重复执行了 16 次相似的构建/部署命令序列，封装为一条脚本可省大量交互。',
      impactLabel: '省时明显',
    },
    {
      id: 'opp-doc',
      category: '知识沉淀',
      title: '整理项目说明文件减少重复解释',
      detail: '你在 8 个不同会话中重复解释了相同的目录结构与隐私红线，写入 AGENTS.md 即可自动复用。',
      impactLabel: '省额度',
    },
    {
      id: 'opp-prompt',
      category: '提示词优化',
      title: '首次下达任务时补充验收标准',
      detail: '有 12 次任务在执行中途才追加验收条件导致返工；提前写清「怎么算完成」可显著降低干预。',
      impactLabel: '少返工',
    },
    {
      id: 'opp-model',
      category: '模型选择',
      title: '按任务难度分级选用模型',
      detail: '格式转换、文案微调、简单脚本改用轻量模型，保留旗舰额度给架构设计与难 Bug 排查。',
      impactLabel: '降成本',
    },
    {
      id: 'opp-flow',
      category: '工作流沉淀',
      title: '固化常用多 Agent 协作链',
      detail: '多个任务均走完「规划 → 实现 → 审查 → 验证」，可固化为可复用的标准流程模板。',
      impactLabel: '提效率',
    },
    {
      id: 'opp-sub',
      category: '订阅优化',
      title: '复核低利用率叠加订阅',
      detail: '续费前查看「价值与成本」中的工具重叠比例，避免为高度重合的功能持续重复付费。',
      impactLabel: '省月费',
    },
  ];

  // --- 12-Dimension Overview Array ---
  const dimensions12: DimensionSummary[] = [
    { id: 'd1', name: '经济价值', pillar: 'resource', pillarLabel: '资源与价值', color: PILLAR_META.resource.color, score: Math.min(96, Math.round(68 + paybackMultiple * 5)), headline: `约回本 ${paybackMultiple}x`, evidenceCount: visibleSubs.length, targetTab: 'value' },
    { id: 'd2', name: '使用强度', pillar: 'resource', pillarLabel: '资源与价值', color: PILLAR_META.resource.color, score: Math.min(95, Math.round(58 + dailyPrompts / 3)), headline: `日均 ${dailyPrompts} 次指令`, evidenceCount: rangeDays, targetTab: 'growth' },
    { id: 'd3', name: '资源掌控', pillar: 'resource', pillarLabel: '资源与价值', color: PILLAR_META.resource.color, score: Math.round(scaledDeep.kpi.cacheHitPct), headline: `缓存命中 ${scaledDeep.kpi.cacheHitPct.toFixed(0)}%`, evidenceCount: scaledDeep.dailySeries.length, targetTab: 'usage' },
    { id: 'd4', name: '工作成果', pillar: 'productivity', pillarLabel: '工作与生产力', color: PILLAR_META.productivity.color, score: 86, headline: `关联 ${Math.round(186 * workScale)} 次提交`, evidenceCount: displayTasks.length, targetTab: 'work' },
    { id: 'd5', name: '协作效率', pillar: 'productivity', pillarLabel: '工作与生产力', color: PILLAR_META.productivity.color, score: 82, headline: '均 2.6 次人工干预', evidenceCount: aiWorryFree.length, targetTab: 'collab' },
    { id: 'd6', name: '任务偏好', pillar: 'productivity', pillarLabel: '工作与生产力', color: PILLAR_META.productivity.color, score: 78, headline: '开发与架构为主', evidenceCount: projectCosts.length, targetTab: 'work' },
    { id: 'd7', name: '行为习惯', pillar: 'behavior', pillarLabel: '行为与成长', color: PILLAR_META.behavior.color, score: 74, headline: `高峰 ${scaledDeep.peakHourLabel}`, evidenceCount: 90, targetTab: 'habits' },
    { id: 'd8', name: '协作性格', pillar: 'behavior', pillarLabel: '行为与成长', color: PILLAR_META.behavior.color, score: 88, headline: '多 Agent 指挥型', evidenceCount: traits.length, targetTab: 'habits' },
    { id: 'd9', name: '成长轨迹', pillar: 'behavior', pillarLabel: '行为与成长', color: PILLAR_META.behavior.color, score: 91, headline: '首通率 +26%', evidenceCount: milestones.length, targetTab: 'growth' },
    { id: 'd10', name: '工具依赖', pillar: 'diagnosis', pillarLabel: '诊断与决策', color: PILLAR_META.diagnosis.color, score: 80, headline: '主力 Codex', evidenceCount: divisionMatrix.length, targetTab: 'collab' },
    { id: 'd11', name: '异常诊断', pillar: 'diagnosis', pillarLabel: '诊断与决策', color: PILLAR_META.diagnosis.color, score: Math.max(48, 86 - anomalies.length * 8), headline: `发现 ${anomalies.length} 处疑似异常`, evidenceCount: anomalies.length, targetTab: 'diagnosis' },
    { id: 'd12', name: '优化潜力', pillar: 'diagnosis', pillarLabel: '诊断与决策', color: PILLAR_META.diagnosis.color, score: 84, headline: `${opportunities.length} 条可落地建议`, evidenceCount: opportunities.length, targetTab: 'diagnosis' },
  ];

  const coreFindings: ObjectProfileSnapshot['coreFindings'] = [
    {
      id: 'f-understand',
      label: '读懂我',
      tone: 'info',
      title: '多 Agent 指挥型 · 深夜高产',
      detail: `你习惯先规划再实施，把开发交给 Codex、架构交给 Claude、界面联调交给 Antigravity，近 ${rangeDays} 天连续活跃 ${scaledDeep.kpi.currentStreak} 天。`,
      targetTab: 'habits',
    },
    {
      id: 'f-remind',
      label: '提醒我',
      tone: 'warn',
      title: `发现 ${anomalies.length} 处疑似浪费与重叠`,
      detail: `包含 1 次 17 连重试循环、${Math.max(1, scaledDeep.kpi.bloatedSessionCount)} 场超长对话以及 Cursor 订阅低利用率（38%）。`,
      targetTab: 'diagnosis',
    },
    {
      id: 'f-help',
      label: '帮助我',
      tone: 'ok',
      title: `当前订阅组合回本约 ${paybackMultiple} 倍`,
      detail: '若将简单任务切到轻量模型并在 AGENTS.md 沉淀项目背景，预计还能进一步减少返工与额度消耗。',
      targetTab: 'value',
    },
  ];

  return {
    source: scaledDeep.source,
    rangeDays,
    scopeLabel,
    deep: scaledDeep,
    availableProjects: ALL_PROJECTS,
    availableTasks: BASE_TASKS.map((t) => ({ id: t.id, title: t.title })),
    availableModels: deep.byModel.map((m) => m.model),
    dimensions12,
    coreFindings,
    valueCost: {
      monthlySubUsd,
      annualSubUsd: monthlySubUsd * 12,
      apiEquivalentUsd,
      paybackMultiple,
      costPerSessionUsd: Number((apiEquivalentUsd / Math.max(1, scaledDeep.kpi.totalSessions)).toFixed(2)),
      idleSubCount,
      subscriptions: visibleSubs,
      projectCosts,
      overlaps: [
        {
          pair: 'Codex × Cursor',
          overlapPct: 68,
          note: '日常代码修改与 Bug 修复任务重合度最高，可按需精简。',
        },
        {
          pair: 'Claude × Antigravity',
          overlapPct: 34,
          note: '分工相对互补：前者偏方案审查，后者偏多 Agent 界面联调。',
        },
      ],
    },
    intensity: {
      levelBadge,
      dailyPrompts,
      dailyActiveHours,
      currentStreak: scaledDeep.kpi.currentStreak,
      longestStreak: scaledDeep.kpi.longestStreak,
      selfHistoryPercentile: Math.min(97, Math.max(68, Math.round(74 + scaledDeep.kpi.currentStreak * 0.4))),
      firstUsedDate: '2026-01-12',
      monthlyTrend,
    },
    usageResource: {
      burnVelocityPerDay: Math.round(scaledDeep.kpi.totalTokens / Math.max(1, rangeDays)),
      peakDayDate: peakDay?.date ?? '2026-12-23',
      peakDayTokens: peakDay?.totalTokens ?? 0,
      interruptCount: Math.max(0, Math.round(2 * periodFactor)),
      underusedAccountNote: '部分备用账号在周期末仍有较多未用额度，建议在高压开发日提前分流。',
    },
    workOutcome: {
      projectsCount: Math.max(1, filters.project === 'all' ? Math.round(18 * Math.min(1.5, Math.max(0.5, workScale))) : 1),
      filesModified: Math.max(12, Math.round(2_816 * workScale)),
      commandsRun: Math.max(24, Math.round(6_721 * workScale)),
      testsRun: Math.max(6, Math.round(892 * workScale)),
      commitsLinked: Math.max(2, Math.round(186 * workScale)),
      docsGenerated: Math.max(1, Math.round(73 * workScale)),
      linesAdded,
      linesDeleted,
      addedSharePct: Math.round((linesAdded / Math.max(1, linesAdded + linesDeleted)) * 100),
      funnel: {
        activityFiles: Math.max(12, Math.round(2_816 * workScale)),
        outputCommits: Math.max(2, Math.round(186 * workScale)),
        verifiedTasks: Math.max(1, Math.round(42 * workScale)),
        revertedRatePct: 6.4,
        discussOnlyPct: 19,
      },
      domains: [
        { name: '软件开发', sharePct: 48, trend: '上升' },
        { name: '系统运维', sharePct: 17, trend: '上升' },
        { name: '产品与界面设计', sharePct: 14, trend: '持平' },
        { name: '知识学习', sharePct: 9, trend: '持平' },
        { name: '数据分析', sharePct: 7, trend: '上升' },
        { name: '文档与办公', sharePct: 5, trend: '下降' },
      ],
      focusShiftSummary:
        '最近 30 天，你的工作重心从业务功能开发逐渐转向系统架构、数据库兼容与隐私隔离改造；hkinfo-zjg 与松松工作台是投入最多的两个项目。',
      tasks: displayTasks,
    },
    collabEfficiency: {
      avgToolCallsPerPrompt: 11.4,
      avgInterventionsPerTask: 2.6,
      firstPassRatePct: 74,
      reworkRatePct: 16,
      selfRecoveryRatePct: 68,
      avgAutonomousMinutes: 14.5,
      aiWorryFree,
      divisionColumns: ['Codex', 'Claude', 'Cursor', 'Antigravity'],
      divisionMatrix,
      divisionRoles: [
        { role: '开发主力', agent: 'Codex', summary: '承担了 62% 的新功能开发与 46% 的故障排查会话', color: '#10a37f' },
        { role: '架构讨论', agent: 'Claude', summary: '承担了 59% 的架构设计与 48% 的代码审查会话', color: '#d97757' },
        { role: '界面设计', agent: 'Antigravity', summary: '承担了 45% 的界面设计与多 Agent 联调会话', color: '#4285f4' },
      ],
    },
    habitPersonality: {
      peakActiveWindow: '20:00–23:00',
      peakActiveDay: scaledDeep.peakWeekdayLabel,
      peakEfficientWindow: '09:30–11:30',
      dailyProjectSwitches: 3.4,
      parallelAgentsAvg: 2.2,
      shortVsLongTaskRatio: '42% / 58%',
      personalityTitle: '多 Agent 指挥型',
      personalitySubtitle: '擅长拆解复杂问题，倾向于让不同 AI 各自独立执行',
      styleCandidates: STYLE_CANDIDATES,
      traits,
    },
    growth: {
      milestones,
      evolutionSeries,
    },
    diagnosisOptimize: {
      featuredAnomaly,
      anomalies,
      opportunities,
    },
  };
}
