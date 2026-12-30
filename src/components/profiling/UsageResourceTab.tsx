import { useMemo, useState } from 'react';
import { EChartBox, type ChartPalette } from '../charts/EChartBox';
import { Eli5Tip } from '../common/Eli5Tip';
import {
  formatCompactTokens,
  formatPct,
  formatUsd,
  type SessionDiagnosisTag,
} from '../../services/sessionAnalyticsService';
import type { ObjectProfileSnapshot } from '../../services/objectProfilingService';

type SessionSortKey = 'tokens' | 'turns' | 'lowCache';

function tagTone(tag: SessionDiagnosisTag): 'ok' | 'warn' | 'err' | 'accent' | 'muted' {
  switch (tag) {
    case '上下文偏长':
      return 'err';
    case '缓存高效':
      return 'ok';
    case '工具密集':
      return 'warn';
    case '思考重度':
      return 'accent';
    default:
      return 'muted';
  }
}

interface UsageResourceTabProps {
  profile: ObjectProfileSnapshot;
  palette: ChartPalette;
}

export function UsageResourceTab({ profile, palette }: UsageResourceTabProps) {
  const [sortKey, setSortKey] = useState<SessionSortKey>('tokens');
  const { deep, usageResource } = profile;
  const kpi = deep.kpi;

  const isSessionsOnly =
    profile.dataFidelity === 'sessions_only' || (kpi.totalTokens === 0 && kpi.totalSessions > 0);

  const trendOption = useMemo(() => {
    const series = deep.dailySeries;
    if (isSessionsOnly) {
      return {
        tooltip: {
          trigger: 'axis',
          axisPointer: { type: 'shadow' },
          backgroundColor: palette.surface,
          borderColor: palette.border,
          textStyle: { color: palette.fg, fontSize: 12 },
          formatter: (params: Array<{ dataIndex: number }>) => {
            const d = series[params[0]?.dataIndex ?? 0];
            if (!d) return '';
            return `<div style="font-weight:600;margin-bottom:2px">${d.date}</div><div>会话数：<b>${d.sessions}</b> 场</div>`;
          },
        },
        grid: { left: 42, right: 16, top: 20, bottom: 26 },
        xAxis: {
          type: 'category',
          data: series.map((d) => d.label),
          axisLine: { lineStyle: { color: palette.border } },
          axisLabel: {
            color: palette.fg3,
            fontSize: 10.5,
            interval: profile.rangeDays === 90 ? 8 : profile.rangeDays === 30 ? 3 : 0,
          },
        },
        yAxis: {
          type: 'value',
          minInterval: 1,
          splitLine: { lineStyle: { color: palette.border, type: 'dashed' } },
          axisLabel: { color: palette.fg3, fontSize: 10.5, formatter: '{value} 场' },
        },
        series: [
          {
            name: '会话数',
            type: 'bar',
            barMaxWidth: 20,
            itemStyle: { color: palette.accent, borderRadius: [3, 3, 0, 0] },
            data: series.map((d) => d.sessions),
          },
        ],
      };
    }
    const inputBarColor = palette.isDark ? '#60a5fa' : '#4f46e5';
    return {
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'cross' },
        backgroundColor: palette.surface,
        borderColor: palette.border,
        textStyle: { color: palette.fg, fontSize: 12 },
        formatter: (params: Array<{ dataIndex: number }>) => {
          const d = series[params[0]?.dataIndex ?? 0];
          if (!d) return '';
          return (
            `<div style="font-weight:600;margin-bottom:4px">${d.date}（${d.sessions} 场会话）</div>` +
            `<div>总计：<b>${formatCompactTokens(d.totalTokens)}</b> · 等值 <b>${formatUsd(d.estimatedUsd)}</b></div>` +
            `<div style="margin-top:4px;font-size:11px;opacity:.9">` +
            `缓存读 ${formatCompactTokens(d.cacheReadTokens)} · 缓存写 ${formatCompactTokens(d.cacheWriteTokens)}<br/>` +
            `常规输入 ${formatCompactTokens(d.inputTokens)} · 输出/思考 ${formatCompactTokens(d.outputTokens + d.thinkingTokens)}` +
            `</div>`
          );
        },
      },
      legend: {
        top: 0,
        right: 4,
        itemWidth: 10,
        itemHeight: 8,
        textStyle: { color: palette.fg2, fontSize: 11 },
      },
      grid: { left: 48, right: 48, top: 34, bottom: 26 },
      xAxis: {
        type: 'category',
        data: series.map((d) => d.label),
        axisLine: { lineStyle: { color: palette.border } },
        axisLabel: {
          color: palette.fg3,
          fontSize: 10.5,
          interval: profile.rangeDays === 90 ? 8 : profile.rangeDays === 30 ? 3 : 0,
        },
      },
      yAxis: [
        {
          type: 'value',
          splitNumber: 4,
          splitLine: { lineStyle: { color: palette.border, type: 'dashed' } },
          axisLabel: { color: palette.fg3, fontSize: 10.5, formatter: (v: number) => formatCompactTokens(v) },
        },
        {
          type: 'value',
          splitNumber: 4,
          splitLine: { show: false },
          axisLabel: { color: palette.fg3, fontSize: 10.5, formatter: (v: number) => `$${v.toFixed(v < 5 ? 1 : 0)}` },
        },
      ],
      series: [
        { name: '缓存读取', type: 'bar', stack: 'tokens', barMaxWidth: 20, itemStyle: { color: palette.ok }, data: series.map((d) => d.cacheReadTokens) },
        { name: '缓存写入', type: 'bar', stack: 'tokens', barMaxWidth: 20, itemStyle: { color: palette.cyan }, data: series.map((d) => d.cacheWriteTokens) },
        { name: '常规输入', type: 'bar', stack: 'tokens', barMaxWidth: 20, itemStyle: { color: inputBarColor }, data: series.map((d) => d.inputTokens) },
        { name: '输出与思考', type: 'bar', stack: 'tokens', barMaxWidth: 20, itemStyle: { color: palette.purple, borderRadius: [3, 3, 0, 0] }, data: series.map((d) => d.outputTokens + d.thinkingTokens) },
        { name: '等值成本', type: 'line', yAxisIndex: 1, smooth: true, symbolSize: profile.rangeDays === 90 ? 2 : 5, lineStyle: { color: palette.warn, width: 2 }, itemStyle: { color: palette.warn }, data: series.map((d) => Number(d.estimatedUsd.toFixed(2))) },
      ],
    };
  }, [deep.dailySeries, isSessionsOnly, palette, profile.rangeDays]);

  const calendarOption = useMemo(() => {
    const cal = deep.calendar90d;
    const startDate = cal[0]?.date ?? '2026-10-01';
    const endDate = cal[cal.length - 1]?.date ?? '2026-12-28';
    const maxVal = isSessionsOnly
      ? Math.max(3, ...cal.map((d) => d.sessions))
      : Math.max(100_000, ...cal.map((d) => d.totalTokens));
    const emptyColor = palette.isDark ? 'rgba(255,255,255,0.06)' : 'rgba(15,23,42,0.06)';
    const scale = palette.isDark
      ? [emptyColor, '#164e63', '#0e7490', '#22c55e', '#86efac']
      : [emptyColor, '#bbf7d0', '#4ade80', '#16a34a', '#166534'];
    return {
      tooltip: {
        backgroundColor: palette.surface,
        borderColor: palette.border,
        textStyle: { color: palette.fg, fontSize: 12 },
        formatter: (param: { value: [string, number] }) => {
          const [date, val] = param.value ?? ['', 0];
          const found = cal.find((x) => x.date === date);
          if (isSessionsOnly) {
            return `<b>${date}</b><br/>会话：${found?.sessions ?? val} 场`;
          }
          return `<b>${date}</b><br/>消耗：${formatCompactTokens(val)} Token<br/>会话：${found?.sessions ?? 0} 场 · 等值 ${formatUsd(found?.estimatedUsd ?? 0)}`;
        },
      },
      visualMap: { show: false, min: 0, max: maxVal, inRange: { color: scale } },
      calendar: {
        range: [startDate, endDate],
        top: 24,
        bottom: 10,
        left: 34,
        right: 16,
        cellSize: ['auto', 14],
        splitLine: { show: false },
        itemStyle: { borderWidth: 3, borderColor: palette.surface, borderRadius: 3 },
        yearLabel: { show: false },
        monthLabel: { color: palette.fg2, fontSize: 11, nameMap: 'ZH' },
        dayLabel: { color: palette.fg3, fontSize: 10, firstDay: 1, nameMap: ['日', '一', '二', '三', '四', '五', '六'] },
      },
      series: [
        {
          type: 'heatmap',
          coordinateSystem: 'calendar',
          data: cal.map((d) => [d.date, isSessionsOnly ? d.sessions : d.totalTokens]),
        },
      ],
    };
  }, [deep.calendar90d, isSessionsOnly, palette]);

  const modelDonutOption = useMemo(() => {
    const models = deep.byModel;
    const colors = ['#2563eb', palette.ok, palette.purple, palette.warn, palette.cyan, '#0d9488', '#e11d48', '#6366f1'];
    return {
      tooltip: {
        trigger: 'item',
        backgroundColor: palette.surface,
        borderColor: palette.border,
        textStyle: { color: palette.fg, fontSize: 12 },
        formatter: (param: { name: string; value: number; percent: number; dataIndex: number }) =>
          `${param.name}<br/>${formatCompactTokens(param.value)} (${param.percent}%) · ${formatUsd(models[param.dataIndex]?.estimatedUsd ?? 0)}`,
      },
      legend: { bottom: 0, itemWidth: 9, itemHeight: 9, itemGap: 8, textStyle: { color: palette.fg2, fontSize: 10.5 } },
      series: [
        {
          type: 'pie',
          radius: ['44%', '64%'],
          center: ['50%', '38%'],
          label: {
            show: true,
            position: 'center',
            formatter: `{val|${formatCompactTokens(kpi.totalTokens)}}\n{lbl|总 Token}`,
            rich: {
              val: { fontSize: 17, fontWeight: 600, color: palette.fg, lineHeight: 22 },
              lbl: { fontSize: 10.5, color: palette.fg3, lineHeight: 14 },
            },
          },
          labelLine: { show: false },
          itemStyle: { borderColor: palette.surface, borderWidth: 2 },
          data: models.map((m, idx) => ({ value: m.totalTokens, name: m.model, itemStyle: { color: colors[idx % colors.length] } })),
        },
      ],
    };
  }, [deep.byModel, kpi.totalTokens, palette]);

  const toolBarOption = useMemo(() => {
    const tools = [...deep.byTool].reverse();
    return {
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        backgroundColor: palette.surface,
        borderColor: palette.border,
        textStyle: { color: palette.fg, fontSize: 12 },
        formatter: (params: Array<{ dataIndex: number }>) => {
          const item = tools[params[0]?.dataIndex ?? 0];
          return item ? `${item.label}<br/>调用 <b>${item.calls}</b> 次 (${formatPct(item.sharePct)})` : '';
        },
      },
      grid: { left: 98, right: 48, top: 8, bottom: 20 },
      xAxis: {
        type: 'value',
        splitNumber: 3,
        splitLine: { lineStyle: { color: palette.border, type: 'dashed' } },
        axisLabel: { color: palette.fg3, fontSize: 10, formatter: (v: number) => (v >= 1000 ? `${(v / 1000).toFixed(v % 1000 === 0 ? 0 : 1)}k` : String(v)) },
      },
      yAxis: {
        type: 'category',
        data: tools.map((x) => x.label),
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { color: palette.fg2, fontSize: 11 },
      },
      series: [
        {
          type: 'bar',
          barWidth: 13,
          showBackground: true,
          backgroundStyle: { color: palette.border, opacity: 0.35, borderRadius: 4 },
          data: tools.map((x, i) => ({
            value: x.calls,
            itemStyle: { borderRadius: 4, color: i === tools.length - 1 ? palette.ok : i >= tools.length - 2 ? palette.cyan : palette.purple },
          })),
          label: { show: true, position: 'right', color: palette.fg2, fontSize: 10.5, formatter: (param: { dataIndex: number }) => formatPct(tools[param.dataIndex]?.sharePct ?? 0) },
        },
      ],
    };
  }, [deep.byTool, palette]);

  const sortedTopSessions = useMemo(() => {
    const list = [...deep.sessions];
    if (sortKey === 'turns') list.sort((a, b) => b.turns - a.turns);
    else if (sortKey === 'lowCache') list.sort((a, b) => a.cacheHitPct - b.cacheHitPct);
    else list.sort((a, b) => b.totalTokens - a.totalTokens);
    return list.slice(0, 6);
  }, [deep.sessions, sortKey]);

  return (
    <div className="oc-tab-stack">
      <section className="dt-kpi-strip" aria-label="用量与资源核心指标">
        <div className="dt-kpi-cell">
          <span className="dt-kpi-label">总 Token 消耗（{profile.rangeDays} 天）</span>
          <span className="dt-kpi-value">{formatCompactTokens(kpi.totalTokens)}</span>
          <span className="dt-kpi-sub">
            缓存 {formatCompactTokens(kpi.cacheReadTokens)} · 净耗 {formatCompactTokens(kpi.inputTokens + kpi.outputTokens + kpi.thinkingTokens)}
          </span>
        </div>
        <div className="dt-kpi-cell">
          <span className="dt-kpi-label">缓存命中与省费</span>
          <span className="dt-kpi-value">{formatPct(kpi.cacheHitPct)}</span>
          <span className="dt-kpi-sub">Prompt Cache 省下约 {formatUsd(kpi.cacheSavingsUsd)}</span>
        </div>
        <div className="dt-kpi-cell">
          <span className="dt-kpi-label">日均消耗速率</span>
          <span className="dt-kpi-value">{formatCompactTokens(usageResource.burnVelocityPerDay)}</span>
          <span className="dt-kpi-sub">峰值 {usageResource.peakDayDate.slice(5)} ({formatCompactTokens(usageResource.peakDayTokens)})</span>
        </div>
        <div className="dt-kpi-cell">
          <span className="dt-kpi-label">历史限额中断</span>
          <span className="dt-kpi-value">{deep.byTool.length > 0 ? usageResource.interruptCount : '—'}</span>
          <span className="dt-kpi-sub">如需看实时剩余额度请去账号中心</span>
        </div>
      </section>

      <section className="dt-group oc-card">
        <div className="oc-card-head">
          <div className="oc-card-head-left">
            <span className="oc-card-title">
              {isSessionsOnly ? '多日活跃会话趋势' : '多日 Token 结构趋势 & 等值成本'}
            </span>
            <Eli5Tip
              text={
                isSessionsOnly
                  ? '该平台本地日志未包含 Token 明细，按每日真实会话文件数统计趋势。'
                  : '拆成 4 层：绿色缓存读占比越高越省钱；黄线是当天按 API 标价折算的等值成本。'
              }
            />
          </div>
          <span className="oc-card-meta">
            {isSessionsOnly ? `近 ${profile.rangeDays} 天 · 每日会话数` : `近 ${profile.rangeDays} 天 · 堆叠量 + 成本曲线`}
          </span>
        </div>
        <EChartBox option={trendOption} height={252} ariaLabel={isSessionsOnly ? '多日会话趋势图' : '多日 Token 堆叠趋势图'} />
      </section>

      <section className="dt-group oc-card">
        <div className="oc-card-head">
          <div className="oc-card-head-left">
            <span className="oc-card-title">90 天编码活跃日历</span>
            <Eli5Tip text="格子越绿代表当天协作越密集，快速看清连续活跃习惯与高峰日。" />
          </div>
          <span className="oc-card-meta">活跃 {kpi.activeDays90}/90 天 · 当前连击 {kpi.currentStreak} 天 · 最长 {kpi.longestStreak} 天</span>
        </div>
        <EChartBox option={calendarOption} height={156} ariaLabel="90 天编码活跃日历热力图" />
      </section>

      <section className="oc-two-col">
        <div className="dt-group oc-card">
          <div className="oc-card-head">
            <span className="oc-card-title">模型消耗占比</span>
          </div>
          {deep.byModel.length > 0 ? (
            <EChartBox option={modelDonutOption} height={246} ariaLabel="模型消耗占比环图" />
          ) : (
            <p className="oc-body-text" style={{ padding: '24px 0', textAlign: 'center' }}>
              当前平台本地日志未包含模型 Token 明细。
            </p>
          )}
        </div>
        <div className="dt-group oc-card">
          <div className="oc-card-head">
            <span className="oc-card-title">工具调用画像</span>
          </div>
          {deep.byTool.length > 0 ? (
            <EChartBox option={toolBarOption} height={246} ariaLabel="工具调用画像柱状图" />
          ) : (
            <p className="oc-body-text" style={{ padding: '24px 0', textAlign: 'center' }}>
              当前日志未包含细粒度工具调用明细，暂不展示估算占比。
            </p>
          )}
        </div>
      </section>

      <section className="dt-group">
        <div className="oc-card-head oc-pad-head">
          <span className="oc-card-title">高耗会话证据表（Top 6）</span>
          <div className="dt-segmented" role="tablist" aria-label="会话排序">
            <button type="button" className={`dt-seg-btn${sortKey === 'tokens' ? ' is-active' : ''}`} onClick={() => setSortKey('tokens')}>最烧 Token</button>
            <button type="button" className={`dt-seg-btn${sortKey === 'turns' ? ' is-active' : ''}`} onClick={() => setSortKey('turns')}>轮次最长</button>
            <button type="button" className={`dt-seg-btn${sortKey === 'lowCache' ? ' is-active' : ''}`} onClick={() => setSortKey('lowCache')}>低缓存预警</button>
          </div>
        </div>
        <div className="oc-table">
          <div className="oc-tr oc-tr-head oc-session-cols">
            <span>会话主题</span>
            <span className="oc-num">轮次</span>
            <span className="oc-num">总 Token</span>
            <span className="oc-num">缓存命中</span>
            <span className="oc-num">等值成本</span>
            <span className="oc-num">诊断</span>
          </div>
          {sortedTopSessions.map((s) => (
            <div key={s.id} className="oc-tr oc-session-cols">
              <div className="oc-tr-main">
                <span className="oc-tr-title">{s.title}</span>
                <span className="oc-tr-sub">
                  {s.date}
                  {s.project ? ` · ${s.project}` : ''}
                  {s.model && s.model !== '—' ? ` · ${s.model}` : ''}
                  {s.toolCalls > 0 ? ` · 工具 ${s.toolCalls} 次` : ''}
                </span>
              </div>
              <span className="oc-num">{s.turns > 0 ? s.turns : '—'}</span>
              <span className="oc-num oc-strong">
                {s.totalTokens > 0 ? formatCompactTokens(s.totalTokens) : '—'}
              </span>
              <span className="oc-num" style={{ color: s.totalTokens > 0 && s.cacheHitPct >= 75 ? 'var(--dt-ok)' : s.totalTokens > 0 && s.cacheHitPct < 55 ? 'var(--dt-err)' : 'var(--dt-fg-2)' }}>
                {s.totalTokens > 0 ? formatPct(s.cacheHitPct) : '—'}
              </span>
              <span className="oc-num">{s.totalTokens > 0 ? formatUsd(s.estimatedUsd) : '—'}</span>
              <span className="oc-num">
                <span className={`oc-pill is-${tagTone(s.diagnosisTag)}`}>{s.diagnosisTag}</span>
              </span>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
