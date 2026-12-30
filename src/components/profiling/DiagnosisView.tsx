import { useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, EyeOff, RotateCcw } from 'lucide-react';
import type { DiagnosticRow, ProfilingQueryResponse } from '../../services/profilingIndexService';
import {
  DIAGNOSTIC_KIND_META,
  TOOL_CATEGORY_LABELS,
  formatDiagnosticHeadline,
  formatDurationMsSafe,
  formatExactInt,
  formatPctSafe,
  formatProjectLabel,
  formatShortDate,
  formatTokensSafe,
  formatUsdSafe,
} from '../../utils/profilingFormat';
import { DataFidelityBadge } from './shared/MetricBadge';
import { ViewLeadBanner } from './shared/ViewLeadBanner';

const IGNORED_STORAGE_KEY = 'cockpit_profiling_ignored_diag_ids';
const SESSIONS_PER_PAGE = 20;

type PriorityTier = 'priority' | 'optimize' | 'observe';

const TIER_META: Record<PriorityTier, { label: string; rank: number; tone: 'err' | 'warn' | 'info' }> = {
  priority: { label: '优先复盘', rank: 0, tone: 'err' },
  optimize: { label: '值得优化', rank: 1, tone: 'warn' },
  observe: { label: '使用观察', rank: 2, tone: 'info' },
};

function classifyTier(kind: string): PriorityTier {
  if (kind === 'repeated_failure' || kind === 'high_abort_rate') return 'priority';
  if (kind === 'repeated_file_read' || kind === 'high_cost_low_interaction') return 'optimize';
  return 'observe';
}

function loadIgnoredIds(): Set<string> {
  try {
    const raw = window.localStorage.getItem(IGNORED_STORAGE_KEY);
    if (!raw) return new Set();
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? new Set(arr.filter((x) => typeof x === 'string')) : new Set();
  } catch {
    return new Set();
  }
}

function saveIgnoredIds(ids: Set<string>): void {
  try {
    window.localStorage.setItem(IGNORED_STORAGE_KEY, JSON.stringify([...ids]));
  } catch {}
}

interface DiagnosisViewProps {
  data: ProfilingQueryResponse;
  resolveAgentLabel: (agentId: string) => string;
  onSelectProject: (project: string) => void;
}

