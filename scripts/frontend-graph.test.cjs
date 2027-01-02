const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { audit } = require('./frontend-graph.cjs');

test('应用和测试可达所有前端模块，样式引用均有效', () => {
  const { orphaned, broken } = audit(path.resolve(__dirname, '..'));
  assert.deepEqual(broken, [], '发现失效的 CSS 引用');
  assert.deepEqual(orphaned, [], '发现未被应用或测试引用的模块');
});

test('识别异步入口、测试夹具、循环孤岛和嵌套样式引用', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-graph-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'src'));
  fs.mkdirSync(path.join(root, 'tests'));
  const files = {
    'src/main.tsx': "import('./page'); import './base.css';",
    'src/page.tsx': 'export {}',
    'src/base.css': '@import url("./missing.css");',
    'src/a.ts': "export * from './b'",
    'src/b.ts': "export * from './a'",
    'tests/page.test.ts': "new URL('../src/fixture.ts', import.meta.url)",
    'src/fixture.ts': 'export {}',
  };
  for (const [file, text] of Object.entries(files)) fs.writeFileSync(path.join(root, file), text);
  const result = audit(root);
  assert.deepEqual(result.orphaned, ['src/a.ts', 'src/b.ts']);
  assert.deepEqual(result.broken, [['src/base.css', './missing.css']]);
});
