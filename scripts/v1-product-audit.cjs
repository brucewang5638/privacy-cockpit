// 从实际挂载和同一份前端依赖图生成清单。静态可达不表示按钮可见或命令已执行。
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const { audit } = require('./frontend-graph.cjs');
const { inventory } = require('./architecture-report.cjs');

const root = path.join(__dirname, '..');
function visitJsx(file, onElement) {
  const text = fs.readFileSync(path.join(root, file), 'utf8');
  const tree = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  function visit(node) {
    if (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) {
      onElement(node, node.tagName.getText(), tree.getLineAndCharacterOfPosition(node.getStart()).line + 1);
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
}

function pageMounts() {
  const mounts = [];
  visitJsx('src/App.tsx', (node, name, line) => {
    if (name !== 'VisibleBootPage') return;
    const when = node.attributes.properties.find(attr => attr.name?.getText() === 'when');
    const expression = when?.initializer?.expression?.getText();
    const condition = expression?.match(/^page === ['"]([^'"]+)['"]$/)?.[1] ?? expression;
    const page = node.parent.children.find(child => ts.isJsxSelfClosingElement(child) || ts.isJsxElement(child));
    const component = (page?.openingElement ?? page)?.tagName.getText();
    if (!condition || !component) throw new Error('请核对 src/App.tsx 第 ' + line + ' 行的页面入口');
    mounts.push({ condition, component, line });
  });
  return mounts;
}

function report(full) {
  const graph = audit(root);
  const { ipc, frontend, rust } = inventory(graph);
  const mounts = pageMounts();
  const controls = [];
  for (const file of [...graph.app].sort()) {
    if (!file.endsWith('.tsx')) continue;
    visitJsx(file, (node, tag, line) => {
      const events = node.attributes.properties.map(attr => attr.name?.getText())
        .filter(name => /^on(Click|Change|Submit|Select|KeyDown|PointerDown)$/.test(name));
      if (events.length || ['button', 'a', 'input', 'textarea', 'select'].includes(tag)) {
        controls.push({ file, line, tag, events });
      }
    });
  }
  const calls = graph.ipcCalls.filter(call => graph.app.has(call.file));
  const countCommands = rows => new Set(rows.map(row => row.command)).size;
  const pages = [...new Set(mounts.map(m => m.component))].map(component => {
    const file = 'src/pages/' + component + '.tsx';
    if (!graph.app.has(file)) throw new Error('页面不在主程序依赖图内 ' + file);
    const dependencies = new Set([file]);
    for (const dep of dependencies) {
      for (const next of graph.edges.get(dep) ?? []) dependencies.add(next);
    }
    // 页面间会复用服务与组件，不可把各行相加当作全产品数字。
    return {
      file, entries: mounts.filter(m => m.component === component).map(m => m.condition),
      localControls: controls.filter(item => item.file === file).length,
      dependencyCommands: countCommands(calls.filter(call => dependencies.has(call.file))),
    };
  });
  return {
    pages, controlSites: controls.length, callSites: calls.length, staticCommands: countCommands(calls),
    registered: ipc.registered, unmatched: ipc.unmatchedCalls, noAppOrFactory: ipc.withoutAppOrFactory,
    frontend, rust, ...(full ? { mounts, controls, calls, registrations: ipc.commands } : {}),
  };
}

module.exports = { pageMounts };
if (require.main === module) console.log(JSON.stringify(report(process.argv.includes('--full')), null, 2));
