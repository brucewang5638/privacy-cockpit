import { useMemo, useRef, useState } from 'react';
import { Pencil, X } from 'lucide-react';
import { EChartBox, type ChartPalette } from '../charts/EChartBox';
import { Eli5Tip } from '../common/Eli5Tip';
import {
  StaleProfilingRequestGuard,
  aggregateWeeklySeries,
  isTauriRuntime,
  queryProfilingIndex,
  type ProfilingQueryResponse,
} from '../../services/profilingIndexService';
import {
  formatDurationMsSafe,
  formatExactInt,
  formatPctSafe,
  formatPricingStatusLabel,
  formatProjectLabel,
  formatShortDate,
  formatTokensSafe,
  formatUsdSafe,
} from '../../utils/profilingFormat';
import { MetricCredibilityBadge, DataFidelityBadge } from './shared/MetricBadge';
import { MetricKpiCard } from './shared/MetricKpiCard';
import { ViewLeadBanner } from './shared/ViewLeadBanner';

const SUB_STORAGE_KEY = 'cockpit_profiling_monthly_sub_usd';

type TrendMode = 'tokens' | 'cost' | 'sessions';
type SessionSortKey = 'tokens' | 'cost' | 'turns' | 'duration';

interface UsageCostViewProps {
  data: ProfilingQueryResponse;
  palette: ChartPalette;
  resolveAgentLabel: (agentId: string) => string;
  onSelectAgent: (agentId: string) => void;
  onSelectProject: (project: string) => void;
  onSelectModel: (model: string) => void;
}

