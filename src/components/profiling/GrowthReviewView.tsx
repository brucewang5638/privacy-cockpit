import { useMemo, useState } from 'react';
import { Award } from 'lucide-react';
import { EChartBox, type ChartPalette } from '../charts/EChartBox';
import {
  aggregateWeeklySeries,
  type PeriodDelta,
  type ProfilingQueryResponse,
} from '../../services/profilingIndexService';
import {
  formatDeltaPct,
  formatExactInt,
  formatPctSafe,
  formatShortDate,
  formatTokensSafe,
} from '../../utils/profilingFormat';
import { DataFidelityBadge } from './shared/MetricBadge';
import { ViewLeadBanner } from './shared/ViewLeadBanner';

type CompareMetric = 'tokens' | 'sessions' | 'prompts' | 'cost';

interface GrowthReviewViewProps {
  data: ProfilingQueryResponse;
  palette: ChartPalette;
  resolveAgentLabel: (agentId: string) => string;
}

interface MilestoneItem {
  id: string;
  title: string;
  detail: string;
  dateText: string;
}

export function GrowthReviewView({ data, palette, resolveAgentLabel }: GrowthReviewViewProps) {
  const [compareMetric, setCompareMetric] = useState<CompareMetric>('tokens');
  const [granularity, setGranularity] = useState<'day' | 'week'>(
    data.rangeDays === 90 ? 'week' : 'day',
  );

  const g = data.growth;
  const covered = g.previousWindowCovered;
  const hasSessions = (data.current.sessions.value ?? 0) > 0;
  const effectiveGranularity = data.rangeDays === 90 ? granularity : 'day';

  // Explicit short-window comparison inside `data.dailySeries` when the full equal-length previous window is not covered.
  const localComparison = useMemo(() => {
    if (covered || g.hasPauseGapInPrevious || data.dailySeries.length < 28) return null;
    const recent = data.dailySeries.slice(-14);
    const prior = data.dailySeries.slice(-28, -14);
    const sum = (arr: typeof recent, fn: (p: (typeof recent)[number]) => number) =>
      arr.reduce((s, p) => s + fn(p), 0);
    const priorSess = sum(prior, (p) => p.sessions);
    const recentSess = sum(recent, (p) => p.sessions);
    if (priorSess === 0 && recentSess === 0) return null;
    const pct = (c: number, p: number) => (p > 0 ? ((c - p) / p) * 100 : null);
    return {
      recentStart: recent[0].day,
      recentEnd: recent[recent.length - 1].day,
      priorStart: prior[0].day,
      priorEnd: prior[prior.length - 1].day,
      rows: [
        {
          id: 'activeDays',
          label: '活跃天数',
          prev: prior.filter((p) => p.sessions > 0).length,
          cur: recent.filter((p) => p.sessions > 0).length,
          fmt: (v: number) => `${v} 天`,
          deltaPct: pct(
            recent.filter((p) => p.sessions > 0).length,
            prior.filter((p) => p.sessions > 0).length,
          ),
        },
        {
          id: 'sessions',
          label: '协作会话',
          prev: priorSess,
          cur: recentSess,
          fmt: (v: number) => formatExactInt(v),
          deltaPct: pct(recentSess, priorSess),
        },
        {
          id: 'tokens',
          label: '总处理 Token',
          prev: sum(prior, (p) => p.totalTokens),
          cur: sum(recent, (p) => p.totalTokens),
          fmt: (v: number) => formatTokensSafe(v),
          deltaPct: pct(
            sum(recent, (p) => p.totalTokens),
            sum(prior, (p) => p.totalTokens),
          ),
        },
        {
          id: 'prompts',
          label: '用户指令',
          prev: sum(prior, (p) => p.prompts),
          cur: sum(recent, (p) => p.prompts),
          fmt: (v: number) => formatExactInt(v),
          deltaPct: pct(
            sum(recent, (p) => p.prompts),
            sum(prior, (p) => p.prompts),
          ),
        },
      ],
    };
  }, [covered, data.dailySeries, g.hasPauseGapInPrevious]);

  const trailingPartialWeekDays = useMemo(() => {
    if (effectiveGranularity !== 'week' || data.dailySeries.length === 0) return null;
    const rem = data.dailySeries.length % 7;
    return rem > 0 ? rem : null;
  }, [data.dailySeries.length, effectiveGranularity]);

  const comparisonRows: Array<{
    id: string;
    label: string;
    delta: PeriodDelta;
    fmt: (v: number | null) => string;
    invertGood?: boolean;
    unit?: string;
  }> = [
    {
      id: 'activeDays',
      label: '活跃天数',
      delta: g.activeDays,
      fmt: (v) => (v !== null ? `${formatExactInt(v)} 天` : '—'),
    },
    {
      id: 'sessions',
      label: '协作会话',
      delta: g.sessions,
      fmt: (v) => (v !== null ? formatExactInt(v) : '—'),
    },
    {
      id: 'totalTokens',
      label: '总处理 Token',
      delta: g.totalTokens,
      fmt: (v) => (v !== null ? formatTokensSafe(v) : '—'),
    },
    {
      id: 'avgTools',
      label: '平均工具调用/指令',
      delta: g.avgToolCallsPerPrompt,
      fmt: (v) => (v !== null ? `${v.toFixed(1)} 次` : '—'),
    },
    {
      id: 'toolErrRate',
      label: '工具报错率',
      delta: g.toolErrorRatePct,
      fmt: (v) => (v !== null ? formatPctSafe(v, 1) : '—'),
      invertGood: true,
      unit: ' pp',
    },
    {
      id: 'subagent',
      label: '子代理调用',
      delta: g.subagentCalls,
      fmt: (v) => (v !== null ? `${formatExactInt(v)} 次` : '—'),
    },
    {
      id: 'projects',
      label: '涉及项目数',
      delta: g.distinctProjects,
      fmt: (v) => (v !== null ? `${formatExactInt(v)} 个` : '—'),
    },
  ];

  const { curPts, prevPts } = useMemo(() => {
    const norm = (pts: typeof data.dailySeries) =>
      pts.map((p) => ({ ...p, label: p.day.slice(5), startDay: p.day, endDay: p.day }));
    if (effectiveGranularity === 'week') {
      return {
        curPts: aggregateWeeklySeries(data.dailySeries),
        prevPts: aggregateWeeklySeries(data.previousDailySeries ?? []),
      };
    }
    return { curPts: norm(data.dailySeries), prevPts: norm(data.previousDailySeries ?? []) };
  }, [data.dailySeries, data.previousDailySeries, effectiveGranularity]);

  const trendOption = useMemo(() => {
    const pick = (p: (typeof curPts)[number] | undefined) => {
      if (!p) return 0;
      if (compareMetric === 'tokens') return p.totalTokens;
      if (compareMetric === 'sessions') return p.sessions;
      if (compareMetric === 'prompts') return p.prompts;
      return Number(p.estimatedUsd.toFixed(2));
    };
    const yFmt = (v: number) =>
      compareMetric === 'tokens' ? formatTokensSafe(v) : compareMetric === 'cost' ? `$${v}` : `${v}`;

    const series: Array<Record<string, unknown>> = [
      {
        name: `本期（${data.windowStartDay} ~ ${data.windowEndDay}）`,
        type: 'line',
        smooth: true,
        lineStyle: { color: palette.accent, width: 2 },
        areaStyle: { color: palette.accent, opacity: 0.1 },
        itemStyle: { color: palette.accent },
        data: curPts.map((p) => pick(p)),
      },
    ];
    if (covered && prevPts.length > 0) {
      series.push({
        name: `上一周期（${g.previousWindowStartDay} ~ ${g.previousWindowEndDay}）`,
        type: 'line',
        smooth: true,
        symbol: 'none',
        lineStyle: { color: palette.fg3, width: 1.5, type: 'dashed' },
        itemStyle: { color: palette.fg3 },
        data: curPts.map((_, i) => pick(prevPts[i])),
      });
    }

    return {
      tooltip: {
        trigger: 'axis',
        backgroundColor: palette.surface,
        borderColor: palette.border,
        textStyle: { color: palette.fg, fontSize: 12 },
      },
      legend: {
        top: 0,
        right: 4,
        textStyle: { color: palette.fg2, fontSize: 11 },
      },
      grid: { left: 56, right: 16, top: 32, bottom: 26 },
      xAxis: {
        type: 'category',
        data: curPts.map((p) => p.label),
        axisLine: { lineStyle: { color: palette.border } },
        axisLabel: { color: palette.fg3, fontSize: 10.5 },
      },
      yAxis: {
        type: 'value',
        splitLine: { lineStyle: { color: palette.border, type: 'dashed' } },
        axisLabel: { color: palette.fg3, fontSize: 10.5, formatter: yFmt },
      },
      series,
    };
  }, [compareMetric, covered, curPts, data.windowEndDay, data.windowStartDay, g.previousWindowEndDay, g.previousWindowStartDay, palette, prevPts]);

  const milestones = useMemo<MilestoneItem[]>(() => {
    const list: MilestoneItem[] = [];
    if (data.earliestRecordMs) {
      list.push({
        id: 'earliest',
        title: '本地可追溯记录起点',
        detail: `已索引最早事件记录日期（${data.agentId === 'all' ? '全部对象' : resolveAgentLabel(data.agentId)}）。`,
        dateText: formatShortDate(data.earliestRecordMs),
      });
    }
    if (data.longestStreakDays > 0) {
      list.push({
        id: 'streak',
        title: `最长连续活跃 ${formatExactInt(data.longestStreakDays)} 天`,
        detail: `当前连击 ${formatExactInt(data.currentStreakDays)} 天。`,
        dateText: '实测统计',
      });
    }
    const sessions = data.current.sessions.value ?? 0;
    if (sessions > 0) {
      list.push({
        id: 'sessions',
        title: `本周期完成 ${formatExactInt(sessions)} 场协作会话`,
        detail: `累计输入 ${formatExactInt(data.current.prompts.value)} 条指令。`,
        dateText: `近 ${data.rangeDays} 天`,
      });
    }
    if ((data.current.mcpCalls.value ?? 0) > 0) {
      list.push({
        id: 'mcp',
        title: `已使用 MCP 工具（${formatExactInt(data.current.mcpCalls.value)} 次）`,
        detail: '已通过外部工具扩展 Agent 能力边界。',
        dateText: `近 ${data.rangeDays} 天`,
      });
    }
    if ((data.current.subagentCalls.value ?? 0) > 0) {
      list.push({
        id: 'subagent',
        title: `已启用子代理协作（${formatExactInt(data.current.subagentCalls.value)} 次）`,
        detail: '将复杂任务拆分给子代理并行处理。',
        dateText: `近 ${data.rangeDays} 天`,
      });
    }
    if (data.agentId === 'all' && data.byAgent.length >= 2) {
      list.push({
        id: 'multi-agent',
        title: `同时使用 ${data.byAgent.length} 个 AI Agent`,
        detail: data.byAgent.map((a) => resolveAgentLabel(a.agentId)).join(' · '),
        dateText: `近 ${data.rangeDays} 天`,
      });
    }
    return list;
  }, [data, resolveAgentLabel]);

  return (
    <div className="oc-tab-stack">
      <ViewLeadBanner
        eyebrow={`${data.windowStartDay} 至 ${data.windowEndDay} · 变化与回顾`}
        headline={
          !hasSessions
            ? `近 ${data.rangeDays} 天内暂无变化与回顾记录`
            : covered
              ? `近 ${data.rangeDays} 天用了 ${formatExactInt(data.current.activeDays.value)} 天，可与上期（${g.previousWindowStartDay} 至 ${g.previousWindowEndDay}）比较`
              : `近 ${data.rangeDays} 天共活跃 ${formatExactInt(data.current.activeDays.value)} 天，完成 ${formatExactInt(data.current.sessions.value)} 场会话`
        }
        note={
          covered
            ? '用量变多可能是任务更复杂，不能说明能力有变化。'
            : g.previousCoverageNote || '上期记录不全，下面只比较本期内的数据。'
        }
        tags={[
          {
            label: covered ? '等长环比已校验' : '上周期未完整覆盖',
            basis: covered
              ? `${g.previousWindowDays} 天等长对比`
              : (g.previousMissingDays ?? g.previousCoverageGapDays) > 0
                ? `上期缺 ${g.previousMissingDays ?? g.previousCoverageGapDays} 天`
                : undefined,
            tone: covered ? 'ok' : 'warn',
          },
          ...(trailingPartialWeekDays
            ? [
                {
                  label: '末周未满 7 天',
                  basis: `仅含 ${trailingPartialWeekDays} 天`,
                  tone: 'muted' as const,
                },
              ]
            : []),
        ]}
        aside={<DataFidelityBadge fidelity={data.dataFidelity} />}
      />

      {!covered && localComparison && (
        <section className="dt-group oc-card" aria-label="局部短期对比">
          <div className="oc-card-head">
            <div className="oc-card-head-left">
              <span className="oc-card-title">局部对比：最近 14 天 vs 前 14 天</span>
              <span className="oc-pill is-accent">顶部 {data.rangeDays} 天筛选不变</span>
            </div>
            <span className="oc-card-meta">
              {localComparison.priorStart}~{localComparison.priorEnd} vs {localComparison.recentStart}~{localComparison.recentEnd}
            </span>
          </div>
          <div className="oc-table-wrap">
            <table className="oc-table">
              <thead>
                <tr>
                  <th>指标</th>
                  <th className="is-num">前 14 天</th>
                  <th className="is-num">近 14 天</th>
                  <th className="is-num">变化</th>
                </tr>
              </thead>
              <tbody>
                {localComparison.rows.map((r) => (
                  <tr key={r.id}>
                    <td className="oc-cell-strong">{r.label}</td>
                    <td className="is-num oc-card-meta">{r.fmt(r.prev)}</td>
                    <td className="is-num">{r.fmt(r.cur)}</td>
                    <td className="is-num">
                      {r.deltaPct !== null ? formatDeltaPct(r.deltaPct, r.cur - r.prev) : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section className="dt-group oc-card">
        <div className="oc-card-head">
          <span className="oc-card-title">与上个 {data.rangeDays} 天对比</span>
          <span className="oc-card-meta">
            {covered
              ? `${g.previousWindowStartDay}~${g.previousWindowEndDay} vs ${data.windowStartDay}~${data.windowEndDay}`
              : '等待更早历史数据覆盖后再计算涨跌幅'}
          </span>
        </div>
        <div className="oc-table-wrap">
          <table className="oc-table">
            <thead>
              <tr>
                <th>指标</th>
                <th className="is-num">上一周期</th>
                <th className="is-num">本期</th>
                <th className="is-num">变化</th>
              </tr>
            </thead>
            <tbody>
              {comparisonRows.map((row) => {
                const deltaOk = covered && row.delta.state === 'ok';
                const isUp = (row.delta.deltaAbs ?? 0) > 0;
                const isDown = (row.delta.deltaAbs ?? 0) < 0;
                const deltaClass =
                  !deltaOk || row.delta.deltaAbs === 0
                    ? ''
                    : row.invertGood
                      ? isDown
                        ? 'is-ok-txt'
                        : 'is-err-txt'
                      : isUp
                        ? 'is-ok-txt'
                        : 'is-warn-txt';
                return (
                  <tr key={row.id}>
                    <td className="oc-cell-strong">{row.label}</td>
                    <td className="is-num oc-card-meta">
                      {covered ? row.fmt(row.delta.previous) : '未覆盖'}
                    </td>
                    <td className="is-num">{row.fmt(row.delta.current)}</td>
                    <td className={`is-num ${deltaClass}`}>
                      {deltaOk
                        ? row.id === 'toolErrRate' && row.delta.deltaAbs !== null
                          ? `${row.delta.deltaAbs > 0 ? '↑ ' : '↓ '}${Math.abs(row.delta.deltaAbs).toFixed(1)} pp`
                          : formatDeltaPct(row.delta.deltaPct, row.delta.deltaAbs, row.unit)
                        : '—'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <section className="dt-group oc-card">
        <div className="oc-card-head">
          <span className="oc-card-title">本期趋势{covered ? '与上一周期对比' : ''}</span>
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
                  className={`dt-seg-btn${compareMetric === opt.id ? ' is-active' : ''}`}
                  onClick={() => setCompareMetric(opt.id)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </div>
        {hasSessions ? (
          <EChartBox option={trendOption} height={260} ariaLabel="本期与上期趋势对比图" />
        ) : (
          <div className="oc-empty-inline oc-empty-chart">当前范围暂无趋势记录</div>
        )}
      </section>

      <section className="dt-group oc-card">
        <div className="oc-card-head">
          <div className="oc-card-head-left">
            <Award size={14} style={{ color: 'var(--dt-accent)' }} />
            <span className="oc-card-title">真实使用里程碑</span>
          </div>
          <span className="oc-card-meta">仅基于已索引事实生成</span>
        </div>
        {milestones.length === 0 ? (
          <div className="oc-empty-inline">暂无里程碑记录</div>
        ) : (
          <div className="oc-milestone-grid">
            {milestones.map((m) => (
              <div key={m.id} className="oc-milestone-card">
                <div className="oc-milestone-head">
                  <span className="oc-milestone-title">{m.title}</span>
                  <span className="oc-card-meta">{m.dateText}</span>
                </div>
                <p className="oc-milestone-detail">{m.detail}</p>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
