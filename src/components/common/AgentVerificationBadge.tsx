import { FlaskConical } from 'lucide-react';
import type { PlatformId } from '../../types/platform';
import { getAgentVerification, isAgentVerified } from '../../utils/platformVerification';

interface AgentVerificationBadgeProps {
  platformId: PlatformId | string;
  variant?: 'compact' | 'pill';
}

export function AgentVerificationBadge({
  platformId,
  variant = 'compact',
}: AgentVerificationBadgeProps) {
  const info = getAgentVerification(platformId);
  if (info.isVerified) {
    return null;
  }

  if (variant === 'pill') {
    return (
      <span
        className="av-badge is-pill is-unverified"
        title={info.tooltip}
        aria-label={info.pillLabel}
      >
        <FlaskConical size={11} aria-hidden="true" />
        <span>{info.pillLabel}</span>
      </span>
    );
  }

  return (
    <span
      className="av-badge is-compact is-unverified"
      title={info.tooltip}
      aria-label={info.pillLabel}
    >
      {info.compactLabel}
    </span>
  );
}

export function AgentUnverifiedBanner({
  platformId,
}: {
  platformId: PlatformId | 'all' | 'songsong_desk' | string;
}) {
  if (platformId === 'all' || platformId === 'songsong_desk' || isAgentVerified(platformId)) {
    return null;
  }
  const info = getAgentVerification(platformId);
  return (
    <div className="av-unverified-banner" role="note" aria-label={info.bannerTitle}>
      <FlaskConical size={14} className="av-banner-icon" aria-hidden="true" />
      <div className="av-banner-body">
        <strong>{info.bannerTitle}</strong>
        <span>{info.bannerDetail}</span>
      </div>
    </div>
  );
}
