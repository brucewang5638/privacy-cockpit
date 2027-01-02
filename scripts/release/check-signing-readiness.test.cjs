const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { inspectReadiness, readProject, listSecretNames, required } = require('./check-signing-readiness.cjs');

const repo = 'brucewang5638/privacy-cockpit';
const project = readProject();
const names = Object.values(required).flat();

test('发布预检覆盖工作流实际要求的所有签名名称，私钥口令按需提供', () => {
  const workflow = fs.readFileSync(path.resolve(__dirname, '../../.github/workflows/release.yml'), 'utf8');
  const mandatory = [...workflow.matchAll(/secrets\.([A-Z_]+) != ''/g)].map(match => match[1]);
  assert.deepEqual([...new Set(mandatory)].sort(), [...names].sort());
  const result = inspectReadiness(project, repo, names);
  assert.deepEqual(result.issues, []);
  assert.equal(result.passwordPresent, false);
  for (const name of names) {
    assert.deepEqual(inspectReadiness(project, repo, names.filter(item => item !== name)).missing, [name]);
  }
});

test('版本、更新地址、公钥和双语说明任何一项缺失均不通过', () => {
  for (const broken of [
    { cargo: 'wrong' }, { tauri: 'wrong' }, { pubkey: '' }, { endpoints: [] },
    { endpoints: [...project.endpoints, 'https://github.com/someone/else/releases/latest/download/latest-{{target}}.json'] },
    { en: '## [Unreleased]' }, { zh: '## [0.0.0]' },
  ]) assert.ok(inspectReadiness({ ...project, ...broken }, repo, names).issues.length);
});

test('GitHub 只查询指定仓库的名称，失败和意外响应不能伪装成缺少证书或暴露输出', () => {
  assert.deepEqual(listSecretNames(repo, (command, args) => {
    assert.equal(command, 'gh');
    assert.deepEqual(args, ['secret', 'list', '--repo', repo, '--json', 'name']);
    return { status: 0, stdout: '[{"name":"APPLE_ID"}]' };
  }), ['APPLE_ID']);
  for (const result of [{ status: 1, stderr: 'sensitive' }, { status: 0, stdout: 'sensitive' },
    { status: 0, stdout: '[{"value":"sensitive"}]' }]) {
    assert.throws(() => listSecretNames(repo, () => result), error =>
      error.message.includes('无法核对') && !error.message.includes('sensitive'));
  }
});
