import { Sparkles } from 'lucide-react';

export interface ViewLeadTag {
  label: string;
  basis?: string;
  tone?: 'accent' | 'ok' | 'warn' | 'muted';
}

interface ViewLeadBannerProps {
  eyebrow: string;
  headline: string;
  note?: string | null;
  tags?: ViewLeadTag[];
  aside?: React.ReactNode;
}

export function ViewLeadBanner({ eyebrow, headline, note, tags, aside }: ViewLeadBannerProps) {
  return (
    <section className="dt-group oc-lead-card">
      <div className="oc-lead-main">
        <div className="oc-lead-eyebrow">
          <Sparkles size={12} />
          <span>{eyebrow}</span>
        </div>
        <p className="oc-lead-headline">{headline}</p>
        {note && <p className="oc-lead-note">{note}</p>}
        {tags && tags.length > 0 && (
          <div className="oc-lead-tags">
            {tags.map((tag) => (
              <span
                key={tag.label}
                className={`oc-pill is-${tag.tone ?? 'muted'}`}
                title={tag.basis}
              >
                {tag.label}
                {tag.basis ? ` · ${tag.basis}` : ''}
              </span>
            ))}
          </div>
        )}
      </div>
      {aside && <div className="oc-lead-aside">{aside}</div>}
    </section>
  );
}
