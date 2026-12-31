import assert from 'node:assert/strict';
import test from 'node:test';
import { loadHookModule } from '../../tests/helpers/reactHookHarness';
import type { ModelProviderUsageSummary } from './modelProviderUsageService';

const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value));

function loadUsageService(invokeImpl: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>) {
  return loadHookModule(new URL('./modelProviderUsageService.ts', import.meta.url), {
    '@tauri-apps/api/core': { invoke: invokeImpl },
    i18next: { default: { language: 'en' }, language: 'en' },
    '../utils/codexRemoteBinding': { codexRemoteBinding: async () => 'binding-1' },
    '../utils/codexSessionUsageFormat': {
      resolveMyriadUnits: (lang: string) =>
        lang.startsWith('zh') ? { tenThousand: '万', hundredMillion: '亿' } : null,
      formatSessionUsageTokensShort: (value: number) =>
        value >= 1_000_000 ? `${(value / 1_000_000).toFixed(1)}M` : `${value}`,
    },
  }, { URL });
}

test('buildUsageBaseUrlCandidates appends /v1 only for host root URLs', () => {
  const { exports: api } = loadUsageService(async () => ({}));
  assert.deepEqual(plain(api.buildUsageBaseUrlCandidates('   ')), []);
  assert.deepEqual(plain(api.buildUsageBaseUrlCandidates('https://relay.example.invalid')), [
    'https://relay.example.invalid',
    'https://relay.example.invalid/v1',
  ]);
  assert.deepEqual(plain(api.buildUsageBaseUrlCandidates('https://relay.example.invalid/')), [
    'https://relay.example.invalid/',
    'https://relay.example.invalid/v1',
  ]);
  assert.deepEqual(plain(api.buildUsageBaseUrlCandidates('https://relay.example.invalid/v1')), [
    'https://relay.example.invalid/v1',
  ]);
  assert.deepEqual(plain(api.buildUsageBaseUrlCandidates('not-a-url')), ['not-a-url']);
});

test('queryModelProviderUsage retries /v1 on detect failure and attaches remote binding', async () => {
  const calls: Array<{ cmd: string; args?: Record<string, unknown> }> = [];
  const { exports: api } = loadUsageService(async (cmd, args) => {
    calls.push({ cmd, args });
    if (args?.baseUrl === 'https://relay.example.invalid') {
      throw new Error('PROVIDER_USAGE_HTTP_404');
    }
    return {
      modelStatsCount: 1,
      latencyMs: 12,
      cockpit: { url: 'https://relay.example.invalid' },
    };
  });

  const summary = await api.queryModelProviderUsage({
    baseUrl: 'https://relay.example.invalid',
    apiKey: 'sk-SYNTHETIC-1',
  });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].cmd, 'codex_query_model_provider_usage');
  assert.equal(calls[1].args?.baseUrl, 'https://relay.example.invalid/v1');
  assert.equal(summary.sourceBinding, 'binding-1');

  assert.equal(api.isRelayBalanceDisabledError('Error: PROVIDER_RELAY_BALANCE_DISABLED'), true);
  assert.equal(api.isModelProviderUsageUnavailableError('PROVIDER_USAGE_DETECT_FAILED'), true);
  assert.equal(api.isModelProviderUsageUnavailableError('NETWORK_TIMEOUT'), false);
});

test('resolveNewApiQuotaSnapshot and presentNewApiQuota handle unlimited, partial, and finite quotas', () => {
  const { exports: api } = loadUsageService(async () => ({}));
  const finite: ModelProviderUsageSummary = {
    mode: 'new_api',
    unit: 'USD',
    quotaLimit: 100,
    quotaUsed: 35,
    modelStatsCount: 0,
    latencyMs: 10,
    details: [{ key: 'expiresAt', label: 'Expires', value: '1800000000' }],
  };
  assert.deepEqual(plain(api.resolveNewApiQuotaSnapshot(finite)), {
    granted: 100,
    available: 65,
    expiresAt: 1800000000,
  });
  assert.deepEqual(plain(api.presentNewApiQuota(finite, 'Unlimited', 'N/A')), {
    text: '$65.00 / $100',
    percent: 65,
    expiresAt: 1800000000,
  });

  const unlimited: ModelProviderUsageSummary = {
    quotaUnlimited: true,
    modelStatsCount: 0,
    latencyMs: 5,
    details: [{ key: 'hardLimitUsd', label: 'Limit', value: '100000000' }],
  };
  assert.deepEqual(plain(api.presentNewApiQuota(unlimited, 'Unlimited', 'N/A')), {
    text: 'Unlimited',
    percent: 100,
    expiresAt: null,
  });
  assert.deepEqual(plain(api.presentNewApiQuota(undefined, 'Unlimited', 'N/A')), {
    text: 'N/A',
    percent: null,
    expiresAt: null,
  });
});

test('usage mode detection and money/integer/token formatters cover edge values', () => {
  const { exports: api } = loadUsageService(async () => ({}));
  assert.equal(api.resolveModelProviderUsageMode(undefined), null);
  assert.equal(api.resolveModelProviderUsageMode({ cockpit: {}, modelStatsCount: 0, latencyMs: 1 }), 'cockpit');
  assert.equal(api.resolveModelProviderUsageMode({ todayRequests: 3, modelStatsCount: 0, latencyMs: 1 }), 'sub2api');
  assert.equal(
    api.resolveModelProviderUsageMode({
      details: [{ key: 'totalGranted', label: 'G', value: '10' }],
      modelStatsCount: 0,
      latencyMs: 1,
    }),
    'new_api',
  );
  assert.equal(api.formatModelProviderUsageMoney(undefined), '-');
  assert.equal(api.formatModelProviderUsageMoney(42.5, 'USD'), '$42.50');
  assert.equal(api.formatModelProviderUsageMoney(120, 'CNY'), '¥120');
  assert.equal(api.formatModelProviderUsageMoney(79.6, '%'), '80%');
  assert.equal(api.formatModelProviderUsageMoney(12.3, ''), '12.30');
  assert.equal(api.formatModelProviderUsageInteger(12345.7), '12,346');
  assert.equal(api.formatModelProviderUsageTokenCount(2_500_000), '2.5M');
});
