import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildGlobalSearchCatalog,
  searchGlobalCatalog,
} from './globalSearchCatalog';

const SAMPLE_CATALOG = buildGlobalSearchCatalog({
  platformLabels: {
    codex: 'Codex',
    antigravity: 'Antigravity',
  },
  accounts: [
    {
      id: 'c1',
      platformId: 'codex',
      label: 'brucewang5638@gmail.com',
      planBadge: 'PLUS',
      tags: ['主力'],
      active: true,
    },
  ],
});

test('never lists AI platforms and hides account rows on empty query', () => {
  const results = searchGlobalCatalog(SAMPLE_CATALOG, '');
  assert.ok(!results.some((r) => (r.group as string) === 'AI 平台'));
  assert.ok(!results.some((r) => r.group === '已添加账号'));
  assert.ok(results.some((r) => r.group === '隐私与防护'));
  assert.ok(results.some((r) => r.group === '账号与额度'));
  assert.ok(results.some((r) => r.group === '数据与扩展'));
  assert.ok(results.some((r) => r.group === '设置与系统'));
  assert.equal(searchGlobalCatalog(SAMPLE_CATALOG, 'Cursor').length, 0);
  assert.equal(searchGlobalCatalog(SAMPLE_CATALOG, 'Zed').length, 0);
});

test('matches granular Chinese and English feature keywords across all modules', () => {
  assert.equal(searchGlobalCatalog(SAMPLE_CATALOG, '去敏')[0]?.id, 'act-redact');
  assert.equal(searchGlobalCatalog(SAMPLE_CATALOG, '重置id')[0]?.id, 'act-fingerprint');
  assert.equal(searchGlobalCatalog(SAMPLE_CATALOG, '备用代理')[0]?.id, 'act-network');
  assert.equal(searchGlobalCatalog(SAMPLE_CATALOG, '支持范围')[0]?.id, 'act-support-scope');
  assert.equal(searchGlobalCatalog(SAMPLE_CATALOG, 'oauth')[0]?.id, 'act-oauth-login');
  assert.equal(searchGlobalCatalog(SAMPLE_CATALOG, '预热')[0]?.id, 'act-warmup');
  assert.equal(searchGlobalCatalog(SAMPLE_CATALOG, '回收站')[0]?.id, 'act-recycle-bin');
  assert.equal(searchGlobalCatalog(SAMPLE_CATALOG, '自定义供应商')[0]?.id, 'act-custom-provider');
  assert.equal(searchGlobalCatalog(SAMPLE_CATALOG, '会话')[0]?.id, 'act-sessions');
  assert.equal(searchGlobalCatalog(SAMPLE_CATALOG, '技能')[0]?.id, 'act-skills');
  assert.equal(searchGlobalCatalog(SAMPLE_CATALOG, 'mcp')[0]?.id, 'act-mcp');
  assert.equal(searchGlobalCatalog(SAMPLE_CATALOG, '对象刻画')[0]?.id, 'nav-insights');
  assert.equal(searchGlobalCatalog(SAMPLE_CATALOG, '换机')[0]?.id, 'act-backup');
  assert.equal(searchGlobalCatalog(SAMPLE_CATALOG, '撤销')[0]?.id, 'act-recovery');
  assert.equal(searchGlobalCatalog(SAMPLE_CATALOG, '无痕')[0]?.id, 'act-oauth-browser');
  assert.equal(searchGlobalCatalog(SAMPLE_CATALOG, '孤儿目录')[0]?.id, 'act-self-data-dir');
  assert.equal(searchGlobalCatalog(SAMPLE_CATALOG, '松鼠')[0]?.id, 'act-mascot');
});

test('searches live accounts by email/tag/plan while always displaying masked email', () => {
  const byEmail = searchGlobalCatalog(SAMPLE_CATALOG, 'brucewang5638');
  const acc = byEmail.find((r) => r.group === '已添加账号');
  assert.ok(acc);
  assert.ok(!acc.label.includes('brucewang5638'), `Expected masked email, got ${acc.label}`);
  assert.ok(acc.label.includes('***'));
  assert.ok(acc.hint?.includes('PLUS'));

  const byTag = searchGlobalCatalog(SAMPLE_CATALOG, '主力');
  assert.ok(byTag.some((r) => r.id === 'acc-codex-c1'));
});
