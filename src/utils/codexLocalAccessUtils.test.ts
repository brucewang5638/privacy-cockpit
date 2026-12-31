import assert from 'node:assert/strict';
import test from 'node:test';
import type { CodexAccount } from '../types/codex';
import type { CodexModelProvider } from '../services/codexModelProviderService';
import {
  modelCapabilitiesFromAccount,
  modelInputStates,
  resolveCodexAutofillKeyId,
  resolveCodexModelProviderForApiKey,
} from './codexModelProviderKeyConfig';
import {
  codexProviderNeedsProtocolGateway,
  filterCodexLocalAccessAccountIds,
  getCodexLocalAccessAccountIneligibleReason,
  isCodexChatCompletionsApiKeyAccount,
  isCodexOAuthBindingEligibleAccount,
  resolveCodexLocalAccessInitialAccountIds,
  resolveCodexMemberImagePolicy,
  resolveImportedCodexAccountIdsForLocalAccess,
} from './codexLocalAccessAccounts';
import {
  getCodexJwtExpiration,
  isCodexAccountReauthRequired,
  isCodexApiOnlyAccessTokenUsable,
  isCodexRefreshTokenReauthReason,
  isCodexRefreshTokenReusedReason,
  isCodexServerRevokedReauth,
  parseCodexSwitchAuthFailure,
} from './codexSwitchAuthFailure';

function makeCodexAccount(overrides: Partial<CodexAccount> = {}): CodexAccount {
  return {
    id: 'acc-1',
    email: 'acc@example.invalid',
    auth_mode: 'oauth',
    tokens: { access_token: '', refresh_token: 'rt-1', id_token: '' },
    created_at: 1,
    last_used: 1,
    ...overrides,
  };
}

function makeJwt(exp: number): string {
  const b64 = (obj: object) =>
    Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
  return `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ exp })}.sig`;
}

test('resolveCodexMemberImagePolicy disables hosted images for official and ChatGPT plan accounts', () => {
  const apiKeyAcc = makeCodexAccount({ id: 'api-1', auth_mode: 'apikey' });
  const oauthAcc = makeCodexAccount({ id: 'oauth-1', auth_mode: 'oauth' });
  assert.equal(resolveCodexMemberImagePolicy(apiKeyAcc), 'disabled');
  assert.equal(resolveCodexMemberImagePolicy(oauthAcc), 'inherit');
  assert.equal(resolveCodexMemberImagePolicy(apiKeyAcc, 'enabled', true), 'disabled');
  assert.equal(resolveCodexMemberImagePolicy(oauthAcc, 'enabled', true), 'disabled');
});

test('codexProviderNeedsProtocolGateway and eligibility rules filter pending and web-session accounts', () => {
  assert.equal(codexProviderNeedsProtocolGateway({ api_wire_api: 'chat_completions' }), true);
  assert.equal(codexProviderNeedsProtocolGateway({ api_wire_api: 'anthropic' }), true);
  assert.equal(codexProviderNeedsProtocolGateway({ api_wire_api: 'responses' }), false);
  assert.equal(codexProviderNeedsProtocolGateway({ api_base_url: 'https://api.deepseek.com/v1' }), true);
  assert.equal(codexProviderNeedsProtocolGateway({ api_base_url: 'https://api.openai.com/v1' }), false);

  const deepseekKey = makeCodexAccount({
    id: 'ds',
    auth_mode: 'apikey',
    api_base_url: 'https://api.deepseek.com/v1',
  });
  assert.equal(isCodexChatCompletionsApiKeyAccount(deepseekKey), true);

  const pending = makeCodexAccount({
    id: 'p',
    authorization_status: 'pending',
    tokens: { access_token: '', refresh_token: '', id_token: '' },
  });
  const webSession = makeCodexAccount({ id: 'w', token_source_mode: 'chatgpt_web_session' });
  const ready = makeCodexAccount({ id: 'ok' });
  assert.equal(getCodexLocalAccessAccountIneligibleReason(pending), 'pending_oauth');
  assert.equal(getCodexLocalAccessAccountIneligibleReason(webSession), 'web_session_quota_only');
  assert.equal(getCodexLocalAccessAccountIneligibleReason(ready), null);
  assert.equal(isCodexOAuthBindingEligibleAccount(ready), true);
  assert.equal(isCodexOAuthBindingEligibleAccount(webSession), false);
  assert.equal(isCodexOAuthBindingEligibleAccount(deepseekKey), false);
});

