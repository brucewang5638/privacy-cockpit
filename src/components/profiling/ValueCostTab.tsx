import { useMemo } from 'react';
import { EChartBox, type ChartPalette } from '../charts/EChartBox';
import { Eli5Tip } from '../common/Eli5Tip';
import { formatUsd } from '../../services/sessionAnalyticsService';
import type { ObjectProfileSnapshot } from '../../services/objectProfilingService';

interface ValueCostTabProps {
  profile: ObjectProfileSnapshot;
  palette: ChartPalette;
}

export function ValueCostTab({ profile, palette }: ValueCostTabProps) {
  const { valueCost } = profile;

  const subCompareOption = useMemo(() => {
    const subs = valueCost.subscriptions;
    const periodFactor = profile.rangeDays / 30;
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
      grid: { left: 46, right: 16, top: 32, bottom: 26 },
      xAxis: {
        type: 'category',
        data: subs.map((s) => s.name),
        axisLine: { lineStyle: { color: palette.border } },
        axisLabel: { color: palette.fg2, fontSize: 11.5 },
      },
      yAxis: {
        type: 'value',
        splitLine: { lineStyle: { color: palette.border, type: 'dashed' } },
        axisLabel: { color: palette.fg3, fontSize: 10.5, formatter: '${value}' },
      },
      series: [
        {
          name: '同期订阅支出',
          type: 'bar',
          barMaxWidth: 24,
          itemStyle: { color: palette.fg3, borderRadius: [4, 4, 0, 0] },
          data: subs.map((s) => Number((s.monthlyUsd * periodFactor).toFixed(1))),
        },
        {
          name: 'API 等价价值',
          type: 'bar',
          barMaxWidth: 24,
          itemStyle: { color: palette.ok, borderRadius: [4, 4, 0, 0] },
          data: subs.map((s) => s.apiValueUsd),
        },
      ],
    };
  }, [palette, profile.rangeDays, valueCost.subscriptions]);

  const projectCostOption = useMemo(() => {
    const rows = [...valueCost.projectCosts].reverse();
    return {
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        backgroundColor: palette.surface,
        borderColor: palette.border,
        textStyle: { color: palette.fg, fontSize: 12 },
        formatter: (params: Array<{ dataIndex: number }>) => {
          const r = rows[params[0]?.dataIndex ?? 0];
          if (!r) return '';
          return `<b>${r.project}</b><br/>投入等价价值：${formatUsd(r.apiValueUsd)}（${r.sharePct}%）<br/>关联会话：${r.sessions} 场`;
        },
      },
      grid: { left: 96, right: 56, top: 10, bottom: 20 },
      xAxis: {
        type: 'value',
        splitNumber: 3,
        splitLine: { lineStyle: { color: palette.border, type: 'dashed' } },
        axisLabel: { color: palette.fg3, fontSize: 10, formatter: '${value}' },
      },
      yAxis: {
        type: 'category',
        data: rows.map((r) => r.project),
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { color: palette.fg2, fontSize: 11 },
      },
      series: [
        {
          type: 'bar',
          barWidth: 14,
          showBackground: true,
          backgroundStyle: { color: palette.border, opacity: 0.3, borderRadius: 4 },
          itemStyle: { color: palette.accent, borderRadius: 4 },
          data: rows.map((r) => r.apiValueUsd),
          label: {
            show: true,
            position: 'right',
            color: palette.fg2,
            fontSize: 10.5,
            formatter: (param: { dataIndex: number }) => `${rows[param.dataIndex]?.sharePct ?? 0}%`,
          },
        },
      ],
    };
  }, [palette, valueCost.projectCosts]);

  return (
    <div className="oc-tab-stack">
      <section className="dt-kpi-strip" aria-label="经济价值核心指标">
        <div className="dt-kpi-cell">
          <span className="dt-kpi-label">月度订阅支出</span>
          <span className="dt-kpi-value">{formatUsd(valueCost.monthlySubUsd)}</span>
          <span className="dt-kpi-sub">折合年支出 {formatUsd(valueCost.annualSubUsd)}</span>
        </div>
        <div className="dt-kpi-cell">
          <span className="dt-kpi-label">API 等价价值（{profile.rangeDays} 天）</span>
          <span className="dt-kpi-value">{formatUsd(valueCost.apiEquivalentUsd)}</span>
          <span className="dt-kpi-sub">同用量按官方 API 计费估算</span>
        </div>
        <div className="dt-kpi-cell">
          <span className="dt-kpi-label">综合回本倍数</span>
          <span className="dt-kpi-value" style={{ color: 'var(--dt-ok)' }}>
            {valueCost.paybackMultiple}x
          </span>
          <span className="dt-kpi-sub">远超订阅月费支出</span>
        </div>
        <div className="dt-kpi-cell">
          <span className="dt-kpi-label">单次协作均价</span>
          <span className="dt-kpi-value">{formatUsd(valueCost.costPerSessionUsd)}</span>
          <span className="dt-kpi-sub">
            {valueCost.idleSubCount > 0 ? `${valueCost.idleSubCount} 项订阅偏低待评估` : '全部订阅均在主力服役'}
          </span>
        </div>
      </section>

      <section className="oc-two-col">
        <div className="dt-group oc-card">
          <div className="oc-card-head">
            <div className="oc-card-head-left">
              <span className="oc-card-title">订阅花费 vs API 等价价值</span>
              <Eli5Tip text="绿柱高于灰柱越多，说明这个会员越值回票价；反之则应考虑降级或暂停续费。" />
            </div>
          </div>
          <EChartBox option={subCompareOption} height={240} ariaLabel="订阅与等价价值对比图" />
        </div>

        <div className="dt-group oc-card">
          <div className="oc-card-head">
            <span className="oc-card-title">单项目资源投入归因</span>
            <Eli5Tip text="看你的 AI 会员资源主要烧在了哪个项目上。" />
          </div>
          <EChartBox option={projectCostOption} height={240} ariaLabel="项目投入柱状图" />
        </div>
      </section>

      {/* Subscription Utilization Table */}
      <section className="dt-group">
        <div className="oc-card-head oc-pad-head">
          <span className="oc-card-title">订阅资产与利用率明细</span>
          <span className="oc-card-meta">消费决策依据 · 帮你在续费前做取舍</span>
        </div>
        <div className="oc-table">
          <div className="oc-tr oc-tr-head oc-sub-cols">
            <span>平台与套餐</span>
            <span className="oc-num">月费</span>
            <span className="oc-num">等价价值</span>
            <span className="oc-num">利用率</span>
            <span>状态</span>
            <span>决策建议</span>
          </div>
          {valueCost.subscriptions.map((sub) => {
            const tone =
              sub.status === '超值'
                ? 'ok'
                : sub.status === '适中'
                  ? 'accent'
                  : 'warn';
            return (
              <div key={sub.platformId} className="oc-tr oc-sub-cols">
                <div className="oc-tr-main">
                  <span className="oc-tr-title">{sub.name}</span>
                  <span className="oc-tr-sub">{sub.plan}</span>
                </div>
                <span className="oc-num">{formatUsd(sub.monthlyUsd)}</span>
                <span className="oc-num oc-strong">{formatUsd(sub.apiValueUsd)}</span>
                <span className="oc-num">{sub.utilizationPct}%</span>
                <span>
                  <span className={`oc-pill is-${tone}`}>{sub.status}</span>
                </span>
                <span className="oc-tr-note">{sub.suggestion}</span>
              </div>
            );
          })}
        </div>
      </section>

      {/* Overlap Analysis */}
      <section className="oc-two-col">
        {valueCost.overlaps.map((ov) => (
          <div key={ov.pair} className="dt-group oc-card">
            <div className="oc-card-head">
              <span className="oc-card-title">订阅重叠 · {ov.pair}</span>
              <span className={`oc-pill ${ov.overlapPct >= 60 ? 'is-warn' : 'is-ok'}`}>
                重叠 {ov.overlapPct}%
              </span>
            </div>
            <p className="oc-body-text">{ov.note}</p>
          </div>
        ))}
      </section>
    </div>
  );
}
