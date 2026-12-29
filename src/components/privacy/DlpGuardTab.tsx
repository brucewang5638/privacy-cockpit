import { useMemo, useState } from 'react';
import { Check, Copy, Eraser, FlaskConical, ShieldAlert } from 'lucide-react';
import {
  DLP_ACTION_LABELS,
  DLP_CATEGORIES,
  DLP_TIER_META,
  SYNTHETIC_DLP_SAMPLE,
  scanSensitiveText,
  type DlpAction,
} from '../../services/privacyDlpService';
import { useSelfPrivacyStore } from '../../stores/useSelfPrivacyStore';
import { usePrivacyAuditStore } from '../../stores/usePrivacyAuditStore';
import { Eli5Tip } from '../common/Eli5Tip';

export function DlpGuardTab() {
  const [inputText, setInputText] = useState('');
  const [copied, setCopied] = useState(false);

  const actions = useSelfPrivacyStore((s) => s.dlpCategoryActions);
  const falsePositives = useSelfPrivacyStore((s) => s.dlpFalsePositiveFingerprints);
  const setDlpAction = useSelfPrivacyStore((s) => s.setDlpAction);
  const toggleFalsePositive = useSelfPrivacyStore((s) => s.toggleFalsePositive);
  const clearFalsePositives = useSelfPrivacyStore((s) => s.clearFalsePositives);
  const addEvent = usePrivacyAuditStore((s) => s.addEvent);

  const result = useMemo(
    () => scanSensitiveText(inputText, actions, falsePositives),
    [actions, falsePositives, inputText],
  );

  const handleLoadSample = () => {
    setInputText(SYNTHETIC_DLP_SAMPLE);
    addEvent({
      module: 'dlp',
      action: '加载合成样例进行脱敏试算',
      resultStatus: 'configured',
      summary: '仅在内存中执行本地检测，未写入任何敏感原文。',
    });
  };

  const handleCopyRedacted = async () => {
    if (!result.redactedText) return;
    try {
      await navigator.clipboard.writeText(result.redactedText);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
      addEvent({
        module: 'dlp',
        action: '复制脱敏后文本',
        resultStatus: 'configured',
        summary: `本次命中 ${result.findings.filter((f) => !f.ignored).length} 处敏感片段（原文未留存）。`,
      });
    } catch {}
  };

  return (
    <div className="ps-stack">
      {/* Honest 3-Layer Capability Boundary */}
      <section className="dt-group ps-card">
        <div className="ps-card-head">
          <div className="ps-card-head-left">
            <span className="ps-card-title">个人版 DLP 能力分层说明</span>
            <Eli5Tip text="第 1 层本地检测已真实可用；但第 2、3 层自动拦截需要客户端 Hook 与系统权限配合，目前尚未实现，不会包装成实时防护已生效。" />
          </div>
          <span className="ps-badge is-warning">部分生效</span>
        </div>
        <div className="ps-tier-strip">
          <div className="ps-tier-box">
            <strong>L1 · 手动检测与脱敏试算</strong>
            <span className="ps-badge is-safe">本地可用</span>
            <p>粘贴前先在下方扫描 8 类敏感信息并生成脱敏副本；原文仅留内存，不落盘。</p>
          </div>
          <div className="ps-tier-box">
            <strong>L2 · 发送前 Hook 自动检查</strong>
            <span className="ps-badge is-muted">尚未实现</span>
            <p>Codex / Claude Code 官方支持提交前检查 Hook（注意 Claude 不可改写原文）。</p>
          </div>
          <div className="ps-tier-box">
            <strong>L3 · 运行时文件与终端硬访问控制</strong>
            <span className="ps-badge is-muted">尚未实现</span>
            <p>需结合官方权限拒绝策略与系统沙箱实现，不可用 Markdown 规则代替。</p>
          </div>
        </div>
      </section>

      {/* Interactive Local Scanner & Redacted Preview */}
      <section className="dt-group ps-card">
        <div className="ps-card-head">
          <div className="ps-card-head-left">
            <ShieldAlert size={15} style={{ color: 'var(--dt-warn)' }} />
            <span className="ps-card-title">本地敏感内容检测与脱敏试算器</span>
          </div>
          <div className="ps-btn-row">
            <button type="button" className="dt-btn" onClick={handleLoadSample}>
              <FlaskConical size={12} />
              <span>填入合成测试样例</span>
            </button>
            <button type="button" className="dt-btn-ghost" onClick={() => setInputText('')}>
              <Eraser size={12} />
              <span>清空</span>
            </button>
          </div>
        </div>

        <p className="ps-muted-text">
          所有识别均在当前浏览器/桌面内存内完成，<b>严禁将你的粘贴原文保存到日志、统计或 localStorage</b>。请使用脱敏后副本发给 AI。
        </p>

        <div className="ps-two-col">
          <div className="ps-dlp-pane">
            <label htmlFor="dlp-raw-input" className="ps-pane-label">
              待发送文本（仅内存检测）
            </label>
            <textarea
              id="dlp-raw-input"
              className="ps-textarea"
              rows={8}
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              placeholder="在此粘贴代码、.env 片段或报错日志，点右上角可填入不含真实凭据的合成测试样例…"
            />
          </div>

          <div className="ps-dlp-pane">
            <div className="ps-pane-head">
              <span className="ps-pane-label">脱敏预览</span>
              <button
                type="button"
                className="dt-btn"
                disabled={!result.redactedText}
                onClick={() => void handleCopyRedacted()}
              >
                {copied ? <Check size={12} /> : <Copy size={12} />}
                <span>{copied ? '已复制脱敏文本' : '复制脱敏文本'}</span>
              </button>
            </div>
            <pre className="ps-preview-pre">
              {result.redactedText || '输入文本后此处实时生成安全脱敏版本…'}
            </pre>
          </div>
        </div>

        {/* Tier Counts & Findings Table */}
        <div className="ps-count-grid">
          <div className="ps-count-cell">
            <strong style={{ color: result.countsByTier.critical > 0 ? 'var(--dt-err)' : 'var(--dt-fg)' }}>
              {result.countsByTier.critical}
            </strong>
            <span>严重 · 默认阻止</span>
          </div>
          <div className="ps-count-cell">
            <strong style={{ color: result.countsByTier.high > 0 ? 'var(--dt-warn)' : 'var(--dt-fg)' }}>
              {result.countsByTier.high}
            </strong>
            <span>高风险 · 确认后处理</span>
          </div>
          <div className="ps-count-cell">
            <strong style={{ color: result.countsByTier.medium > 0 ? '#3b82f6' : 'var(--dt-fg)' }}>
              {result.countsByTier.medium}
            </strong>
            <span>中风险 · 建议脱敏</span>
          </div>
          <div className="ps-count-cell">
            <strong>{result.countsByTier.low}</strong>
            <span>一般提示</span>
          </div>
        </div>

        {result.findings.length > 0 && (
          <div className="ps-findings-list">
            {result.findings.map((f) => {
              const tMeta = DLP_TIER_META[f.tier];
              return (
                <div key={f.id} className={`ps-finding-row${f.ignored ? ' is-ignored' : ''}`}>
                  <span className={`ps-badge is-${tMeta.tone}`}>{tMeta.label}</span>
                  <span className="ps-finding-cat">{f.categoryLabel}</span>
                  <span className="ps-finding-line">第 {f.line} 行</span>
                  <code className="ps-finding-mask">{f.maskedPreview}</code>
                  <span className="ps-finding-act">{DLP_ACTION_LABELS[f.action]}</span>
                  <button
                    type="button"
                    className="dt-btn-ghost"
                    onClick={() => toggleFalsePositive(f.fingerprint)}
                  >
                    {f.ignored ? '取消误报' : '标为误报'}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* 8-Category Policy Customization */}
      <section className="dt-group">
        <div className="ps-card-head ps-pad-head">
          <div className="ps-card-head-left">
            <span className="ps-card-title">8 类敏感信息分级策略</span>
            <Eli5Tip text="修改后会自动切换为「自定义保护」模式。误报白名单仅保存不可逆哈希指纹，不存原文。" />
          </div>
          {falsePositives.length > 0 && (
            <button type="button" className="dt-btn-ghost" onClick={clearFalsePositives}>
              清空误报白名单 ({falsePositives.length})
            </button>
          )}
        </div>
        <div className="ps-policy-table">
          {DLP_CATEGORIES.map((cat) => {
            const tMeta = DLP_TIER_META[cat.tier];
            return (
              <div key={cat.id} className="dt-row">
                <div className="dt-row-info">
                  <span className="dt-row-label" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <span>{cat.label}</span>
                    <span className={`ps-badge is-${tMeta.tone}`}>{tMeta.label}</span>
                  </span>
                  <span className="dt-row-desc">{cat.description}</span>
                </div>
                <select
                  className="oc-select"
                  aria-label={`${cat.label} 处理策略`}
                  value={actions[cat.id]}
                  onChange={(e) => setDlpAction(cat.id, e.target.value as DlpAction)}
                >
                  {(['block', 'confirm', 'redact', 'info', 'off'] as DlpAction[]).map((a) => (
                    <option key={a} value={a}>{DLP_ACTION_LABELS[a]}</option>
                  ))}
                </select>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
