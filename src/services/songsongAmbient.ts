/**
 * 4-Season x 8-Period Ambient Theme Engine
 * Adapted for desktop client from songsong-clip-share's ambient.js.
 */

export type AmbientSeason = 'spring' | 'summer' | 'autumn' | 'winter';
export type AmbientPeriod =
  | 'dawn'
  | 'morning'
  | 'noon'
  | 'afternoon'
  | 'dusk'
  | 'evening'
  | 'night'
  | 'midnight';

export interface AmbientState {
  season: AmbientSeason;
  period: AmbientPeriod;
  seasonLabel: string;
  periodLabel: string;
  hourFloat: number;
  isNight: boolean;
  isPreview: boolean;
  shortLabel: string;
  label: string;
  timeText: string;
  speech: string;
  themeColor: string;
  dotColor: string;
}

export interface AmbientPreset {
  season: AmbientSeason;
  hourFloat?: number;
  period?: AmbientPeriod;
}

const STORAGE_KEY = 'songsong.ambient.v1';

export const SEASONS: readonly AmbientSeason[] = ['spring', 'summer', 'autumn', 'winter'];
export const PERIOD_ORDER: readonly AmbientPeriod[] = [
  'dawn',
  'morning',
  'noon',
  'afternoon',
  'dusk',
  'evening',
  'night',
  'midnight',
];

export const SEASON_LABELS: Record<AmbientSeason, string> = {
  spring: '春日',
  summer: '盛夏',
  autumn: '金秋',
  winter: '冬日',
};

export const PERIOD_LABELS: Record<AmbientPeriod, string> = {
  dawn: '破晓',
  morning: '晨光',
  noon: '正午',
  afternoon: '午后',
  dusk: '黄昏',
  evening: '初夜',
  night: '星夜',
  midnight: '静夜',
};

export const PERIOD_DEFAULT_HOURS: Record<AmbientPeriod, number> = {
  dawn: 6,
  morning: 8.5,
  noon: 12,
  afternoon: 15.5,
  dusk: 18,
  evening: 19.75,
  night: 22.25,
  midnight: 2,
};

const NIGHT_PERIODS = new Set<AmbientPeriod>(['evening', 'night', 'midnight']);

const THEME_COLORS: Record<AmbientSeason, Record<AmbientPeriod, string>> = {
  spring: {
    dawn: '#f7f3f0',
    morning: '#f2f6ee',
    noon: '#f5f8f2',
    afternoon: '#f5f6ee',
    dusk: '#f6efe5',
    evening: '#18271e',
    night: '#121e17',
    midnight: '#0e1712',
  },
  summer: {
    dawn: '#eff6f4',
    morning: '#edf5f3',
    noon: '#f1f7f5',
    afternoon: '#eff5f2',
    dusk: '#f5f0e6',
    evening: '#142628',
    night: '#101e20',
    midnight: '#0c1719',
  },
  autumn: {
    dawn: '#f8f2eb',
    morning: '#f7f3ea',
    noon: '#f8f5ef',
    afternoon: '#f8f2e8',
    dusk: '#f6eadc',
    evening: '#241d17',
    night: '#1c1611',
    midnight: '#15110d',
  },
  winter: {
    dawn: '#f2f4f8',
    morning: '#f0f5fa',
    noon: '#f2f6fa',
    afternoon: '#f3f5f6',
    dusk: '#f5eff0',
    evening: '#182534',
    night: '#121c28',
    midnight: '#0e1620',
  },
};

const DOT_COLORS: Record<AmbientSeason, { day: string; night: string }> = {
  spring: { day: '#3a8c3f', night: '#7ad87c' },
  summer: { day: '#0f766e', night: '#5eead4' },
  autumn: { day: '#c26d17', night: '#f0ad58' },
  winter: { day: '#1d6fa5', night: '#7cc4fa' },
};

const SPEECH_BY_PERIOD: Record<AmbientPeriod, string> = {
  dawn: '破晓微光已就绪，开始前先核查一下出口 IP 与遥测状态吧。',
  morning: '晨光清朗，所有 20+ AI 平台账号与隐私规则已待命。',
  noon: '正午高效时段，保持干净工作区路径与最小信息暴露。',
  afternoon: '午后平稳运行中，需要切换账号可按 Ctrl+K 速达。',
  dusk: '黄昏暖调已启用，下班前可一键复核本机 ID 与防探测规则。',
  evening: '初夜蓝调护眼界面已开启，夜间操作更柔和不刺眼。',
  night: '星夜低对比模式运行中，守护你的对话与设备隐私。',
  midnight: '静夜低眩光护眼已开启，夜深注意休息，我继续帮你盯紧防线。',
};

