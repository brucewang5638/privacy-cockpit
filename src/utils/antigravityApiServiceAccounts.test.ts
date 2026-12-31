import assert from 'node:assert/strict';
import test from 'node:test';
import type { Account } from '../types/account';
import { getCodexPlanBadgePresentation, getCodexPlanFilterKey } from '../types/codex';
import {
  buildAntigravityAccountPresentation,
  buildCodexAccountPresentation,
} from '../presentation/platformAccountPresentation';
import { buildCodexServiceMemberView, filterCodexServiceMemberView } from './codexServiceMemberView';
import { buildCodexPlanFilterOptions } from './codexAccountOverview';
import { antigravityApiServiceAccounts } from './antigravityApiServiceAccounts';

const account = (id: string): Account => ({
  id,
  email: `${id}@example.invalid`,
  token: {
    access_token: 'fixture-secret',
    refresh_token: 'fixture-secret',
    expires_in: 30,
    expiry_timestamp: 30,
    token_type: 'Bearer',
  },
  created_at: 1,
  last_used: 1,
});

test('API account labels, ACP snapshots and plan filters agree with the Antigravity overview', () => {
  const plans = [
    'G1-ULTRA-LITE-TIER',
    'g1_ultra_lite_tier',
    'g1-ultra-tier',
    'G1-PRO-TIER',
    'free-tier',
    'future-tier',
    'UNKNOWN',
  ];
  const accounts = plans.map((subscription_tier, index) => ({
    ...account(String(index)),
    quota: { models: [], last_updated: 1, subscription_tier },
  }));
  const rows = antigravityApiServiceAccounts(accounts, null);
  const t = ((key: string) => key) as Parameters<typeof buildCodexAccountPresentation>[1];
  rows.forEach((row, index) => {
    const overview = buildAntigravityAccountPresentation(accounts[index], [], t);
    assert.equal(row.plan_type, plans[index] === 'UNKNOWN' ? undefined : plans[index]);
    const snapshot = {
      ...row,
      api_credential_kind: 'antigravity_acp',
      service_source_plan_badge: undefined,
    };
    for (const acc of [row, snapshot]) {
      const actual = buildCodexAccountPresentation(acc, t);
      assert.equal(actual.planLabel, overview.planLabel);
      assert.equal(actual.planClass.split(' ')[0], overview.planClass);
      assert.equal(
        getCodexPlanBadgePresentation(acc, { preserveRawNonProLabel: true }).label,
        overview.planLabel,
      );
      assert.equal(getCodexPlanFilterKey(acc), overview.planLabel.toUpperCase());
    }
  });
  const view = buildCodexServiceMemberView({
    accounts: rows,
    sourceAccounts: rows,
    memberIds: [],
    groups: [],
  });
  const filters = buildCodexPlanFilterOptions(view.counts);
  assert.ok(filters.some((item) => item.label === 'ULTRA 5X (2)'));
  assert.ok(filters.some((item) => item.label === 'ULTRA 20X (1)'));
  assert.ok(filters.some((item) => item.label === 'FREE (1)'));
  const selected = filterCodexServiceMemberView(view, {
    filterTypes: ['ULTRA 5X'],
    searchQuery: '',
    tagFilter: [],
    groupFilter: [],
    resolveDisplayName: (acc) => acc.email,
    compareAccounts: () => 0,
  });
  assert.deepEqual(
    selected.map((row) => row.id),
    rows.slice(0, 2).map((row) => row.id),
  );
  const [first] = rows;
  assert.equal(
    getCodexPlanBadgePresentation({
      ...first,
      api_credential_kind: 'workbuddy_acp',
      service_source_plan_badge: undefined,
    }).label,
    plans[0],
  );
});

test('Antigravity account selection respects gateway mode and retains existing inactive members', () => {
  const accounts = [
    account('ready'),
    { ...account('pending'), pending_oauth: true },
    { ...account('included'), disabled: true },
  ];
  const collection = {
    accountIds: ['antigravity-oauth:included'],
    antigravityAccountModels: { 'antigravity-oauth:included': [{ id: 'gemini' }] },
  };
  const rows = antigravityApiServiceAccounts(accounts, { ...collection, gatewayMode: 'native' });
  assert.deepEqual(
    rows.map(({ id }) => id),
    ['antigravity-oauth:ready', 'antigravity-oauth:included'],
  );
  assert.deepEqual(rows[1].api_model_catalog, ['antigravity/gemini']);
  assert.equal(JSON.stringify(rows).includes('fixture-secret'), false);
  assert.deepEqual(
    antigravityApiServiceAccounts([], { ...collection, gatewayMode: 'native' }).map(({ id }) => id),
    ['antigravity-oauth:included'],
  );
  assert.deepEqual(
    antigravityApiServiceAccounts(accounts, { ...collection, gatewayMode: 'sidecar' }).map(
      ({ id }) => id,
    ),
    ['antigravity-oauth:included'],
  );
});
