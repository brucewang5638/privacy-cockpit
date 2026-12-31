import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { loadHookModule } from '../../../tests/helpers/reactHookHarness';
import {
  buildMonotoneSvgPath,
  computeMonotoneTangents,
  computeNiceAxisMax,
  formatEditorialPercent,
  formatEditorialUsd,
} from './usageMonotoneMath';

test('usageMonotoneMath computes safe monotone tangents and bounded SVG paths', () => {
  assert.deepEqual(computeMonotoneTangents([]), []);
  assert.deepEqual(computeMonotoneTangents([{ x: 0, y: 10 }]), [0]);
  assert.equal(buildMonotoneSvgPath([]), '');
  assert.equal(buildMonotoneSvgPath([{ x: 1, y: 2 }]), 'M 1.00 2.00');

  const points = [
    { x: 0, y: 0 },
    { x: 10, y: 100 },
    { x: 20, y: 100 },
    { x: 30, y: 20 },
  ];
  const tangents = computeMonotoneTangents(points);
  assert.equal(tangents.length, 4);
  assert.equal(tangents[1], 0);
  assert.equal(tangents[2], 0);

  const svgPath = buildMonotoneSvgPath(points, 0, 100);
  assert.match(svgPath, /^M 0\.00 0\.00 C /);
  assert.equal(svgPath.includes('NaN'), false);
});

test('usageMonotoneMath computes nice axis maximums and formats USD/percent', () => {
  assert.equal(computeNiceAxisMax(0), 1);
  assert.equal(computeNiceAxisMax(Number.NaN), 1);
  assert.equal(computeNiceAxisMax(1), 1);
  assert.equal(computeNiceAxisMax(1.4), 2);
  assert.equal(computeNiceAxisMax(3.2), 5);
  assert.equal(computeNiceAxisMax(7.1), 10);

  assert.equal(formatEditorialUsd(0), '$0.00');
  assert.equal(formatEditorialUsd(0.0042), '$0.0042');
  assert.equal(formatEditorialUsd(12.3), '$12.30');

  assert.equal(formatEditorialPercent(0), '0%');
  assert.equal(formatEditorialPercent(-0.1), '0%');
  assert.equal(formatEditorialPercent(0.0005), '<0.1%');
  assert.equal(formatEditorialPercent(0.254), '25.4%');
  assert.equal(formatEditorialPercent(0.9999), '100%');
});

test('UsageShareBar hides empty totals and renders accessible segments and legend', () => {
  const harness = loadHookModule(new URL('./UsageShareBar.tsx', import.meta.url), {
    './usageMonotoneMath': { formatEditorialPercent },
  });
  const { UsageShareBar, usageGrayscaleTone } = harness.exports;
  assert.equal(usageGrayscaleTone(0), usageGrayscaleTone(5));

  const empty = renderToStaticMarkup(
    harness.render(() => UsageShareBar({
      title: 'Tokens',
      segments: [{ id: 'a', label: 'A', value: 0, color: '#000' }],
      formatValue: (v: number) => `${v}`,
    })),
  );
  assert.equal(empty, '');

  const html = renderToStaticMarkup(
    harness.render(() => UsageShareBar({
      title: 'Model Share',
      segments: [
        { id: 'c', label: 'Claude', value: 30, color: '#111' },
        { id: 'g', label: 'Gemini', value: 70, color: '#999' },
        { id: 'ignored', label: 'Zero', value: 0, color: '#ccc' },
      ],
      formatValue: (v: number) => `${v}k`,
      aside: '100k total',
    })),
  );
  assert.match(html, /Model Share/);
  assert.match(html, /100k total/);
  assert.match(html, /Claude · 30k · 30\.0%/);
  assert.match(html, /Gemini · 70k · 70\.0%/);
  assert.doesNotMatch(html, /ignored|Zero/);
});
