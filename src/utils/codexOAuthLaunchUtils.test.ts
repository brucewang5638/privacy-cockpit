import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CODEX_OPEN_ADD_ACCOUNT_EVENT,
  CODEX_SUITE_ENSURE_MOUNTED_EVENT,
  requestCodexOpenAddAccount,
  takePendingCodexOpenAddAccountRequest,
} from './codexAddAccountRequest';
import { isCodexLaunchCancelled } from './codexLaunchCancellation';
import {
  codexLaunchCanEditProxy,
  codexLaunchErrorKey,
  mapCodexSwitchProgressToLaunch,
  shouldDispatchSwitchedCli,
} from './codexLaunchProgress';
import { isCodexRefreshTokenNoticeOnly, isCodexApiUsableReauthNotice } from './codexSwitchAuthFailure';
import type { CodexAccount } from '../types/codex';

test('isCodexLaunchCancelled handles raw strings and nested Error prefixes', () => {
  assert.equal(isCodexLaunchCancelled('CODEX_START_CANCELLED'), true);
  assert.equal(isCodexLaunchCancelled(new Error('CODEX_START_CANCELLED')), true);
  assert.equal(isCodexLaunchCancelled('Error: Error: CODEX_START_CANCELLED '), true);
  assert.equal(isCodexLaunchCancelled(new Error('OTHER_ERROR')), false);
});

test('requestCodexOpenAddAccount normalizes retry details, dispatches events, and consumes once', (t) => {
  const events: string[] = [];
  const origWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const target = new EventTarget();
  Object.defineProperty(globalThis, 'window', { configurable: true, value: target });
  t.after(() => {
    if (origWindow) Object.defineProperty(globalThis, 'window', origWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  });

  target.addEventListener(CODEX_SUITE_ENSURE_MOUNTED_EVENT, () => events.push('ensure'));
  target.addEventListener(CODEX_OPEN_ADD_ACCOUNT_EVENT, () => events.push('open'));

  requestCodexOpenAddAccount({
    targetAccountId: '  acc-1  ',
    retrySwitchAfterOAuth: true,
    retryInstanceLaunchAfterOAuth: true,
    retryInstanceId: ' inst-9 ',
    retryOAuthBinding: { targetKind: 'local_access', targetAccountId: ' bind-2 ' },
  });

  assert.deepEqual(events, ['ensure', 'open']);
  const consumed = takePendingCodexOpenAddAccountRequest();
  assert.equal(consumed?.targetAccountId, 'acc-1');
  assert.equal(consumed?.retryInstanceId, 'inst-9');
  assert.equal(consumed?.retryOAuthBinding?.targetAccountId, 'bind-2');
  assert.equal(consumed?.tab, 'tempLogin');
  assert.equal(takePendingCodexOpenAddAccountRequest(), null);
});

test('codexLaunchProgress maps switch events and classifies proxy/lifecycle error keys', () => {
  assert.equal(
    shouldDispatchSwitchedCli(
      { launchMode: 'cli' },
      { pendingSwitch: { launchMode: 'cli' } as any },
    ),
    true,
  );
  assert.equal(
    shouldDispatchSwitchedCli({ launchMode: 'app' }, {}),
    false,
  );

  assert.equal(codexLaunchErrorKey('CODEX_SWITCH_BINDING_FAILED'), 'codex.launchErrors.bindingFailed');
  assert.equal(codexLaunchErrorKey('PROXY_INVALID_URL'), 'codex.proxy.invalidUrl');
  assert.equal(codexLaunchErrorKey('PROXY_RUNTIME_NOT_READY'), 'codex.launchErrors.proxyEntryFailed');
  assert.equal(codexLaunchErrorKey('UNKNOWN_RANDOM_ERROR'), null);
  assert.equal(codexLaunchCanEditProxy('PROXY_INVALID_URL'), true);
  assert.equal(codexLaunchCanEditProxy('CODEX_SWITCH_BINDING_FAILED'), false);

  assert.equal(mapCodexSwitchProgressToLaunch({}), null);
  const mapped = mapCodexSwitchProgressToLaunch({
    accountId: 'acc-1',
    type: 'start',
    step: 'accessToken',
    stepStatus: 'running',
    progress: 25,
    details: { expiresAt: 1000, refreshDue: false },
  });
  assert.equal(mapped?.step, 'checkAccount');
  assert.equal(mapped?.details.accessTokenExpiresAt, 1000);
  assert.equal(mapped?.details.accessTokenRefreshDue, false);
  assert.equal('expiresAt' in (mapped?.details ?? {}), false);

  const refreshMapped = mapCodexSwitchProgressToLaunch({
    accountId: 'acc-1',
    step: 'refreshTokens',
    details: { required: true },
  });
  assert.equal(refreshMapped?.step, 'prepareCredentials');
  assert.equal(refreshMapped?.details.refreshRequired, true);
});

test('refresh_token and id_token reauth notices downgrade only when access token remains usable', () => {
  const now = 1_700_000_000;
  const freshJwt = [
    Buffer.from('{"alg":"HS256"}').toString('base64url'),
    Buffer.from(JSON.stringify({ exp: now + 900 })).toString('base64url'),
    'sig',
  ].join('.');
  const acc: CodexAccount = {
    id: 'acc-notice',
    email: 'notice@example.invalid',
    auth_mode: 'oauth',
    requires_reauth: true,
    reauth_reason: 'invalid_grant',
    tokens: { access_token: freshJwt, id_token: '' },
    created_at: 1,
    last_used: 1,
  };
  assert.equal(isCodexRefreshTokenNoticeOnly(acc, now), true);
  assert.equal(isCodexApiUsableReauthNotice(acc, now), true);

  const idExpired = { ...acc, reauth_reason: 'id_token expired' };
  assert.equal(isCodexRefreshTokenNoticeOnly(idExpired, now), false);
  assert.equal(isCodexApiUsableReauthNotice(idExpired, now), true);
});
