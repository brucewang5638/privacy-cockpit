import assert from 'node:assert/strict';
import test from 'node:test';
import type { Account, ModelQuota } from '../types/account';
import {
  buildAntigravityAccountPresentation,
  getAntigravityModelQuotaDisplayItems,
  getAntigravityQuotaDisplayItems,
} from './platformAccountPresentation';
import { buildAccountTierCounts, buildAccountTierFilterOptions } from '../utils/accountFilters';

const t = ((key: string, options?: string | Record<string, unknown>) => {
  if (key === 'common.unknown') return '未知';
  if (typeof options === 'string') return options;
  return typeof options?.defaultValue === 'string' ? options.defaultValue : key;
}) as Parameters<typeof buildAntigravityAccountPresentation>[2];

const futureReset = '2030-01-01T00:00:00Z';

function account(models: ModelQuota[], stale?: boolean): Account {
  return {
    id: 'test',
    email: 'test@example.invalid',
    created_at: 0,
    last_used: 0,
    token: {
      access_token: '',
      refresh_token: '',
      expires_in: 0,
      expiry_timestamp: 0,
      token_type: '',
    },
    quota: { models, last_updated: 0, quota_summary_stale: stale },
  };
}

const model = (name: string, percentage: number): ModelQuota => ({
  name,
  percentage,
  reset_time: futureReset,
});

test('missing Antigravity plans use the neutral badge and remain filterable', () => {
  for (const subscriptionTier of [undefined, ' ', ' UNKNOWN ']) {
    const fixture = account([]);
    fixture.quota!.subscription_tier = subscriptionTier;
    const presentation = buildAntigravityAccountPresentation(fixture, [], t);
    assert.equal(presentation.planLabel, '未知');
    assert.equal(presentation.planClass, 'unknown');
    const counts = buildAccountTierCounts([fixture], {});
    assert.equal(counts.UNKNOWN, 1);
    assert.equal(counts.FREE, 0);
    const filter = buildAccountTierFilterOptions(
      (key) => (key === 'common.unknown' ? '未知' : key),
      counts,
    ).find(({ value }) => value === 'UNKNOWN');
    assert.equal(filter?.label, '未知 (1)');
  }

  const cases: Array<[string, string, string, boolean]> = [
    ['g1-pro-tier', 'PRO', 'pro', true],
    ['g1-ultra-tier', 'ULTRA 20X', 'ultra', true],
    ['G1_ULTRA_TIER', 'ULTRA 20X', 'ultra', true],
    ['g1-ultra-lite-tier', 'ULTRA 5X', 'ultra', true],
    ['G1_ULTRA_LITE_TIER', 'ULTRA 5X', 'ultra', true],
    ['Google AI Ultra 5x', 'ULTRA 5X', 'ultra', true],
    ['Google AI Ultra 20x', 'ULTRA 20X', 'ultra', true],
    ['g1-plus-tier', 'PLUS', 'plus', true],
    ['free-tier', 'FREE', 'free', false],
    ['standard-tier', 'FREE', 'free', false],
    ['Gemini Teams Standard', 'TEAM', 'enterprise', true],
    ['Gemini Enterprise Standard', 'ENTERPRISE', 'enterprise', true],
    ['legacy-tier', 'FREE', 'free', false],
    ['gcp-ge-ultra-tier', 'ULTRA', 'ultra', true],
    ['ws-ai-ultra-business-tier', 'ULTRA', 'ultra', true],
    ['gcp-ge-plus-tier', 'PLUS', 'plus', true],
    ['gcp-ge-standard-tier', 'FREE', 'free', false],
    ['gcp-enterprise-tier', 'ENTERPRISE', 'enterprise', true],
    ['ge-business-tier', 'BUSINESS', 'business', true],
    ['agy-business-paygo-tier', 'PAYGO', 'business', true],
    ['gcp-ge-edu-pro-tier', 'EDU PRO', 'pro', true],
    ['gcp-ge-edu-tier', 'EDU', 'individual', true],
    ['g1-unrecognized-tier', 'g1-unrecognized-tier', 'unknown', true],
  ];
  for (const [subscriptionTier, expectedLabel, expectedClass, expectsShortWindow] of cases) {
    const fixture = account([model('gemini-5h', 80), model('gemini-weekly', 90)]);
    fixture.quota!.subscription_tier = subscriptionTier;
    const presentation = buildAntigravityAccountPresentation(fixture, [], t);
    assert.equal(presentation.planLabel, expectedLabel, subscriptionTier);
    assert.equal(presentation.planClass, expectedClass, subscriptionTier);
    assert.equal(presentation.planTitle, subscriptionTier, subscriptionTier);
    assert.equal(
      presentation.quotaItems.some((item) => item.key === 'gemini:5h'),
      expectsShortWindow,
      subscriptionTier,
    );
  }
});

test('model quota items stay separate from account-wide quota window buckets', () => {
  const fixture = account([
    model('3p-5h', 100),
    model('3p-weekly', 0),
    model('gemini-argon-wtu-weekly', 25),
    { ...model('claude-sonnet', 0), display_name: 'Claude Sonnet' },
    { ...model('gemini-pro-high', 60), display_name: 'Gemini Pro High' },
    { ...model('gemini-pro-low', 90), display_name: 'Gemini Pro Low' },
  ]);
  const items = getAntigravityQuotaDisplayItems(fixture, []);
  const modelItems = getAntigravityModelQuotaDisplayItems(fixture);
  assert.deepEqual(
    modelItems.map(({ label, percentage, resetTime }) => [label, percentage, resetTime]),
    [
      ['Claude Sonnet', 0, futureReset],
      ['Gemini Pro High', 60, futureReset],
      ['Gemini Pro Low', 90, futureReset],
    ],
  );
  assert.ok(items.some((item) => item.label === 'Claude (5h)' && item.percentage === 100));
  assert.ok(items.some((item) => item.label === 'Claude (Weekly)' && item.percentage === 0));
});

test('explicit quota buckets preserve percentages and distant reset times unchanged', () => {
  const items = getAntigravityQuotaDisplayItems(
    account([
      model('3p-5h', 0),
      model('3p-weekly', 42),
      model('gemini-5h', 100),
      model('gemini-weekly', 0),
      model('gemini-carbon-wtu-weekly', 91),
      model('gemini-argon-wtu-weekly', 77),
    ]),
    [],
  );
  const byKey = new Map(items.map((item) => [item.key, item]));
  assert.equal(byKey.get('claude:5h')?.percentage, 0);
  assert.equal(byKey.get('claude:weekly')?.percentage, 42);
  assert.equal(byKey.get('gemini:5h')?.percentage, 100);
  assert.equal(byKey.get('gemini:weekly')?.percentage, 0);
  assert.equal(byKey.get('carbon:weekly')?.percentage, 91);
  assert.equal(byKey.has('gemini:argon-wtu-weekly'), false);
  assert.equal(byKey.has('argon:weekly'), false);
  assert.equal(byKey.get('claude:5h')?.resetTime, futureReset);
});
