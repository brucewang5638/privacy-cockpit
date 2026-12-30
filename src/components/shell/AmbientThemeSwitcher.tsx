import { useEffect, useRef, useState } from 'react';
import { Clock, RotateCcw } from 'lucide-react';
import {
  SEASONS,
  SEASON_LABELS,
  getAmbientState,
  resetAmbientAuto,
  setAmbientPreview,
  subscribeAmbient,
  type AmbientState,
} from '../../services/songsongAmbient';
import './AmbientThemeSwitcher.css';

export function AmbientThemeSwitcher() {
  const [ambient, setAmbient] = useState<AmbientState>(getAmbientState);
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    return subscribeAmbient(setAmbient);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div className="ss-ambient" ref={wrapRef}>
      <button
        type="button"
        className={`ss-ambient-trigger${open ? ' is-open' : ''}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={`切换四季与昼夜主题：当前 ${ambient.label}`}
        title="点击展开四季与24小时天光面板"
        onClick={() => setOpen((prev) => !prev)}
      >
        <span
          className="ss-ambient-dot"
          style={{ background: ambient.dotColor }}
          aria-hidden="true"
        />
        <span className="ss-ambient-label">{ambient.shortLabel}</span>
      </button>

      {open && (
        <div
          className="ss-ambient-popover"
          role="dialog"
          aria-label="四季与24小时天光切换"
        >
          <div className="ss-ambient-head">
            <div className="ss-ambient-title">
              <Clock size={13} aria-hidden="true" />
              <span>四季与昼夜天光</span>
            </div>
            <button
              type="button"
              className={`ss-ambient-auto-btn${!ambient.isPreview ? ' is-active' : ''}`}
              onClick={() => resetAmbientAuto()}
              title="恢复跟随系统时间与季节"
            >
              <RotateCcw size={11} aria-hidden="true" />
              <span>{ambient.isPreview ? '跟随本地时间' : '自动同步中'}</span>
            </button>
          </div>

          <div className="ss-ambient-seasons" role="group" aria-label="选择季节">
            {SEASONS.map((season) => (
              <button
                key={season}
                type="button"
                className={`ss-ambient-season-btn${ambient.season === season ? ' is-active' : ''}`}
                onClick={() => setAmbientPreview({ season })}
              >
                {SEASON_LABELS[season]}
              </button>
            ))}
          </div>

          <div className="ss-ambient-slider-block">
            <div className="ss-ambient-slider-meta">
              <span className="ss-ambient-slider-label">24 小时光影</span>
              <span className="ss-ambient-readout">
                {ambient.timeText} · {ambient.periodLabel}
              </span>
            </div>
            <input
              type="range"
              className="ss-ambient-slider"
              min={0}
              max={23.75}
              step={0.25}
              value={ambient.hourFloat}
              aria-label="拖动预览 24 小时天光"
              onChange={(e) => setAmbientPreview({ hourFloat: Number(e.target.value) })}
            />
          </div>
        </div>
      )}
    </div>
  );
}
