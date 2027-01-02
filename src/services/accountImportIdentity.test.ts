import assert from 'node:assert/strict';
import test from 'node:test';
import { restoredAccountIds, resolveClaudeGroupMember } from './accountImportIdentity';

const code = { id: 'old', email: 'same@example.invalid', auth_mode: 'api_key', api_key: 'fixture' };
const desktop = { ...code, id: 'desktop', auth_mode: 'desktop_gateway' };
const local = new Map([['old', code], ['new', { ...code, id: 'new' }], ['desktop', desktop]]);

test('Claude 同名账号在另一台设备重建 ID 后分组只绑定本次导入的对应授权', () => {
  const ids = restoredAccountIds([code, desktop], [desktop, local.get('new')]);
  assert.equal(resolveClaudeGroupMember('old', local, ids), 'new');
  assert.equal(resolveClaudeGroupMember('desktop', local, ids), 'desktop');
  assert.equal(resolveClaudeGroupMember('old', local), 'old');
  assert.equal(resolveClaudeGroupMember('missing', local), null);
});

test('Claude 导入失败、身份不明或目标已删除均不能把本机同名账号加入分组', () => {
  for (const rows of [[], [desktop], [{ ...code, api_key: 'different' }],
    [local.get('new'), { ...code, id: 'another' }], [{ ...code, id: 'deleted' }]]) {
    assert.equal(resolveClaudeGroupMember('old', local, restoredAccountIds([code], rows)), null);
  }
});
