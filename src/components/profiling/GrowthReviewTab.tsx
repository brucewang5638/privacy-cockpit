import { useMemo } from 'react';
import { EChartBox, type ChartPalette } from '../charts/EChartBox';
import { Eli5Tip } from '../common/Eli5Tip';
import type { ObjectProfileSnapshot } from '../../services/objectProfilingService';

interface GrowthReviewTabProps {
  profile: ObjectProfileSnapshot;
  palette: ChartPalette;
}

export function GrowthReviewTab({ profile, palette }: GrowthReviewTabProps) {
  const { intensity, growth } = profile;

  const intensityOption = useMemo(() => {
    const list = intensity.monthlyTrend;
    return {
      tooltip: {
        trigger: 'axis',
        backgroundColor: palette.surface,
        borderColor: palette.border,
        textStyle: { color: palette.fg, fontSize: 12 },
      },
      grid: { left: 40, right: 16, top: 18, bottom: 26 },
      xAxis: {
        type: 'category',
        data: list.map((m) => m.month),
        axisLine: { lineStyle: { color: palette.border } },
        axisLabel: { color: palette.fg2, fontSize: 11 },
      },
      yAxis: {
        type: 'value',
        splitNumber: 3,
        splitLine: { lineStyle: { color: palette.border, type: 'dashed' } },
        axisLabel: { color: palette.fg3, fontSize: 10.5 },
      },
      series: [
        {
          name: '日均指令',
          type: 'line',
          smooth: true,
          symbolSize: 6,
          lineStyle: { color: palette.ok, width: 2.5 },
          itemStyle: { color: palette.ok },
          areaStyle: { color: palette.ok, opacity: 0.16 },
          data: list.map((m) => m.promptsPerDay),
        },
      ],
    };
  }, [intensity.monthlyTrend, palette]);

  const evolutionOption = useMemo(() => {
    const list = growth.evolutionSeries;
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
        itemHeight: 3,
        textStyle: { color: palette.fg2, fontSize: 11 },
      },
      grid: { left: 42, right: 42, top: 34, bottom: 26 },
      xAxis: {
        type: 'category',
        data: list.map((m) => m.month),
        axisLine: { lineStyle: { color: palette.border } },
        axisLabel: { color: palette.fg2, fontSize: 11 },
      },
      yAxis: [
        {
          type: 'value',
          name: '干预/次',
          nameTextStyle: { color: palette.fg3, fontSize: 10 },
          splitLine: { lineStyle: { color: palette.border, type: 'dashed' } },
          axisLabel: { color: palette.fg3, fontSize: 10 },
        },
        {
          type: 'value',
          name: '通过率%',
          max: 100,
          nameTextStyle: { color: palette.fg3, fontSize: 10 },
          splitLine: { show: false },
          axisLabel: { color: palette.fg3, fontSize: 10, formatter: '{value}%' },
        },
      ],
      series: [
        {
          name: '平均人工干预（越低越好）',
          type: 'line',
          smooth: true,
          symbolSize: 6,
          lineStyle: { color: palette.warn, width: 2.2 },
          itemStyle: { color: palette.warn },
          data: list.map((m) => m.interventionsPerTask),
        },
        {
          name: '首次验收通过率',
          type: 'line',
          yAxisIndex: 1,
          smooth: true,
          symbolSize: 6,
          lineStyle: { color: palette.accent, width: 2.2 },
          itemStyle: { color: palette.accent },
          data: list.map((m) => m.firstPassPct),
        },
      ],
    };
  }, [growth.evolutionSeries, palette]);

  return (
    <div className="oc-tab-stack">
      <section className="oc-two-col">
        {/* Intensity Profile */}
        <div className="dt-group oc-card">
          <div className="oc-card-head">
            <div className="oc-card-head-left">
              <span className="oc-card-title">使用强度画像</span>
              <Eli5Tip text="仅与你自己的历史记录对比，不虚构任何「超过全球 99% 用户」的榜单。" />
            </div>
            <span className="oc-pill is-ok">{intensity.levelBadge}</span>
          </div>

          <div className="oc-intensity-kpis">
            <div className="oc-rhythm-box">
              <span className="oc-mini-label">日均指令</span>
              <strong className="oc-big-num">{intensity.dailyPrompts}</strong>
            </div>
            <div className="oc-rhythm-box">
              <span className="oc-mini-label">日均活跃时长</span>
              <strong className="oc-big-num">{intensity.dailyActiveHours}h</strong>
            </div>
            <div className="oc-rhythm-box">
              <span className="oc-mini-label">连续活跃</span>
              <strong className="oc-big-num">{intensity.currentStreak}天</strong>
            </div>
          </div>

          {intensity.monthlyTrend.length > 0 ? (
            <EChartBox option={intensityOption} height={178} ariaLabel="个人使用强度变化曲线" />
          ) : (
            <div className="oc-evidence-box">
              月度趋势暂未采集到足够历史记录。
            </div>
          )}
          <div className="oc-evidence-box">
            {intensity.firstUsedDate !== '—'
              ? `当前范围首次记录时间 ${intensity.firstUsedDate}，连续活跃 ${intensity.currentStreak} 天，最长连击 ${intensity.longestStreak} 天。`
              : '暂未采集到历史趋势数据。'}
          </div>
        </div>

        {/* Ability Evolution */}
        <div className="dt-group oc-card">
          <div className="oc-card-head">
            <div className="oc-card-head-left">
              <span className="oc-card-title">能力进化轨迹</span>
              <Eli5Tip text="看你是不是越来越会指挥 AI：人工干预次数越降越低，首次验收通过率越升越高。" />
            </div>
            <span className="oc-card-meta">趋势统计</span>
          </div>
          {growth.evolutionSeries.length > 0 ? (
            <EChartBox option={evolutionOption} height={258} ariaLabel="能力进化双曲线图" />
          ) : (
            <div className="oc-evidence-box">
              暂未采集到长期验收与人工干预追踪数据，不展示模拟趋势。
            </div>
          )}
        </div>
      </section>

      {/* Growth Milestones Timeline */}
      <section className="dt-group oc-card">
        <div className="oc-card-head">
          <span className="oc-card-title">你的 AI 协作成长史</span>
          <span className="oc-card-meta">记录每一次协作升级</span>
        </div>
        {growth.milestones.length === 0 ? (
          <div className="oc-evidence-box">暂无里程碑记录。</div>
        ) : (
        <ol className="oc-timeline">
          {growth.milestones.map((m, idx) => (
            <li key={m.title} className="oc-tl-item">
              <span className="oc-tl-marker">{idx + 1}</span>
              <div className="oc-tl-body">
                <span className="oc-tl-date">{m.date}</span>
                <strong className="oc-tl-title">{m.title}</strong>
                <p className="oc-tl-detail">{m.detail}</p>
              </div>
            </li>
          ))}
        </ol>
        )}
      </section>
    </div>
  );
}
