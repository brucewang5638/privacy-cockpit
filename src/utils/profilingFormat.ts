/**
 * Safe formatting helpers for large profiling metrics (no 32-bit bitwise ops).
 * Note: Codex/Claude/Antigravity token totals routinely exceed 2^31 - 1 (2.14B),
 * so never use `| 0`, `>> 0`, or `Math.floor` shortcuts that truncate to int32.
 */

export type MetricCredibility = 'measured' | 'computed' | 'estimated' | 'unavailable';

export type MetricValueState =
  | 'ok'
  | 'zero'
  | 'missing_data'
  | 'unsupported'
  | 'indexing'
  | 'parse_error';

export type DataFidelity =
  | 'tokens_and_behavior'
  | 'tokens_backfill'
  | 'sessions_only'
  | 'empty';

export const CREDIBILITY_META: Record<
  MetricCredibility,
  { label: string; short: string; tone: 'ok' | 'info' | 'warn' | 'muted'; title: string }
> = {
  measured: {
    label: '实测数据',
    short: '实测',
    tone: 'ok',
    title: '直接读取自本地原始日志记录',
  },
  computed: {
    label: '计算数据',
    short: '计算',
    tone: 'info',
    title: '基于实测记录按明确公式计算得出',
  },
  estimated: {
    label: '估算数据',
    short: '估算',
    tone: 'warn',
    title: '依赖公开费率或空闲阈值假设估算，仅供参考',
  },
  unavailable: {
    label: '暂不可用',
    short: '不可用',
    tone: 'muted',
    title: '当前平台或时间范围内缺少可信数据来源',
  },
};

export const VALUE_STATE_META: Record<
  MetricValueState,
  { label: string; tone: 'ok' | 'muted' | 'warn' | 'err' | 'info' }
> = {
  ok: { label: '正常', tone: 'ok' },
  zero: { label: '0', tone: 'muted' },
  missing_data: { label: '该时段暂无记录', tone: 'muted' },
  unsupported: { label: '暂不支持', tone: 'muted' },
  indexing: { label: '正在分析', tone: 'info' },
  parse_error: { label: '数据读取异常', tone: 'err' },
};

export const DATA_FIDELITY_META: Record<
  DataFidelity,
  { label: string; tone: 'ok' | 'info' | 'warn' | 'muted' }
> = {
  tokens_and_behavior: { label: 'Token + 行为日志', tone: 'ok' },
  tokens_backfill: { label: 'Token 缓存回填', tone: 'info' },
  sessions_only: { label: '仅会话记录', tone: 'warn' },
  empty: { label: '暂无记录', tone: 'muted' },
};

const EXACT_INT_FORMATTER = new Intl.NumberFormat('zh-CN', {
  maximumFractionDigits: 0,
});

function toSafeFinite(value: number | null | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return value;
}

/** Exact integer string without 32-bit truncation (safe up to Number.MAX_SAFE_INTEGER). */
export function formatExactInt(value: number | null | undefined): string {
  const n = toSafeFinite(value);
  return EXACT_INT_FORMATTER.format(Math.trunc(n));
}

/** Human-compact Chinese unit formatting for large counts (`145.39 亿`, `8,836 万`, `4,414`). */
export function formatLargeNumber(value: number | null | undefined): string {
  const n = toSafeFinite(value);
  const abs = Math.abs(n);
  if (abs >= 1e8) {
    return `${(n / 1e8).toFixed(abs >= 1e10 ? 1 : 2)} 亿`;
  }
  if (abs >= 1e5) {
    return `${(n / 1e4).toFixed(abs >= 1e7 ? 0 : 1)} 万`;
  }
  return EXACT_INT_FORMATTER.format(Math.trunc(n));
}

export function formatTokensSafe(value: number | null | undefined): string {
  return formatLargeNumber(value);
}