function readStoredMonthlySub(): number | null {
  try {
    const raw = window.localStorage.getItem(SUB_STORAGE_KEY);
    if (!raw) return null;
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

export function UsageCostView({
  data,
  palette,
  resolveAgentLabel,
  onSelectAgent,
  onSelectProject,
  onSelectModel,
}: UsageCostViewProps) {
  const [trendMode, setTrendMode] = useState<TrendMode>('tokens');
  const [granularity, setGranularity] = useState<'day' | 'week'>(
    data.rangeDays === 90 ? 'week' : 'day',
  );
  const [comparePrev, setComparePrev] = useState(false);
  const [sessionSort, setSessionSort] = useState<SessionSortKey>('tokens');
  const [selectedBucket, setSelectedBucket] = useState<{
    label: string;
    startDay: string;
    endDay: string;
  } | null>(null);
  const [drilldownResp, setDrilldownResp] = useState<ProfilingQueryResponse | null>(null);
  const [drilldownLoading, setDrilldownLoading] = useState(false);
  const drillGuardRef = useRef(new StaleProfilingRequestGuard());

  const [monthlySubUsd, setMonthlySubUsd] = useState<number | null>(readStoredMonthlySub);
  const [editingSub, setEditingSub] = useState(false);
  const [subInput, setSubInput] = useState(() => (monthlySubUsd ? String(monthlySubUsd) : ''));

  const hasSessions = (data.current.sessions.value ?? 0) > 0;
  const effectiveGranularity = data.rangeDays === 90 ? granularity : 'day';
  const totalTokens = data.current.totalTokens.value ?? 0;
  const totalSessions = data.current.sessions.value ?? 0;
  const estUsd = data.current.estimatedUsd.value;
  const cacheSaveUsd = data.current.cacheSavingsUsd.value;
  const cacheHitPct = data.current.cacheHitPct.value ?? 0;
  const unpricedCount = data.current.unpricedModelCount ?? 0;
  const pricingCovPct = data.current.pricingCoveragePct?.value ?? 0;
  const avgTokensPerSession = hasSessions && totalSessions > 0 ? totalTokens / totalSessions : null;

  const periodSubCost = monthlySubUsd ? monthlySubUsd * (data.rangeDays / 30) : null;
  const canComputeSubRatio =
    periodSubCost !== null &&
    periodSubCost > 0 &&
    hasSessions &&
    estUsd !== null &&
    unpricedCount === 0;
  const equivToSubRatio = canComputeSubRatio && estUsd !== null ? estUsd / periodSubCost : null;

  const saveSub = () => {
    const trimmed = subInput.trim();
    if (!trimmed) {
      setMonthlySubUsd(null);
      try {
        window.localStorage.removeItem(SUB_STORAGE_KEY);
      } catch {}
      setEditingSub(false);
      return;
    }
    const n = Number(trimmed);
    if (Number.isFinite(n) && n > 0) {
      setMonthlySubUsd(n);
      try {
        window.localStorage.setItem(SUB_STORAGE_KEY, String(n));
      } catch {}
      setEditingSub(false);
    }
  };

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

  const hasTrendData = useMemo(
    () =>
      curPts.some((p) =>
        trendMode === 'tokens'
          ? p.totalTokens > 0
          : trendMode === 'cost'
            ? p.estimatedUsd > 0
            : p.sessions > 0,
      ),
    [curPts, trendMode],
  );

  const trendOption = useMemo(() => {
    const showCompare = comparePrev && data.growth.previousWindowCovered && prevPts.length > 0;
    const pick = (p: (typeof curPts)[number] | undefined) =>
      !p
        ? 0
        : trendMode === 'tokens'
          ? p.totalTokens
          : trendMode === 'cost'
            ? Number(p.estimatedUsd.toFixed(2))
            : p.sessions;
    const yFmt = (v: number) =>
      trendMode === 'tokens' ? formatTokensSafe(v) : trendMode === 'cost' ? `$${v}` : `${v}`;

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
              name: trendMode === 'cost' ? 'API 等价费用（估算）' : '活跃会话',
              type: trendMode === 'cost' ? 'line' : 'bar',
              smooth: true,
              barMaxWidth: effectiveGranularity === 'week' ? 28 : 16,
              areaStyle: trendMode === 'cost' ? { color: palette.warn, opacity: 0.14 } : undefined,
              lineStyle: trendMode === 'cost' ? { color: palette.warn, width: 2 } : undefined,
              itemStyle: {
                color: trendMode === 'cost' ? palette.warn : palette.accent,
                borderRadius: trendMode === 'cost' ? undefined : [3, 3, 0, 0],
              },
              data: curPts.map((p) => pick(p)),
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
        itemWidth: 10,
        itemHeight: 8,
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
  }, [comparePrev, curPts, data.growth.previousWindowCovered, effectiveGranularity, palette, prevPts, trendMode]);

  const seriesColors = useMemo(
    () => [palette.accent, palette.ok, palette.purple, palette.cyan, palette.warn, palette.err],
    [palette],
  );

  const modelOption = useMemo(() => {
    const top = data.byModel.slice(0, 7);
    return {
      tooltip: {
        trigger: 'item',
        backgroundColor: palette.surface,
        borderColor: palette.border,
        textStyle: { color: palette.fg, fontSize: 12 },
        formatter: (p: { name: string; value: number; percent: number }) =>
          `${p.name}<br/><b>${formatExactInt(p.value)}</b> Token（${p.percent.toFixed(1)}%）`,
      },
      series: [
        {
          type: 'pie',
          radius: ['52%', '78%'],
          center: ['50%', '50%'],
          itemStyle: { borderColor: palette.surface, borderWidth: 2 },
          label: { show: false },
          data: top.map((m, i) => ({
            name: m.model,
            value: m.tokens > 0 ? m.tokens : m.turns,
            itemStyle: { color: seriesColors[i % seriesColors.length] },
          })),
        },
      ],
    };
  }, [data.byModel, palette, seriesColors]);

  const sortedSessions = useMemo(() => {
    const list = [...data.topSessions];
    list.sort((a, b) => {
      if (sessionSort === 'cost') return b.estimatedUsd - a.estimatedUsd;
      if (sessionSort === 'turns') return b.turns - a.turns;
      if (sessionSort === 'duration') return b.activeDurationMs - a.activeDurationMs;
      return b.totalTokens - a.totalTokens;
    });
    return list.slice(0, 15);
  }, [data.topSessions, sessionSort]);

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

  const drilldownValid =
    selectedBucket &&
    drilldownResp &&
    drilldownResp.windowStartDay === selectedBucket.startDay &&
    drilldownResp.windowEndDay === selectedBucket.endDay
      ? drilldownResp
      : null;

  return (
    <div className="oc-tab-stack">
      <ViewLeadBanner
        eyebrow={`${data.windowStartDay} 至 ${data.windowEndDay} · 用量与成本`}
        headline={
          hasSessions
            ? `近 ${data.rangeDays} 天共处理 ${formatTokensSafe(totalTokens)} Token，输入缓存命中率 ${formatPctSafe(cacheHitPct, 1)}`
            : `近 ${data.rangeDays} 天内暂无符合当前筛选条件的用量记录`
        }
        note={
          hasSessions
            ? estUsd === null
              ? `有 ${unpricedCount} 个模型查不到单价，无法估算费用。`
              : unpricedCount > 0
                ? `已知单价的用量占 ${pricingCovPct.toFixed(1)}%，估算费用 ${formatUsdSafe(estUsd)}。另有 ${unpricedCount} 个模型缺少单价。缓存读取预计节省 ${cacheSaveUsd !== null ? formatUsdSafe(cacheSaveUsd) : '暂无定价'}。`
                : `按 API 单价估算 ${formatUsdSafe(estUsd)}，实际费用以账单为准。缓存读取预计节省 ${cacheSaveUsd !== null ? formatUsdSafe(cacheSaveUsd) : '—'}（按 5 分钟写入价为原价的 1.25 倍计算）。`
            : '当前范围无可用记录，可切换时间跨度或查看全部对象。'
        }
        tags={
          hasSessions
            ? [
                { label: '单场均耗', basis: formatTokensSafe(avgTokensPerSession), tone: 'accent' },
                { label: '模型数', basis: `${data.byModel.length}`, tone: 'ok' },
              ]
            : undefined
        }
        aside={
          <div className="oc-lead-aside-stack">
            <DataFidelityBadge fidelity={data.dataFidelity} />
            <button
              type="button"
              className="dt-btn"
              onClick={() => {
                setSubInput(monthlySubUsd ? String(monthlySubUsd) : '');
                setEditingSub((v) => !v);
              }}
            >
              <Pencil size={12} />
              <span>{monthlySubUsd ? `月订阅 $${monthlySubUsd}` : '填写月订阅费'}</span>
            </button>
          </div>
        }
      />

      {editingSub && (
        <section className="dt-group oc-inline-form" aria-label="维护参考月订阅费用">
          <span className="oc-card-meta">
            选填，只保存在本机。用来比较按量计费和订阅的费用。
          </span>
          <div className="oc-inline-form-controls">
            <input
              type="number"
              min="0"
              step="1"
              className="dt-input oc-input"
              placeholder="例如 20 或 200（美元/月）"
              value={subInput}
              onChange={(e) => setSubInput(e.target.value)}
            />
            <button type="button" className="dt-btn-primary" onClick={saveSub}>
              保存
            </button>
            {monthlySubUsd !== null && (
              <button
                type="button"
                className="dt-btn"
                onClick={() => {
                  setSubInput('');
                  setMonthlySubUsd(null);
                  try {
                    window.localStorage.removeItem(SUB_STORAGE_KEY);
                  } catch {}
                  setEditingSub(false);
                }}
              >
                清除
              </button>
            )}
            <button type="button" className="dt-btn-ghost" onClick={() => setEditingSub(false)}>
              <X size={13} />
            </button>
          </div>
        </section>
      )}

      {periodSubCost !== null && hasSessions && (
        <section className="dt-group oc-sub-ratio-bar" aria-label="API 等价费用与订阅费用之比">
          {equivToSubRatio !== null && estUsd !== null ? (
            <>
              <div>
                <strong>API 等价费用与订阅费用之比：{equivToSubRatio.toFixed(2)}×</strong>
                <span className="oc-card-meta" style={{ marginLeft: 10 }}>
                  本期估算 {formatUsdSafe(estUsd)} ÷ 按 {data.rangeDays} 天折算订阅费 {formatUsdSafe(periodSubCost)}
                </span>
              </div>
              <span className="oc-pill is-warn">估算对照 · 非实际经济回报</span>
            </>
          ) : (
            <>
              <div>
                <strong>暂不计算回本倍数</strong>
                <span className="oc-card-meta" style={{ marginLeft: 10 }}>
                  当前范围存在 {unpricedCount || '部分'} 个暂无参考定价的模型（已覆盖 {pricingCovPct.toFixed(1)}% 用量），为避免误导已暂停订阅倍率计算。
                </span>
              </div>
              <span className="oc-pill is-muted">定价不完整</span>
            </>
          )}
        </section>
      )}

      <section className="oc-kpi-primary-grid" aria-label="用量核心指标">
        <MetricKpiCard
          label="总处理 Token"
          metric={data.current.totalTokens}
          format="tokens"
          subText={hasSessions ? `缓存 ${formatPctSafe(cacheHitPct, 1)}` : undefined}
          delta={data.growth.previousWindowCovered ? data.growth.totalTokens : undefined}
        />
        <MetricKpiCard
          label="API 等价费用（估算）"
          metric={data.current.estimatedUsd}
          format="usd"
          tone="warn"
          subText={
            hasSessions
              ? unpricedCount > 0
                ? `仅含已计价部分（覆盖 ${pricingCovPct.toFixed(1)}%）`
                : '按公开 API 单价估算，非实际账单'
              : undefined
          }
        />
        <MetricKpiCard
          label="缓存读取折扣估算"
          metric={data.current.cacheSavingsUsd}
          format="usd"
          tone="ok"
          subText={hasSessions ? '不含 5m 缓存写入附加费（1.25× 假设）' : undefined}
        />
        <MetricKpiCard
          label="单场平均消耗"
          metric={{
            value: avgTokensPerSession,
            credibility: 'computed',
            state: avgTokensPerSession !== null ? 'ok' : 'missing_data',
            note: hasSessions ? `${formatExactInt(totalSessions)} 场会话均值` : '当前范围暂无记录',
          }}
          format="tokens"
        />
      </section>

      <section className="dt-group oc-kpi-secondary-strip" aria-label="Token 构成细分">
        <div className="oc-sec-cell is-static">
          <div className="oc-sec-top">
            <span className="oc-kpi-label">缓存读取</span>
            <MetricCredibilityBadge credibility={data.current.cacheReadTokens.credibility} />
          </div>
          <div className={`oc-sec-val${hasSessions ? ' is-ok' : ' is-muted'}`}>
            {hasSessions ? formatTokensSafe(data.current.cacheReadTokens.value) : '—'}
          </div>
          <span className="oc-sec-sub">
            {hasSessions ? `精确值 ${formatExactInt(data.current.cacheReadTokens.value)}` : '暂无记录'}
          </span>
        </div>
        <div className="oc-sec-cell is-static">
          <div className="oc-sec-top">
            <span className="oc-kpi-label">新增输入与写入</span>
            <MetricCredibilityBadge credibility={data.current.inputTokens.credibility} />
          </div>
          <div className={`oc-sec-val${hasSessions ? '' : ' is-muted'}`}>
            {hasSessions
              ? formatTokensSafe(
                  (data.current.inputTokens.value ?? 0) + (data.current.cacheWriteTokens.value ?? 0),
                )
              : '—'}
          </div>
          <span className="oc-sec-sub">
            {hasSessions
              ? `输入 ${formatTokensSafe(data.current.inputTokens.value)} · 写入 ${formatTokensSafe(data.current.cacheWriteTokens.value)}`
              : '暂无记录'}
          </span>
        </div>
        <div className="oc-sec-cell is-static">
          <div className="oc-sec-top">
            <span className="oc-kpi-label">输出与思考</span>
            <MetricCredibilityBadge credibility={data.current.outputTokens.credibility} />
          </div>
          <div className={`oc-sec-val${hasSessions ? '' : ' is-muted'}`}>
            {hasSessions
              ? formatTokensSafe(
                  (data.current.outputTokens.value ?? 0) + (data.current.thinkingTokens.value ?? 0),
                )
              : '—'}
          </div>
          <span className="oc-sec-sub">
            {hasSessions
              ? `输出 ${formatTokensSafe(data.current.outputTokens.value)} · 思考 ${formatTokensSafe(data.current.thinkingTokens.value)}`
              : '暂无记录'}
          </span>
        </div>
        <div className="oc-sec-cell is-static">
          <div className="oc-sec-top">
            <span className="oc-kpi-label">输入缓存命中率</span>
            <MetricCredibilityBadge credibility={data.current.cacheHitPct.credibility} />
          </div>
          <div className={`oc-sec-val${hasSessions ? ' is-ok' : ' is-muted'}`}>
            {hasSessions ? formatPctSafe(cacheHitPct, 1) : '—'}
          </div>
          <span className="oc-sec-sub">缓存读取 ÷（输入 + 缓存读写）</span>
        </div>
      </section>

      <section className="dt-group oc-card">
        <div className="oc-card-head">
          <div className="oc-card-head-left">
            <span className="oc-card-title">
              资源消耗趋势（近 {data.rangeDays} 天{effectiveGranularity === 'week' ? ' · 按周' : ' · 按天'}）
            </span>
            <Eli5Tip text="按天或周看文字用量、估算费用和会话数。上期记录完整时可用虚线对比。" />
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
                  { id: 'cost', label: '费用' },
                  { id: 'sessions', label: '会话' },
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
              title={data.growth.previousCoverageNote || '上周期完整覆盖时可对比'}
              onClick={() => setComparePrev((v) => !v)}
            >
              对比上期
            </button>
          </div>
        </div>
        {hasTrendData ? (
          <EChartBox
            option={trendOption}
            height={268}
            ariaLabel="资源消耗趋势图"
            onChartClick={handleTrendClick}
          />
        ) : (
          <div className="oc-empty-inline oc-empty-chart">近 {data.rangeDays} 天暂无该维度的趋势记录</div>
        )}
        {selectedBucket && (
          <div className="oc-drilldown-box">
            <div className="oc-drilldown-head">
              <span>
                所选时段 <strong>{selectedBucket.label}</strong>
                {drilldownValid && (
                  <span className="oc-card-meta" style={{ marginLeft: 8 }}>
                    共 {formatExactInt(drilldownValid.current.sessions.value)} 场 ·{' '}
                    {formatTokensSafe(drilldownValid.current.totalTokens.value)} Token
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
            ) : !drilldownValid || drilldownValid.topSessions.length === 0 ? (
              <span className="oc-card-meta">该时段暂无会话记录，可点击其他峰值查看。</span>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {(drilldownValid.byProject.length > 0 || drilldownValid.byModel.length > 0) && (
                  <div className="oc-ev-grid">
                    {drilldownValid.byProject.slice(0, 3).map((p) => (
                      <button
                        key={`p-${p.project}`}
                        type="button"
                        className="oc-ev-chip"
                        style={{ cursor: 'pointer' }}
                        onClick={() => onSelectProject(p.project)}
                      >
                        <span className="oc-ev-k">项目</span>
                        <span className="oc-ev-v">
                          {formatProjectLabel(p.project, p.isUnassigned)} · {formatTokensSafe(p.tokens)}
                        </span>
                      </button>
                    ))}
                    {drilldownValid.byModel.slice(0, 3).map((m) => (
                      <button
                        key={`m-${m.model}`}
                        type="button"
                        className="oc-ev-chip"
                        style={{ cursor: 'pointer' }}
                        onClick={() => onSelectModel(m.model)}
                      >
                        <span className="oc-ev-k">模型</span>
                        <span className="oc-ev-v">
                          {m.model} · {formatTokensSafe(m.tokens)}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
                <div className="oc-mini-table">
                  {drilldownValid.topSessions.slice(0, 6).map((s) => (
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
              </div>
            )}
          </div>
        )}
      </section>

      <section className="oc-two-col">
        <div className="dt-group oc-card">
          <div className="oc-card-head">
            <span className="oc-card-title">模型用量与费用分布</span>
            <span className="oc-card-meta">按 Token 占比 · 点击可筛选模型</span>
          </div>
          {data.byModel.length === 0 ? (
            <div className="oc-empty-inline">暂无模型级记录</div>
          ) : (
            <div className="oc-dist-split">
              <div className="oc-dist-chart">
                <EChartBox option={modelOption} height={224} ariaLabel="模型分布环图" />
              </div>
              <div className="oc-dist-list">
                {data.byModel.slice(0, 7).map((m, idx) => {
                  const pMeta = formatPricingStatusLabel(m.pricingStatus);
                  return (
                    <button
                      key={m.model}
                      type="button"
                      className="oc-dist-row"
                      onClick={() => onSelectModel(m.model)}
                    >
                      <span
                        className="oc-dist-dot"
                        style={{ background: seriesColors[idx % seriesColors.length] }}
                      />
                      <span className="oc-dist-main">
                        <span className="oc-dist-name" title={m.model}>
                          {m.model}
                        </span>
                        <span className="oc-dist-meta" title={m.pricingSource}>
                          {formatTokensSafe(m.tokens)} ·{' '}
                          {m.pricingStatus === 'unpriced'
                            ? '暂无定价'
                            : m.pricingStatus === 'explicit_free'
                              ? '明确免费'
                              : `${formatUsdSafe(m.estimatedUsd)}（${pMeta.label}）`}
                        </span>
                      </span>
                      <span className="oc-dist-pct">{m.sharePct.toFixed(1)}%</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        <div className="dt-group oc-card">
          <div className="oc-card-head">
            <span className="oc-card-title">各 Agent 用量分布</span>
            <span className="oc-card-meta">按 Token 占比 · 点击切换 Agent</span>
          </div>
          {data.byAgent.length === 0 ? (
            <div className="oc-empty-inline">暂无 Agent 用量记录</div>
          ) : (
            <div className="oc-table-wrap">
              <table className="oc-table">
                <thead>
                  <tr>
                    <th>Agent</th>
                    <th className="is-num">Token</th>
                    <th className="is-num">占比</th>
                    <th className="is-num">估算费用</th>
                    <th className="is-num">会话</th>
                  </tr>
                </thead>
                <tbody>
                  {data.byAgent.map((ag) => (
                    <tr
                      key={ag.agentId}
                      className="is-clickable"
                      onClick={() => onSelectAgent(ag.agentId)}
                    >
                      <td>
                        <span className="oc-cell-strong">{resolveAgentLabel(ag.agentId)}</span>
                      </td>
                      <td className="is-num" title={formatExactInt(ag.totalTokens)}>
                        {formatTokensSafe(ag.totalTokens)}
                      </td>
                      <td className="is-num">{ag.sharePct.toFixed(1)}%</td>
                      <td className="is-num">
                        {(ag.unpricedTokens ?? 0) >= ag.totalTokens && ag.totalTokens > 0 ? (
                          <span className="oc-card-meta">暂无定价</span>
                        ) : (ag.unpricedTokens ?? 0) > 0 ? (
                          <span title={`已计价覆盖 ${(ag.pricingCoveragePct ?? 0).toFixed(1)}%`}>
                            {formatUsdSafe(ag.estimatedUsd)}*
                          </span>
                        ) : (
                          formatUsdSafe(ag.estimatedUsd)
                        )}
                      </td>
                      <td className="is-num">{formatExactInt(ag.sessions)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      <section className="dt-group oc-card">
        <div className="oc-card-head">
          <div className="oc-card-head-left">
            <span className="oc-card-title">用量最高的 {sortedSessions.length} 次会话</span>
            <span className="oc-card-meta">不含对话正文，仅展示脱敏统计元数据</span>
          </div>
          <div className="dt-segmented" role="tablist" aria-label="排序方式">
            {(
              [
                { id: 'tokens', label: 'Token' },
                { id: 'cost', label: '估算费用' },
                { id: 'turns', label: '轮次' },
                { id: 'duration', label: '时长' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                className={`dt-seg-btn${sessionSort === opt.id ? ' is-active' : ''}`}
                onClick={() => setSessionSort(opt.id)}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
        {sortedSessions.length === 0 ? (
          <div className="oc-empty-inline">当前范围暂无高消耗会话记录</div>
        ) : (
          <div className="oc-table-wrap">
            <table className="oc-table">
              <thead>
                <tr>
                  <th>Agent</th>
                  <th>项目</th>
                  <th>模型</th>
                  <th className="is-num">Token</th>
                  <th className="is-num">缓存命中</th>
                  <th className="is-num">估算费用</th>
                  <th className="is-num">轮次</th>
                  <th className="is-num">估算时长</th>
                  <th className="is-num">日期</th>
                </tr>
              </thead>
              <tbody>
                {sortedSessions.map((s) => {
                  const displayProj = s.matchedProject ?? s.primaryProject;
                  const displayModel = s.matchedModel ?? s.primaryModel;
                  return (
                    <tr key={s.fileKey}>
                      <td>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                          <span className="oc-pill is-muted">{resolveAgentLabel(s.agentId)}</span>
                          {s.isChildThread && <span className="oc-pill is-accent">子线程</span>}
                          {s.isFilteredSubset && <span className="oc-pill is-accent">筛选切片</span>}
                          {s.isCrossWindow && (
                            <span
                              className="oc-pill is-warn"
                              title={`本期 ${formatTokensSafe(s.totalTokens)} / 全周期 ${formatTokensSafe(s.lifetimeTotalTokens ?? s.totalTokens)}`}
                            >
                              跨窗
                            </span>
                          )}
                        </div>
                      </td>
                      <td>
                        {displayProj ? (
                          <button
                            type="button"
                            className="oc-link-btn"
                            onClick={() => onSelectProject(displayProj)}
                          >
                            {formatProjectLabel(displayProj)}
                          </button>
                        ) : (
                          <span className="oc-card-meta">未归属项目</span>
                        )}
                      </td>
                      <td className="oc-mono-sm">{displayModel || '—'}</td>
                      <td
                        className="is-num"
                        title={`本期精确值 ${formatExactInt(s.totalTokens)}${s.isCrossWindow ? ` · 全周期 ${formatExactInt(s.lifetimeTotalTokens ?? s.totalTokens)}` : ''}`}
                      >
                        {formatTokensSafe(s.totalTokens)}
                      </td>
                      <td className="is-num">{formatPctSafe(s.cacheHitPct, 1)}</td>
                      <td className="is-num">
                        {s.estimatedUsd > 0 ? formatUsdSafe(s.estimatedUsd) : '—'}
                      </td>
                      <td className="is-num">{formatExactInt(s.turns)}</td>
                      <td className="is-num">{formatDurationMsSafe(s.activeDurationMs)}</td>
                      <td className="is-num oc-card-meta">{formatShortDate(s.endedAtMs ?? s.startedAtMs)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
