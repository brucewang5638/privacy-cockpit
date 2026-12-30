import { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  FolderGit2,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import { EChartBox, type ChartPalette } from '../charts/EChartBox';
import { Eli5Tip } from '../common/Eli5Tip';
import {
  StaleProfilingRequestGuard,
  aggregateWeeklySeries,
  buildFactualOverviewSummary,
  buildKeyChangeInsights,
  buildOverviewDiscoveries,
  isTauriRuntime,
  queryProfilingIndex,
  type ProfilingQueryResponse,
  type ProfilingViewId,
} from '../../services/profilingIndexService';
import {
  DIAGNOSTIC_KIND_META,
  TOOL_CATEGORY_LABELS,
  formatDiagnosticHeadline,
  formatDurationMsSafe,
  formatExactInt,
  formatPctSafe,
  formatProjectLabel,
  formatShortDate,
  formatTokensSafe,
  formatUsdSafe,
} from '../../utils/profilingFormat';
import { MetricKpiCard } from './shared/MetricKpiCard';
import { MetricCredibilityBadge, DataFidelityBadge } from './shared/MetricBadge';

interface OverviewProfileTabProps {
  data: ProfilingQueryResponse;
  palette: ChartPalette;
  resolveAgentLabel: (agentId: string) => string;
  onSelectView: (view: ProfilingViewId) => void;
  onSelectAgent: (agentId: string) => void;
  onSelectProject: (project: string) => void;
  onSelectModel: (model: string) => void;
}

type TrendMetricMode = 'tokens' | 'sessions' | 'prompts' | 'cost';
type GranularityMode = 'day' | 'week';
type DistMetricMode = 'tokens' | 'sessions' | 'prompts' | 'tools';
type DistGroupMode = 'agent' | 'model' | 'tool';

function formatDiagnosticSuggestion(kind: string): string {
  switch (kind) {
    case 'repeated_failure':
      return '建议检查重复报错原因，尝试补充上下文或拆分步骤。';
    case 'repeated_file_read':
      return 'AI 反复读了同一文件，试着直接指出相关段落。';
    case 'bloated_context':
      return '高轮次长会话，可考虑适时开启新会话以降低缓存读取成本。';
    case 'high_abort_rate':
      return '主动中止偏多，建议在首条指令明确约束范围与验收条件。';
    case 'compaction_heavy':
    case 'frequent_compaction':
      return '上下文频繁压缩可能丢失早期细节，建议按阶段拆分任务。';
    case 'high_cost_low_interaction':
      return '指令少但用量高，看看是否带了太多文件。';
    default:
      return '点击查看对应会话与统计证据，自行判断是否需要优化。';
  }
}

export function OverviewProfileTab({
  data,
  palette,
  resolveAgentLabel,
  onSelectView,
  onSelectAgent,
  onSelectProject,
  onSelectModel,
}: OverviewProfileTabProps) {
  const [trendMode, setTrendMode] = useState<TrendMetricMode>('tokens');
  const [granularity, setGranularity] = useState<GranularityMode>(
    data.rangeDays === 90 ? 'week' : 'day',
  );
  const [comparePrev, setComparePrev] = useState(false);
  const [selectedBucket, setSelectedBucket] = useState<{
    label: string;
    startDay: string;
    endDay: string;
  } | null>(null);
  const [drilldownResp, setDrilldownResp] = useState<ProfilingQueryResponse | null>(null);
  const [drilldownLoading, setDrilldownLoading] = useState(false);
  const drillGuardRef = useRef(new StaleProfilingRequestGuard());

  const [distGroup, setDistGroup] = useState<DistGroupMode>(
    data.agentId === 'all' && data.byAgent.length > 1 ? 'agent' : 'model',
  );
  const [distMetric, setDistMetric] = useState<DistMetricMode>('tokens');

  const effectiveGranularity: GranularityMode = data.rangeDays === 90 ? granularity : 'day';
  const effectiveDistGroup: DistGroupMode =
    distGroup === 'agent' && (data.agentId !== 'all' || data.byAgent.length === 0)
      ? 'model'
      : distGroup;

  const summary = useMemo(
    () => buildFactualOverviewSummary(data, resolveAgentLabel),
    [data, resolveAgentLabel],
  );
  const discoveries = useMemo(
    () => buildOverviewDiscoveries(data, resolveAgentLabel),
    [data, resolveAgentLabel],
  );
  const changeInsights = useMemo(() => buildKeyChangeInsights(data), [data]);

  const seriesColors = useMemo(
    () => [palette.accent, palette.ok, palette.purple, palette.cyan, palette.warn, palette.err],
    [palette],
  );

  const { curPts, prevPts } = useMemo(() => {
    const normalizeDay = (pts: typeof data.dailySeries) =>
      pts.map((p) => ({
        ...p,
        label: p.day.slice(5),
        startDay: p.day,
        endDay: p.day,
      }));
    if (effectiveGranularity === 'week') {
      return {
        curPts: aggregateWeeklySeries(data.dailySeries),
        prevPts: aggregateWeeklySeries(data.previousDailySeries ?? []),
      };
    }
    return {
      curPts: normalizeDay(data.dailySeries),
      prevPts: normalizeDay(data.previousDailySeries ?? []),
    };
  }, [data.dailySeries, data.previousDailySeries, effectiveGranularity]);

  const trendOption = useMemo(() => {
    const labels = curPts.map((p) => p.label);
    const showCompare = comparePrev && data.growth.previousWindowCovered && prevPts.length > 0;
    const pickVal = (p: (typeof curPts)[number] | undefined) => {
      if (!p) return 0;
      if (trendMode === 'tokens') return p.totalTokens;
      if (trendMode === 'sessions') return p.sessions;
      if (trendMode === 'prompts') return p.prompts;
      return Number(p.estimatedUsd.toFixed(2));
    };

    const yAxisFormatter = (v: number) => {
      if (trendMode === 'tokens') return formatTokensSafe(v);
      if (trendMode === 'cost') return `$${v}`;
      return `${v}`;
    };

    const series: Array<Record<string, unknown>> =
      trendMode === 'tokens'
        ? [
            {
              name: '缓存读取',
              type: 'bar',
              stack: 'tok',
              barMaxWidth: effectiveGranularity === 'week' ? 28 : 16,
              itemStyle: { color: palette.ok, opacity: 0.78 },
              data: curPts.map((p) => p.cacheReadTokens),
            },
            {
              name: '新增输入/写入',
              type: 'bar',
              stack: 'tok',
              barMaxWidth: effectiveGranularity === 'week' ? 28 : 16,
              itemStyle: { color: palette.accent },
              data: curPts.map((p) => p.inputTokens + p.cacheWriteTokens),
            },
            {
              name: '输出与思考',
              type: 'bar',
              stack: 'tok',
              barMaxWidth: effectiveGranularity === 'week' ? 28 : 16,
              itemStyle: { color: palette.purple, borderRadius: [3, 3, 0, 0] },
              data: curPts.map((p) => p.outputTokens + p.thinkingTokens),
            },
          ]
        : [
            {
              name:
                trendMode === 'sessions'
                  ? '活跃会话'
                  : trendMode === 'prompts'
                    ? '用户指令'
                    : 'API 等价费用（估算）',
              type: trendMode === 'cost' ? 'line' : 'bar',
              smooth: true,
              barMaxWidth: effectiveGranularity === 'week' ? 28 : 16,
              areaStyle: trendMode === 'cost' ? { color: palette.warn, opacity: 0.14 } : undefined,
              lineStyle: trendMode === 'cost' ? { color: palette.warn, width: 2 } : undefined,
              itemStyle: {
                color:
                  trendMode === 'sessions'
                    ? palette.accent
                    : trendMode === 'prompts'
                      ? palette.ok
                      : palette.warn,
                borderRadius: trendMode === 'cost' ? undefined : [3, 3, 0, 0],
              },
              data: curPts.map((p) => pickVal(p)),
            },
          ];

    if (showCompare) {
      series.push({
        name: '上一周期',
        type: 'line',
        smooth: true,
        symbol: 'none',
        lineStyle: { color: palette.fg3, width: 1.5, type: 'dashed' },
        itemStyle: { color: palette.fg3 },
        data: curPts.map((_, i) => pickVal(prevPts[i])),
      });
    }

    return {
      tooltip: {
        trigger: 'axis',
        backgroundColor: palette.surface,
        borderColor: palette.border,
        textStyle: { color: palette.fg, fontSize: 12 },
        formatter: (params: Array<{ dataIndex: number }>) => {
          const idx = params[0]?.dataIndex ?? 0;
          const pt = curPts[idx];
          if (!pt) return '';
          const title =
            pt.startDay === pt.endDay ? pt.startDay : `${pt.startDay} 至 ${pt.endDay}`;
          const lines = [`<div style="font-weight:600;margin-bottom:4px">${title}</div>`];
          if (trendMode === 'tokens') {
            lines.push(`总处理 Token：<b>${formatExactInt(pt.totalTokens)}</b>`);
            lines.push(`缓存读取：${formatExactInt(pt.cacheReadTokens)}`);
            lines.push(`新增输入/写入：${formatExactInt(pt.inputTokens + pt.cacheWriteTokens)}`);
            lines.push(`输出与思考：${formatExactInt(pt.outputTokens + pt.thinkingTokens)}`);
          } else if (trendMode === 'sessions') {
            lines.push(`活跃会话：<b>${formatExactInt(pt.sessions)}</b>`);
            lines.push(`用户指令：${formatExactInt(pt.prompts)}`);
          } else if (trendMode === 'prompts') {
            lines.push(`用户指令：<b>${formatExactInt(pt.prompts)}</b>`);
            lines.push(`工具调用：${formatExactInt(pt.toolCalls)}`);
          } else {
            lines.push(`API 等价费用（估算）：<b>${formatUsdSafe(pt.estimatedUsd)}</b>`);
            lines.push(`缓存费用差额（估算）：${formatUsdSafe(pt.cacheSavingsUsd)}`);
          }
          if (showCompare && prevPts[idx]) {
            lines.push(
              `<span style="color:${palette.fg3}">上周期同期：${yAxisFormatter(pickVal(prevPts[idx]))}</span>`,
            );
          }
          lines.push(
            `<span style="color:${palette.accent};font-size:11px">点击查看这段时间用量高的会话</span>`,
          );
          return lines.join('<br/>');
        },
      },
      legend: {
        top: 0,
        right: 4,
        itemWidth: 10,
        itemHeight: 8,
        textStyle: { color: palette.fg2, fontSize: 11 },
      },
      grid: { left: 56, right: 16, top: 32, bottom: 26 },
      xAxis: {
        type: 'category',
        data: labels,
        axisLine: { lineStyle: { color: palette.border } },
        axisLabel: { color: palette.fg3, fontSize: 10.5 },
      },
      yAxis: {
        type: 'value',
        splitLine: { lineStyle: { color: palette.border, type: 'dashed' } },
        axisLabel: { color: palette.fg3, fontSize: 10.5, formatter: yAxisFormatter },
      },
      series,
    };
  }, [comparePrev, curPts, data.growth.previousWindowCovered, effectiveGranularity, palette, prevPts, trendMode]);

  const drilldownSessions = useMemo(() => {
    if (!selectedBucket) return [];
    if (
      drilldownResp &&
      drilldownResp.windowStartDay === selectedBucket.startDay &&
      drilldownResp.windowEndDay === selectedBucket.endDay
    ) {
      return drilldownResp.topSessions.slice(0, 6);
    }
    return [];
  }, [drilldownResp, selectedBucket]);

  const distMetricLabel =
    distMetric === 'tokens'
      ? 'Token 占比'
      : distMetric === 'sessions'
        ? '会话占比'
        : distMetric === 'prompts'
          ? '指令占比'
          : '工具调用占比';

  const distItems = useMemo(() => {
    if (effectiveDistGroup === 'agent') {
      const totalBy = (a: (typeof data.byAgent)[number]) =>
        distMetric === 'tokens'
          ? a.totalTokens
          : distMetric === 'sessions'
            ? a.sessions
            : distMetric === 'prompts'
              ? a.prompts
              : a.toolCalls;
      const denom = data.byAgent.reduce((s, a) => s + totalBy(a), 0) || 1;
      const totalSess = data.byAgent.reduce((s, a) => s + a.sessions, 0) || 1;
      return [...data.byAgent]
        .sort((a, b) => totalBy(b) - totalBy(a))
        .slice(0, 6)
        .map((a) => {
          const val = totalBy(a);
          const pct = (val / denom) * 100;
          const sessPct = (a.sessions / totalSess) * 100;
          return {
            key: a.agentId,
            label: resolveAgentLabel(a.agentId),
            value: val,
            sharePct: pct,
            meta: `${formatTokensSafe(a.totalTokens)} Token · ${sessPct.toFixed(1)}% 会话（${formatExactInt(a.sessions)} 场）`,
          };
        });
    }
    if (effectiveDistGroup === 'model') {
      return data.byModel.slice(0, 6).map((m) => ({
        key: m.model,
        label: m.model,
        value: m.tokens > 0 ? m.tokens : m.turns,
        sharePct: m.sharePct,
        meta: `${formatTokensSafe(m.tokens)} Token · ${formatUsdSafe(m.estimatedUsd)}（估算）`,
      }));
    }
    return data.byToolCategory.slice(0, 7).map((tc) => ({
      key: tc.toolCategory,
      label: TOOL_CATEGORY_LABELS[tc.toolCategory] ?? tc.toolCategory,
      value: tc.calls,
      sharePct: tc.sharePct,
      meta: `${formatExactInt(tc.calls)} 次 · 报错 ${formatPctSafe(tc.errorRatePct, 1)}`,
    }));
  }, [data.byAgent, data.byModel, data.byToolCategory, distMetric, effectiveDistGroup, resolveAgentLabel]);

  const distOption = useMemo(() => {
    return {
      tooltip: {
        trigger: 'item',
        backgroundColor: palette.surface,
        borderColor: palette.border,
        textStyle: { color: palette.fg, fontSize: 12 },
        formatter: (p: { name: string; value: number; percent: number }) =>
          `${p.name}<br/><b>${formatExactInt(p.value)}</b>（${p.percent.toFixed(1)}%）`,
      },
      series: [
        {
          type: 'pie',
          radius: ['54%', '79%'],
          center: ['50%', '50%'],
          avoidLabelOverlap: true,
          itemStyle: { borderColor: palette.surface, borderWidth: 2 },
          label: { show: false },
          data: distItems.map((it, idx) => ({
            name: it.label,
            value: it.value,
            itemStyle: { color: seriesColors[idx % seriesColors.length] },
          })),
        },
      ],
    };
  }, [distItems, palette, seriesColors]);

  const hasSessions = (data.current.sessions.value ?? 0) > 0;
  const hasTrendData = useMemo(() => {
    return curPts.some((p) => {
      if (trendMode === 'tokens') return p.totalTokens > 0;
      if (trendMode === 'sessions') return p.sessions > 0;
      if (trendMode === 'prompts') return p.prompts > 0;
      return p.estimatedUsd > 0;
    });
  }, [curPts, trendMode]);

  const overviewDiagnostics = useMemo(() => {
    const picked: typeof data.diagnostics = [];
    const seenKindHeadline = new Set<string>();
    const seenKinds = new Set<string>();
    // Prefer distinct diagnostic kinds first so Overview highlights broader issues
    for (const d of data.diagnostics) {
      if (picked.length >= 3) break;
      if (!seenKinds.has(d.kind)) {
        picked.push(d);
        seenKinds.add(d.kind);
        seenKindHeadline.add(`${d.kind}|${d.agentId}|${d.count}`);
      }
    }
    if (picked.length < 3) {
      for (const d of data.diagnostics) {
        if (picked.length >= 3) break;
        const sig = `${d.kind}|${d.agentId}|${d.count}`;
        if (!picked.includes(d) && !seenKindHeadline.has(sig)) {
          picked.push(d);
          seenKindHeadline.add(sig);
        }
      }
    }
    return picked;
  }, [data.diagnostics]);

  const cacheHitRate = data.current.cacheHitPct.value;

  const handleTrendClick = (params: { dataIndex?: number }) => {
    const idx = params.dataIndex;
    if (typeof idx !== 'number' || !curPts[idx]) return;
    const pt = curPts[idx];
    setSelectedBucket({
      label: pt.startDay === pt.endDay ? pt.startDay : `${pt.startDay} 至 ${pt.endDay}`,
      startDay: pt.startDay,
      endDay: pt.endDay,
    });
    setDrilldownResp(null);
    if (!isTauriRuntime()) return;
    const tok = drillGuardRef.current.next();
    setDrilldownLoading(true);
    void queryProfilingIndex({
      agentId: data.agentId,
      rangeDays: (data.rangeDays === 7 || data.rangeDays === 90 ? data.rangeDays : 30) as 7 | 30 | 90,
      project: data.projectFilter,
      model: data.modelFilter,
      startDay: pt.startDay,
      endDay: pt.endDay,
    })
      .then((res) => {
        if (drillGuardRef.current.isLatest(tok)) {
          setDrilldownResp(res);
        }
      })
      .finally(() => {
        if (drillGuardRef.current.isLatest(tok)) {
          setDrilldownLoading(false);
        }
      });
  };

  return (
    <div className="oc-tab-stack">
      {/* 1. Cross-Metric Personal Portrait Summary */}
      <section className="dt-group oc-portrait-card" aria-label="你的 AI 协作画像">
        <div className="oc-portrait-head">
          <div className="oc-portrait-title-block">
            <span className="oc-portrait-eyebrow">
              {data.windowStartDay} 至 {data.windowEndDay} ·{' '}
              {data.agentId === 'all' ? '全部对象' : resolveAgentLabel(data.agentId)}
            </span>
            <h2 className="oc-portrait-title">{summary.title}</h2>
          </div>
          <div className="oc-lead-aside-stack">
            <DataFidelityBadge fidelity={data.dataFidelity} />
            <span className="oc-card-meta">
              最早记录 {formatShortDate(data.earliestRecordMs)} · 查询 {data.queryElapsedMs}ms
            </span>
          </div>
        </div>

        <ul className="oc-portrait-bullets">
          {summary.bullets.map((b) => (
            <li key={b.label} className="oc-portrait-bullet">
              <span className={`oc-bullet-tag is-${b.tone}`}>{b.label}</span>
              <span className="oc-bullet-text">{b.text}</span>
            </li>
          ))}
        </ul>

        {discoveries.length > 0 && (
          <div className="oc-discovery-strip" aria-label="关键画像发现">
            {discoveries.map((disc) => (
              <button
                key={disc.id}
                type="button"
                className={`oc-discovery-card is-${disc.tone}`}
                onClick={() => onSelectView(disc.targetView)}
              >
                <div className="oc-discovery-title">{disc.title}</div>
                <div className="oc-discovery-detail">{disc.detail}</div>
                <span className="oc-discovery-action">
                  {disc.actionLabel} <ArrowRight size={11} />
                </span>
              </button>
            ))}
          </div>
        )}
      </section>

      {/* 2. Two-Tier KPI Hierarchy: 4 Primary + 4 Secondary */}
      <section className="oc-kpi-primary-grid" aria-label="一级核心指标">
        <MetricKpiCard
          label="活跃天数"
          metric={data.current.activeDays}
          format="days"
          subText={`近 90 天连击 ${formatExactInt(data.currentStreakDays)} 天 · 最长 ${formatExactInt(data.longestStreakDays)} 天`}
          delta={data.growth.previousWindowCovered ? data.growth.activeDays : undefined}
          onClick={() => onSelectView('habits')}
        />
        <MetricKpiCard
          label="协作会话"
          metric={data.current.sessions}
          format="count"
          subText={
            hasSessions
              ? data.current.childSessions?.value
                ? `主会话 ${formatExactInt(data.current.mainSessions?.value)} · 子线程 ${formatExactInt(data.current.childSessions.value)}`
                : `${formatExactInt(data.current.prompts.value)} 条用户指令`
              : undefined
          }
          delta={data.growth.previousWindowCovered ? data.growth.sessions : undefined}
          onClick={() => onSelectView('collab')}
        />
        <MetricKpiCard
          label="涉及项目"
          metric={data.current.distinctProjects}
          format="count"
          subText={
            hasSessions
              ? (data.current.unassignedProjectSessions ?? 0) > 0
                ? `归属覆盖 ${(data.current.projectAttributionCoveragePct ?? 0).toFixed(0)}% · 切换 ${formatExactInt(data.current.projectSwitches.value)} 次`
                : `切换 ${formatExactInt(data.current.projectSwitches.value)} 次`
              : undefined
          }
          delta={data.growth.previousWindowCovered ? data.growth.distinctProjects : undefined}
          onClick={() => onSelectView('projects')}
        />
        <MetricKpiCard
          label="总处理 Token"
          metric={data.current.totalTokens}
          format="tokens"
          subText={
            hasSessions && cacheHitRate !== null
              ? `缓存 ${cacheHitRate.toFixed(1)}% · 输入 ${formatTokensSafe(data.current.inputTokens.value)} · 输出 ${formatTokensSafe((data.current.outputTokens.value ?? 0) + (data.current.thinkingTokens.value ?? 0))}`
              : undefined
          }
          delta={data.growth.previousWindowCovered ? data.growth.totalTokens : undefined}
          onClick={() => onSelectView('usage-cost')}
        />
      </section>

      <section className="dt-group oc-kpi-secondary-strip" aria-label="二级辅助指标">
        <button type="button" className="oc-sec-cell" onClick={() => onSelectView('collab')}>
          <div className="oc-sec-top">
            <span className="oc-kpi-label">工具调用</span>
            <MetricCredibilityBadge credibility={data.current.toolCalls.credibility} />
          </div>
          <div
            className={`oc-sec-val${!hasSessions || data.current.toolCalls.value === null ? ' is-muted' : ''}`}
            title={hasSessions ? `精确调用：${formatExactInt(data.current.toolCalls.value)}` : undefined}
          >
            {hasSessions && data.current.toolCalls.value !== null
              ? formatExactInt(data.current.toolCalls.value)
              : '—'}
          </div>
          <span className="oc-sec-sub">
            {hasSessions
              ? `均值 ${(data.current.avgToolCallsPerPrompt.value ?? 0).toFixed(1)} 次/指令 · 报错 ${formatPctSafe(data.current.toolErrorRatePct.value ?? 0, 1)}`
              : '当前范围暂无已索引记录'}
          </span>
        </button>

        <button type="button" className="oc-sec-cell" onClick={() => onSelectView('usage-cost')}>
          <div className="oc-sec-top">
            <span className="oc-kpi-label">API 等价费用（估算）</span>
            <MetricCredibilityBadge credibility={data.current.estimatedUsd.credibility} />
          </div>
          <div
            className={`oc-sec-val${!hasSessions || data.current.estimatedUsd.value === null ? ' is-muted' : ' is-warn'}`}
            title={data.current.estimatedUsd.note || '按公开 API 价格估算，实际费用以账单为准。'}
          >
            {hasSessions && data.current.estimatedUsd.value !== null
              ? formatUsdSafe(data.current.estimatedUsd.value)
              : hasSessions
                ? '暂无定价'
                : '—'}
          </div>
          <span className="oc-sec-sub">
            {hasSessions
              ? (data.current.unpricedModelCount ?? 0) > 0
                ? `已覆盖 ${(data.current.pricingCoveragePct?.value ?? 0).toFixed(1)}% 用量定价`
                : '按参考 API 单价估算，非实际账单'
              : '当前范围暂无已索引记录'}
          </span>
        </button>

        <button type="button" className="oc-sec-cell" onClick={() => onSelectView('usage-cost')}>
          <div className="oc-sec-top">
            <span className="oc-kpi-label">缓存读取折扣估算</span>
            <MetricCredibilityBadge credibility={data.current.cacheSavingsUsd.credibility} />
          </div>
          <div
            className={`oc-sec-val${!hasSessions || data.current.cacheSavingsUsd.value === null ? ' is-muted' : ' is-ok'}`}
            title={data.current.cacheSavingsUsd.note || '只估算重复读取节省的费用，不含短期缓存写入费。'}
          >
            {hasSessions && data.current.cacheSavingsUsd.value !== null
              ? formatUsdSafe(data.current.cacheSavingsUsd.value)
              : hasSessions
                ? '暂无定价'
                : '—'}
          </div>
          <span className="oc-sec-sub">
            {hasSessions
              ? `缓存命中 ${formatPctSafe(cacheHitRate ?? 0, 1)} · 写入按 5m 1.25×`
              : '当前范围暂无已索引记录'}
          </span>
        </button>

        <button type="button" className="oc-sec-cell" onClick={() => onSelectView('habits')}>
          <div className="oc-sec-top">
            <span className="oc-kpi-label">活跃时长（估算）</span>
            <MetricCredibilityBadge credibility={data.current.activeDurationMs.credibility} />
          </div>
          <div
            className={`oc-sec-val${!hasSessions || data.current.activeDurationMs.value === null ? ' is-muted' : ''}`}
          >
            {hasSessions && data.current.activeDurationMs.value !== null
              ? formatDurationMsSafe(data.current.activeDurationMs.value)
              : '—'}
          </div>
          <span className="oc-sec-sub">
            {hasSessions ? '按 15 分钟空闲阈值切片估算' : '当前范围暂无已索引记录'}
          </span>
        </button>
      </section>

      {/* 3. Trend + Period Comparison & Explicit-Metric Distribution */}
      <section className="oc-two-col">
        <div className="dt-group oc-card">
          <div className="oc-card-head">
            <div className="oc-card-head-left">
              <span className="oc-card-title">
                使用趋势（近 {data.rangeDays} 天{effectiveGranularity === 'week' ? ' · 按周' : ' · 按天'}）
              </span>
              <Eli5Tip text="虚线显示上期数据。点图表，查看这段时间用量高的会话。" />
            </div>
            <div className="oc-chart-controls">
              {data.rangeDays === 90 && (
                <div className="dt-segmented" role="tablist" aria-label="聚合粒度">
                  <button
                    type="button"
                    className={`dt-seg-btn${effectiveGranularity === 'day' ? ' is-active' : ''}`}
                    onClick={() => setGranularity('day')}
                  >
                    天
                  </button>
                  <button
                    type="button"
                    className={`dt-seg-btn${effectiveGranularity === 'week' ? ' is-active' : ''}`}
                    onClick={() => setGranularity('week')}
                  >
                    周
                  </button>
                </div>
              )}
              <div className="dt-segmented" role="tablist" aria-label="趋势指标">
                {(
                  [
                    { id: 'tokens', label: 'Token' },
                    { id: 'sessions', label: '会话' },
                    { id: 'prompts', label: '指令' },
                    { id: 'cost', label: '费用' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    className={`dt-seg-btn${trendMode === opt.id ? ' is-active' : ''}`}
                    onClick={() => setTrendMode(opt.id)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                className={`dt-btn oc-compare-btn${comparePrev ? ' is-on' : ''}`}
                disabled={!data.growth.previousWindowCovered}
                title={
                  data.growth.previousWindowCovered
                    ? `叠加对比 ${data.growth.previousWindowStartDay} 至 ${data.growth.previousWindowEndDay}`
                    : data.growth.previousCoverageNote || '上周期数据未完整覆盖，暂无法叠加对比'
                }
                onClick={() => setComparePrev((v) => !v)}
              >
                对比上期
              </button>
            </div>
          </div>

          {hasTrendData ? (
            <EChartBox
              option={trendOption}
              height={272}
              ariaLabel="使用趋势与周期对比图"
              onChartClick={handleTrendClick}
            />
          ) : (
            <div className="oc-empty-inline" style={{ minHeight: 224, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              近 {data.rangeDays} 天暂无该维度的趋势记录
            </div>
          )}

          {selectedBucket && (
            <div className="oc-drilldown-box">
              <div className="oc-drilldown-head">
                <span>
                  所选时段 <strong>{selectedBucket.label}</strong>
                  {drilldownResp && (
                    <span className="oc-card-meta" style={{ marginLeft: 8 }}>
                      共 {formatExactInt(drilldownResp.current.sessions.value)} 场 ·{' '}
                      {formatTokensSafe(drilldownResp.current.totalTokens.value)} Token
                    </span>
                  )}
                </span>
                <button
                  type="button"
                  className="dt-btn-ghost"
                  onClick={() => {
                    drillGuardRef.current.invalidate();
                    setSelectedBucket(null);
                    setDrilldownResp(null);
                  }}
                >
                  关闭
                </button>
              </div>
              {drilldownLoading ? (
                <span className="oc-card-meta">正在按该时段精确查询本机记录…</span>
              ) : drilldownSessions.length === 0 ? (
                <span className="oc-card-meta">该时段暂无会话记录，可切换其他柱状区间查看。</span>
              ) : (
                <div className="oc-mini-table">
                  {drilldownSessions.map((s) => (
                    <div key={s.fileKey} className="oc-drilldown-row">
                      <span className="oc-pill is-muted">{resolveAgentLabel(s.agentId)}</span>
                      <span className="oc-drilldown-proj">
                        {formatProjectLabel(s.matchedProject ?? s.primaryProject)}
                      </span>
                      <span className="oc-card-meta">{s.matchedModel ?? s.primaryModel ?? '—'}</span>
                      {s.isFilteredSubset && <span className="oc-pill is-accent">筛选切片</span>}
                      {s.isCrossWindow && <span className="oc-pill is-warn">跨窗</span>}
                      <span className="oc-drilldown-tok">{formatTokensSafe(s.totalTokens)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="dt-group oc-card">
          <div className="oc-card-head">
            <div className="oc-card-head-left">
              <span className="oc-card-title">
                分布构成
                {effectiveDistGroup === 'agent' && (
                  <span className="oc-card-subtag">按 {distMetricLabel}</span>
                )}
              </span>
              <Eli5Tip text="比例随上方选项变化。Token 统计文字用量，无法衡量工作贡献。" />
            </div>
            <div className="oc-chart-controls">
              <div className="dt-segmented" role="tablist" aria-label="分布维度">
                {data.agentId === 'all' && data.byAgent.length > 0 && (
                  <button
                    type="button"
                    className={`dt-seg-btn${effectiveDistGroup === 'agent' ? ' is-active' : ''}`}
                    onClick={() => setDistGroup('agent')}
                  >
                    Agent
                  </button>
                )}
                <button
                  type="button"
                  className={`dt-seg-btn${effectiveDistGroup === 'model' ? ' is-active' : ''}`}
                  onClick={() => setDistGroup('model')}
                >
                  模型
                </button>
                <button
                  type="button"
                  className={`dt-seg-btn${effectiveDistGroup === 'tool' ? ' is-active' : ''}`}
                  onClick={() => setDistGroup('tool')}
                >
                  工具
                </button>
              </div>
              {effectiveDistGroup === 'agent' && (
                <select
                  className="dt-select"
                  aria-label="Agent 占比统计口径"
                  value={distMetric}
                  onChange={(e) => setDistMetric(e.target.value as DistMetricMode)}
                >
                  <option value="tokens">按 Token</option>
                  <option value="sessions">按会话</option>
                  <option value="prompts">按指令</option>
                  <option value="tools">按工具</option>
                </select>
              )}
            </div>
          </div>

          {distItems.length === 0 ? (
            <div className="oc-empty-inline">该维度暂无已索引数据</div>
          ) : (
            <div className="oc-dist-split">
              <div className="oc-dist-chart">
                <EChartBox option={distOption} height={224} ariaLabel="分布占比环图" />
              </div>
              <div className="oc-dist-list">
                {distItems.map((it, idx) => (
                  <button
                    key={it.key}
                    type="button"
                    className={`oc-dist-row${effectiveDistGroup === 'tool' ? ' is-static' : ''}`}
                    disabled={effectiveDistGroup === 'tool'}
                    onClick={() => {
                      if (effectiveDistGroup === 'agent') onSelectAgent(it.key);
                      else if (effectiveDistGroup === 'model') onSelectModel(it.key);
                    }}
                  >
                    <span
                      className="oc-dist-dot"
                      style={{ background: seriesColors[idx % seriesColors.length] }}
                    />
                    <span className="oc-dist-main">
                      <span className="oc-dist-name" title={it.label}>
                        {it.label}
                      </span>
                      <span className="oc-dist-meta">{it.meta}</span>
                    </span>
                    <span className="oc-dist-pct">{it.sharePct.toFixed(1)}%</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </section>

      {/* 4. Top 3–5 Notable Changes (replaces repetitive 7-KPI strip) */}
      <section className="dt-group oc-card" aria-label="近期值得关注的变化">
        <div className="oc-card-head">
          <div className="oc-card-head-left">
            <span className="oc-card-title">近期值得关注的变化</span>
            <span className={`oc-pill ${data.growth.previousWindowCovered ? 'is-ok' : 'is-warn'}`}>
              {data.growth.previousWindowCovered
                ? `已覆盖 ${data.growth.previousWindowStartDay} 至 ${data.growth.previousWindowEndDay}`
                : '上周期未完整覆盖'}
            </span>
          </div>
          <button type="button" className="dt-btn-ghost" onClick={() => onSelectView('growth')}>
            <span>完整环比与里程碑</span>
            <ArrowRight size={12} />
          </button>
        </div>

        <div className="oc-insight-grid">
          {changeInsights.map((ins) => (
            <button
              key={ins.id}
              type="button"
              className={`oc-insight-card is-${ins.tone}`}
              onClick={() => onSelectView(ins.targetView)}
            >
              <div className="oc-insight-head">
                {ins.tone === 'bad' ? (
                  <TrendingDown size={14} />
                ) : (
                  <TrendingUp size={14} />
                )}
                <span className="oc-insight-title">{ins.title}</span>
              </div>
              <p className="oc-insight-detail">{ins.detail}</p>
            </button>
          ))}
        </div>
      </section>

      {/* 5. Actionable Problems & Top Projects */}
      <section className="oc-two-col">
        <div className="dt-group oc-card">
          <div className="oc-card-head">
            <div className="oc-card-head-left">
              <AlertTriangle
                size={14}
                style={{
                  color: data.diagnostics.length > 0 ? 'var(--dt-warn)' : 'var(--dt-ok)',
                }}
              />
              <span className="oc-card-title">值得关注的问题与建议</span>
            </div>
            <button type="button" className="dt-btn-ghost" onClick={() => onSelectView('diagnosis')}>
              <span>查看问题（{formatExactInt(data.totalDiagnosticsCount ?? data.diagnostics.length)}）</span>
              <ArrowRight size={12} />
            </button>
          </div>
          {overviewDiagnostics.length === 0 ? (
            <div className="oc-empty-inline">
              没有发现连续报错、反复读取或用量异常高的会话。
            </div>
          ) : (
            <div className="oc-diag-action-list">
              {overviewDiagnostics.map((d) => {
                const meta = DIAGNOSTIC_KIND_META[d.kind] ?? { label: d.kind, tone: 'info' as const };
                return (
                  <div key={d.id} className="oc-diag-action-card">
                    <div className="oc-diag-action-head">
                      <span className={`oc-pill is-${meta.tone}`}>{meta.label}</span>
                      <span className="oc-diag-action-title">
                        {resolveAgentLabel(d.agentId)} · {formatDiagnosticHeadline(d.kind, d.count)}
                      </span>
                      <span className="oc-card-meta">{formatShortDate(d.detectedAtMs)}</span>
                    </div>
                    <p className="oc-diag-action-desc">{formatDiagnosticSuggestion(d.kind)}</p>
                    <button
                      type="button"
                      className="dt-btn-ghost oc-diag-link"
                      onClick={() => onSelectView('diagnosis')}
                    >
                      <span>查看原始证据与处理建议</span>
                      <ArrowRight size={12} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="dt-group oc-card">
          <div className="oc-card-head">
            <div className="oc-card-head-left">
              <FolderGit2 size={14} style={{ color: 'var(--dt-accent)' }} />
              <span className="oc-card-title">活跃项目 Top 5</span>
            </div>
            <button type="button" className="dt-btn-ghost" onClick={() => onSelectView('projects')}>
              <span>项目与 Agent 矩阵</span>
              <ArrowRight size={12} />
            </button>
          </div>
          {data.byProject.length === 0 ? (
            <div className="oc-empty-inline">暂无项目级活动记录</div>
          ) : (
            <div className="oc-mini-table">
              {data.byProject.slice(0, 5).map((p) => (
                <button
                  key={p.project}
                  type="button"
                  className="oc-proj-row"
                  onClick={() => onSelectProject(p.project)}
                  title={`点击筛选项目：${p.project}`}
                >
                  <span className="oc-proj-name">{formatProjectLabel(p.project, p.isUnassigned)}</span>
                  <span className="oc-proj-bar-wrap">
                    <span
                      className="oc-proj-bar"
                      style={{ width: `${Math.min(100, Math.max(4, p.sharePct))}%` }}
                    />
                  </span>
                  <span className="oc-proj-meta" title={`精确 Token：${formatExactInt(p.tokens)}`}>
                    {formatTokensSafe(p.tokens)} · {formatExactInt(p.sessions)} 会话
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
