import { useEffect, useMemo, useState } from 'react';
import { EChartBox, type ChartPalette } from '../charts/EChartBox';
import { Eli5Tip } from '../common/Eli5Tip';
import { WEEKDAY_LABELS } from '../../services/sessionAnalyticsService';
import type { ObjectProfileSnapshot } from '../../services/objectProfilingService';

const HOURS_24 = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0'));
const STYLE_OVERRIDE_KEY = 'songsong.profile_style_override.v1';

interface HabitPersonalityTabProps {
  profile: ObjectProfileSnapshot;
  palette: ChartPalette;
  localSemanticEnabled: boolean;
}

export function HabitPersonalityTab({
  profile,
  palette,
  localSemanticEnabled,
}: HabitPersonalityTabProps) {
  const { habitPersonality, deep } = profile;
  const storageKey = `${STYLE_OVERRIDE_KEY}.${profile.scopeKey}`;
  const [selectedTraitId, setSelectedTraitId] = useState<string>(
    habitPersonality.traits[0]?.id ?? 'auth',
  );
  const [pickingStyle, setPickingStyle] = useState(false);
  const [styleOverride, setStyleOverride] = useState<string | null>(() => {
    try {
      return window.localStorage.getItem(storageKey);
    } catch {
      return null;
    }
  });

  useEffect(() => {
    setSelectedTraitId(habitPersonality.traits[0]?.id ?? 'auth');
    setPickingStyle(false);
    try {
      setStyleOverride(window.localStorage.getItem(storageKey));
    } catch {
      setStyleOverride(null);
    }
  }, [habitPersonality.traits, storageKey]);

  const activeStyleTitle = styleOverride ?? habitPersonality.personalityTitle;
  const activeStyleDesc =
    habitPersonality.styleCandidates.find((c) => c.title === activeStyleTitle)?.desc ??
    habitPersonality.personalitySubtitle;

  const selectedTrait =
    habitPersonality.traits.find((t) => t.id === selectedTraitId) ??
    habitPersonality.traits[0];

  const chooseStyle = (title: string | null) => {
    setStyleOverride(title);
    setPickingStyle(false);
    try {
      if (title) window.localStorage.setItem(storageKey, title);
      else window.localStorage.removeItem(storageKey);
    } catch {}
  };

  const isSessionsOnly = profile.dataFidelity === 'sessions_only';
  const hourHeatmapOption = useMemo(() => {
    const cells = deep.hourWeekdayMatrix;
    const maxVal = Math.max(isSessionsOnly ? 3 : 10, ...cells.map((c) => c.value));
    const emptyColor = palette.isDark ? 'rgba(255,255,255,0.05)' : 'rgba(15,23,42,0.05)';
    const colors = palette.isDark
      ? [emptyColor, '#1e3a8a', '#1d4ed8', '#38bdf8', '#fde047']
      : [emptyColor, '#c9dafa', '#91b9f5', '#548fe5', '#245db9'];
    return {
      tooltip: {
        position: 'top',
        backgroundColor: palette.surface,
        borderColor: palette.border,
        textStyle: { color: palette.fg, fontSize: 12 },
        formatter: (param: { value: [number, number, number] }) => {
          const [hr, wd, val] = param.value;
          return isSessionsOnly
            ? `${WEEKDAY_LABELS[wd]} ${String(hr).padStart(2, '0')}:00<br/>活跃会话：<b>${val} 场</b>`
            : `${WEEKDAY_LABELS[wd]} ${String(hr).padStart(2, '0')}:00<br/>活跃强度：<b>${val}K</b> Token`;
        },
      },
      grid: { left: 38, right: 10, top: 14, bottom: 26 },
      xAxis: {
        type: 'category',
        data: HOURS_24,
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { color: palette.fg3, fontSize: 9.5, interval: 2 },
      },
      yAxis: {
        type: 'category',
        data: WEEKDAY_LABELS,
        inverse: true,
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { color: palette.fg2, fontSize: 10.5 },
      },
      visualMap: { show: false, min: 0, max: maxVal, inRange: { color: colors } },
      series: [
        {
          type: 'heatmap',
          data: cells.map((c) => [c.hour, c.weekday, c.value]),
          itemStyle: { borderColor: palette.surface, borderWidth: 1.5, borderRadius: 2 },
        },
      ],
    };
  }, [deep.hourWeekdayMatrix, isSessionsOnly, palette]);

  return (
    <div className="oc-tab-stack">
      <section className="oc-two-col">
        {/* Collaborative Style Spectrum */}
        <div className="dt-group oc-card">
          <div className="oc-card-head">
            <div className="oc-card-head-left">
              <span className="oc-card-title">你的 AI 协作风格</span>
              <Eli5Tip text="仅描述你指挥 AI 的协作行为习惯，不涉及心理学人格诊断。点击任意滑块可查看判定依据。" />
            </div>
            {habitPersonality.styleCandidates.length > 0 && (
              <button
                type="button"
                className="dt-btn-ghost"
                onClick={() => setPickingStyle((v) => !v)}
              >
                {pickingStyle ? '取消' : '纠正标签'}
              </button>
            )}
          </div>

          <div className="oc-style-hero">
            <div className="oc-style-title">{activeStyleTitle}</div>
            <p className="oc-style-sub">{activeStyleDesc}</p>
            {!localSemanticEnabled && (
              <span className="oc-pill is-warn">已关闭本地语义分析 · 仅基于行为频次估算</span>
            )}
          </div>

          {pickingStyle && (
            <div className="oc-style-picker">
              {habitPersonality.styleCandidates.map((cand) => (
                <button
                  key={cand.title}
                  type="button"
                  className={`dt-btn${activeStyleTitle === cand.title ? ' is-selected' : ''}`}
                  onClick={() => chooseStyle(cand.title)}
                >
                  {cand.title}
                </button>
              ))}
              {styleOverride && (
                <button type="button" className="dt-btn-ghost" onClick={() => chooseStyle(null)}>
                  恢复自动推断
                </button>
              )}
            </div>
          )}

          {habitPersonality.traits.length === 0 ? (
            <div className="oc-evidence-box">
              暂未采集到足够的协作行为特征数据，不展示模拟画像滑块。
            </div>
          ) : (
          <div className="oc-trait-list">
            {habitPersonality.traits.map((trait) => {
              const selected = trait.id === selectedTrait?.id;
              const barLeft = Math.min(50, trait.value);
              const barWidth = Math.abs(trait.value - 50);
              return (
                <button
                  key={trait.id}
                  type="button"
                  className={`oc-trait-item${selected ? ' is-selected' : ''}`}
                  onClick={() => setSelectedTraitId(trait.id)}
                >
                  <div className="oc-trait-labels">
                    <span className={trait.value < 50 ? 'oc-trait-strong' : ''}>{trait.left}</span>
                    <span className={trait.value >= 50 ? 'oc-trait-strong' : ''}>{trait.right}</span>
                  </div>
                  <div className="oc-trait-track">
                    <div className="oc-trait-midline" />
                    <div
                      className="oc-trait-fill"
                      style={{ left: `${barLeft}%`, width: `${barWidth}%` }}
                    />
                    <div
                      className="oc-trait-thumb"
                      style={{ left: `${trait.value}%` }}
                    />
                  </div>
                </button>
              );
            })}
          </div>
          )}

          {selectedTrait && (
            <div className="oc-evidence-box">
              <b>判定依据（{selectedTrait.left} ↔ {selectedTrait.right}）：</b>
              <span>{selectedTrait.evidence}</span>
            </div>
          )}
        </div>

        {/* Active Rhythm + Hour Heatmap */}
        <div className="oc-tab-stack" style={{ gap: 14 }}>
          <div className="dt-group oc-card">
            <div className="oc-card-head">
              <div className="oc-card-head-left">
                <span className="oc-card-title">24 小时 × 星期活跃时间</span>
                <Eli5Tip text="注意：最活跃的时间不一定等于最高效的时间，下面分别对比展示。" />
              </div>
              <span className="oc-card-meta">近 90 天作息</span>
            </div>
            <EChartBox option={hourHeatmapOption} height={240} ariaLabel="24 小时乘星期活跃热力图" />

            <div className="oc-rhythm-grid">
              <div className="oc-rhythm-box">
                <span className="oc-mini-label">最活跃时段</span>
                <strong className="oc-rhythm-val">{habitPersonality.peakActiveWindow}</strong>
                <span className="oc-mini-sub">高峰日：{habitPersonality.peakActiveDay}</span>
              </div>
              <div className="oc-rhythm-box">
                <span className="oc-mini-label">最高效时段</span>
                <strong className="oc-rhythm-val" style={{ color: 'var(--dt-ok)' }}>
                  {habitPersonality.peakEfficientWindow}
                </strong>
                <span className="oc-mini-sub">返工最少 · 一次通过高</span>
              </div>
            </div>
          </div>

          <div className="dt-group oc-card">
            <div className="oc-card-head">
              <span className="oc-card-title">工作节奏与专注度</span>
            </div>
            <div className="oc-rhythm-triple">
              <div className="oc-rhythm-box">
                <span className="oc-mini-label">日均切换项目</span>
                <strong className="oc-rhythm-val">{habitPersonality.dailyProjectSwitches} 次</strong>
              </div>
              <div className="oc-rhythm-box">
                <span className="oc-mini-label">
                  {profile.scopeKind === 'all' ? '平均并行 Agent' : '平均并行会话'}
                </span>
                <strong className="oc-rhythm-val">{habitPersonality.parallelAgentsAvg} 个</strong>
              </div>
              <div className="oc-rhythm-box">
                <span className="oc-mini-label">短 / 长任务比</span>
                <strong className="oc-rhythm-val">{habitPersonality.shortVsLongTaskRatio}</strong>
              </div>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
