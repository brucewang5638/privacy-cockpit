import { useMemo, useState } from 'react';
import { EChartBox, type ChartPalette } from '../charts/EChartBox';
import { Eli5Tip } from '../common/Eli5Tip';
import type { ProfilingQueryResponse } from '../../services/profilingIndexService';
import {
  TOOL_CATEGORY_LABELS,
  formatExactInt,
  formatPctSafe,
  formatProjectLabel,
  formatProjectTrustLabel,
  formatTokensSafe,
} from '../../utils/profilingFormat';
import { DataFidelityBadge, MetricCredibilityBadge } from './shared/MetricBadge';
import { MetricKpiCard } from './shared/MetricKpiCard';
import { ViewLeadBanner } from './shared/ViewLeadBanner';

type MatrixMetric = 'sessions' | 'prompts' | 'tokens';

interface ProjectActivityViewProps {
  data: ProfilingQueryResponse;
  palette: ChartPalette;
  resolveAgentLabel: (agentId: string) => string;
  onSelectProject: (project: string) => void;
}

export function ProjectActivityView({
  data,
  palette,
  resolveAgentLabel,
  onSelectProject,
}: ProjectActivityViewProps) {
  const [matrixMetric, setMatrixMetric] = useState<MatrixMetric>('tokens');

  const hasSessions = (data.current.sessions.value ?? 0) > 0;
  const isSingleAgent = data.agentId !== 'all';
  const distinctProjects = data.current.distinctProjects.value ?? 0;
  const switches = data.current.projectSwitches.value ?? 0;
  const fileEdits = data.current.fileEdits.value ?? 0;
  const commandsRun = data.current.commandsRun.value ?? 0;
  const testsRun = data.current.testsRun.value ?? 0;
  const unassignedSessions = data.current.unassignedProjectSessions ?? 0;
  const attrCovPct = data.current.projectAttributionCoveragePct ?? 0;
  const knownTools =
    (data.current.toolSucceeded?.value ?? 0) + (data.current.toolErrors.value ?? 0);
  const outcomeCovPct = data.current.toolOutcomeCoveragePct?.value ?? 0;
  const assignedProjects = useMemo(
    () => data.byProject.filter((p) => !p.isUnassigned && p.project !== '__unassigned__'),
    [data.byProject],
  );
  const top2SharePct = useMemo(() => {
    const totalTok = data.byProject.reduce((s, p) => s + p.tokens, 0);
    if (assignedProjects.length < 2 || totalTok <= 0) return null;
    return (
      ((assignedProjects[0].tokens + assignedProjects[1].tokens) / totalTok) * 100
    );
  }, [assignedProjects, data.byProject]);

  const matrixAgents = useMemo(() => {
    const ids = new Set<string>();
    for (const c of data.projectAgentMatrix) ids.add(c.agentId);
    return [...ids].sort();
  }, [data.projectAgentMatrix]);

  const matrixRows = useMemo(() => {
    const byProj = new Map<string, Map<string, { sessions: number; prompts: number; tokens: number }>>();
    for (const cell of data.projectAgentMatrix) {
      let row = byProj.get(cell.project);
      if (!row) {
        row = new Map();
        byProj.set(cell.project, row);
      }
      const prev = row.get(cell.agentId) ?? { sessions: 0, prompts: 0, tokens: 0 };
      row.set(cell.agentId, {
        sessions: prev.sessions + cell.sessions,
        prompts: prev.prompts + cell.prompts,
        tokens: prev.tokens + cell.tokens,
      });
    }
    const pick = (v: { sessions: number; prompts: number; tokens: number } | undefined) =>
      !v ? 0 : matrixMetric === 'sessions' ? v.sessions : matrixMetric === 'prompts' ? v.prompts : v.tokens;

    return [...byProj.entries()]
      .map(([project, map]) => {
        const total = matrixAgents.reduce((s, aid) => s + pick(map.get(aid)), 0);
        return {
          project,
          total,
          cells: matrixAgents.map((aid) => {
            const raw = pick(map.get(aid));
            return { agentId: aid, raw, pct: total > 0 ? (raw / total) * 100 : 0 };
          }),
        };
      })
      .sort((a, b) => b.total - a.total)
      .slice(0, 12);
  }, [data.projectAgentMatrix, matrixAgents, matrixMetric]);

  const toolChartOption = useMemo(() => {
    const items = [...data.byToolCategory].sort((a, b) => a.calls - b.calls);
    return {
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        backgroundColor: palette.surface,
        borderColor: palette.border,
        textStyle: { color: palette.fg, fontSize: 12 },
      },
      grid: { left: 82, right: 20, top: 12, bottom: 24 },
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
          barMaxWidth: 18,
          itemStyle: { color: palette.accent, borderRadius: [0, 3, 3, 0] },
          data: items.map((i) => i.calls),
        },
        {
          name: '报错次数',
          type: 'bar',
          barMaxWidth: 18,
          itemStyle: { color: palette.err, borderRadius: [0, 3, 3, 0] },
          data: items.map((i) => i.errors),
        },
      ],
    };
  }, [data.byToolCategory, palette]);

  return (
    <div className="oc-tab-stack">
      <ViewLeadBanner
        eyebrow={`${data.windowStartDay} 至 ${data.windowEndDay} · 项目与执行活动`}
        headline={
          !hasSessions
            ? `近 ${data.rangeDays} 天内暂无项目执行活动记录`
            : distinctProjects === 0
              ? `近 ${data.rangeDays} 天有 ${formatExactInt(data.current.sessions.value)} 次会话、${formatExactInt(fileEdits)} 次编辑操作，还没找到对应项目`
              : isSingleAgent && top2SharePct !== null && top2SharePct >= 50
                ? `你在前两大项目（${assignedProjects[0].project}、${assignedProjects[1].project}）投入了 ${top2SharePct.toFixed(1)}% 的 Token`
                : `近 ${data.rangeDays} 天用了 ${formatExactInt(distinctProjects)} 个项目，发起 ${formatExactInt(fileEdits)} 次编辑、${formatExactInt(commandsRun)} 次命令`
        }
        note={
          hasSessions
            ? `项目归属覆盖 ${attrCovPct.toFixed(1)}%${unassignedSessions > 0 ? `（含 ${formatExactInt(unassignedSessions)} 场未归属会话）` : ''}；记录 ${formatExactInt(switches)} 次项目切换与 ${formatExactInt(testsRun)} 次测试命令执行（非用例数）。`
            : '切换时间范围或对象可查看其他项目的执行分布。'
        }
        aside={<DataFidelityBadge fidelity={data.dataFidelity} />}
      />

      <section className="oc-kpi-primary-grid" aria-label="项目与执行核心指标">
        <MetricKpiCard
          label="涉及项目"
          metric={data.current.distinctProjects}
          format="count"
          subText={hasSessions ? `项目切换 ${formatExactInt(switches)} 次` : undefined}
          delta={data.growth.previousWindowCovered ? data.growth.distinctProjects : undefined}
        />
        <MetricKpiCard
          label="编辑类调用次数"
          metric={data.current.fileEdits}
          format="count"
          subText="含同一文件多次编辑，非去重文件数"
        />
        <MetricKpiCard
          label="终端命令执行"
          metric={data.current.commandsRun}
          format="count"
          subText="不含完整命令正文"
        />
        <MetricKpiCard
          label="测试命令执行次数"
          metric={data.current.testsRun}
          format="count"
          subText="基于命令类型匹配，非用例数"
        />
      </section>

      <section className="dt-group oc-kpi-secondary-strip" aria-label="执行活动细分">
        <div className="oc-sec-cell is-static">
          <div className="oc-sec-top">
            <span className="oc-kpi-label">读取文件</span>
            <MetricCredibilityBadge credibility={data.current.fileReads.credibility} />
          </div>
          <div className={`oc-sec-val${hasSessions ? '' : ' is-muted'}`}>
            {hasSessions ? formatExactInt(data.current.fileReads.value) : '—'}
          </div>
          <span className="oc-sec-sub">文件检索与读取事件</span>
        </div>
        <div className="oc-sec-cell is-static">
          <div className="oc-sec-top">
            <span className="oc-kpi-label">文档写入</span>
            <MetricCredibilityBadge credibility={data.current.docsWritten.credibility} />
          </div>
          <div className={`oc-sec-val${hasSessions ? '' : ' is-muted'}`}>
            {hasSessions ? formatExactInt(data.current.docsWritten.value) : '—'}
          </div>
          <span className="oc-sec-sub">Markdown / 文档类文件编辑</span>
        </div>
        <div className="oc-sec-cell is-static">
          <div className="oc-sec-top">
            <span className="oc-kpi-label">项目切换次数</span>
            <MetricCredibilityBadge credibility={data.current.projectSwitches.credibility} />
          </div>
          <div className={`oc-sec-val${hasSessions ? '' : ' is-muted'}`}>
            {hasSessions ? formatExactInt(switches) : '—'}
          </div>
          <span className="oc-sec-sub">连续操作项目变更次数（非去重项目数）</span>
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
              ? `${formatExactInt(data.current.toolErrors.value)} / ${formatExactInt(knownTools)} 已识别（覆盖 ${outcomeCovPct.toFixed(0)}%）`
              : '暂无记录'}
          </span>
        </div>
      </section>

      {!isSingleAgent && (
        <section className="dt-group oc-card">
          <div className="oc-card-head">
            <div className="oc-card-head-left">
              <span className="oc-card-title">项目 × Agent 使用矩阵</span>
              <Eli5Tip text="比较各项目使用了哪些平台。可按会话、指令或 Token 查看，点项目名筛选。" />
            </div>
            <div className="dt-segmented" role="tablist" aria-label="矩阵统计口径">
              {(
                [
                  { id: 'tokens', label: '按 Token' },
                  { id: 'sessions', label: '按会话' },
                  { id: 'prompts', label: '按指令' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className={`dt-seg-btn${matrixMetric === opt.id ? ' is-active' : ''}`}
                  onClick={() => setMatrixMetric(opt.id)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {matrixRows.length === 0 ? (
            <div className="oc-empty-inline">暂无项目与 Agent 交叉分布记录</div>
          ) : (
            <div className="oc-table-wrap">
              <table className="oc-table">
                <thead>
                  <tr>
                    <th>项目</th>
                    {matrixAgents.map((aid) => (
                      <th key={aid} className="is-num">
                        {resolveAgentLabel(aid)}
                      </th>
                    ))}
                    <th className="is-num">合计</th>
                  </tr>
                </thead>
                <tbody>
                  {matrixRows.map((row) => (
                    <tr key={row.project}>
                      <td>
                        <button
                          type="button"
                          className="oc-link-btn"
                          onClick={() => onSelectProject(row.project)}
                          title={`点击筛选：${formatProjectLabel(row.project)}`}
                        >
                          {formatProjectLabel(row.project)}
                        </button>
                      </td>
                      {row.cells.map((cell) => {
                        const alpha = Math.min(0.45, Math.max(0, cell.pct / 180));
                        return (
                          <td
                            key={cell.agentId}
                            className="is-num oc-matrix-cell"
                            style={
                              cell.pct > 0
                                ? {
                                    backgroundColor: `color-mix(in srgb, var(--dt-accent) ${Math.round(alpha * 100)}%, transparent)`,
                                  }
                                : undefined
                            }
                            title={
                              matrixMetric === 'tokens'
                                ? `${formatExactInt(cell.raw)} Token`
                                : `${formatExactInt(cell.raw)}`
                            }
                          >
                            {cell.pct > 0 ? `${cell.pct.toFixed(0)}%` : '—'}
                          </td>
                        );
                      })}
                      <td className="is-num oc-cell-strong">
                        {matrixMetric === 'tokens'
                          ? formatTokensSafe(row.total)
                          : formatExactInt(row.total)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      <section className="oc-two-col">
        <div className="dt-group oc-card">
          <div className="oc-card-head">
            <span className="oc-card-title">
              {isSingleAgent ? '项目投入占比排行' : '活跃项目排行'}
            </span>
            <span className="oc-card-meta">点击项目可全局筛选</span>
          </div>
          {data.byProject.length === 0 ? (
            <div className="oc-empty-inline">暂无项目级活动记录</div>
          ) : (
            <div className="oc-mini-table">
              {data.byProject.slice(0, 12).map((p) => (
                <button
                  key={p.project}
                  type="button"
                  className="oc-proj-row"
                  onClick={() => onSelectProject(p.project)}
                >
                  <span className="oc-proj-name">
                    {formatProjectLabel(p.project, p.isUnassigned)}
                    {p.projectTrust && !p.isUnassigned && (
                      <span className="oc-pill is-muted" style={{ marginLeft: 6 }}>
                        {formatProjectTrustLabel(p.projectTrust)}
                      </span>
                    )}
                  </span>
                  <span className="oc-proj-bar-wrap">
                    <span
                      className="oc-proj-bar"
                      style={{ width: `${Math.min(100, Math.max(4, p.sharePct))}%` }}
                    />
                  </span>
                  <span className="oc-proj-meta">
                    {formatTokensSafe(p.tokens)}（{p.sharePct.toFixed(1)}%）· {formatExactInt(p.sessions)} 会话
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="dt-group oc-card">
          <div className="oc-card-head">
            <span className="oc-card-title">工具活动与报错分布</span>
            <span className="oc-card-meta">按调用类别汇总</span>
          </div>
          {data.byToolCategory.length === 0 ? (
            <div className="oc-empty-inline">暂无工具调用类别记录</div>
          ) : (
            <>
              <EChartBox option={toolChartOption} height={220} ariaLabel="工具类别调用图" />
              <div className="oc-table-wrap">
                <table className="oc-table">
                  <thead>
                    <tr>
                      <th>工具类别</th>
                      <th className="is-num">调用</th>
                      <th className="is-num">占比</th>
                      <th className="is-num">报错率（已知结果）</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.byToolCategory.map((tc) => {
                      const knownRate = tc.knownErrorRatePct ?? null;
                      return (
                        <tr key={tc.toolCategory}>
                          <td>{TOOL_CATEGORY_LABELS[tc.toolCategory] ?? tc.toolCategory}</td>
                          <td className="is-num">{formatExactInt(tc.calls)}</td>
                          <td className="is-num">{formatPctSafe(tc.sharePct, 1)}</td>
                          <td className={`is-num${knownRate !== null && knownRate >= 5 ? ' is-warn-txt' : ''}`}>
                            {knownRate !== null ? (
                              <span title={`已识别结果覆盖 ${(tc.outcomeCoveragePct ?? 0).toFixed(1)}%`}>
                                {formatPctSafe(knownRate, 1)}
                              </span>
                            ) : (
                              <span className="oc-card-meta">未记录</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      </section>
    </div>
  );
}
