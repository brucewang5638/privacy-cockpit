import { useMemo } from 'react';
import {
  FilePenLine,
  Files,
  FlaskConical,
  FolderOpen,
  GitCommitHorizontal,
  Terminal,
} from 'lucide-react';
import { EChartBox, type ChartPalette } from '../charts/EChartBox';
import { Eli5Tip } from '../common/Eli5Tip';
import { renderPlatformIcon } from '../../utils/platformMeta';
import { formatUsd } from '../../services/sessionAnalyticsService';
import type { ObjectProfileSnapshot } from '../../services/objectProfilingService';

interface WorkOutcomeTabProps {
  profile: ObjectProfileSnapshot;
  palette: ChartPalette;
}

export function WorkOutcomeTab({ profile, palette }: WorkOutcomeTabProps) {
  const { workOutcome } = profile;

  const domainBarOption = useMemo(() => {
    const items = [...workOutcome.domains].reverse();
    return {
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        backgroundColor: palette.surface,
        borderColor: palette.border,
        textStyle: { color: palette.fg, fontSize: 12 },
      },
      grid: { left: 100, right: 54, top: 10, bottom: 18 },
      xAxis: {
        type: 'value',
        max: 60,
        splitLine: { lineStyle: { color: palette.border, type: 'dashed' } },
        axisLabel: { color: palette.fg3, fontSize: 10, formatter: '{value}%' },
      },
      yAxis: {
        type: 'category',
        data: items.map((x) => x.name),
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
          itemStyle: { color: '#3783df', borderRadius: 4 },
          data: items.map((x) => x.sharePct),
          label: {
            show: true,
            position: 'right',
            color: palette.fg2,
            fontSize: 10.5,
            formatter: (p: { dataIndex: number }) => {
              const row = items[p.dataIndex];
              return row ? `${row.sharePct}% (${row.trend})` : '';
            },
          },
        },
      ],
    };
  }, [palette, workOutcome.domains]);

  const statTiles = [
    { label: '参与项目', value: workOutcome.projectsCount.toLocaleString(), icon: <FolderOpen size={16} />, color: '#3b82f6' },
    { label: '修改文件', value: workOutcome.filesModified.toLocaleString(), icon: <FilePenLine size={16} />, color: '#16a34a' },
    { label: '执行命令', value: workOutcome.commandsRun.toLocaleString(), icon: <Terminal size={16} />, color: '#8b5cf6' },
    { label: '运行测试', value: workOutcome.testsRun.toLocaleString(), icon: <FlaskConical size={16} />, color: '#dc9238' },
    { label: '关联提交', value: workOutcome.commitsLinked.toLocaleString(), icon: <GitCommitHorizontal size={16} />, color: '#0891b2' },
    { label: '生成文档', value: workOutcome.docsGenerated.toLocaleString(), icon: <Files size={16} />, color: '#db6d85' },
  ];

  return (
    <div className="oc-tab-stack">
      {/* AI Work Monthly Report + Diff Bar */}
      <section className="dt-group oc-card">
        <div className="oc-card-head">
          <div className="oc-card-head-left">
            <span className="oc-card-title">你的 AI 工作成果报告</span>
            <Eli5Tip text="相比冰冷的 Token 数字，这里把协作翻译成项目、文件、测试、提交与代码增删。" />
          </div>
          <span className="oc-card-meta">近 {profile.rangeDays} 天汇总</span>
        </div>

        <div className="oc-work-tiles">
          {statTiles.map((tile) => (
            <div key={tile.label} className="oc-work-tile">
              <span className="oc-work-tile-icon" style={{ color: tile.color }}>{tile.icon}</span>
              <span className="oc-work-tile-val">{tile.value}</span>
              <span className="oc-work-tile-lbl">{tile.label}</span>
            </div>
          ))}
        </div>

        <div className="oc-diff-wrap">
          <div className="oc-diff-head">
            <span className="oc-card-title" style={{ fontSize: 12 }}>代码变更规模</span>
            <div className="oc-diff-nums">
              <span style={{ color: 'var(--dt-ok)' }}>+{workOutcome.linesAdded.toLocaleString()} 行</span>
              <span style={{ color: 'var(--dt-err)' }}>−{workOutcome.linesDeleted.toLocaleString()} 行</span>
            </div>
          </div>
          <div className="oc-diff-bar" role="img" aria-label="代码增删比例条">
            <div className="oc-diff-add" style={{ width: `${workOutcome.addedSharePct}%` }} />
            <div className="oc-diff-del" />
          </div>
        </div>
      </section>

      {/* Funnel + Domain Preferences */}
      <section className="oc-two-col">
        <div className="dt-group oc-card">
          <div className="oc-card-head">
            <span className="oc-card-title">活动 → 产出 → 验收结果</span>
            <Eli5Tip text="改文件只是过程活动，产生提交才是产出，验收通过才算真正结果。" />
          </div>
          <div className="oc-funnel">
            <div className="oc-funnel-step">
              <span className="oc-funnel-lbl">1. 工作活动（修改文件）</span>
              <strong className="oc-funnel-val">{workOutcome.funnel.activityFiles.toLocaleString()}</strong>
            </div>
            <div className="oc-funnel-step">
              <span className="oc-funnel-lbl">2. 实际产出（有效提交）</span>
              <strong className="oc-funnel-val">{workOutcome.funnel.outputCommits.toLocaleString()}</strong>
            </div>
            <div className="oc-funnel-step">
              <span className="oc-funnel-lbl">3. 最终结果（验收通过任务）</span>
              <strong className="oc-funnel-val" style={{ color: 'var(--dt-ok)' }}>
                {workOutcome.funnel.verifiedTasks}
              </strong>
            </div>
          </div>
          <p className="oc-body-text">
            撤销回滚率约 <b>{workOutcome.funnel.revertedRatePct}%</b>，纯讨论未落代码占比约 <b>{workOutcome.funnel.discussOnlyPct}%</b>。
          </p>
        </div>

        <div className="dt-group oc-card">
          <div className="oc-card-head">
            <span className="oc-card-title">任务领域偏好</span>
          </div>
          {workOutcome.domains.length > 0 ? (
            <>
              <EChartBox option={domainBarOption} height={198} ariaLabel="任务领域偏好图" />
              <p className="oc-body-text">{workOutcome.focusShiftSummary}</p>
            </>
          ) : (
            <p className="oc-body-text" style={{ padding: '16px 0' }}>
              暂未采集到任务领域分类数据。
            </p>
          )}
        </div>
      </section>

      {/* Cross-Agent Task Attribution */}
      <section className="dt-group">
        <div className="oc-card-head oc-pad-head">
          <div className="oc-card-head-left">
            <span className="oc-card-title">
              {profile.scopeKind === 'all'
                ? '跨 Agent「任务」归并视图'
                : `${profile.scopeLabel} · 关联任务视图`}
            </span>
            <Eli5Tip text="一件事往往横跨多个 Agent 与会话（如规划→编码→审查）。这里把它们串回同一件事，算出真实总投入。" />
          </div>
          <span className="oc-card-meta">{workOutcome.tasks.length} 个关联任务</span>
        </div>

        {workOutcome.tasks.length === 0 ? (
          <p className="oc-body-text" style={{ padding: '12px 16px' }}>
            暂未采集到跨 Agent 任务归并记录。
          </p>
        ) : (
        <div className="oc-task-list">
          {workOutcome.tasks.map((tk) => {
            const tone = tk.outcome === '已验收' ? 'ok' : tk.outcome === '进行中' ? 'accent' : 'warn';
            return (
              <div key={tk.id} className="oc-task-card">
                <div className="oc-task-top">
                  <div className="oc-task-title-wrap">
                    <span className="oc-task-title">{tk.title}</span>
                    <span className="dt-tag">{tk.project}</span>
                    <span className={`oc-pill is-${tone}`}>{tk.outcome}</span>
                  </div>
                  <div className="oc-task-meta">
                    <span>{tk.sessionsCount} 会话</span>
                    <span>{tk.totalHours}h</span>
                    <span>{formatUsd(tk.estimatedUsd)}</span>
                    <span>干预 {tk.interventions} 次</span>
                  </div>
                </div>

                <div className="oc-task-agents">
                  {tk.agents.map((aid) => (
                    <span key={aid} className="oc-agent-chip">
                      {renderPlatformIcon(aid, 13)}
                    </span>
                  ))}
                  <div className="oc-task-steps">
                    {tk.steps.map((st, idx) => (
                      <span key={st.agentLabel + st.role} className="oc-task-step">
                        {idx > 0 && <span className="oc-step-arrow">→</span>}
                        <b>{st.agentLabel}</b>·{st.role}
                      </span>
                    ))}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
        )}
      </section>
    </div>
  );
}
