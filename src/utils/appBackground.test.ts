import assert from 'node:assert/strict';
import test from 'node:test';
import {
  appBackgroundStyle,
  BACKGROUND_PRESETS,
  DEFAULT_APP_BACKGROUND,
  normalizeAppBackground,
} from './appBackground';

test('normalizeAppBackground validates presets, clamps ranges, and defaults safely', () => {
  assert.deepEqual(normalizeAppBackground(), DEFAULT_APP_BACKGROUND);
  assert.deepEqual(
    normalizeAppBackground({
      preset: 'unknown' as never,
      strength: 150,
      blur: -5,
      position: 'left' as never,
    }),
    { preset: 'default', strength: 100, blur: 0, position: 'center' },
  );
  assert.deepEqual(
    normalizeAppBackground({
      preset: 'forest',
      strength: Number.NaN,
      blur: 40,
      position: 'bottom',
    }),
    { preset: 'forest', strength: 55, blur: 20, position: 'bottom' },
  );
  assert.ok(BACKGROUND_PRESETS.includes('custom'));
});

test('appBackgroundStyle handles default, built-in gradients, and custom URL fallback', () => {
  assert.deepEqual(appBackgroundStyle(DEFAULT_APP_BACKGROUND, null), {
    backgroundImage: 'none',
    opacity: 0.55,
    filter: 'blur(0px)',
    backgroundPosition: 'center center',
  });

  const mist = appBackgroundStyle(
    { preset: 'mist', strength: 80, blur: 6, position: 'top' },
    null,
  );
  assert.match(String(mist.backgroundImage), /radial-gradient/);
  assert.equal(mist.opacity, 0.8);
  assert.equal(mist.filter, 'blur(6px)');
  assert.equal(mist.backgroundPosition, 'center top');

  assert.equal(
    appBackgroundStyle({ preset: 'custom', strength: 70, blur: 2, position: 'bottom' }, null).backgroundImage,
    'none',
  );
  assert.equal(
    appBackgroundStyle(
      { preset: 'custom', strength: 70, blur: 2, position: 'bottom' },
      'https://example.invalid/bg.png',
    ).backgroundImage,
    'url("https://example.invalid/bg.png")',
  );
});
