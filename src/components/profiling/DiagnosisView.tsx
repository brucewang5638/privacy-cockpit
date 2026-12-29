import { useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2 } from 'lucide-react';
import type { ProfilingQueryResponse } from '../../services/profilingIndexService';
import {
  DIAGNOSTIC_KIND_META,
  TOOL_CATEGORY_LABELS,
  formatDiagnosticHeadline,
  formatDurationMsSafe,
  formatExactInt,
  formatPctSafe,
  formatShortDate,
  formatTokensSafe,
  formatUsdSafe,
} from '../../utils/profilingFormat';
import { DataFidelityBadge } from './shared/MetricBadge';
import { ViewLeadBanner } from './shared/ViewLeadBanner';

interface DiagnosisViewProps {
  data: ProfilingQueryResponse;
  resolveAgentLabel: (agentId: string) => string;
  onSelectProject: (project: string) => void;
}

const DIAG_EXPLAIN: Record<string, { cause: string; suggestion: string }> = {
  bloated_context: {
    cause: '同一会话经过较多轮次或持续累积大段输出，后期每轮重复携带大量上下文，缓存命中率可能开始波动。',
    suggestion: '任务进入新阶段时适时开启新会话，或先总结关键决策再继续。',
  },
  repeated_failure: {
    cause: '相似工具调用连续多次报错，可能存在环境缺失、权限问题或指令描述过于宽泛。',
    suggestion: '检查失败原因并补充明确约束，必要时拆分成更小的可验证步骤。',
  },
  repeated_file_read: {
    cause: '短时间内重复读取同一文件，可能说明上下文被截断或修改后反复核对。',
    suggestion: '在提示中明确目标位置或直接给出相关摘要，减少无意义的重复读取。',
  },
  high_abort_rate: {
    cause: '用户多次主动中止生成，常见于执行方向偏离预期或范围失控。',
    suggestion: '首条指令提前说明验收标准与不希望修改的范围，或先进入计划模式对齐。',
  },
  compaction_heavy: {
    cause: '上下文触发多次压缩，早期细节可能被摘要省略导致反复返工。',
    suggestion: '按独立子任务拆分会话，保持单场上下文聚焦。',
  },
  frequent_compaction: {
    cause: '上下文触发多次压缩，早期细节可能被摘要省略导致反复返工。',
    suggestion: '按独立子任务拆分会话，保持单场上下文聚焦。',
  },
  high_cost_low_interaction: {
    cause: '仅 1–2 条指令却消耗了较大规模 Token，常见于一次性读取大段文件或开启长自主任务。',
    suggestion: '确认是否确有需要；如非必要，可缩小检索范围或分步执行。',
  },
};

function formatEvidencePairs(evidence: Record<string, unknown>): Array<{ label: string; value: string }> {
  const keyLabels: Record<string, string> = {
    turns: '会话轮次',
    totalTokens: '总处理 Token',
    cacheHitPct: '缓存命中率',
    project: '项目',
    model: '模型',
    maxConsecutiveErrors: '连续失败',
    toolName: '工具名',
    totalToolErrors: '累计报错',
    readsInWindow: '重复读取',
    windowMinutes: '时间窗口',
    fileName: '文件',
    userAborts: '主动中止',
    userPrompts: '用户指令',
    compactionCount: '压缩次数',
    estimatedUsd: '估算费用',
    consecutiveErrors: '连续失败',
    repeatCount: '重复次数',
    aborts: '主动中止',
    compactions: '压缩次数',
    toolCategory: '工具类别',
    windowSec: '时间窗口',
  };
  return Object.entries(evidence)
    .filter(([, v]) => v !== null && v !== undefined && v !== '')
    .slice(0, 6)
    .map(([k, v]) => {
      let val = String(v);
      if (k === 'totalTokens' && typeof v === 'number') val = formatTokensSafe(v);
      else if (k === 'cacheHitPct' && typeof v === 'number') val = formatPctSafe(v, 1);
      else if (k === 'estimatedUsd' && typeof v === 'number') val = formatUsdSafe(v);
      else if (k === 'windowMinutes' && typeof v === 'number') val = `${v} 分钟`;
      else if (k === 'windowSec' && typeof v === 'number') val = `${v} 秒`;
      else if (typeof v === 'number') val = formatExactInt(v);
      return { label: keyLabels[k] ?? k, value: val };
    });
}

