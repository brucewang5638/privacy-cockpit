import assert from 'node:assert/strict';
import test from 'node:test';
import { displayError } from './displayError';

test('查询错误和文件错误提供下一步，避免显示命令和敏感地址', () => {
  assert.match(displayError('Account error: ANTIGRAVITY_QUOTA_CLI_FAILED'), /查询方式/);
  assert.match(displayError(new Error('Permission denied (os error 5)')), /权限/);
  assert.match(displayError('invalid_grant'), /重新登录/);
  assert.match(displayError('ECONNREFUSED'), /网络/);
  assert.equal(displayError('Error: 请先选择文件。'), '请先选择文件。');
  for (const message of ['连接失败 https://user:SECRET@server', '登录失败 token=SECRET', '读取失败\nSECRET', 'SECRET_CODE']) {
    assert.doesNotMatch(displayError(message), /SECRET/);
  }
});
