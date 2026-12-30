import { useState } from 'react';
import { ChevronDown, ChevronUp, Pause, Play, RefreshCw } from 'lucide-react';
import type { ProfilingIndexStatus } from '../../../services/profilingIndexService';
import { formatShortDate } from '../../../utils/profilingFormat';
import { DataFidelityBadge } from './MetricBadge';

export function isIndexHealthyAndComplete(
  status: ProfilingIndexStatus | null,
  rangeDays: number,
): boolean {
  if (!status || !status.authorized) return false;
  return (
    !status.isIndexing &&
    !status.isPaused &&
    !status.lastError &&
    status.failedFiles === 0 &&
    status.totalFiles > 0 &&
    status.verifiedRecentDays >= rangeDays
  );
}

/**
 * Compact header status pill rendered when the index is healthy and complete.
 * Clicking opens a lightweight popover with coverage details and manual controls.
 */
export function IndexHealthyPill({
  status,
  resolveAgentLabel,
  onSyncIncremental,
  onRebuild,
}: {
  status: ProfilingIndexStatus;
  resolveAgentLabel: (agentId: string) => string;
  onSyncIncremental: () => void;
  onRebuild: () => void;
}) {
  const [open, setOpen] = useState(false);
  const doneFiles = status.indexedFiles + status.failedFiles;
  const sizeMb = (status.indexSizeBytes / 1_048_576).toFixed(2);

  return (
    <div className="oc-health-wrap">
      <button
        type="button"
        className="oc-health-pill"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        title="查看本地索引覆盖详情与维护操作"
      >
        <span className="oc-health-dot" aria-hidden="true" />
        <span>数据已更新</span>
        {open ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
      </button>

      {open && (
        <div className="oc-health-popover" role="dialog" aria-label="本地索引详情">
          <div className="oc-health-pop-head">
            <strong>本地画像索引就绪</strong>
            <span className="oc-card-meta">
              {doneFiles}/{status.totalFiles} 文件 · {sizeMb} MB · 已扫描至近 {status.verifiedRecentDays} 天（不代表更早历史完整）
            </span>
          </div>
          <div className="oc-index-detail-grid">
            {status.agents.map((ag) => (
              <div key={ag.agentId} className="oc-index-agent-row">
                <span className="oc-index-agent-name">{resolveAgentLabel(ag.agentId)}</span>
                <DataFidelityBadge fidelity={ag.dataFidelity} />
                <span className="oc-index-agent-meta">
                  {ag.indexedFiles}/{ag.totalFiles} · {ag.sessionsCount} 会话 · 最早{' '}
                  {formatShortDate(ag.earliestEventMs)}
                </span>
              </div>
            ))}
          </div>
          <div className="oc-health-pop-actions">
            <button
              type="button"
              className="dt-btn"
              onClick={() => {
                setOpen(false);
                onSyncIncremental();
              }}
            >
              <Play size={12} />
              <span>增量更新</span>
            </button>
            <button
              type="button"
              className="dt-btn"
              onClick={() => {
                setOpen(false);
                onRebuild();
              }}
            >
              <RefreshCw size={12} />
              <span>重建索引</span>
            </button>
          </div>
          <p className="oc-index-note">
            默认只保留去掉敏感信息的统计，不保存对话正文、完整命令或代码。
          </p>
        </div>
      )}
    </div>
  );
}

interface IndexStatusBannerProps {
  status: ProfilingIndexStatus | null;
  rangeDays: number;
  resolveAgentLabel: (agentId: string) => string;
  onPause: () => void;
  onResume: () => void;
  onRebuild: () => void;
}

/**
 * Dynamic banner: stays hidden when index is healthy & complete (replaced by compact
 * `IndexHealthyPill` in the toolbar), and expands automatically when indexing, paused,
 * partially covered, or reporting errors.
 */
export function IndexStatusBanner({
  status,
  rangeDays,
  resolveAgentLabel,
  onPause,
  onResume,
  onRebuild,
}: IndexStatusBannerProps) {
  const [expanded, setExpanded] = useState(false);

  if (!status || !status.authorized) return null;
  if (isIndexHealthyAndComplete(status, rangeDays)) return null;

  const doneFiles = status.indexedFiles + status.failedFiles;
  const totalFiles = status.totalFiles;
  const pct = totalFiles > 0 ? Math.min(100, Math.round((doneFiles / totalFiles) * 100)) : 0;
  const isPartialRange = status.verifiedRecentDays < rangeDays && totalFiles > 0;
  const sizeMb = (status.indexSizeBytes / 1_048_576).toFixed(2);

  const tone =
    status.lastError || status.failedFiles > 0
      ? 'is-err'
      : isPartialRange && !status.isIndexing
        ? 'is-warn'
        : 'is-info';

  return (
    <section className={`dt-group oc-index-bar ${tone}`} aria-label="索引进度与覆盖范围">
      <div className="oc-index-main">
        <div className="oc-index-summary">
          <span className="oc-index-dot" aria-hidden="true" />
          <span className="oc-index-text">
            {status.isIndexing ? (
              <>
                <strong>正在完善画像索引</strong>
                {' · '}已处理 {doneFiles} / {totalFiles} 个文件（{pct}%）
              </>
            ) : status.isPaused ? (
              <>
                <strong>索引已暂停</strong>
                {' · '}已处理 {doneFiles} / {totalFiles} 个文件
              </>
            ) : status.failedFiles > 0 ? (
              <>
                <strong>部分文件读取异常</strong>
                {' · '}{status.failedFiles} 个失败 / 共 {totalFiles} 个
              </>
            ) : totalFiles === 0 ? (
              <>等待本机日志扫描</>
            ) : (
              <>
                <strong>部分数据覆盖</strong>
                {' · '}已扫描至近 {status.verifiedRecentDays} 天，更早记录待完善
              </>
            )}
            {' · '}
            <span className="oc-index-sub">索引 {sizeMb} MB</span>
          </span>
        </div>

        <div className="oc-index-actions">
          {status.isIndexing ? (
            <button type="button" className="dt-btn" onClick={onPause}>
              <Pause size={12} />
              <span>暂停</span>
            </button>
          ) : (
            <button type="button" className="dt-btn" onClick={onResume}>
              <Play size={12} />
              <span>{status.isPaused ? '继续' : '补全索引'}</span>
            </button>
          )}
          <button
            type="button"
            className="dt-btn"
            onClick={onRebuild}
            title="重建本地画像索引（不会修改任何原始日志）"
          >
            <RefreshCw size={12} />
            <span>重建</span>
          </button>
          <button
            type="button"
            className="dt-btn-ghost"
            onClick={() => setExpanded((v) => !v)}
          >
            {expanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
            <span>{expanded ? '收起详情' : '查看详情'}</span>
          </button>
        </div>
      </div>

      {status.isIndexing && totalFiles > 0 && (
        <div className="oc-index-progress-track" aria-hidden="true">
          <div className="oc-index-progress-fill" style={{ width: `${pct}%` }} />
        </div>
      )}

      {status.lastError && (
        <div className="oc-index-err">最近一次同步提示：{status.lastError}</div>
      )}

      {expanded && (
        <div className="oc-index-detail">
          <div className="oc-index-detail-grid">
            {status.agents.map((ag) => (
              <div key={ag.agentId} className="oc-index-agent-row">
                <span className="oc-index-agent-name">{resolveAgentLabel(ag.agentId)}</span>
                <DataFidelityBadge fidelity={ag.dataFidelity} />
                <span className="oc-index-agent-meta">
                  {ag.indexedFiles}/{ag.totalFiles} 文件 · {ag.sessionsCount} 会话 · 最早{' '}
                  {formatShortDate(ag.earliestEventMs)}
                  {ag.failedFiles > 0 ? ` · ${ag.failedFiles} 读取异常` : ''}
                </span>
              </div>
            ))}
          </div>
          <p className="oc-index-note">
            默认只保存去掉敏感信息的统计和问题摘要，不保存对话正文、完整命令或代码。
          </p>
        </div>
      )}
    </section>
  );
}