const DIAG_EXPLAIN: Record<string, { cause: string; suggestion: string }> = {
  bloated_context: {
    cause: '对话太长，AI 每轮都要重读很多内容，可能更费额度。',
    suggestion: '换任务时开新会话，或先让 AI 总结要点。',
  },
  repeated_failure: {
    cause: '工具连续报错，可能缺少权限、软件或必要信息。',
    suggestion: '查看报错提示，把任务拆成小步骤再试。',
  },
  repeated_file_read: {
    cause: 'AI 反复读同一个文件，可能在核对改动。',
    suggestion: '告诉 AI 要看哪个文件的哪一段。',
  },
  high_abort_rate: {
    cause: '你多次叫停了 AI。可以看看它是否理解了任务。',
    suggestion: '先说明要做什么、哪些地方不能改。',
  },
  compaction_heavy: {
    cause: '对话多次被压缩，AI 可能漏掉早先的细节。',
    suggestion: '按独立子任务拆分会话，保持单场上下文聚焦。',
  },
  frequent_compaction: {
    cause: '对话多次被压缩，AI 可能漏掉早先的细节。',
    suggestion: '按独立子任务拆分会话，保持单场上下文聚焦。',
  },
  high_cost_low_interaction: {
    cause: '只发了 1–2 条指令却用了很多 Token，可能读了大文件或运行了长任务。',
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
    .filter(([k, v]) => k !== 'scope' && v !== null && v !== undefined && v !== '')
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
  const [tierFilter, setTierFilter] = useState<'all' | PriorityTier>('all');
  const [showIgnored, setShowIgnored] = useState(false);
  const [page, setPage] = useState(0);
  const [ignoredIds, setIgnoredIds] = useState<Set<string>>(loadIgnoredIds);

  const totalCount = data.totalDiagnosticsCount ?? data.diagnostics.length;
  const sessionCount =
    data.diagnosticSessionCount ?? new Set(data.diagnostics.map((d) => d.fileKey)).size;

  const sessionMap = useMemo(() => {
    const map = new Map<string, (typeof data.topSessions)[number]>();
    for (const s of data.topSessions) map.set(s.fileKey, s);
    return map;
  }, [data.topSessions]);

  const toggleIgnoreSession = (items: DiagnosticRow[], ignore: boolean) => {
    setIgnoredIds((prev) => {
      const next = new Set(prev);
      for (const d of items) {
        if (ignore) next.add(d.id);
        else next.delete(d.id);
      }
      saveIgnoredIds(next);
      return next;
    });
  };

  const toggleIgnoreOne = (id: string, ignore: boolean) => {
    setIgnoredIds((prev) => {
      const next = new Set(prev);
      if (ignore) next.add(id);
      else next.delete(id);
      saveIgnoredIds(next);
      return next;
    });
  };

  const restoreAllIgnored = () => {
    const next = new Set<string>();
    saveIgnoredIds(next);
    setIgnoredIds(next);
  };

  const groupedSessions = useMemo(() => {
    const byKey = new Map<string, DiagnosticRow[]>();
    for (const d of data.diagnostics) {
      const isIgn = ignoredIds.has(d.id);
      if (showIgnored ? !isIgn : isIgn) continue;
      if (tierFilter !== 'all' && classifyTier(d.kind) !== tierFilter) continue;
      let arr = byKey.get(d.fileKey);
      if (!arr) {
        arr = [];
        byKey.set(d.fileKey, arr);
      }
      arr.push(d);
    }
    return [...byKey.entries()]
      .map(([fileKey, items]) => {
        const bestTier = items.reduce<PriorityTier>(
          (best, d) => {
            const t = classifyTier(d.kind);
            return TIER_META[t].rank < TIER_META[best].rank ? t : best;
          },
          'observe',
        );
        const latestMs = Math.max(...items.map((d) => d.detectedAtMs));
        return {
          fileKey,
          items: [...items].sort(
            (a, b) => TIER_META[classifyTier(a.kind)].rank - TIER_META[classifyTier(b.kind)].rank,
          ),
          bestTier,
          latestMs,
          agentId: items[0].agentId,
          sessionId: items[0].sessionId,
          project: items[0].project || sessionMap.get(fileKey)?.matchedProject || sessionMap.get(fileKey)?.primaryProject || '',
          model: items[0].model || sessionMap.get(fileKey)?.matchedModel || sessionMap.get(fileKey)?.primaryModel || '',
        };
      })
      .sort(
        (a, b) =>
          TIER_META[a.bestTier].rank - TIER_META[b.bestTier].rank || b.latestMs - a.latestMs,
      );
  }, [data.diagnostics, ignoredIds, sessionMap, showIgnored, tierFilter]);

  const tierCounts = useMemo(() => {
    const counts = { priority: 0, optimize: 0, observe: 0, ignored: 0 };
    for (const d of data.diagnostics) {
      if (ignoredIds.has(d.id)) {
        counts.ignored += 1;
      } else {
        counts[classifyTier(d.kind)] += 1;
      }
    }
    return counts;
  }, [data.diagnostics, ignoredIds]);

  const pageCount = Math.max(1, Math.ceil(groupedSessions.length / SESSIONS_PER_PAGE));
  const safePage = Math.min(page, pageCount - 1);
  const visibleGroups = groupedSessions.slice(
    safePage * SESSIONS_PER_PAGE,
    (safePage + 1) * SESSIONS_PER_PAGE,
  );

  const errorTools = useMemo(
    () => data.byToolCategory.filter((t) => t.errors > 0).sort((a, b) => b.errors - a.errors),
    [data.byToolCategory],
  );

  return (
    <div className="oc-tab-stack">
      <ViewLeadBanner
        eyebrow={`${data.windowStartDay} 至 ${data.windowEndDay} · 值得复盘`}
        headline={
          totalCount > 0
            ? `发现 ${formatExactInt(totalCount)} 条值得关注的线索，涉及 ${formatExactInt(sessionCount)} 场会话`
            : `当前筛选范围内未检测到明显需要复盘的线索`
        }
        note={
          totalCount > data.diagnostics.length
            ? `按严重程度列出前 ${formatExactInt(data.diagnostics.length)} 条线索。复杂任务也可能耗时较长、用量较高。`
            : '同一次会话的问题放在一起，不关心的可以忽略。'
        }
        tags={
          totalCount > 0
            ? [
                { label: '优先复盘', basis: `${tierCounts.priority} 条`, tone: tierCounts.priority > 0 ? 'warn' : 'muted' },
                { label: '值得优化', basis: `${tierCounts.optimize} 条`, tone: 'accent' },
                { label: '使用观察', basis: `${tierCounts.observe} 条`, tone: 'muted' },
              ]
            : undefined
        }
        aside={<DataFidelityBadge fidelity={data.dataFidelity} />}
      />

      {data.diagnostics.length > 0 && (
        <div className="oc-filter-chips" role="tablist" aria-label="复盘优先级筛选">
          <button
            type="button"
            className={`oc-scope-chip${!showIgnored && tierFilter === 'all' ? ' is-active' : ''}`}
            onClick={() => {
              setShowIgnored(false);
              setTierFilter('all');
              setPage(0);
            }}
          >
            全部活跃（{data.diagnostics.length - tierCounts.ignored}）
          </button>
          {(['priority', 'optimize', 'observe'] as const).map((tier) => (
            <button
              key={tier}
              type="button"
              className={`oc-scope-chip${!showIgnored && tierFilter === tier ? ' is-active' : ''}`}
              onClick={() => {
                setShowIgnored(false);
                setTierFilter(tier);
                setPage(0);
              }}
            >
              {TIER_META[tier].label}（{tierCounts[tier]}）
            </button>
          ))}
          {tierCounts.ignored > 0 && (
            <button
              type="button"
              className={`oc-scope-chip${showIgnored ? ' is-active' : ''}`}
              onClick={() => {
                setShowIgnored((v) => !v);
                setPage(0);
              }}
            >
              已忽略（{tierCounts.ignored}）
            </button>
          )}
          {showIgnored && tierCounts.ignored > 0 && (
            <button type="button" className="dt-btn-ghost" onClick={restoreAllIgnored}>
              <RotateCcw size={12} />
              <span>全部恢复</span>
            </button>
          )}
        </div>
      )}

      <section className="oc-two-col oc-diag-layout">
        <div className="dt-group oc-card">
          <div className="oc-card-head">
            <div className="oc-card-head-left">
              {groupedSessions.length > 0 ? (
                <AlertTriangle size={14} style={{ color: 'var(--dt-warn)' }} />
              ) : (
                <CheckCircle2 size={14} style={{ color: 'var(--dt-ok)' }} />
              )}
              <span className="oc-card-title">
                按会话归并（{groupedSessions.length} 场 · 第 {safePage + 1}/{pageCount} 页）
              </span>
            </div>
            <span className="oc-card-meta">不含对话正文与敏感命令内容</span>
          </div>

          {visibleGroups.length === 0 ? (
            <div className="oc-empty-inline">
              {showIgnored ? '当前没有已忽略的线索。' : '当前筛选条件下没有需要关注的复盘会话。'}
            </div>
          ) : (
            <div className="oc-diag-trace-list">
              {visibleGroups.map((group) => {
                const sess = sessionMap.get(group.fileKey);
                const tMeta = TIER_META[group.bestTier];
                return (
                  <article key={group.fileKey} className="oc-diag-trace-card">
                    <div className="oc-diag-action-head">
                      <span className={`oc-pill is-${tMeta.tone}`}>{tMeta.label}</span>
                      <span className="oc-pill is-muted">{resolveAgentLabel(group.agentId)}</span>
                      <span className="oc-diag-action-title">
                        {group.project ? (
                          <button
                            type="button"
                            className="oc-link-btn"
                            onClick={() => onSelectProject(group.project)}
                          >
                            {formatProjectLabel(group.project)}
                          </button>
                        ) : (
                          '未归属项目'
                        )}
                        {group.model ? ` · ${group.model}` : ''}
                        {sess ? ` · ${formatTokensSafe(sess.totalTokens)} Token` : ''}
                      </span>
                      <span className="oc-card-meta">{formatShortDate(group.latestMs)}</span>
                      <button
                        type="button"
                        className="dt-btn-ghost"
                        onClick={() => toggleIgnoreSession(group.items, !showIgnored)}
                        title={showIgnored ? '恢复该会话的所有线索' : '忽略该会话的所有线索'}
                      >
                        {showIgnored ? <RotateCcw size={12} /> : <EyeOff size={12} />}
                        <span>{showIgnored ? '恢复' : '忽略会话'}</span>
                      </button>
                    </div>

                    {group.items.map((d) => {
                      const meta = DIAGNOSTIC_KIND_META[d.kind] ?? { label: d.kind, tone: 'info' as const };
                      const exp = DIAG_EXPLAIN[d.kind] ?? {
                        cause: '检测到与常规交互相比偏离明显的行为指标。',
                        suggestion: '结合关联会话的轮次、消耗与时间判断是否需要优化。',
                      };
                      const scopeRaw = d.evidenceJson?.scope;
                      const scopeLabel =
                        scopeRaw === 'event'
                          ? '本次事件归属'
                          : scopeRaw === 'session_lifetime'
                            ? '全会话累计参考'
                            : null;
                      const evPairs = formatEvidencePairs(d.evidenceJson ?? {});
                      return (
                        <div key={d.id} className="oc-diag-subitem">
                          <div className="oc-diag-action-head">
                            <span className={`oc-pill is-${meta.tone}`}>{meta.label}</span>
                            <span className="oc-cell-strong" style={{ fontSize: 12 }}>
                              {formatDiagnosticHeadline(d.kind, d.count)}
                            </span>
                            {scopeLabel && <span className="oc-pill is-muted">{scopeLabel}</span>}
                            <button
                              type="button"
                              className="dt-btn-ghost"
                              style={{ marginLeft: 'auto', fontSize: 11 }}
                              onClick={() => toggleIgnoreOne(d.id, !showIgnored)}
                            >
                              {showIgnored ? '恢复' : '忽略'}
                            </button>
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
                        </div>
                      );
                    })}

                    <div className="oc-diag-step-row">
                      <span className="oc-diag-step-k">会话标识</span>
                      <span className="oc-diag-step-v oc-mono-sm">
                        {sess ? (
                          <>
                            {formatExactInt(sess.turns)} 轮 · {formatDurationMsSafe(sess.activeDurationMs)} · ID {group.sessionId.slice(0, 12)}
                          </>
                        ) : (
                          <>ID {group.sessionId.slice(0, 16)}</>
                        )}
                      </span>
                    </div>
                  </article>
                );
              })}
            </div>
          )}

          {pageCount > 1 && (
            <div className="oc-pagination-bar">
              <button
                type="button"
                className="dt-btn"
                disabled={safePage === 0}
                onClick={() => setPage((p) => Math.max(0, p - 1))}
              >
                上一页
              </button>
              <span className="oc-card-meta">
                第 {safePage + 1} / {pageCount} 页（共 {groupedSessions.length} 场会话）
              </span>
              <button
                type="button"
                className="dt-btn"
                disabled={safePage + 1 >= pageCount}
                onClick={() => setPage((p) => Math.min(pageCount - 1, p + 1))}
              >
                下一页
              </button>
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
                      <th className="is-num">报错率（已知结果）</th>
                    </tr>
                  </thead>
                  <tbody>
                    {errorTools.map((tc) => (
                      <tr key={tc.toolCategory}>
                        <td>{TOOL_CATEGORY_LABELS[tc.toolCategory] ?? tc.toolCategory}</td>
                        <td className="is-num is-err-txt">{formatExactInt(tc.errors)}</td>
                        <td className="is-num">
                          {tc.knownErrorRatePct != null
                            ? formatPctSafe(tc.knownErrorRatePct, 1)
                            : '未记录'}
                        </td>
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
                    <span className="oc-drilldown-proj">
                      {formatProjectLabel(s.matchedProject ?? s.primaryProject)}
                    </span>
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
