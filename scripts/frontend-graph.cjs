const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const postcss = require('postcss');

// 这三种跨文件封装的首参数都是命令名。只认对应模块的命名导入，避免误判同名工具。
const commandImports = new Map([
  ['@tauri-apps/api/core', 'invoke'],
  ['./accountExport', 'accountExporter'],
  ['./providerJsonImport', 'invokeProviderJsonImport'],
  ['./checkinConfigMigration', 'createCheckinConfigMigration'],
]);

// 下标由平台决定，实际可调用的命令限定在这几个显式表中。
const commandTables = new Map([
  ['src/utils/appLaunchPath.ts', ['INSTANCE_START_COMMANDS', 'LAUNCH_ONLY_COMMANDS']],
  ['src/services/accountRecycleBinService.ts', ['recycleCommands']],
]);

function audit(root) {
  const resolve = file => path.join(root, file);
  const files = ['src', 'tests'].flatMap(dir =>
    fs.readdirSync(resolve(dir), { recursive: true })
      .filter(name => /\.(tsx?|css)$/.test(name))
      .map(name => path.posix.join(dir, name.replaceAll('\\', '/'))));
  const known = new Set(files);
  const edges = new Map();
  const broken = [];
  const ipcCalls = [];
  for (const file of files) {
    const refs = new Set();
    edges.set(file, refs);
    const add = (specifier, style = false) => {
      if (typeof specifier !== 'string' || /^(?:https?:|data:|\/\/)/i.test(specifier)) return;
      const local = specifier.split(/[?#]/)[0];
      if (!local.startsWith('.') && !local.startsWith('/src/')) {
        if (style && local.endsWith('.css')) {
          try { require.resolve(local, { paths: [path.dirname(resolve(file))] }); }
          catch { broken.push([file, local]); }
        }
        return;
      }
      const base = path.posix.join(path.posix.dirname(file), local);
      const name = local.startsWith('/src/') ? local.slice(1) : base;
      const target = ['', '.ts', '.tsx', '/index.ts', '/index.tsx'].map(s => name + s)
        .find(candidate => known.has(candidate));
      if (target) refs.add(target);
      else if (local.endsWith('.css')) broken.push([file, local]);
    };
    const source = fs.readFileSync(resolve(file), 'utf8');
    if (file.endsWith('.css')) {
      postcss.parse(source, { from: file }).walkAtRules('import', rule => {
        const match = rule.params.match(/^(?:url\(\s*)?['"]?([^'")\s]+)/);
        if (match) add(match[1], true);
      });
      continue;
    }
    // 测试还会通过 new URL 加载虚拟机夹具，不能只查静态 import。
    const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest);
    const invokers = new Set(['invoke']);
    // 捕获 Tauri 导入别名及本文件中首参数原样传给 invoke 的包装器（例如 Gemini 账号服务）。
    for (const statement of tree.statements) {
      if (!ts.isImportDeclaration(statement)) continue;
      const imported = commandImports.get(statement.moduleSpecifier.text);
      if (!imported) continue;
      const bindings = statement.importClause?.namedBindings;
      if (!bindings || !ts.isNamedImports(bindings)) continue;
      for (const specifier of bindings.elements) {
        if ((specifier.propertyName ?? specifier.name).text === imported) invokers.add(specifier.name.text);
      }
    }
    const callName = node => ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text;
    // 先记录透传关系，再从 invoke 反向找到各层封装，避免声明顺序造成漏查。
    const forwards = new Map();
    function recordForwarder(name, fn) {
      const first = fn.parameters[0]?.name;
      if (!first || !ts.isIdentifier(first) || !fn.body) return;
      const scan = node => {
        const target = callName(node);
        if (target && node.arguments[0] && ts.isIdentifier(node.arguments[0])
            && node.arguments[0].text === first.text) {
          if (!forwards.has(target)) forwards.set(target, new Set());
          forwards.get(target).add(name);
        }
        if (!ts.isFunctionLike(node)) ts.forEachChild(node, scan);
      };
      scan(fn.body);
    }
    for (const statement of tree.statements) {
      if (ts.isFunctionDeclaration(statement) && statement.name) {
        recordForwarder(statement.name.text, statement);
      } else if (ts.isVariableStatement(statement)) {
        for (const { name, initializer } of statement.declarationList.declarations) {
          if (ts.isIdentifier(name) && initializer &&
              (ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer))) {
            recordForwarder(name.text, initializer);
          }
        }
      }
    }
    for (const target of invokers) {
      for (const wrapper of forwards.get(target) ?? []) invokers.add(wrapper);
    }
    // 只对能完整读取键名的参数对象做契约检查。动态传参保留为未知，不能按空对象处理。
    function argumentKeys(args) {
      const value = args[1];
      if (!value) return [];
      if (!ts.isObjectLiteralExpression(value)) return undefined;
      const keys = [];
      for (const prop of value.properties) {
        if (!(ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop)) ||
            !(ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name))) return undefined;
        keys.push(prop.name.text);
      }
      return keys.sort();
    }
    const record = (literal, args) => {
      if (!literal || !ts.isStringLiteralLike(literal) || !/^\w+$/.test(literal.text)) return;
      const { line } = tree.getLineAndCharacterOfPosition(literal.getStart(tree));
      ipcCalls.push({ file, line: line + 1, command: literal.text, argumentKeys: args && argumentKeys(args) });
    };
    const collectTable = node => {
      if (ts.isPropertyAssignment(node)) record(node.initializer);
      ts.forEachChild(node, collectTable);
    };
    const visit = node => {
      if (invokers.has(callName(node))) record(node.arguments[0], node.arguments);
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) &&
          commandTables.get(file)?.includes(node.name.text) && node.initializer) {
        collectTable(node.initializer);
      }
      if (file === 'src/app/shell/useAccountEvents.ts' && ts.isPropertyAssignment(node) &&
          node.name.text === 'command') record(node.initializer);
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
        add(node.moduleSpecifier?.text);
      } else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) {
        add(node.arguments[0]?.text);
      } else if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'URL') {
        add(node.arguments?.[0]?.text);
      } else if (ts.isImportTypeNode(node)) {
        add(node.argument.literal?.text);
      }
      ts.forEachChild(node, visit);
    };
    visit(tree);
  }
  function reachable(roots) {
    const seen = new Set(roots);
    for (const file of seen) for (const target of edges.get(file) ?? []) seen.add(target);
    return seen;
  }
  const app = reachable(['src/main.tsx']);
  const all = reachable([...app, ...files.filter(f => f.endsWith('.test.ts'))]);
  const orphaned = files.filter(file => file.startsWith('src/') &&
    !file.endsWith('.d.ts') && !file.endsWith('.css') && !all.has(file)).sort();
  return { app, all, orphaned, broken, edges, ipcCalls };
}

module.exports = { audit };
if (require.main === module) {
  const { app, all, orphaned, broken } = audit(path.resolve(__dirname, '..'));
  console.log(JSON.stringify({ app: app.size, all: all.size, orphaned, broken }, null, 2));
}
