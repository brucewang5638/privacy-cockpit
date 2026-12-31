import assert from 'node:assert/strict';
import test from 'node:test';
import {
  cycleAmbientPreview,
  formatHourFloat,
  getAmbientState,
  PERIOD_ORDER,
  resetAmbientAuto,
  SEASONS,
  setAmbientPreview,
  subscribeAmbient,
} from './songsongAmbient';

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value); },
    removeItem: (key: string) => { map.delete(key); },
  };
}

test('formatHourFloat wraps, rounds, and zero-pads clock labels', () => {
  assert.equal(formatHourFloat(0), '00:00');
  assert.equal(formatHourFloat(8.5), '08:30');
  assert.equal(formatHourFloat(23.75), '23:45');
  assert.equal(formatHourFloat(-1), '23:00');
  assert.equal(formatHourFloat(24), '00:00');
  assert.equal(formatHourFloat(Number.NaN), '12:00');
  assert.equal(SEASONS.length, 4);
  assert.equal(PERIOD_ORDER.length, 8);
});

test('setAmbientPreview, cycleAmbientPreview, resetAmbientAuto, and subscribeAmbient manage preview lifecycle', (t) => {
  const storage = createMemoryStorage();
  const root = { dataset: {} as Record<string, string> };
  let metaThemeColor = '';
  const previousWindow = (globalThis as { window?: unknown }).window;
  const previousDocument = (globalThis as { document?: unknown }).document;
  Object.defineProperty(globalThis, 'window', {
    value: { localStorage: storage },
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'document', {
    value: {
      documentElement: root,
      querySelector: () => ({
        setAttribute: (_name: string, val: string) => { metaThemeColor = val; },
      }),
    },
    configurable: true,
    writable: true,
  });
  t.after(() => {
    resetAmbientAuto();
    Object.defineProperty(globalThis, 'window', { value: previousWindow, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'document', { value: previousDocument, configurable: true, writable: true });
  });

  const updates: string[] = [];
  const unsubscribe = subscribeAmbient((state) => {
    updates.push(`${state.season}:${state.period}:${state.isPreview ? 'p' : 'a'}`);
  });

  const autumnNight = setAmbientPreview({ season: 'autumn', period: 'night' });
  assert.equal(autumnNight.season, 'autumn');
  assert.equal(autumnNight.period, 'night');
  assert.equal(autumnNight.isNight, true);
  assert.equal(autumnNight.isPreview, true);
  assert.equal(root.dataset.theme, 'dark');
  assert.equal(root.dataset.ambientMode, 'preview');
  assert.equal(metaThemeColor, autumnNight.themeColor);

  const springAfternoon = setAmbientPreview({ season: 'spring', hourFloat: 15.5 });
  assert.equal(springAfternoon.period, 'afternoon');
  assert.equal(springAfternoon.isNight, false);
  assert.match(springAfternoon.speech, /春日午后/);
  assert.equal(root.dataset.theme, 'light');

  const restored = resetAmbientAuto();
  assert.equal(restored.isPreview, false);
  assert.equal(root.dataset.ambientMode, 'auto');
  assert.equal(getAmbientState().isPreview, false);

  // Cycle through all 8 periods until it wraps back to auto.
  let wrapped = false;
  for (let i = 0; i < PERIOD_ORDER.length + 1; i += 1) {
    const res = cycleAmbientPreview();
    if (res.restored) {
      wrapped = true;
      break;
    }
  }
  assert.equal(wrapped, true);
  assert.ok(updates.length >= 4);
  unsubscribe();
});
