import assert from 'node:assert/strict';
import test from 'node:test';
import type { Account } from '../types/account';
import type { CodexAccount } from '../types/codex';
import type { CodexLocalAccessCollection } from '../types/codexLocalAccess';
import type { WorkbuddyAccount } from '../types/workbuddy';
import {
  buildCodexApiServiceAccountView,
  codexApiServiceAcpSource,
  isCodexApiServiceAcpMember,
} from './codexApiServiceAccountView';

const memberIds = ['antigravity-oauth:present', 'workbuddy-oauth:present', 'workbuddy-oauth:removed'];
const collection = { accountIds: memberIds, gatewayMode: 'native' } as CodexLocalAccessCollection;
const baseSources = {
  antigravityAccounts: [{ id: 'present', email: 'antigravity@example.invalid' } as Account],
  workbuddyAccounts: [{
    id: 'present',
    email: 'workbuddy@example.invalid',
    access_token: '',
    created_at: 1,
    last_used: 1,
  } as WorkbuddyAccount],
  antigravityChecked: true,
  workbuddyChecked: true,
};

test('codexApiServiceAcpSource parses ACP prefixes and rejects non-ACP account IDs', () => {
  assert.deepEqual(codexApiServiceAcpSource('antigravity-oauth:acc-1'), {
    platform: 'antigravity',
    id: 'acc-1',
  });
  assert.deepEqual(codexApiServiceAcpSource('workbuddy-oauth:wb-2'), {
    platform: 'workbuddy',
    id: 'wb-2',
  });
  assert.equal(codexApiServiceAcpSource('codex-oauth:cx-1'), null);
  assert.equal(isCodexApiServiceAcpMember('antigravity-oauth:acc-1'), true);
  assert.equal(isCodexApiServiceAcpMember('plain-id'), false);
});

test('health view resolves ACP members by platform account and excludes broken references from healthAccounts', () => {
  const view = buildCodexApiServiceAccountView([], collection, baseSources);
  assert.equal(view.hasAcpMembers, true);
  assert.deepEqual(view.memberAccounts.map(({ id }) => id), memberIds);
  assert.deepEqual(view.healthAccounts.map(({ id }) => id), memberIds.slice(0, 2));
  assert.equal(view.unconfirmedAccountIds.size, 0);
});

test('unconfirmed platform checks mark missing ACP members as unconfirmed rather than deleted', () => {
  const view = buildCodexApiServiceAccountView([], collection, {
    ...baseSources,
    workbuddyChecked: false,
  });
  assert.deepEqual([...view.unconfirmedAccountIds], [memberIds[2]]);
  assert.deepEqual(view.healthAccounts.map(({ id }) => id), memberIds.slice(0, 2));
});

test('source issues classify auth, disabled, enterprise, stale quota, and query errors accurately', () => {
  const view = buildCodexApiServiceAccountView([], collection, {
    ...baseSources,
    antigravityAccounts: [{
      id: 'present',
      email: 'antigravity@example.invalid',
      disabled: true,
    } as Account],
    workbuddyAccounts: [
      { ...baseSources.workbuddyAccounts[0], status: 'reauth_required' },
      { ...baseSources.workbuddyAccounts[0], id: 'removed', quota_query_last_error: 'timeout' },
    ],
  });
  const byId = new Map(view.healthAccounts.map((row) => [row.id, row.service_source_issue]));
  assert.equal(byId.get('antigravity-oauth:present'), 'unavailable');
  assert.equal(byId.get('workbuddy-oauth:present'), 'auth');
  assert.equal(byId.get('workbuddy-oauth:removed'), 'unconfirmed');
  assert.ok(view.memberAccounts.every((row) => !row.service_source_issue));
});

test('named pools and direct API key scopes surface ACP issues even when unchecked from root pool', () => {
  const scoped: CodexLocalAccessCollection = {
    ...collection,
    accountIds: [],
    accountPools: [{ id: 'p', label: 'p', accountIds: [memberIds[0]] }],
    apiKeys: [{
      id: 'k',
      label: 'test',
      key: 'fixture',
      inheritAccountPool: false,
      accountIds: [memberIds[1]],
      allowedModels: [],
      excludedModels: [],
      tokenUsed: 0,
      enabled: true,
      createdAt: 1,
      updatedAt: 1,
    }],
  };
  const pending = buildCodexApiServiceAccountView([], scoped, {
    antigravityAccounts: [],
    workbuddyAccounts: [],
    antigravityChecked: false,
    workbuddyChecked: false,
  });
  assert.equal(pending.hasAcpMembers, true);
  assert.deepEqual([...pending.unconfirmedAccountIds].sort(), [memberIds[0], memberIds[1]]);

  const partial = buildCodexApiServiceAccountView([], scoped, {
    antigravityAccounts: [],
    workbuddyAccounts: [],
    antigravityChecked: false,
    workbuddyChecked: true,
  });
  assert.deepEqual([...partial.unconfirmedAccountIds], [memberIds[0]]);
});

test('stale Antigravity quota marks diagnostic health as unconfirmed without duplicating member rows', () => {
  const staleAg: Account = {
    id: 'present',
    email: 'antigravity@example.invalid',
    token: { access_token: '', refresh_token: '', expires_in: 0, expiry_timestamp: 0, token_type: '' },
    created_at: 1,
    last_used: 1,
    quota: { models: [], last_updated: 1, quota_data_stale: true },
  };
  const view = buildCodexApiServiceAccountView(
    [{ id: 'existing-codex', email: 'c@example.invalid', api_credential_kind: 'antigravity_acp' } as CodexAccount],
    { accountIds: [memberIds[0]], gatewayMode: 'native' } as CodexLocalAccessCollection,
    { ...baseSources, antigravityAccounts: [staleAg], workbuddyAccounts: [] },
  );
  assert.deepEqual(view.memberAccounts.map((r) => r.id), [memberIds[0]]);
  const healthRow = view.healthAccounts.find((r) => r.id === memberIds[0]);
  assert.equal(healthRow?.service_source_issue, 'unconfirmed');
});
