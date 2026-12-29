import { useEffect, useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronRight, Sparkles } from 'lucide-react';
import { Eli5Tip } from '../common/Eli5Tip';
import type { ObjectProfileSnapshot } from '../../services/objectProfilingService';

interface DiagnosisOptimizeTabProps {
  profile: ObjectProfileSnapshot;
}

export function DiagnosisOptimizeTab({ profile }: DiagnosisOptimizeTabProps) {
  const { featuredAnomaly, anomalies, opportunities } = profile.diagnosisOptimize;
  const [expandedId, setExpandedId] = useState<string | null>(anomalies[0]?.id ?? null);

  useEffect(() => {
    setExpandedId(anomalies[0]?.id ?? null);
  }, [anomalies, profile.scopeKey]);

  return (
    <div className="oc-tab-stack">
      {/* Featured Anomaly Diagnostic Card (only shown when real anomaly evidence exists) */}
      {featuredAnomaly && (
        <section className="dt-group oc-card">
          <div className="oc-card-head">
            <div className="oc-card-head-left">
              <AlertTriangle size={16} style={{ color: 'var(--dt-warn)' }} />
              <span className="oc-card-title">{featuredAnomaly.title}</span>
              <Eli5Tip text="注意区分「疑似异常」与「确认浪费」：复杂问题多试几次也可能合理，这里提供完整证据供你判断。" />
            </div>
            <span className="oc-pill is-warn">疑似异常</span>
          </div>

          <div className="oc-ano-case-title">{featuredAnomaly.caseTitle}</div>

          <div className="oc-intensity-kpis">
            <div className="oc-rhythm-box">
              <span className="oc-mini-label">重复命令</span>
              <strong className="oc-big-num">{featuredAnomaly.repeatCommands} 次</strong>
            </div>
            <div className="oc-rhythm-box">
              <span className="oc-mini-label">相似报错</span>
              <strong className="oc-big-num" style={{ color: 'var(--dt-err)' }}>
                {featuredAnomaly.similarErrors} 次
              </strong>
            </div>
            <div className="oc-rhythm-box">
              <span className="oc-mini-label">持续时间</span>
              <strong className="oc-big-num">{featuredAnomaly.durationMinutes} 分钟</strong>
            </div>
          </div>

          <div className="oc-step-strip-wrap">
            <span className="oc-mini-label">执行过程（共 {featuredAnomaly.steps.length} 轮）</span>
            <div className="oc-step-strip" role="img" aria-label="逐轮执行结果色条">
              {featuredAnomaly.steps.map((st, idx) => (
                <span
                  key={idx}
                  className={`oc-step-cell is-${st}`}
                  title={`第 ${idx + 1} 轮：${st === 'fail' ? '相似失败' : st === 'ok' ? '成功' : '其他结果'}`}
                />
              ))}
            </div>
            <div className="oc-step-legend">
              <span><i className="oc-leg-dot is-fail" /> 相似失败</span>
              <span><i className="oc-leg-dot is-other" /> 其他结果</span>
              <span><i className="oc-leg-dot is-ok" /> 成功</span>
            </div>
          </div>

          <div className="oc-evidence-box">
            <b>优化建议：</b>
            <span>{featuredAnomaly.suggestion}</span>
          </div>
        </section>
      )}

      {/* All Anomalies Evidence List */}
      <section className="dt-group">
        <div className="oc-card-head oc-pad-head">
          <span className="oc-card-title">异常诊断记录（{anomalies.length}）</span>
          <span className="oc-card-meta">仅展示基于真实日志检测到的记录</span>
        </div>
        {anomalies.length === 0 ? (
          <div className="oc-evidence-box" style={{ margin: '12px 16px' }}>
            暂未检测到异常记录。
          </div>
        ) : (
        <div className="oc-ano-list">
          {anomalies.map((ano) => {
            const open = expandedId === ano.id;
            const tone = ano.severity === 'err' ? 'err' : ano.severity === 'warn' ? 'warn' : 'accent';
            return (
              <div key={ano.id} className="oc-ano-item">
                <button
                  type="button"
                  className="oc-ano-btn"
                  onClick={() => setExpandedId(open ? null : ano.id)}
                >
                  {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                  <span className={`oc-pill is-${tone}`}>{ano.type}</span>
                  <span className="oc-ano-title">{ano.title}</span>
                  <span className="oc-ano-target">{ano.target}</span>
                </button>
                {open && (
                  <div className="oc-ano-detail">
                    <p><b>现象：</b>{ano.summary}</p>
                    <p><b>证据：</b>{ano.evidence}</p>
                    <p><b>建议：</b>{ano.suggestion}</p>
                  </div>
                )}
              </div>
            );
          })}
        </div>
        )}
      </section>

      {/* Optimization Opportunity Cards */}
      {opportunities.length > 0 && (
        <section className="oc-opp-section">
          <div className="oc-card-head">
            <div className="oc-card-head-left">
              <Sparkles size={15} style={{ color: 'var(--dt-accent)' }} />
              <span className="oc-card-title">优化潜力机会</span>
            </div>
            <span className="oc-card-meta">松松个人 AI 使用顾问</span>
          </div>
          <div className="oc-opp-grid">
            {opportunities.map((opp) => (
              <div key={opp.id} className="dt-group oc-opp-card">
                <div className="oc-opp-head">
                  <span className="oc-pill is-accent">{opp.category}</span>
                  <span className="oc-opp-impact">{opp.impactLabel}</span>
                </div>
              <div className="oc-opp-title">{opp.title}</div>
              <p className="oc-opp-detail">{opp.detail}</p>
            </div>
          ))}
        </div>
      </section>
      )}
    </div>
  );
}