const AFTERNOON_SPEECH_BY_SEASON: Record<AmbientSeason, string> = {
  spring: '春日午后清爽明亮，隐私防线与多平台工作台运行正常。',
  summer: '盛夏午后清凉低噪，随时可测一下直连与代理出口 IP。',
  autumn: '金秋午后温润护眼，建议将项目放进无用户名短路径工作区。',
  winter: '冬日午后清透安定，所有本地防探测规则持续生效中。',
};

type SavedPreview = {
  season?: AmbientSeason;
  hourFloat?: number;
  period?: AmbientPeriod;
};

let previewState: (SavedPreview & { stepped?: number }) | null = null;
let initialized = false;
let syncTimer: number | null = null;
const listeners = new Set<(state: AmbientState) => void>();

function resolveSeason(month: number): AmbientSeason {
  if (month >= 3 && month <= 5) return 'spring';
  if (month >= 6 && month <= 8) return 'summer';
  if (month >= 9 && month <= 11) return 'autumn';
  return 'winter';
}

function resolvePeriod(hour: number): AmbientPeriod {
  if (hour >= 5 && hour < 7) return 'dawn';
  if (hour >= 7 && hour < 11) return 'morning';
  if (hour >= 11 && hour < 14) return 'noon';
  if (hour >= 14 && hour < 17) return 'afternoon';
  if (hour >= 17 && hour < 19) return 'dusk';
  if (hour >= 19 && hour < 21) return 'evening';
  if (hour >= 21 && hour <= 23) return 'night';
  return 'midnight';
}

function clampHourFloat(value: number): number {
  if (!Number.isFinite(value)) return 12;
  const wrapped = ((value % 24) + 24) % 24;
  return Math.round(wrapped * 4) / 4;
}

export function formatHourFloat(hourFloat: number): string {
  const normalized = clampHourFloat(hourFloat);
  let hh = Math.floor(normalized);
  let mm = Math.round((normalized - hh) * 60);
  if (mm >= 60) {
    mm = 0;
    hh = (hh + 1) % 24;
  }
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

function formatClock(date: Date): string {
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

function readSavedPreview(): SavedPreview | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SavedPreview>;
    if (!parsed || typeof parsed !== 'object') return null;
    const season = parsed.season && parsed.season in SEASON_LABELS ? parsed.season : undefined;
    const period = parsed.period && parsed.period in PERIOD_LABELS ? parsed.period : undefined;
    const hourFloat =
      typeof parsed.hourFloat === 'number' && Number.isFinite(parsed.hourFloat)
        ? clampHourFloat(parsed.hourFloat)
        : undefined;
    if (!season && !period && hourFloat === undefined) return null;
    return { season, period, hourFloat };
  } catch {
    return null;
  }
}

function persistPreview(next: SavedPreview | null): void {
  try {
    if (!next) {
      window.localStorage.removeItem(STORAGE_KEY);
    } else {
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          season: next.season,
          hourFloat: next.hourFloat,
        }),
      );
    }
  } catch {
    // Ignore storage errors (private mode / quota).
  }
}

function compute(date = new Date(), preset: SavedPreview | null = previewState): AmbientState {
  const d = Number.isNaN(date.getTime()) ? new Date() : date;
  const season: AmbientSeason =
    preset?.season && preset.season in SEASON_LABELS
      ? preset.season
      : resolveSeason(d.getMonth() + 1);
  const hasHourOverride = typeof preset?.hourFloat === 'number' && Number.isFinite(preset.hourFloat);
  const hourFloat = hasHourOverride
    ? clampHourFloat(preset!.hourFloat!)
    : d.getHours() + d.getMinutes() / 60;
  const period: AmbientPeriod =
    preset?.period && preset.period in PERIOD_LABELS
      ? preset.period
      : resolvePeriod(Math.floor(hourFloat));
  const isNight = NIGHT_PERIODS.has(period);
  const isPreview = Boolean(preset);
  const shortLabel = `${SEASON_LABELS[season]} · ${PERIOD_LABELS[period]}`;
  const themeColor = THEME_COLORS[season][period];
  const dotColor = isNight ? DOT_COLORS[season].night : DOT_COLORS[season].day;

  return {
    season,
    period,
    seasonLabel: SEASON_LABELS[season],
    periodLabel: PERIOD_LABELS[period],
    hourFloat,
    isNight,
    isPreview,
    shortLabel,
    label: isPreview ? `${shortLabel} · 预览` : shortLabel,
    timeText: hasHourOverride ? formatHourFloat(hourFloat) : formatClock(d),
    speech: period === 'afternoon' ? AFTERNOON_SPEECH_BY_SEASON[season] : SPEECH_BY_PERIOD[period],
    themeColor,
    dotColor,
  };
}

