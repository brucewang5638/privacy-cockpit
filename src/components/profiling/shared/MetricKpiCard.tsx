import type { AnnotatedMetric, PeriodDelta } from '../../../services/profilingIndexService';
import {
  VALUE_STATE_META,
  formatDeltaPct,
  formatDurationMsSafe,
  formatExactInt,
  formatLargeNumber,
  formatPctSafe,
  formatUsdSafe,
} from '../../../utils/profilingFormat';
import { MetricCredibilityBadge } from './MetricBadge';

export type MetricFormatKind = 'count' | 'tokens' | 'usd' | 'pct' | 'ratio' | 'days' | 'duration';

interface MetricKpiCardProps {
  label: string;
  metric: AnnotatedMetric<number>;
  format?: MetricFormatKind;
  subText?: string;
  delta?: PeriodDelta;
  deltaInvertGood?: boolean;
  tone?: 'default' | 'ok' | 'warn' | 'err' | 'accent';
  onClick?: () => void;
}

function renderFormatted(val: number, format: MetricFormatKind): { text: string; title: string } {
  switch (format) {
    case 'tokens':
    case 'count':
      return { text: formatLargeNumber(val), title: `精确值：${formatExactInt(val)}` };
    case 'usd':
      return { text: formatUsdSafe(val), title: `估算金额：$${val.toFixed(4)}` };
    case 'pct':
      return { text: formatPctSafe(val, 1), title: `精确比例：${val.toFixed(2)}%` };
    case 'ratio':
      return { text: val.toFixed(1), title: `精确值：${val.toFixed(3)}` };
    case 'days':
      return { text: `${formatExactInt(val)} 天`, title: `精确天数：${formatExactInt(val)}` };
    case 'duration':
      return { text: formatDurationMsSafe(val), title: `精确估算：${formatDurationMsSafe(val)}` };
  }
}

export function MetricKpiCard({
  label,
  metric,
  format = 'count',
  subText,
  delta,
  deltaInvertGood = false,
  tone = 'default',
  onClick,
}: MetricKpiCardProps) {
  const isAvailable =
    metric.value !== null &&
    (metric.state === 'ok' || metric.state === 'zero' || metric.state === 'indexing');

  const formatted = isAvailable
    ? renderFormatted(metric.value as number, format)
    : {
        text: VALUE_STATE_META[metric.state]?.label ?? '—',
        title: metric.note || VALUE_STATE_META[metric.state]?.label || '',
      };

  const deltaClass = (() => {
    if (!delta || delta.deltaAbs === null || delta.deltaAbs === 0) return 'is-flat';
    const up = delta.deltaAbs > 0;
    if (deltaInvertGood) return up ? 'is-bad' : 'is-good';
    return up ? 'is-good' : 'is-bad';
  })();

  const inner = (
    <>
      <div className="oc-kpi-top">
        <span className="oc-kpi-label">{label}</span>
        <MetricCredibilityBadge credibility={metric.credibility} />
      </div>
      <div
        className={`oc-kpi-value${isAvailable ? '' : ' is-placeholder'}${tone !== 'default' ? ` is-${tone}` : ''}`}
        title={formatted.title}
      >
        {formatted.text}
      </div>
      <div className="oc-kpi-foot">
        <span className="oc-kpi-sub" title={metric.note || subText}>
          {isAvailable ? subText || metric.note || '—' : metric.note || '等待数据覆盖'}
        </span>
        {delta && delta.state === 'ok' && (
          <span className={`oc-kpi-delta ${deltaClass}`}>
            {formatDeltaPct(delta.deltaPct, delta.deltaAbs)}
          </span>
        )}
      </div>
    </>
  );

  if (onClick) {
    return (
      <button type="button" className="dt-group oc-kpi-card is-clickable" onClick={onClick}>
        {inner}
      </button>
    );
  }
  return <div className="dt-group oc-kpi-card">{inner}</div>;
}
