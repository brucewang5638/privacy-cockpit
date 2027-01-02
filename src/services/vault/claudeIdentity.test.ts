import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ClaudeLoginTarget } from '../../components/vault/ClaudeLoginTarget';
import { VaultIdentityStatus } from '../../components/vault/VaultIdentityStatus';
import assert from 'node:assert/strict';
import test from 'node:test';
import { adaptGenericAccount } from './platformAdapters';
import { accountIdentity, clientKeys, clientLabel, claudeRecommendationClient } from './accountIdentity';
import { activeAccountStore, applyBatchRefreshResult, beginRefreshTokensForBatch, FLAGSHIP_ACTIVE_PLATFORMS, resetActiveAccountSeqForTests } from './activeAccountStore';
import type { PlatformActiveAccountState } from './vaultTypes';

const row = (id: string, auth_mode: string) => adaptGenericAccount('claude_manager', {
  id, auth_mode, email: 'same@example.test', created_at: 1, last_used: 1,
}, null)!;
const state = (platformId: string, id: string | null, selectedAccountId = id) => ({
  platformId, selectedAccountId, localConfig: { status: id ? 'confirmed' : 'unsupported', accountId: id },
  runtimeClient: { status: 'not_checked' },
}) as PlatformActiveAccountState;

test('同一 Claude 入口按授权类型区分两个客户端，同邮箱可同时确认', () => {
  assert.deepEqual(clientKeys('claude_manager'), ['claude_code', 'claude_desktop']);
  assert.deepEqual(clientKeys('codex'), ['codex']);
  const states = {
    claude_manager: state('claude_manager', 'wrong'),
    claude_code: state('claude_code', 'c'), claude_desktop: state('claude_desktop', 'd'),
  };
  for (const mode of ['oauth', 'o_auth', 'setup_token', 'api_key', 'desktop_gateway', 'desktop_oauth', 'desktop_o_auth']) {
    const desktop = mode.startsWith('desktop');
    const item = row(desktop ? 'd' : 'c', mode);
    assert.equal(item.claudeClient, desktop ? 'claude_desktop' : 'claude_code');
    assert.equal(clientLabel(item), desktop ? 'Claude Desktop' : 'Claude Code');
    assert.deepEqual(accountIdentity(item, states, 'wrong'), { active: true, selectedInApp: true, localIdentityStatus: 'confirmed' });
  }
});

test('Desktop 会话加密只能标为上次选择，不套用汇总、Code 或缓存身份', () => {
  const item = row('d', 'desktop_oauth');
  const states = { claude_code: state('claude_code', 'd'), claude_manager: state('claude_manager', 'd') };
  assert.deepEqual(accountIdentity(item, states, 'd'), { active: false, selectedInApp: false, localIdentityStatus: 'not_checked' });
  assert.deepEqual(accountIdentity(item, { ...states, claude_desktop: state('claude_desktop', null, 'd') }, 'd'),
    { active: false, selectedInApp: true, localIdentityStatus: 'unsupported' });
});

test('慢批量响应不能覆盖 Code 切号回读，后续批量仍能分别更新两个客户端', () => {
  resetActiveAccountSeqForTests();
  const batch = beginRefreshTokensForBatch(FLAGSHIP_ACTIVE_PLATFORMS);
  const latest = beginRefreshTokensForBatch(['claude_code']);
  applyBatchRefreshResult(latest, [state('claude_code', 'new')]);
  applyBatchRefreshResult(batch, [state('claude_code', 'old'), state('claude_desktop', 'other')]);
  assert.equal(activeAccountStore.getState().states.claude_code?.localConfig.accountId, 'new');
  assert.equal(activeAccountStore.getState().states.claude_desktop?.localConfig.accountId, 'other');
  applyBatchRefreshResult(beginRefreshTokensForBatch(FLAGSHIP_ACTIVE_PLATFORMS), [state('claude_code', 'newest')]);
  assert.equal(activeAccountStore.getState().states.claude_code?.localConfig.accountId, 'newest');
});

test('重新授权锁定原客户端，未核验的 Desktop 不显示成功色或泄露完整邮箱', () => {
  const form = renderToStaticMarkup(createElement(ClaudeLoginTarget, {
    client: 'claude_code', reauthorizing: true, locked: false, onChange() {},
  }));
  assert.doesNotMatch(form, /<select|Desktop/);
  assert.match(form, /Claude Code/);
  const html = renderToStaticMarkup(createElement(VaultIdentityStatus, {
    platform: 'claude_manager', items: [row('c', 'oauth'), row('d', 'desktop_oauth')],
    states: { claude_code: state('claude_code', 'c'), claude_desktop: state('claude_desktop', null, 'd') },
  }));
  assert.match(html, /Claude Code.*本机配置已匹配/);
  assert.match(html, /is-neutral.*Claude Desktop.*无法核对/);
  assert.doesNotMatch(html, /same@example.test/);
});

test('额度提醒不能跨客户端推荐切号，旧事件和缺失目标只能回账号中心核对', () => {
  const accounts = [
    { id: 'c1', auth_mode: 'oauth' }, { id: 'c2', auth_mode: 'setup_token' },
    { id: 'd1', auth_mode: 'desktop_oauth' }, { id: 'd2', auth_mode: 'desktop_gateway' },
  ] as const;
  assert.equal(claudeRecommendationClient(accounts, 'c1', 'c2', 'claude'), 'claude_code');
  assert.equal(claudeRecommendationClient(accounts, 'd1', 'd2', 'claude_desktop'), 'claude_desktop');
  assert.equal(claudeRecommendationClient(accounts, 'c1', 'd1', 'claude'), null);
  assert.equal(claudeRecommendationClient(accounts, 'd1', 'd2', 'claude-cli'), null);
  assert.equal(claudeRecommendationClient(accounts, 'c1', 'missing', 'claude'), null);
});
