import { useMemo } from 'react';
import { EChartBox, type ChartPalette } from '../charts/EChartBox';
import { Eli5Tip } from '../common/Eli5Tip';
import type { ProfilingQueryResponse } from '../../services/profilingIndexService';
import {
  TOOL_CATEGORY_LABELS,
  formatDurationMsSafe,
  formatExactInt,
  formatPctSafe,
  formatTokensSafe,
} from '../../utils/profilingFormat';
import { DataFidelityBadge, MetricCredibilityBadge } from './shared/MetricBadge';
import { MetricKpiCard } from './shared/MetricKpiCard';
import { ViewLeadBanner } from './shared/ViewLeadBanner';

interface CollabStyleViewProps {
  data: ProfilingQueryResponse;
  palette: ChartPalette;
  resolveAgentLabel: (agentId: string) => string;
  onSelectAgent: (agentId: string) => void;
}

export function CollabStyleView({
  data,
  palette,
  resolveAgentLabel,
  onSelectAgent,
}: CollabStyleViewProps) {
  const hasSessions = (data.current.sessions.value ?? 0) > 0;
  const isSingleAgent = data.agentId !== 'all';
  const totalTools = data.current.toolCalls.value ?? 0;
  const mcpCalls = data.current.mcpCalls.value ?? 0;
  const subagentCalls = data.current.subagentCalls.value ?? 0;
  const avgTools = data.current.avgToolCallsPerPrompt.value ?? 0;
  const avgPrompts = data.current.avgPromptsPerSession.value ?? 0;
  const mcpSharePct = totalTools > 0 ? (mcpCalls / totalTools) * 100 : 0;
  const knownTools =
    (data.current.toolSucceeded?.value ?? 0) + (data.current.toolErrors.value ?? 0);
  const outcomeCovPct = data.current.toolOutcomeCoveragePct?.value ?? 0;
  const orphanResults = data.current.orphanToolResults ?? 0;
  const mainSess = data.current.mainSessions?.value ?? 0;
  const childSess = data.current.childSessions?.value ?? 0;

  const toolOption = useMemo(() => {
    const items = [...data.byToolCategory].sort((a, b) => a.calls - b.calls);
    return {
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        backgroundColor: palette.surface,
        borderColor: palette.border,
        textStyle: { color: palette.fg, fontSize: 12 },
      },
      legend: {
        top: 0,
        right: 4,
        itemWidth: 10,
        itemHeight: 8,
        textStyle: { color: palette.fg2, fontSize: 11 },
      },
      grid: { left: 82, right: 20, top: 28, bottom: 24 },
      xAxis: {
        type: 'value',
        splitLine: { lineStyle: { color: palette.border, type: 'dashed' } },
        axisLabel: { color: palette.fg3, fontSize: 10.5 },
      },
      yAxis: {
        type: 'category',
        data: items.map((i) => TOOL_CATEGORY_LABELS[i.toolCategory] ?? i.toolCategory),
        axisLine: { lineStyle: { color: palette.border } },
        axisLabel: { color: palette.fg2, fontSize: 11 },
      },
      series: [
        {
          name: '调用次数',
          type: 'bar',
          barMaxWidth: 16,
          itemStyle: { color: palette.accent, borderRadius: [0, 3, 3, 0] },
          data: items.map((i) => i.calls),
        },
        {
          name: '报错次数',
          type: 'bar',
          barMaxWidth: 16,
          itemStyle: { color: palette.err, borderRadius: [0, 3, 3, 0] },
          data: items.map((i) => i.errors),
        },
      ],
    };
  }, [data.byToolCategory, palette]);

  return (
    <div className="oc-tab-stack">
      <ViewLeadBanner
        eyebrow={`${data.windowStartDay} 至 ${data.windowEndDay} · 协作方式`}
        headline={
          hasSessions
            ? `每条指令平均使用 ${avgTools.toFixed(1)} 次工具，每次会话平均有 ${avgPrompts.toFixed(1)} 条指令`
            : `近 ${data.rangeDays} 天内暂无协作行为记录`
        }
        note={
          hasSessions
            ? '这里只统计你和 AI 怎么配合。工具用得多，不能说明效率高低。'
            : '当前范围无可用记录，可切换其他时间范围或对象查看。'
        }
        tags={
          hasSessions
            ? [
                {
                  label: avgTools >= 12 ? '高自主连续执行' : avgTools >= 5 ? '中等自主协作' : '高频人工引导',
                  basis: `均值 ${avgTools.toFixed(1)} 次/指令`,
                  tone: 'accent',
                },
                ...(subagentCalls > 0
                  ? [{ label: '已使用子代理', basis: `${formatExactInt(subagentCalls)} 次`, tone: 'ok' as const }]
                  : []),
                ...(mcpCalls > 0
                  ? [{ label: 'MCP 工具占比', basis: formatPctSafe(mcpSharePct, 1), tone: 'muted' as const }]
                  : []),
              ]
            : undefined
        }
        aside={<DataFidelityBadge fidelity={data.dataFidelity} />}
      />

      <section className="oc-kpi-primary-grid" aria-label="协作方式核心指标">
        <MetricKpiCard
          label="平均工具调用/指令"
          metric={data.current.avgToolCallsPerPrompt}
          format="ratio"
          subText="工具调用总数 ÷ 用户指令总数"
          delta={data.growth.previousWindowCovered ? data.growth.avgToolCallsPerPrompt : undefined}
        />
        <MetricKpiCard
          label="平均用户输入/会话"
          metric={data.current.avgPromptsPerSession}
          format="ratio"
          subText="用户指令总数 ÷ 活跃会话数"
        />
        <MetricKpiCard
          label="用户主动中止"
          metric={data.current.userAborts}
          format="count"
          subText="日志中记录到的主动中断次数"
        />
        <MetricKpiCard
          label="估算活跃时长"
          metric={data.current.activeDurationMs}
          format="duration"
          subText="按 15 分钟空闲阈值切片估算"
        />
      </section>

      <section className="dt-group oc-kpi-secondary-strip" aria-label="协作特征细分">
        <div className="oc-sec-cell is-static">
          <div className="oc-sec-top">
            <span className="oc-kpi-label">子代理调用</span>
            <MetricCredibilityBadge credibility={data.current.subagentCalls.credibility} />
          </div>
          <div className={`oc-sec-val${hasSessions ? '' : ' is-muted'}`}>
            {hasSessions ? formatExactInt(subagentCalls) : '—'}
          </div>
          <span className="oc-sec-sub">委派子任务或子代理次数</span>
        </div>
        <div className="oc-sec-cell is-static">
          <div className="oc-sec-top">
            <span className="oc-kpi-label">MCP 工具调用</span>
            <MetricCredibilityBadge credibility={data.current.mcpCalls.credibility} />
          </div>
          <div className={`oc-sec-val${hasSessions ? '' : ' is-muted'}`}>
            {hasSessions ? formatExactInt(mcpCalls) : '—'}
          </div>
          <span className="oc-sec-sub">
            {hasSessions ? `占工具调用 ${formatPctSafe(mcpSharePct, 1)}` : '暂无记录'}
          </span>
        </div>
        <div className="oc-sec-cell is-static">
          <div className="oc-sec-top">
            <span className="oc-kpi-label">规划相关调用</span>
            <MetricCredibilityBadge credibility={data.current.planModeUses.credibility} />
          </div>
          <div className={`oc-sec-val${hasSessions ? '' : ' is-muted'}`}>
            {hasSessions ? formatExactInt(data.current.planModeUses.value) : '—'}
          </div>
          <span className="oc-sec-sub">先规划再执行或任务拆解类调用</span>
        </div>
        <div className="oc-sec-cell is-static">
          <div className="oc-sec-top">
            <span className="oc-kpi-label">工具报错率（已知结果）</span>
            <MetricCredibilityBadge credibility={data.current.toolErrorRatePct.credibility} />
          </div>
          <div className={`oc-sec-val${hasSessions && data.current.toolErrorRatePct.value !== null ? '' : ' is-muted'}`}>
            {hasSessions && data.current.toolErrorRatePct.value !== null
              ? formatPctSafe(data.current.toolErrorRatePct.value, 1)
              : '—'}
          </div>
          <span className="oc-sec-sub">
            {hasSessions
              ? `${formatExactInt(data.current.toolErrors.value)} / ${formatExactInt(knownTools)} · 已识别 ${outcomeCovPct.toFixed(1)}%${orphanResults > 0 ? `（隔离 ${orphanResults} 条孤立返回）` : ''}`
              : '暂无记录'}
          </span>
        </div>
      </section>

      {isSingleAgent ? (
        <section className="dt-group oc-card" aria-label="会话中位数与线程结构">
          <div className="oc-card-head">
            <div className="oc-card-head-left">
              <span className="oc-card-title">单场会话中位数与线程结构</span>
              <Eli5Tip text="按长短排序后取中间值，少数超长会话对它影响较小。" />
            </div>
            <span className="oc-card-meta">
              主会话 {formatExactInt(mainSess)} · 子线程 {formatExactInt(childSess)}
            </span>
          </div>
          <div className="oc-kpi-secondary-strip" style={{ border: '1px solid var(--dt-border)', borderRadius: 8 }}>
            <div className="oc-sec-cell is-static">
              <span className="oc-kpi-label">中位轮次</span>
              <div className="oc-sec-val">
                {data.current.medianTurnsPerSession?.value != null
                  ? data.current.medianTurnsPerSession.value.toFixed(1)
                  : '—'}
              </div>
              <span className="oc-sec-sub">每场典型轮数</span>
            </div>
            <div className="oc-sec-cell is-static">
              <span className="oc-kpi-label">中位用户指令</span>
              <div className="oc-sec-val">
                {data.current.medianPromptsPerSession?.value != null
                  ? data.current.medianPromptsPerSession.value.toFixed(1)
                  : '—'}
              </div>
              <span className="oc-sec-sub">每场追问次数</span>
            </div>
            <div className="oc-sec-cell is-static">
              <span className="oc-kpi-label">中位工具调用</span>
              <div className="oc-sec-val">
                {data.current.medianToolsPerSession?.value != null
                  ? data.current.medianToolsPerSession.value.toFixed(1)
                  : '—'}
              </div>
              <span className="oc-sec-sub">每场操作密度</span>
            </div>
            <div className="oc-sec-cell is-static">
              <span className="oc-kpi-label">中位 Token / 时长</span>
              <div className="oc-sec-val">
                {data.current.medianTokensPerSession?.value != null
                  ? formatTokensSafe(data.current.medianTokensPerSession.value)
                  : '—'}
              </div>
              <span className="oc-sec-sub">
                {data.current.medianActiveDurationMs?.value != null
                  ? formatDurationMsSafe(data.current.medianActiveDurationMs.value)
                  : '暂无时长'}
              </span>
            </div>
          </div>
        </section>
      ) : (
        <section className="dt-group oc-card">
          <div className="oc-card-head">
            <div className="oc-card-head-left">
              <span className="oc-card-title">不同 Agent 协作方式对比</span>
              <Eli5Tip text="报错率只算有结果的调用。没记录结果的调用不算成功。" />
            </div>
            <span className="oc-card-meta">点击行可筛选对应 Agent</span>
          </div>
          {data.byAgent.length === 0 ? (
            <div className="oc-empty-inline">暂无 Agent 协作对比数据</div>
          ) : (
            <div className="oc-table-wrap">
              <table className="oc-table">
                <thead>
                  <tr>
                    <th>Agent</th>
                    <th className="is-num">会话</th>
                    <th className="is-num">工具/指令</th>
                    <th className="is-num">指令/会话</th>
                    <th className="is-num">报错率（已知结果）</th>
                    <th className="is-num">结果覆盖</th>
                    <th className="is-num">子代理</th>
                    <th className="is-num">MCP</th>
                    <th className="is-num">规划调用</th>
                    <th className="is-num">主动中止</th>
                  </tr>
                </thead>
                <tbody>
                  {data.byAgent.map((ag) => {
                    const toolsPerPrompt = ag.prompts > 0 ? ag.toolCalls / ag.prompts : 0;
                    const promptsPerSess = ag.sessions > 0 ? ag.prompts / ag.sessions : 0;
                    const errRate = ag.toolErrorRatePct ?? null;
                    const covPct = ag.toolOutcomeCoveragePct ?? 0;
                    return (
                      <tr
                        key={ag.agentId}
                        className="is-clickable"
                        onClick={() => onSelectAgent(ag.agentId)}
                      >
                        <td className="oc-cell-strong">{resolveAgentLabel(ag.agentId)}</td>
                        <td className="is-num">{formatExactInt(ag.sessions)}</td>
                        <td className="is-num">{ag.prompts > 0 ? toolsPerPrompt.toFixed(1) : '—'}</td>
                        <td className="is-num">{ag.sessions > 0 ? promptsPerSess.toFixed(1) : '—'}</td>
                        <td className={`is-num${errRate !== null && errRate >= 5 ? ' is-warn-txt' : ''}`}>
                          {errRate !== null ? formatPctSafe(errRate, 1) : '未记录'}
                        </td>
                        <td className="is-num oc-card-meta">
                          {ag.toolCalls > 0 ? `${covPct.toFixed(0)}%` : '—'}
                        </td>
                        <td className="is-num">{formatExactInt(ag.subagentCalls)}</td>
                        <td className="is-num">{formatExactInt(ag.mcpCalls)}</td>
                        <td className="is-num">{formatExactInt(ag.planModeUses)}</td>
                        <td className="is-num">{formatExactInt(ag.userAborts)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      <section className="dt-group oc-card">
        <div className="oc-card-head">
          <span className="oc-card-title">工具使用偏好与报错分布</span>
          <span className="oc-card-meta">按实测工具调用类别汇总</span>
        </div>
        {data.byToolCategory.length === 0 ? (
          <div className="oc-empty-inline">暂无工具偏好记录</div>
        ) : (
          <EChartBox option={toolOption} height={240} ariaLabel="工具使用偏好条形图" />
        )}
      </section>
    </div>
  );
}