export function DiagnosisView({
  data,
  resolveAgentLabel,
  onSelectProject,
}: DiagnosisViewProps) {
  const [kindFilter, setKindFilter] = useState<string>('all');

  const sessionMap = useMemo(() => {
    const map = new Map<string, (typeof data.topSessions)[number]>();
    for (const s of data.topSessions) map.set(s.fileKey, s);
    return map;
  }, [data.topSessions]);

  const availableKinds = useMemo(() => {
    const counts = new Map<string, number>();
    for (const d of data.diagnostics) {
      counts.set(d.kind, (counts.get(d.kind) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]);
  }, [data.diagnostics]);

  const filtered = useMemo(
    () =>
      kindFilter === 'all'
        ? data.diagnostics
        : data.diagnostics.filter((d) => d.kind === kindFilter),
    [data.diagnostics, kindFilter],
  );

  const errorTools = useMemo(
    () => data.byToolCategory.filter((t) => t.errors > 0).sort((a, b) => b.errors - a.errors),
    [data.byToolCategory],
  );

  return (
    <div className="oc-tab-stack">
      <ViewLeadBanner
        eyebrow={`${data.windowStartDay} 至 ${data.windowEndDay} · 异常诊断`}
        headline={
          data.diagnostics.length > 0
            ? `检测到 ${formatExactInt(data.diagnostics.length)} 条值得留意的疑似异常，均附原始统计证据`
            : `当前筛选范围内未检测到明显异常模式`
        }
        note="每一条诊断都遵循「发现问题 → 统计证据 → 可能原因 → 参考建议 → 关联会话核验」流程，由你自行判断是否真的存在浪费。"
        aside={<DataFidelityBadge fidelity={data.dataFidelity} />}
      />

      {data.diagnostics.length > 0 && (
        <div className="oc-filter-chips" role="tablist" aria-label="异常类型筛选">
          <button
            type="button"
            className={`oc-scope-chip${kindFilter === 'all' ? ' is-active' : ''}`}
            onClick={() => setKindFilter('all')}
          >
            全部（{data.diagnostics.length}）
          </button>
          {availableKinds.map(([kind, cnt]) => {
            const meta = DIAGNOSTIC_KIND_META[kind] ?? { label: kind, tone: 'info' as const };
            return (
              <button
                key={kind}
                type="button"
                className={`oc-scope-chip${kindFilter === kind ? ' is-active' : ''}`}
                onClick={() => setKindFilter(kind)}
              >
                {meta.label}（{cnt}）
              </button>
            );
          })}
        </div>
      )}

      <section className="oc-two-col oc-diag-layout">
        <div className="dt-group oc-card">
          <div className="oc-card-head">
            <div className="oc-card-head-left">
              {data.diagnostics.length > 0 ? (
                <AlertTriangle size={14} style={{ color: 'var(--dt-warn)' }} />
              ) : (
                <CheckCircle2 size={14} style={{ color: 'var(--dt-ok)' }} />
              )}
              <span className="oc-card-title">
                可追溯诊断明细（{filtered.length}）
              </span>
            </div>
            <span className="oc-card-meta">不含对话正文与敏感命令内容</span>
          </div>

          {filtered.length === 0 ? (
            <div className="oc-empty-inline">当前筛选条件下没有需要关注的异常记录。</div>
          ) : (
            <div className="oc-diag-trace-list">
              {filtered.slice(0, 30).map((d) => {
                const meta = DIAGNOSTIC_KIND_META[d.kind] ?? { label: d.kind, tone: 'info' as const };
                const exp = DIAG_EXPLAIN[d.kind] ?? {
                  cause: '检测到与常规交互相比偏离明显的行为指标。',
                  suggestion: '结合关联会话的轮次、消耗与时间判断是否需要优化。',
                };
                const evPairs = formatEvidencePairs(d.evidenceJson ?? {});
                const sess = sessionMap.get(d.fileKey);
                return (
                  <article key={d.id} className="oc-diag-trace-card">
                    <div className="oc-diag-action-head">
                      <span className={`oc-pill is-${meta.tone}`}>{meta.label}</span>
                      <span className="oc-diag-action-title">
                        {resolveAgentLabel(d.agentId)} · {formatDiagnosticHeadline(d.kind, d.count)}
                      </span>
                      <span className="oc-card-meta">{formatShortDate(d.detectedAtMs)}</span>
                    </div>

                    {evPairs.length > 0 && (
                      <div className="oc-ev-grid">
                        {evPairs.map((ev) => (
                          <span key={ev.label} className="oc-ev-chip">
                            <span className="oc-ev-k">{ev.label}</span>
                            <span className="oc-ev-v">{ev.value}</span>
                          </span>
                        ))}
                      </div>
                    )}

                    <div className="oc-diag-step-row">
                      <span className="oc-diag-step-k">可能原因</span>
                      <span className="oc-diag-step-v">{exp.cause}</span>
                    </div>
                    <div className="oc-diag-step-row">
                      <span className="oc-diag-step-k">参考建议</span>
                      <span className="oc-diag-step-v">{exp.suggestion}</span>
                    </div>
                    <div className="oc-diag-step-row">
                      <span className="oc-diag-step-k">关联会话</span>
                      <span className="oc-diag-step-v oc-mono-sm">
                        {sess ? (
                          <>
                            {sess.primaryProject ? (
                              <button
                                type="button"
                                className="oc-link-btn"
                                onClick={() => onSelectProject(sess.primaryProject!)}
                              >
                                {sess.primaryProject}
                              </button>
                            ) : (
                              '未识别项目'
                            )}
                            {' · '}
                            {formatTokensSafe(sess.totalTokens)} Token · {formatExactInt(sess.turns)} 轮 ·{' '}
                            {formatDurationMsSafe(sess.activeDurationMs)} · ID {d.sessionId.slice(0, 8)}
                          </>
                        ) : (
                          <>会话 ID {d.sessionId.slice(0, 12)}</>
                        )}
                      </span>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>

        <div className="oc-side-stack">
          <div className="dt-group oc-card">
            <div className="oc-card-head">
              <span className="oc-card-title">工具报错集中分布</span>
            </div>
            {errorTools.length === 0 ? (
              <div className="oc-empty-inline">当前范围无工具报错记录</div>
            ) : (
              <div className="oc-table-wrap">
                <table className="oc-table">
                  <thead>
                    <tr>
                      <th>类别</th>
                      <th className="is-num">报错</th>
                      <th className="is-num">报错率</th>
                    </tr>
                  </thead>
                  <tbody>
                    {errorTools.map((tc) => (
                      <tr key={tc.toolCategory}>
                        <td>{TOOL_CATEGORY_LABELS[tc.toolCategory] ?? tc.toolCategory}</td>
                        <td className="is-num is-err-txt">{formatExactInt(tc.errors)}</td>
                        <td className="is-num">{formatPctSafe(tc.errorRatePct, 1)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="dt-group oc-card">
            <div className="oc-card-head">
              <span className="oc-card-title">高耗长会话参考</span>
            </div>
            {data.topSessions.length === 0 ? (
              <div className="oc-empty-inline">暂无会话记录</div>
            ) : (
              <div className="oc-mini-table">
                {data.topSessions.slice(0, 6).map((s) => (
                  <div key={s.fileKey} className="oc-drilldown-row">
                    <span className="oc-pill is-muted">{resolveAgentLabel(s.agentId)}</span>
                    <span className="oc-drilldown-proj">{s.primaryProject || '未识别项目'}</span>
                    <span className="oc-card-meta">{formatExactInt(s.turns)} 轮</span>
                    <span className="oc-drilldown-tok">{formatTokensSafe(s.totalTokens)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