function applyDom(state: AmbientState): AmbientState {
  if (typeof document === 'undefined') return state;
  const root = document.documentElement;
  if (root) {
    root.dataset.season = state.season;
    root.dataset.period = state.period;
    // Sync legacy platform subpages & native scrollbars with dark/light polarity.
    root.dataset.theme = state.isNight ? 'dark' : 'light';
    root.dataset.ambientMode = state.isPreview ? 'preview' : 'auto';
  }
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) metaTheme.setAttribute('content', state.themeColor);
  listeners.forEach((fn) => {
    try {
      fn(state);
    } catch {
      // Ignore subscriber errors.
    }
  });
  return state;
}

export function getAmbientState(): AmbientState {
  return compute(new Date(), previewState);
}

export function syncAmbientNow(): AmbientState {
  return applyDom(getAmbientState());
}

export function setAmbientPreview(options: {
  season?: AmbientSeason;
  period?: AmbientPeriod;
  hourFloat?: number;
}): AmbientState {
  const current = getAmbientState();
  const nextSeason: AmbientSeason =
    options.season && options.season in SEASON_LABELS
      ? options.season
      : previewState?.season ?? current.season;
  let nextHourFloat = previewState?.hourFloat ?? current.hourFloat;
  if (typeof options.hourFloat === 'number' && Number.isFinite(options.hourFloat)) {
    nextHourFloat = clampHourFloat(options.hourFloat);
  } else if (options.period && options.period in PERIOD_LABELS) {
    nextHourFloat = PERIOD_DEFAULT_HOURS[options.period];
  }
  previewState = { season: nextSeason, hourFloat: nextHourFloat };
  persistPreview(previewState);
  return applyDom(getAmbientState());
}

export function cycleAmbientPreview(): { state: AmbientState; restored: boolean } {
  const current = getAmbientState();
  if (!previewState) {
    const startIdx = (PERIOD_ORDER.indexOf(current.period) + 1) % PERIOD_ORDER.length;
    const startPeriod = NIGHT_PERIODS.has(current.period) ? 'dawn' : PERIOD_ORDER[startIdx];
    previewState = {
      season: current.season,
      hourFloat: PERIOD_DEFAULT_HOURS[startPeriod],
      stepped: 0,
    };
    persistPreview(previewState);
    return { state: applyDom(getAmbientState()), restored: false };
  }
  if ((previewState.stepped ?? 0) < PERIOD_ORDER.length - 1) {
    const nextPeriod =
      PERIOD_ORDER[(PERIOD_ORDER.indexOf(current.period) + 1) % PERIOD_ORDER.length];
    previewState = {
      season: previewState.season ?? current.season,
      hourFloat: PERIOD_DEFAULT_HOURS[nextPeriod],
      stepped: (previewState.stepped ?? 0) + 1,
    };
    persistPreview(previewState);
    return { state: applyDom(getAmbientState()), restored: false };
  }
  previewState = null;
  persistPreview(null);
  return { state: applyDom(getAmbientState()), restored: true };
}

export function resetAmbientAuto(): AmbientState {
  previewState = null;
  persistPreview(null);
  return syncAmbientNow();
}

export function subscribeAmbient(fn: (state: AmbientState) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function initSongsongAmbient(): AmbientState {
  if (!initialized) {
    initialized = true;
    if (typeof window !== 'undefined') {
      previewState = readSavedPreview();
      syncTimer = window.setInterval(syncAmbientNow, 60_000);
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) syncAmbientNow();
      });
    }
  }
  return syncAmbientNow();
}

export function disposeSongsongAmbientForHmr(): void {
  if (syncTimer !== null && typeof window !== 'undefined') {
    window.clearInterval(syncTimer);
    syncTimer = null;
  }
}
