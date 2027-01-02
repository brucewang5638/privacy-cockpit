import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  Copy,
  ShieldAlert,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  DEFAULT_DLP_ACTIONS,
  DLP_ACTION_LABELS,
  DLP_TIER_META,
  SYNTHETIC_ERROR_LOG_SAMPLE,
  expandFindingLineNumbers,
  formatLineRanges,
  removeFindingsLines,
  scanSensitiveText,
  type DlpAction,
  type DlpCategoryId,
  type DlpFinding,
} from '../../services/privacyDlpService';
import './PreSendTextChecker.css';

interface PreSendTextCheckerProps {
  actions?: Record<DlpCategoryId, DlpAction>;
  title?: string;
  compact?: boolean;
  onOpenPrivacyRules?: () => void;
  onClose?: () => void;
}

function formatNowTime(): string {
  const d = new Date();
  return [d.getHours(), d.getMinutes(), d.getSeconds()]
    .map((n) => String(n).padStart(2, '0'))
    .join(':');
}

/**
 * Reusable 3-layer "主动粘贴检查" tool (Priority 1 fallback & Workbench Home entry).
 * Strictly in-memory: NEVER persists pasted text to localStorage, sessionStorage, stores, or backend.
 */
export function PreSendTextChecker({
  actions = DEFAULT_DLP_ACTIONS,
  title = '检查要发给 AI 的文字',
  compact = false,
  onOpenPrivacyRules,
  onClose,
}: PreSendTextCheckerProps) {
  const [text, setText] = useState('');
  const [copiedMode, setCopiedMode] = useState<'lines' | 'redacted' | 'raw' | null>(null);
  const [copyError, setCopyError] = useState<string | null>(null);
  const [checkedAt, setCheckedAt] = useState<string>('');
  const editVersionRef = useRef(0);
  const copySeqRef = useRef(0);

  const scan = useMemo(() => scanSensitiveText(text, actions), [text, actions]);
  const activeFindings = useMemo(
    () => scan.findings.filter((f) => !f.ignored),
    [scan.findings],
  );
  const hasBlockingRisk = activeFindings.some(
    (f) => f.action === 'block' || f.tier === 'critical' || f.tier === 'high',
  );
  const sensitiveLineNumbers = useMemo(
    () => expandFindingLineNumbers(activeFindings),
    [activeFindings],
  );

  const cleanedByLineRemoval = useMemo(
    () => removeFindingsLines(text, activeFindings),
    [text, activeFindings],
  );

  const handleTextChange = (next: string) => {
    editVersionRef.current += 1;
    copySeqRef.current += 1;
    setText(next);
    setCopiedMode(null);
    setCopyError(null);
    if (next.trim()) {
      setCheckedAt(formatNowTime());
    } else {
      setCheckedAt('');
    }
  };

  const writeClipboardText = async (value: string): Promise<void> => {
    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
      throw new Error('CLIPBOARD_UNAVAILABLE');
    }
    await navigator.clipboard.writeText(value);
  };

  const scheduleCopiedReset = (mode: 'lines' | 'redacted' | 'raw', reqId: number) => {
    setTimeout(() => {
      if (copySeqRef.current === reqId) {
        setCopiedMode((cur) => (cur === mode ? null : cur));
      }
    }, 2000);
  };

  const copyText = async (value: string, mode: 'lines' | 'redacted' | 'raw') => {
    const expectedEditVersion = editVersionRef.current;
    const reqId = ++copySeqRef.current;
    try {
      await writeClipboardText(value);
      if (editVersionRef.current !== expectedEditVersion || copySeqRef.current !== reqId) {
        return;
      }
      setCopyError(null);
      setCopiedMode(mode);
      scheduleCopiedReset(mode, reqId);
    } catch {
      if (editVersionRef.current !== expectedEditVersion || copySeqRef.current !== reqId) {
        return;
      }
      setCopiedMode(null);
      setCopyError(
        mode === 'raw'
          ? '未能写入剪贴板，请手动选中文本框内容复制。'
          : '未能写入剪贴板。系统剪贴板中可能仍包含未清理的敏感原文，请勿直接粘贴发送。',
      );
    }
  };

  const handleRemoveFinding = (finding: DlpFinding) => {
    const next = removeFindingsLines(text, [finding], activeFindings);
    handleTextChange(next);
  };

  const handleRemoveAllAndCopy = async () => {
    const expectedEditVersion = editVersionRef.current;
    const reqId = ++copySeqRef.current;
    const next = cleanedByLineRemoval;
    try {
      await writeClipboardText(next);
    } catch {
      if (editVersionRef.current !== expectedEditVersion || copySeqRef.current !== reqId) {
        return;
      }
      setCopiedMode(null);
      setCopyError(
        '未能写入剪贴板，已保留当前输入内容。系统剪贴板中可能仍包含未清理的敏感原文，请勿直接粘贴发送。',
      );
      return;
    }

    // Ignore stale clipboard resolution if user modified input while clipboard write was pending.
    if (editVersionRef.current !== expectedEditVersion || copySeqRef.current !== reqId) {
      return;
    }

    editVersionRef.current += 1;
    setText(next);
    setCopyError(null);
    setCopiedMode('lines');
    if (next.trim()) {
      setCheckedAt(formatNowTime());
    } else {
      setCheckedAt('');
    }
    scheduleCopiedReset('lines', reqId);
  };

  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    // 只有用户主动展开工作台检查框时才移动焦点，进入隐私页不抢走页签焦点。
    if (!compact) return;
    inputRef.current?.focus({ preventScroll: true });
    inputRef.current?.closest('section')?.scrollIntoView({ block: 'nearest' });
  }, [compact]);

  const lineSummary = formatLineRanges(sensitiveLineNumbers);

  return (
    <section
      className={`dt-group pst-card${compact ? ' pst-compact' : ''}`}
      aria-label="主动粘贴检查"
    >
      <div className="pst-head">
        <div className="pst-head-copy">
          <div className="pst-title-row">
            <span className="pst-title">{title}</span>
            <span className="ps-badge is-muted">主动粘贴检查</span>
          </div>
          <p className="pst-scope-note">
            只在本机检查，不保存或上传原文。手动检查不会拦截 AI 软件发送消息。
          </p>
        </div>
        <div className="pst-head-actions">
          {!text && <button
            type="button"
            className="dt-btn-ghost"
            onClick={() => handleTextChange(SYNTHETIC_ERROR_LOG_SAMPLE)}
          >
            <Sparkles size={12} aria-hidden="true" />
            <span>试用示例</span>
          </button>}
          {text && (
            <button
              type="button"
              className="dt-btn-ghost"
              onClick={() => handleTextChange('')}
            >
              <Trash2 size={12} aria-hidden="true" />
              <span>清空</span>
            </button>
          )}
          {onClose && (
            <button
              type="button"
              className="dt-btn-ghost dt-btn-icon"
              aria-label="收起粘贴检查"
              onClick={onClose}
            >
              <X size={14} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      <textarea
        ref={inputRef}
        className="dt-textarea pst-textarea"
        aria-label="粘贴准备发给 AI 的文字或报错日志"
        value={text}
        onChange={(e) => handleTextChange(e.target.value)}
        placeholder="粘贴报错信息或要发给 AI 的文字"
        spellCheck={false}
      />

      {/* Layer 1: 我该怎么办（一句结论 + 主操作） */}
      {text.trim().length > 0 && (
        activeFindings.length > 0 ? (
          <div
            className={`pst-verdict${hasBlockingRisk ? ' is-risk' : ' is-warn'}`}
            role="status"
          >
            <div className="pst-verdict-copy">
              {hasBlockingRisk ? (
                <ShieldAlert size={16} className="pst-verdict-icon" aria-hidden="true" />
              ) : (
                <AlertTriangle size={16} className="pst-verdict-icon" aria-hidden="true" />
              )}
              <div>
                <div className="pst-verdict-title">
                  {lineSummary} 可能含有敏感信息
                </div>
                <div className="pst-verdict-sub">
                  {cleanedByLineRemoval.trim() ? '先删掉敏感行或隐藏其中的敏感内容。保留错误码和出错位置。' : '删行后没有剩余文字。请隐藏敏感内容，或手动修改。'}
                </div>
              </div>
            </div>
            <div className="pst-verdict-actions">
              <button
                type="button"
                className="dt-btn-primary"
                disabled={!cleanedByLineRemoval.trim()}
                onClick={() => void handleRemoveAllAndCopy()}
              >
                {copiedMode === 'lines' ? (
                  <ClipboardCheck size={13} aria-hidden="true" />
                ) : (
                  <Trash2 size={13} aria-hidden="true" />
                )}
                <span>
                  {copiedMode === 'lines' ? '已删行并复制' : '删除这些行并复制'}
                </span>
              </button>
              <button
                type="button"
                className="dt-btn"
                onClick={() => void copyText(scan.redactedText, 'redacted')}
              >
                {copiedMode === 'redacted' ? (
                  <ClipboardCheck size={13} aria-hidden="true" />
                ) : (
                  <Copy size={13} aria-hidden="true" />
                )}
                <span>
                  {copiedMode === 'redacted' ? '已复制隐藏版' : '隐藏敏感内容并复制'}
                </span>
              </button>
            </div>
          </div>
        ) : (
          <div className="pst-verdict is-clean" role="status">
            <div className="pst-verdict-copy">
              <CheckCircle2 size={16} className="pst-verdict-icon" aria-hidden="true" />
              <div>
                <div className="pst-verdict-title">暂未发现常见密码或密钥特征</div>
                <div className="pst-verdict-sub">
                  这里只查常见格式。发送前请再检查是否有机密或内部资料。
                </div>
              </div>
            </div>
            <div className="pst-verdict-actions">
              <button
                type="button"
                className="dt-btn"
                onClick={() => void copyText(text, 'raw')}
              >
                {copiedMode === 'raw' || copiedMode === 'lines' ? (
                  <ClipboardCheck size={13} aria-hidden="true" />
                ) : (
                  <Copy size={13} aria-hidden="true" />
                )}
                <span>
                  {copiedMode === 'lines'
                    ? '已删行并复制'
                    : copiedMode === 'raw'
                      ? '已复制'
                      : '复制文本'}
                </span>
              </button>
            </div>
          </div>
        )
      )}

      {copiedMode && (
        <p className="pst-scope-note" role="status">已复制。回到原来的对话，替换原文并核对后再发送。</p>
      )}

      {copyError && (
        <div className="pst-copy-error" role="alert">
          <AlertTriangle size={15} className="pst-copy-error-icon" aria-hidden="true" />
          <span>{copyError}</span>
        </div>
      )}

      {/* Layer 2: 为什么这么做（逐行定位 + 单行删除） */}
      {activeFindings.length > 0 && (
        <div className="pst-findings" aria-label="逐行处理建议">
          {activeFindings.map((finding) => {
            const tierMeta = DLP_TIER_META[finding.tier];
            return (
              <div key={finding.id} className="pst-finding-card">
                <div className="pst-finding-copy">
                  <div className="pst-finding-headline">
                    <span className={`ps-badge is-${tierMeta.tone}`}>{tierMeta.label}</span>
                    <span>{finding.lineHeadline}</span>
                  </div>
                  <div className="pst-finding-step">{finding.remediationStep}</div>
                  <div className="pst-finding-keep">{finding.keepSafeHint}</div>
                </div>
                <button
                  type="button"
                  className="dt-btn"
                  onClick={() => handleRemoveFinding(finding)}
                >
                  <Trash2 size={12} aria-hidden="true" />
                  <span>
                    {finding.endLine > finding.line
                      ? `删掉第 ${finding.line}–${finding.endLine} 行`
                      : `删掉第 ${finding.line} 行`}
                  </span>
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* Layer 3: 我怎么相信你（规则依据、脱敏预览、时间与说明） */}
      {text.trim().length > 0 && (
        <details className="pst-evidence">
          <summary>查看发现的问题和处理结果</summary>
          <div className="pst-evidence-body">
            {activeFindings.length > 0 && (
              <div className="pst-evidence-list">
                {activeFindings.map((finding) => (
                  <div key={`ev-${finding.id}`} className="pst-evidence-row">
                    <span className="pst-evidence-left">
                      <span className="dt-tag">{finding.categoryLabel}</span>
                      <span>
                        {finding.endLine > finding.line
                          ? `第 ${finding.line}–${finding.endLine} 行`
                          : `第 ${finding.line} 行`}
                      </span>
                      <code className="dt-row-mono">{finding.maskedPreview}</code>
                    </span>
                    <span className="ps-card-meta">
                      当前策略：{DLP_ACTION_LABELS[finding.action]}
                    </span>
                  </div>
                ))}
              </div>
            )}

            <div>
              <div className="pst-preview-label">隐藏敏感内容后的文字</div>
              <pre className="pst-preview-pre">{scan.redactedText}</pre>
            </div>

            <div className="pst-evidence-footer">
              <span>
                检查时间 {checkedAt || '--:--:--'} · 本地规则匹配，未写入本地存储或日志。
              </span>
              {onOpenPrivacyRules && (
                <button
                  type="button"
                  className="dt-btn-ghost"
                  onClick={onOpenPrivacyRules}
                >
                  去配置客户端自动拦截 →
                </button>
              )}
            </div>
          </div>
        </details>
      )}
    </section>
  );
}
