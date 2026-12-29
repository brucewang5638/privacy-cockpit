import { useMemo } from 'react';
import { CodeXml, Network, Palette } from 'lucide-react';
import { EChartBox, type ChartPalette } from '../charts/EChartBox';
import { Eli5Tip } from '../common/Eli5Tip';
import type { ObjectProfileSnapshot } from '../../services/objectProfilingService';

interface CollabEfficiencyTabProps {
  profile: ObjectProfileSnapshot;
  palette: ChartPalette;
}

export function CollabEfficiencyTab({ profile, palette }: CollabEfficiencyTabProps) {
  const { collabEfficiency } = profile;

  const matrixOption = useMemo(() => {
    const cols = collabEfficiency.divisionColumns;
    const rows = collabEfficiency.divisionMatrix;
    const data: Array<[number, number, number]> = [];
    rows.forEach((row, rIdx) => {
      row.values.forEach((val, cIdx) => {
        data.push([cIdx, rIdx, val]);
      });
    });

    const empty = palette.isDark ? 'rgba(55,131,223,0.12)' : 'rgba(57,128,217,0.08)';
    return {
      tooltip: {
        position: 'top',
        backgroundColor: palette.surface,
        borderColor: palette.border,
        textStyle: { color: palette.fg, fontSize: 12 },
        formatter: (param: { value: [number, number, number] }) => {
          const [c, r, val] = param.value;
          return `<b>${rows[r]?.taskType}</b> · ${cols[c]}<br/>承担会话占比：<b>${val}%</b>`;
        },
      },
      grid: { left: 68, right: 12, top: 28, bottom: 10 },
      xAxis: {
        type: 'category',
        position: 'top',
        data: cols,
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { color: palette.fg, fontSize: 11.5, fontWeight: 500 },
      },
      yAxis: {
        type: 'category',
        data: rows.map((r) => r.taskType),
        inverse: true,
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { color: palette.fg2, fontSize: 11 },
      },
      visualMap: {
        show: false,
        min: 0,
        max: 65,
        inRange: {
          color: palette.isDark
            ? [empty, '#1e3a5f', '#2563eb', '#3b82f6']
            : [empty, '#bfdbfe', '#60a5fa', '#2563eb'],
        },
      },
      series: [
        {
          type: 'heatmap',
          data,
          itemStyle: { borderColor: palette.surface, borderWidth: 3, borderRadius: 4 },
          label: {
            show: true,
            fontSize: 11,
            fontWeight: 600,
            color: palette.isDark ? '#f8fafc' : '#0f172a',
            formatter: (param: { value: [number, number, number] }) => `${param.value[2]}%`,
          },
        },
      ],
    };
  }, [collabEfficiency.divisionColumns, collabEfficiency.divisionMatrix, palette]);

  const roleIcons = [<CodeXml key="c" size={16} />, <Network key="n" size={16} />, <Palette key="p" size={16} />];

  return (
    <div className="oc-tab-stack">
      <section className="dt-kpi-strip" aria-label="协作效率核心指标">
        <div className="dt-kpi-cell">
          <span className="dt-kpi-label">单任务人工干预</span>
          <span className="dt-kpi-value">{collabEfficiency.avgInterventionsPerTask} 次</span>
          <span className="dt-kpi-sub">数值越低代表越让你省心</span>
        </div>
        <div className="dt-kpi-cell">
          <span className="dt-kpi-label">首次验收通过率</span>
          <span className="dt-kpi-value">{collabEfficiency.firstPassRatePct}%</span>
          <span className="dt-kpi-sub">返工率约 {collabEfficiency.reworkRatePct}%</span>
        </div>
        <div className="dt-kpi-cell">
          <span className="dt-kpi-label">单指令自主步数</span>
          <span className="dt-kpi-value">{collabEfficiency.avgToolCallsPerPrompt}</span>
          <span className="dt-kpi-sub">均连续自主工作 {collabEfficiency.avgAutonomousMinutes} 分钟</span>
        </div>
        <div className="dt-kpi-cell">
          <span className="dt-kpi-label">失败后自主恢复率</span>
          <span className="dt-kpi-value">{collabEfficiency.selfRecoveryRatePct}%</span>
          <span className="dt-kpi-sub">无需人工介入自行修好报错</span>
        </div>
      </section>

      <section className="oc-two-col">
        {/* Which AI is most worry-free */}
        <div className="dt-group oc-card">
          <div className="oc-card-head">
            <div className="oc-card-head-left">
              <span className="oc-card-title">哪个 AI 最让你省心？</span>
              <Eli5Tip text="统计同类有明确验收结果的任务中，平均需要你出手纠正几次。条越短、次数越少，说明越省心。" />
            </div>
            <span className="oc-card-meta">平均人工干预次数</span>
          </div>

          {collabEfficiency.aiWorryFree.length === 0 ? (
            <p className="oc-body-text" style={{ padding: '16px 0' }}>
              暂未采集到跨 Agent 验收与人工干预数据，本页不展示模拟排名。
            </p>
          ) : (
            <div className="oc-worry-list">
              {collabEfficiency.aiWorryFree.map((row) => (
                <div key={row.platformId} className="oc-worry-item">
                  <div className="oc-worry-top">
                    <span className="oc-worry-name">{row.name}</span>
                    <span className="oc-worry-meta">
                      样本 {row.sampleSize} · 首通 {row.firstPassPct}%
                    </span>
                    <strong className="oc-worry-val">{row.avgInterventions} 次</strong>
                  </div>
                  <div className="oc-worry-track">
                    <div
                      className="oc-worry-fill"
                      style={{
                        width: `${Math.min(100, (row.avgInterventions / 5) * 100)}%`,
                        background: row.color,
                      }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* AI Division Map */}
        <div className="dt-group oc-card">
          <div className="oc-card-head">
            <div className="oc-card-head-left">
              <span className="oc-card-title">你的 AI 分工地图</span>
              <Eli5Tip text="横轴是不同平台 Agent，纵轴是任务类型。色块越深说明这类活最依赖它。" />
            </div>
            <span className="oc-card-meta">Agent × 任务交叉占比</span>
          </div>
          {collabEfficiency.divisionMatrix.length > 0 ? (
            <>
              <EChartBox option={matrixOption} height={246} ariaLabel="AI 分工地图矩阵" />
              <div className="oc-role-list">
                {collabEfficiency.divisionRoles.map((r, i) => (
                  <div key={r.role} className="oc-role-row">
                    <span className="oc-role-icon" style={{ color: r.color }}>
                      {roleIcons[i % roleIcons.length]}
                    </span>
                    <span className="oc-role-text">
                      <b>{r.role} · {r.agent}</b> — {r.summary}
                    </span>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <p className="oc-body-text" style={{ padding: '16px 0' }}>
              暂未采集到跨 Agent 任务分工记录。
            </p>
          )}
        </div>
      </section>
    </div>
  );
}
