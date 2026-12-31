import assert from 'node:assert/strict';
import test from 'node:test';
import {
  codexCountryErrorKey,
  codexCountryErrorValues,
  codexCountryOptions,
} from './codexProxyCountry';
import {
  codexLaunchCanEditProxy,
  codexLaunchErrorKey,
  mapCodexSwitchProgressToLaunch,
  shouldDispatchSwitchedCli,
} from './codexLaunchProgress';
import { CODEX_API_SERVICE_BIND_ID } from '../types/instance';

test('codexCountryOptions returns sorted ISO entries with searchable English text', () => {
  const options = codexCountryOptions('zh-CN');
  assert.ok(options.length > 100);
  const us = options.find((item) => item.value === 'US');
  assert.ok(us);
  assert.match(us.label, /\(US\)$/);
  assert.match(us.searchText, /^US /);

  // Invalid BCP-47 locale falls back cleanly to raw ISO codes.
  const fallback = codexCountryOptions('not_a_valid_locale!!!');
  assert.ok(fallback.length === options.length);
  const jp = fallback.find((item) => item.value === 'JP');
  assert.equal(jp?.label, 'JP (JP)');
});

test('codexCountryErrorKey and codexCountryErrorValues parse mismatch and safe codes', () => {
  assert.equal(codexCountryErrorKey('Error: PROXY_COUNTRY_MISMATCH:US:JP'), 'codex.proxy.country.mismatch');
  assert.deepEqual(codexCountryErrorValues('Error: PROXY_COUNTRY_MISMATCH:US:JP'), {
    expected: 'US',
    actual: 'JP',
  });
  assert.deepEqual(codexCountryErrorValues('PROXY_COUNTRY_MISMATCH:us:jp'), {});
  assert.equal(codexCountryErrorKey('PROXY_COUNTRY_UNAVAILABLE'), 'codex.proxy.country.unavailable');
  assert.equal(codexCountryErrorKey('PROXY_COUNTRY_STORAGE'), 'codex.proxy.country.storage');
  assert.equal(codexCountryErrorKey('PROXY_COUNTRY_POLICY_DAMAGED'), 'codex.proxy.country.policyDamaged');
  assert.equal(codexCountryErrorKey('PROXY_COUNTRY_INVALID'), 'codex.proxy.country.invalid');
  assert.equal(codexCountryErrorKey('PROXY_COUNTRY_CHANGED'), 'codex.proxy.country.changed');
  assert.equal(codexCountryErrorKey('PROXY_COUNTRY_ROUTE_UNKNOWN'), 'codex.proxy.country.routeUnknown');
  assert.equal(codexCountryErrorKey('toString'), null);
  assert.equal(codexCountryErrorKey('UNKNOWN_ERROR'), null);
});

test('shouldDispatchSwitchedCli covers pending CLI switches and committed API Service bindings', () => {
  assert.equal(
    shouldDispatchSwitchedCli({ launchMode: 'app' }, { pendingSwitch: { launchMode: 'cli' } as never }),
    true,
  );
  assert.equal(
    shouldDispatchSwitchedCli({ launchMode: 'cli' }, { expectedSwitchBinding: CODEX_API_SERVICE_BIND_ID }),
    true,
  );
  assert.equal(
    shouldDispatchSwitchedCli({ launchMode: 'app' }, { expectedSwitchBinding: CODEX_API_SERVICE_BIND_ID }),
    false,
  );
  assert.equal(shouldDispatchSwitchedCli({ launchMode: 'cli' }, {}), false);
});

test('codexLaunchErrorKey and codexLaunchCanEditProxy classify launch and proxy errors', () => {
  assert.equal(
    codexLaunchErrorKey('Error: prefix CODEX_SESSION_VISIBILITY_ROLLBACK_FAILED details'),
    'codex.launchErrors.sessionRestoreFailed',
  );
  assert.equal(codexLaunchErrorKey('PROXY_COUNTRY_MISMATCH:US:DE'), 'codex.proxy.country.mismatch');
  assert.equal(codexLaunchErrorKey('PROXY_ENV_INVALID'), 'codex.proxy.env.invalid');
  assert.equal(codexLaunchErrorKey('CLIENT_PROXY_BOUND_PROXY_MISSING'), 'codex.proxy.boundProxyUnavailable');
  assert.equal(codexLaunchErrorKey('CLIENT_PROXY_TIMEOUT'), 'codex.proxy.operationTimeout');
  assert.equal(codexLaunchErrorKey('constructor'), null);

  assert.equal(codexLaunchCanEditProxy('PROXY_COUNTRY_MISMATCH:US:DE'), true);
  assert.equal(codexLaunchCanEditProxy('PROXY_ENTRY_PORT_UNAVAILABLE'), true);
  assert.equal(codexLaunchCanEditProxy('CLIENT_PROXY_BOUND_OAUTH_MISSING'), true);
  assert.equal(codexLaunchCanEditProxy('CODEX_PROCESS_SCAN_FAILED'), false);
  assert.equal(codexLaunchCanEditProxy('PROXY_ENV_INVALID'), false);
});

test('mapCodexSwitchProgressToLaunch normalizes step ids and detail fields', () => {
  assert.equal(mapCodexSwitchProgressToLaunch({ step: 'accessToken' }), null);

  const tokenEvent = mapCodexSwitchProgressToLaunch({
    type: 'start',
    accountId: 'acc-1',
    progress: 25,
    step: 'accessToken',
    stepStatus: 'running',
    details: { expiresAt: 1700000000, refreshDue: true },
    canRetry: true,
  });
  assert.ok(tokenEvent);
  assert.equal(tokenEvent.step, 'checkAccount');
  assert.equal(tokenEvent.instanceId, '__default__');
  assert.equal(tokenEvent.source, 'switch-service');
  assert.equal(tokenEvent.details.accessTokenExpiresAt, 1700000000);
  assert.equal(tokenEvent.details.accessTokenRefreshDue, true);
  assert.equal('expiresAt' in tokenEvent.details, false);

  const refreshEvent = mapCodexSwitchProgressToLaunch({
    accountId: 'acc-1',
    step: 'refreshTokens',
    details: { required: false },
  });
  assert.equal(refreshEvent?.step, 'prepareCredentials');
  assert.equal(refreshEvent?.details.refreshRequired, false);
  assert.equal('required' in (refreshEvent?.details ?? {}), false);
});