export function formatUsdSafe(value: number | null | undefined): string {
  const n = toSafeFinite(value);
  const abs = Math.abs(n);
  if (abs >= 1000) {
    return `$${n.toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
  }
  if (abs >= 10) {
    return `$${n.toFixed(1)}`;
  }
  return `$${n.toFixed(2)}`;
}

export function formatPctSafe(value: number | null | undefined, digits = 1): string {
  const n = toSafeFinite(value);
  return `${n.toFixed(digits)}%`;
}

export function formatDurationMsSafe(ms: number | null | undefined): string {
  const totalSec = Math.max(0, Math.round(toSafeFinite(ms) / 1000));
  if (totalSec < 60) return `${totalSec} 秒`;
  const totalMin = Math.round(totalSec / 60);
  if (totalMin < 60) return `${totalMin} 分钟`;
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  return mins > 0 ? `${hours} 小时 ${mins} 分` : `${hours} 小时`;
}

export function formatDeltaPct(
  deltaPct: number | null | undefined,
  deltaAbs?: number | null,
  unit = '',
): string {
  if (typeof deltaPct === 'number' && Number.isFinite(deltaPct)) {
    const sign = deltaPct > 0 ? '↑' : deltaPct < 0 ? '↓' : '→';
    return `${sign} ${Math.abs(deltaPct).toFixed(Math.abs(deltaPct) >= 10 ? 0 : 1)}%`;
  }
  if (typeof deltaAbs === 'number' && Number.isFinite(deltaAbs) && deltaAbs !== 0) {
    const sign = deltaAbs > 0 ? '↑' : '↓';
    return `${sign} ${formatLargeNumber(Math.abs(deltaAbs))}${unit}`;
  }
  return '持平';
}

export const TOOL_CATEGORY_LABELS: Record<string, string> = {
  read: '读取文件',
  edit: '编辑类调用',
  command: '终端命令',
  search: '检索搜索',
  subagent: '子代理协作',
  mcp: 'MCP 工具',
  plan: '规划相关调用',
  other: '其他工具',
};

export function formatProjectLabel(
  project: string | null | undefined,
  isUnassigned?: boolean,
): string {
  if (isUnassigned || !project || project === '__unassigned__') {
    return '未归属项目';
  }
  return project;
}

export function formatProjectTrustLabel(trust?: string | null): string {
  switch (trust) {
    case 'explicit':
      return '明确工作区';
    case 'workspace_db':
      return '工作区映射';
    case 'repo_root':
      return '仓库根目录';
    case 'inferred':
      return '路径推断';
    default:
      return '未识别';
  }
}

export function formatPricingStatusLabel(status?: string | null): {
  label: string;
  tone: 'ok' | 'info' | 'muted';
} {
  switch (status) {
    case 'priced':
      return { label: '参考估价', tone: 'ok' };
    case 'explicit_free':
      return { label: '明确免费', tone: 'info' };
    default:
      return { label: '暂无定价', tone: 'muted' };
  }
}

export const DIAGNOSTIC_KIND_META: Record<
  string,
  { label: string; tone: 'err' | 'warn' | 'info' }
> = {
  repeated_failure: { label: '疑似连续失败', tone: 'err' },
  repeated_file_read: { label: '短时重复读取', tone: 'warn' },
  bloated_context: { label: '超长高耗会话', tone: 'warn' },
  high_abort_rate: { label: '高频主动中止', tone: 'warn' },
  compaction_heavy: { label: '高频上下文压缩', tone: 'info' },
  frequent_compaction: { label: '高频上下文压缩', tone: 'info' },
  high_cost_low_interaction: { label: '高消耗低交互', tone: 'info' },
  fork_baseline_uncertain: { label: '分叉基线待核', tone: 'info' },
};

export function formatDiagnosticHeadline(kind: string, count: number): string {
  switch (kind) {
    case 'repeated_failure':
      return `连续 ${formatExactInt(count)} 次相似失败`;
    case 'repeated_file_read':
      return `5 分钟内重复读取 ${formatExactInt(count)} 次`;
    case 'bloated_context':
      return `会话长达 ${formatExactInt(count)} 轮`;
    case 'high_abort_rate':
      return `主动中止 ${formatExactInt(count)} 次`;
    case 'compaction_heavy':
    case 'frequent_compaction':
      return `上下文压缩 ${formatExactInt(count)} 次`;
    case 'high_cost_low_interaction':
      return `低交互消耗 ${formatTokensSafe(count)} Token`;
    default:
      return `${kind} (${formatExactInt(count)})`;
  }
}

export function formatShortDate(tsMs: number | null | undefined): string {
  if (!tsMs || !Number.isFinite(tsMs)) return '—';
  const d = new Date(tsMs);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate(),
  ).padStart(2, '0')}`;
}
