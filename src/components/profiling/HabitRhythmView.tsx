import { useMemo, useState } from 'react';
import { EChartBox, type ChartPalette } from '../charts/EChartBox';
import { Eli5Tip } from '../common/Eli5Tip';
import type { ProfilingQueryResponse } from '../../services/profilingIndexService';
import {
  formatDurationMsSafe,
  formatExactInt,
  formatPctSafe,
  formatTokensSafe,
} from '../../utils/profilingFormat';
import { DataFidelityBadge, MetricCredibilityBadge } from './shared/MetricBadge';
import { MetricKpiCard } from './shared/MetricKpiCard';
import { ViewLeadBanner, type ViewLeadTag } from './shared/ViewLeadBanner';

const WEEKDAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
type CalendarMetric = 'tokens' | 'sessions' | 'prompts';
type RhythmMode = 'human' | 'ai';

interface HabitRhythmViewProps {
  data: ProfilingQueryResponse;
  palette: ChartPalette;
}

export function HabitRhythmView({ data, palette }: HabitRhythmViewProps) {
  const [calMetric, setCalMetric] = useState<CalendarMetric>('tokens');
  const [rhythmMode, setRhythmMode] = useState<RhythmMode>('human');

  const hasSessions = (data.current.sessions.value ?? 0) > 0;
  const activeDays = data.current.activeDays.value ?? 0;
  const totalSessions = data.current.sessions.value ?? 0;
  const shortSessions = data.current.shortSessions.value ?? 0;
  const longSessions = data.current.longSessions.value ?? 0;
  const avgTools = data.current.avgToolCallsPerPrompt.value ?? 0;
  const switches = data.current.projectSwitches.value ?? 0;
  const avgSessionsPerActiveDay = activeDays > 0 ? totalSessions / activeDays : 0;

  // Strictly separate HUMAN prompt schedule (ONLY `prompts`) from AI background turns (ONLY `turns`).
  const {
    totalPrompts,
    totalTurns,
    nightPromptSharePct,
    aiNightTurnSharePct,
  } = useMemo(() => {
    let tp = 0;
    let np = 0;
    let tt = 0;
    let nt = 0;
    for (const c of data.hourWeekdayMatrix) {
      tp += c.prompts;
      tt += c.turns;
      if (c.hour >= 19 || c.hour <= 2) {
        np += c.prompts;
        nt += c.turns;
      }
    }
    return {
      totalPrompts: tp,
      totalTurns: tt,
      nightPromptSharePct: tp > 0 ? (np / tp) * 100 : null,
      aiNightTurnSharePct: tt > 0 ? (nt / tt) * 100 : null,
    };
  }, [data.hourWeekdayMatrix]);

  const descriptiveTags = useMemo<ViewLeadTag[]>(() => {
    if (!hasSessions) return [];
    const tags: ViewLeadTag[] = [];
    if (nightPromptSharePct !== null && nightPromptSharePct >= 45) {
      tags.push({
        label: '夜间发指令型',
        basis: `19:00–03:00 占比 ${nightPromptSharePct.toFixed(0)}%`,
        tone: 'accent',
      });
    }
    if (
      nightPromptSharePct !== null &&
      aiNightTurnSharePct !== null &&
      aiNightTurnSharePct - nightPromptSharePct >= 15
    ) {
      tags.push({
        label: 'AI 夜间续跑',
        basis: `AI 夜间 ${aiNightTurnSharePct.toFixed(0)}% vs 指令 ${nightPromptSharePct.toFixed(0)}%`,
        tone: 'warn',
      });
    }
    if (avgTools >= 10) {
      tags.push({
        label: '多工具协作型',
        basis: `平均 ${avgTools.toFixed(1)} 次/指令`,
        tone: 'ok',
      });
    }
    if (switches >= 10) {
      tags.push({
        label: '多项目切换型',
        basis: `切换 ${formatExactInt(switches)} 次`,
        tone: 'warn',
      });
    }
    const lenTotal = shortSessions + longSessions;
    if (lenTotal > 0 && (longSessions / lenTotal) * 100 >= 40) {
      tags.push({
        label: '长会话偏好',
        basis: `长会话占比 ${((longSessions / lenTotal) * 100).toFixed(0)}%`,
        tone: 'muted',
      });
    }
    return tags;
  }, [aiNightTurnSharePct, avgTools, hasSessions, longSessions, nightPromptSharePct, shortSessions, switches]);

  const calendarOption = useMemo(() => {
    const pts = data.calendar90d.map((p) => {
      const val =
        calMetric === 'tokens' ? p.totalTokens : calMetric === 'sessions' ? p.sessions : p.prompts;
      return [p.day, val];
    });
    const maxVal = pts.reduce((m, [, v]) => Math.max(m, Number(v)), 1);
    const startDay = data.calendar90d[0]?.day;
    const endDay = data.calendar90d[data.calendar90d.length - 1]?.day;

    return {
      tooltip: {
        backgroundColor: palette.surface,
        borderColor: palette.border,
        textStyle: { color: palette.fg, fontSize: 12 },
        formatter: (params: { value: [string, number] }) => {
          const [d, v] = params.value;
          const valText =
            calMetric === 'tokens' ? `${formatTokensSafe(v)} Token` : formatExactInt(v);
          return `${d}<br/><b>${valText}</b>`;
        },
      },
      visualMap: {
        min: 0,
        max: maxVal,
        show: false,
        inRange: {
          color: palette.isDark
            ? ['#1a2636', '#1e4675', '#2b6cb0', '#4f9ef8', '#83c5ff']
            : ['#eef3f8', '#c6e0f5', '#7cb7e8', '#3388d0', '#165a96'],
        },
      },
      calendar: {
        top: 24,
        left: 34,
        right: 16,
        bottom: 12,
        cellSize: ['auto', 15],
        range: startDay && endDay ? [startDay, endDay] : undefined,
        splitLine: { show: false },
        itemStyle: { borderWidth: 2, borderColor: palette.surface },
        dayLabel: { nameMap: ['日', '一', '二', '三', '四', '五', '六'], color: palette.fg3, fontSize: 10 },
        monthLabel: { color: palette.fg2, fontSize: 10.5 },
        yearLabel: { show: false },
      },
      series: [{ type: 'heatmap', coordinateSystem: 'calendar', data: pts }],
    };
  }, [calMetric, data.calendar90d, palette]);

  const heatmapHasData = rhythmMode === 'human' ? totalPrompts > 0 : totalTurns > 0;

  const heatmapOption = useMemo(() => {
    const mat: Array<[number, number, number]> = [];
    let maxVal = 0;
    for (const c of data.hourWeekdayMatrix) {
      const val = rhythmMode === 'human' ? c.prompts : c.turns;
      if (val > maxVal) maxVal = val;
      mat.push([c.hour, c.weekday, val]);
    }
    return {
      tooltip: {
        position: 'top',
        backgroundColor: palette.surface,
        borderColor: palette.border,
        textStyle: { color: palette.fg, fontSize: 12 },
        formatter: (params: { value: [number, number, number] }) => {
          const [h, wd, v] = params.value;
          const unit = rhythmMode === 'human' ? '条用户指令' : '轮 AI 运行';
          return `${WEEKDAYS[wd] ?? wd} ${String(h).padStart(2, '0')}:00<br/><b>${formatExactInt(v)}</b> ${unit}`;
        },
      },
      grid: { left: 44, right: 16, top: 10, bottom: 26 },
      xAxis: {
        type: 'category',
        data: Array.from({ length: 24 }, (_, h) => `${h}`),
        splitArea: { show: true },
        axisLabel: { color: palette.fg3, fontSize: 10 },
      },
      yAxis: {
        type: 'category',
        data: WEEKDAYS,
        splitArea: { show: true },
        axisLabel: { color: palette.fg2, fontSize: 10.5 },
      },
      visualMap: {
        min: 0,
        max: Math.max(1, maxVal),
        show: false,
        inRange: {
          color: palette.isDark
            ? ['#1a2636', '#1e4675', '#2b6cb0', '#4f9ef8', '#5cd688']
            : ['#eef3f8', '#c6e0f5', '#7cb7e8', '#3388d0', '#1b7f3e'],
        },
      },
      series: [{ type: 'heatmap', data: mat }],
    };
  }, [data.hourWeekdayMatrix, palette, rhythmMode]);

  const weekdayPrompts = data.weekdayPrompts ?? data.weekdaySessions;
  const weekendPrompts = data.weekendPrompts ?? data.weekendSessions;
  const weekdayTotal = weekdayPrompts + weekendPrompts;
  const weekdayPct = weekdayTotal > 0 ? (weekdayPrompts / weekdayTotal) * 100 : 0;
  const lenTotal = shortSessions + longSessions;
  const shortPct = lenTotal > 0 ? (shortSessions / lenTotal) * 100 : 0;
  const isSub90 = data.rangeDays !== 90;

  return (
    <div className="oc-tab-stack">
      <ViewLeadBanner
        eyebrow={`${data.windowStartDay} 至 ${data.windowEndDay} · 行为与习惯`}
        headline={
          !hasSessions
            ? `近 ${data.rangeDays} 天内暂无作息与行为记录`
            : nightPromptSharePct !== null
              ? `你的夜间发指令占比 ${nightPromptSharePct.toFixed(0)}%${aiNightTurnSharePct !== null && aiNightTurnSharePct - nightPromptSharePct >= 15 ? `，AI 夜间运行轮次占比 ${aiNightTurnSharePct.toFixed(0)}%` : ''}`
              : `本期未记录用户发指令时段，AI 夜间运行约占 ${(aiNightTurnSharePct ?? 0).toFixed(0)}% 轮次`
        }
        note={
          hasSessions
            ? `严格区分「你的发指令作息」与「AI 后台运行轮次」，避免后台任务污染人类作息结论。${isSub90 ? `注：连续活跃天数与下方活跃日历统一按近 90 天窗口计算。` : ''}`
            : '当前范围无可用记录，可切换其他时间范围或对象查看。'
        }
        tags={descriptiveTags}
        aside={<DataFidelityBadge fidelity={data.dataFidelity} />}
      />

      <section className="oc-kpi-primary-grid" aria-label="行为与习惯核心指标">
        <MetricKpiCard
          label={isSub90 ? '连续活跃天数（近 90 天）' : '连续活跃天数'}
          metric={{
            value: hasSessions ? data.currentStreakDays : null,
            credibility: 'computed',
            state: hasSessions ? 'ok' : 'missing_data',
            note: hasSessions
              ? `近 90 天最长连击 ${formatExactInt(data.longestStreakDays)} 天`
              : '暂无记录',
          }}
          format="days"
        />
        <MetricKpiCard
          label="工作日发指令占比"
          metric={{
            value: weekdayTotal > 0 ? weekdayPct : null,
            credibility: 'computed',
            state: weekdayTotal > 0 ? 'ok' : 'missing_data',
            note:
              weekdayTotal > 0
                ? `工作日 ${formatExactInt(weekdayPrompts)} 条 · 周末 ${formatExactInt(weekendPrompts)} 条`
                : '当前范围未记录用户指令',
          }}
          format="pct"
        />
        <MetricKpiCard
          label="涉及项目 / 切换"
          metric={data.current.distinctProjects}
          format="count"
          subText={hasSessions ? `项目切换 ${formatExactInt(switches)} 次` : undefined}
        />
        <MetricKpiCard
          label="同时活跃 Agent（估算）"
          metric={data.current.maxConcurrentAgents}
          format="count"
          subText={
            hasSessions && data.current.concurrentAgentMinutes.value !== null
              ? `重叠活跃约 ${formatExactInt(data.current.concurrentAgentMinutes.value)} 分钟`
              : '基于会话时间重叠估算'
          }
        />
      </section>

      <section className="dt-group oc-card">
        <div className="oc-card-head">
          <div className="oc-card-head-left">
            <span className="oc-card-title">90 天活跃日历</span>
            <Eli5Tip text="固定显示最近 90 天每天的使用量。" />
          </div>
          <div className="dt-segmented" role="tablist" aria-label="日历指标">
            {(
              [
                { id: 'tokens', label: 'Token' },
                { id: 'sessions', label: '会话' },
                { id: 'prompts', label: '指令' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                className={`dt-seg-btn${calMetric === opt.id ? ' is-active' : ''}`}
                onClick={() => setCalMetric(opt.id)}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
        {data.calendar90d.length === 0 ? (
          <div className="oc-empty-inline">暂无 90 天日历记录</div>
        ) : (
          <EChartBox option={calendarOption} height={158} ariaLabel="90天活跃日历热力图" />
        )}
      </section>

      <section className="dt-group oc-card">
        <div className="oc-card-head">
          <div className="oc-card-head-left">
            <span className="oc-card-title">24 小时 × 星期活跃热力图</span>
            <Eli5Tip text="默认看你什么时候发指令，切换后可看 AI 什么时候在运行。" />
          </div>
          <div className="dt-segmented" role="tablist" aria-label="作息口径切换">
            <button
              type="button"
              className={`dt-seg-btn${rhythmMode === 'human' ? ' is-active' : ''}`}
              onClick={() => setRhythmMode('human')}
            >
              我的发指令作息
            </button>
            <button
              type="button"
              className={`dt-seg-btn${rhythmMode === 'ai' ? ' is-active' : ''}`}
              onClick={() => setRhythmMode('ai')}
            >
              AI 后台运行分布
            </button>
          </div>
        </div>
        {!heatmapHasData ? (
          <div className="oc-empty-inline oc-empty-chart">
            {rhythmMode === 'human'
              ? '这段时间没有指令记录，可切换查看 AI 运行时间。'
              : '当前时段暂无 AI 运行轮次记录'}
          </div>
        ) : (
          <EChartBox option={heatmapOption} height={240} ariaLabel="24小时乘星期热力图" />
        )}
        {nightPromptSharePct !== null &&
          aiNightTurnSharePct !== null &&
          aiNightTurnSharePct - nightPromptSharePct >= 15 && (
            <div className="oc-rhythm-callout">
              夜间（19:00–03:00）发出的指令占{' '}
              <strong>{nightPromptSharePct.toFixed(1)}%</strong>，AI 夜间运行的轮次占{' '}
              <strong>{aiNightTurnSharePct.toFixed(1)}%</strong>。
            </div>
          )}
      </section>

      <section className="dt-group oc-kpi-secondary-strip" aria-label="节奏细分指标">
        <div className="oc-sec-cell is-static">
          <div className="oc-sec-top">
            <span className="oc-kpi-label">短会话（≤14 轮）</span>
            <MetricCredibilityBadge credibility={data.current.shortSessions.credibility} />
          </div>
          <div className={`oc-sec-val${hasSessions ? '' : ' is-muted'}`}>
            {hasSessions ? formatExactInt(shortSessions) : '—'}
          </div>
          <span className="oc-sec-sub">
            {lenTotal > 0 ? `占比 ${formatPctSafe(shortPct, 0)}` : '暂无记录'}
          </span>
        </div>
        <div className="oc-sec-cell is-static">
          <div className="oc-sec-top">
            <span className="oc-kpi-label">长会话（&gt;14 轮）</span>
            <MetricCredibilityBadge credibility={data.current.longSessions.credibility} />
          </div>
          <div className={`oc-sec-val${hasSessions ? '' : ' is-muted'}`}>
            {hasSessions ? formatExactInt(longSessions) : '—'}
          </div>
          <span className="oc-sec-sub">
            {lenTotal > 0 ? `占比 ${formatPctSafe(100 - shortPct, 0)}` : '暂无记录'}
          </span>
        </div>
        <div className="oc-sec-cell is-static">
          <div className="oc-sec-top">
            <span className="oc-kpi-label">估算活跃时长</span>
            <MetricCredibilityBadge credibility={data.current.activeDurationMs.credibility} />
          </div>
          <div className={`oc-sec-val${hasSessions ? '' : ' is-muted'}`}>
            {hasSessions && data.current.activeDurationMs.value !== null
              ? formatDurationMsSafe(data.current.activeDurationMs.value)
              : '—'}
          </div>
          <span className="oc-sec-sub">按 15 分钟空闲阈值切片</span>
        </div>
        <div className="oc-sec-cell is-static">
          <div className="oc-sec-top">
            <span className="oc-kpi-label">活跃日均会话</span>
            <MetricCredibilityBadge credibility="computed" />
          </div>
          <div className={`oc-sec-val${hasSessions ? '' : ' is-muted'}`}>
            {hasSessions ? avgSessionsPerActiveDay.toFixed(1) : '—'}
          </div>
          <span className="oc-sec-sub">
            {hasSessions ? `共 ${formatExactInt(activeDays)} 个活跃日` : '暂无记录'}
          </span>
        </div>
      </section>
    </div>
  );
}