test('filterCodexLocalAccessAccountIds retains saved paused or unread members on partial reads', () => {
  const ready = makeCodexAccount({ id: 'ready' });
  const saved = { accountIds: ['ready', 'missing-saved', 'paused-one'], pausedAccountIds: ['paused-one'] };
  assert.deepEqual(
    resolveCodexLocalAccessInitialAccountIds(['a', 'a', 'b'], [], false, saved),
    ['a', 'b'],
  );
  assert.deepEqual(
    filterCodexLocalAccessAccountIds(['ready', 'missing-saved', 'paused-one', 'unknown-new'], [ready], saved),
    ['ready', 'missing-saved', 'paused-one'],
  );
  assert.deepEqual(resolveImportedCodexAccountIdsForLocalAccess([ready], true, false), ['ready']);
  assert.deepEqual(resolveImportedCodexAccountIdsForLocalAccess([ready], false, false), []);
});

test('model capabilities and per-key config resolution isolate catalogs without mutating provider defaults', () => {
  const provider: CodexModelProvider = {
    id: 'prov-1',
    name: 'Relay',
    baseUrl: 'https://relay.example.invalid/v1',
    wireApi: 'responses',
    modelCatalog: ['m-a', 'm-b'],
    modelContextWindows: { 'm-a': 128000, 'm-b': 200000 },
    modelCapabilities: { 'm-a': { supportsVision: true }, 'm-b': { supportsAudio: true } },
    visionRoutingModel: 'm-b',
    supportsWebsockets: false,
    createdAt: 1,
    updatedAt: 1,
    apiKeys: [
      { id: 'k1', name: 'Key 1', apiKey: 'sk-key-1', modelCatalog: ['m-a'], visionRoutingModel: null, createdAt: 1, updatedAt: 1 },
    ],
  };
  assert.equal(resolveCodexAutofillKeyId(provider.apiKeys, 'missing', false), 'k1');
  assert.equal(resolveCodexAutofillKeyId(provider.apiKeys, 'k1', true), '');

  const resolved = resolveCodexModelProviderForApiKey(provider, 'sk-key-1');
  assert.deepEqual(resolved.modelCatalog, ['m-a']);
  assert.deepEqual(resolved.modelContextWindows, { 'm-a': 128000 });
  assert.equal(resolved.visionRoutingModel, undefined);
  assert.deepEqual(provider.modelCatalog, ['m-a', 'm-b']);

  const states = modelInputStates(
    modelCapabilitiesFromAccount({
      api_model_vision_support: { 'M-A': true },
      api_model_audio_support: { 'm-b': false },
    }),
    'supportsVision',
  );
  assert.deepEqual(states, { 'm-a': true });
});

test('codexSwitchAuthFailure parses structured errors, JWT expiry window, and revoked states', () => {
  const parsed = parseCodexSwitchAuthFailure(
    'Error: CODEX_SWITCH_AUTH_REQUIRED:{"accountId":"acc-9","reasonCode":"refresh_token_invalidated","apiOnlyAvailable":false,"accessTokenExpiresAt":1700000000,"message":"请重新登录"}',
  );
  assert.equal(parsed?.accountId, 'acc-9');
  assert.equal(parsed?.reasonCode, 'refresh_token_invalidated');
  assert.equal(parsed?.apiOnlyAvailable, false);
  assert.equal(parseCodexSwitchAuthFailure('plain network error'), null);

  const now = 1_700_000_000;
  const freshJwt = makeJwt(now + 600);
  const expiringJwt = makeJwt(now + 120);
  assert.equal(getCodexJwtExpiration(freshJwt), now + 600);
  assert.equal(getCodexJwtExpiration('not-a-jwt'), null);

  assert.equal(
    isCodexApiOnlyAccessTokenUsable(makeCodexAccount({ tokens: { access_token: freshJwt, id_token: '' } }), now),
    true,
  );
  assert.equal(
    isCodexApiOnlyAccessTokenUsable(makeCodexAccount({ tokens: { access_token: expiringJwt, id_token: '' } }), now),
    false,
  );
  assert.equal(
    isCodexApiOnlyAccessTokenUsable(
      makeCodexAccount({
        tokens: { access_token: freshJwt, id_token: '' },
        quota_error: { message: 'API 返回错误 401', timestamp: now },
      }),
      now,
    ),
    false,
  );

  assert.equal(isCodexRefreshTokenReusedReason('refresh_token_reused'), true);
  assert.equal(isCodexRefreshTokenReauthReason('refresh_token_reused'), false);
  assert.equal(isCodexRefreshTokenReauthReason('unsupported_country_region_territory'), false);
  assert.equal(isCodexRefreshTokenReauthReason('proxy_connection_failed'), false);
  assert.equal(isCodexRefreshTokenReauthReason('invalid_grant'), true);

  const revoked = makeCodexAccount({ reauth_reason: 'refresh_token_invalidated' });
  assert.equal(isCodexServerRevokedReauth(revoked), true);
  assert.equal(isCodexAccountReauthRequired(revoked), true);
  assert.equal(isCodexApiOnlyAccessTokenUsable({ ...revoked, tokens: { access_token: freshJwt, id_token: '' } }, now), false);
});
