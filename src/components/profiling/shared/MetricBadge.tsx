import {
  CREDIBILITY_META,
  DATA_FIDELITY_META,
  VALUE_STATE_META,
  type DataFidelity,
  type MetricCredibility,
  type MetricValueState,
} from '../../../utils/profilingFormat';

export function MetricCredibilityBadge({
  credibility,
  compact = true,
}: {
  credibility: MetricCredibility;
  compact?: boolean;
}) {
  const meta = CREDIBILITY_META[credibility];
  return (
    <span
      className={`oc-cred-badge is-${meta.tone}`}
      title={meta.title}
      aria-label={meta.label}
    >
      <span className="oc-cred-dot" aria-hidden="true" />
      <span>{compact ? meta.short : meta.label}</span>
    </span>
  );
}

export function MetricValueStateBadge({ state }: { state: MetricValueState }) {
  const meta = VALUE_STATE_META[state];
  return <span className={`oc-state-badge is-${meta.tone}`}>{meta.label}</span>;
}

export function DataFidelityBadge({ fidelity }: { fidelity: DataFidelity }) {
  const meta = DATA_FIDELITY_META[fidelity];
  return <span className={`oc-pill is-${meta.tone}`}>{meta.label}</span>;
}
