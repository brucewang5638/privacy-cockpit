import { useMemo } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Sparkles,
} from 'lucide-react';
import { EChartBox, type ChartPalette } from '../charts/EChartBox';
import { Eli5Tip } from '../common/Eli5Tip';
import { formatUsd } from '../../services/sessionAnalyticsService';
import {
  PILLAR_META,
  type ObjectProfileSnapshot,
  type PillarId,
  type ProfileTabId,
} from '../../services/objectProfilingService';

interface OverviewProfileTabProps {
  profile: ObjectProfileSnapshot;
  palette: ChartPalette;
  onSelectTab: (tab: ProfileTabId) => void;
}

const PILLAR_ORDER: PillarId[] = ['resource', 'productivity', 'behavior', 'diagnosis'];

export function OverviewProfileTab({
  profile,
  palette,
  onSelectTab,
}: OverviewProfileTabProps) {
  const radarOption = useMemo(() => {
    const dims = profile.dimensions12;
    return {
      tooltip: {
        trigger: 'item',
        backgroundColor: palette.surface,
        borderColor: palette.border,
        textStyle: { color: palette.fg, fontSize: 12 },
      },
      radar: {
        radius: '67%',
        center: ['50%', '52%'],
        splitNumber: 4,
        axisName: {
          color: palette.fg2,
          fontSize: 11,
        },
        splitLine: { lineStyle: { color: palette.border } },
        splitArea: { areaStyle: { color: ['transparent'] } },
        axisLine: { lineStyle: { color: palette.border } },
        indicator: dims.map((d) => ({ name: d.name, max: 100 })),
      },
      series: [
        {
          type: 'radar',
          data: [
            {
              name: profile.scopeLabel,
              value: dims.map((d) => d.score),
              areaStyle: { color: palette.accent, opacity: 0.2 },
              lineStyle: { color: palette.accent, width: 2 },
              itemStyle: { color: palette.accent },
              symbolSize: 5,
            },
          ],
        },
      ],
    };
  }, [palette, profile.dimensions12, profile.scopeLabel]);

  return (
    <div className="oc-tab-stack">
      {/* First Layer: Persona Identity Card */}
      <section className="dt-group oc-hero-card">
        <div className="oc-hero-left">
          <span className="oc-eyebrow">你的 AI 协作名片</span>
          <div className="oc-hero-title-row">
            <h2 className="oc-hero-title">{profile.habitPersonality.personalityTitle}</h2>
            <span className="oc-badge is-accent">{profile.intensity.levelBadge}</span>
          </div>
          <p className="oc-hero-sub">{profile.habitPersonality.personalitySubtitle}</p>
        </div>

        <div className="oc-hero-stats">
          <button type="button" className="oc-mini-kpi" onClick={() => onSelectTab('value')}>
            <span className="oc-mini-label">订阅回本估算</span>
            <span className="oc-mini-val">{profile.valueCost.paybackMultiple}x</span>
            <span className="oc-mini-sub">等价 {formatUsd(profile.valueCost.apiEquivalentUsd)}</span>
          </button>
          <button type="button" className="oc-mini-kpi" onClick={() => onSelectTab('work')}>
            <span className="oc-mini-label">关联提交成果</span>
            <span className="oc-mini-val">{profile.workOutcome.commitsLinked}</span>
            <span className="oc-mini-sub">{profile.workOutcome.projectsCount} 个项目</span>
          </button>
          <button type="button" className="oc-mini-kpi" onClick={() => onSelectTab('growth')}>
            <span className="oc-mini-label">连续活跃连击</span>
            <span className="oc-mini-val">{profile.intensity.currentStreak} 天</span>
            <span className="oc-mini-sub">日均 {profile.intensity.dailyPrompts} 次指令</span>
          </button>
          <button type="button" className="oc-mini-kpi" onClick={() => onSelectTab('diagnosis')}>
            <span className="oc-mini-label">待关注疑似异常</span>
            <span className="oc-mini-val" style={{ color: 'var(--dt-warn)' }}>
              {profile.diagnosisOptimize.anomalies.length} 处
            </span>
            <span className="oc-mini-sub">{profile.diagnosisOptimize.opportunities.length} 条优化建议</span>
          </button>
        </div>
      </section>

      {/* Core Findings: Understand / Remind / Help */}
      <section className="oc-finding-grid" aria-label="核心画像结论">
        {profile.coreFindings.map((f) => (
          <button
            key={f.id}
            type="button"
            className={`dt-group oc-finding-card is-${f.tone}`}
            onClick={() => onSelectTab(f.targetTab)}
          >
            <div className="oc-finding-head">
              {f.tone === 'ok' ? (
                <CheckCircle2 size={14} className="oc-f-icon" />
              ) : f.tone === 'warn' ? (
                <AlertTriangle size={14} className="oc-f-icon" />
              ) : (
                <Sparkles size={14} className="oc-f-icon" />
              )}
              <span className="oc-finding-tag">{f.label}</span>
              <ArrowRight size={13} className="oc-finding-arrow" />
            </div>
            <div className="oc-finding-title">{f.title}</div>
            <p className="oc-finding-detail">{f.detail}</p>
          </button>
        ))}
      </section>

      {/* Second & Third Layer: 12-Dimension Panorama */}
      <section className="oc-two-col">
        <div className="dt-group oc-card">
          <div className="oc-card-head">
            <div className="oc-card-head-left">
              <span className="oc-card-title">12 维对象刻画全景</span>
              <Eli5Tip text="覆盖「资源与价值、工作与生产力、行为与成长、诊断与决策」四大支柱，每个角都可以从右侧清单直达深度证据。" />
            </div>
            <span className="oc-card-meta">我是谁 · 做什么 · 做得怎样</span>
          </div>
          <EChartBox option={radarOption} height={310} ariaLabel="12 维对象刻画雷达图" />
        </div>

        <div className="dt-group oc-card">
          <div className="oc-card-head">
            <span className="oc-card-title">四大支柱 · 12 个维度直达</span>
            <span className="oc-card-meta">点击任意维度查看依据</span>
          </div>
          <div className="oc-pillar-grid">
            {PILLAR_ORDER.map((pillarId) => {
              const meta = PILLAR_META[pillarId];
              const items = profile.dimensions12.filter((d) => d.pillar === pillarId);
              return (
                <div key={pillarId} className="oc-pillar-box">
                  <div className="oc-pillar-head">
                    <span className="oc-pillar-dot" style={{ background: meta.color }} />
                    <span>{meta.label}</span>
                  </div>
                  <div className="oc-dim-list">
                    {items.map((dim) => (
                      <button
                        key={dim.id}
                        type="button"
                        className="oc-dim-row"
                        onClick={() => onSelectTab(dim.targetTab)}
                      >
                        <span className="oc-dim-name">{dim.name}</span>
                        <span className="oc-dim-headline">{dim.headline}</span>
                        <span className="oc-dim-score" style={{ color: dim.color }}>
                          {dim.score}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </section>
    </div>
  );
}
