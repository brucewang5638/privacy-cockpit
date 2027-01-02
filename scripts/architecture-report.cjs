const fs = require('node:fs');
const path = require('node:path');
const { audit } = require('./frontend-graph.cjs');
const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

function sources(directory) {
  return fs.readdirSync(path.join(root, directory), { recursive: true })
    .filter(file => file.endsWith('.rs'))
    .map(file => path.posix.join(directory, file.replaceAll('\\', '/')));
}

function sourceLinks(file, src) {
  const links = [];
  // 非字面量 include 需要显式处理，不能因为正则无法识别就报告为零。
  const directives = /^\s*(#\s*\[\s*path\s*=|include!\s*\()\s*(?:r#*"([^"]+)"#*|"([^"]+)")?/gm;
  for (const match of src.matchAll(directives)) {
    const kind = match[1].startsWith('#') ? 'path' : 'include';
    const literal = match[2] ?? match[3];
    if (!literal) throw Error(file + ' 存在无法静态解析的 ' + kind + '，需要检查源码边界');
    const target = path.posix.join(path.posix.dirname(file), literal.replace(/\\+/g, '/'));
    links.push({ file, kind, target });
  }
  return links;
}

function rustGraph() {
  // 发布脚本也在没有 Rust 工具链的环境中运行，按仓库目录发现新增的库。
  const crates = fs.readdirSync(path.join(root, 'crates'), { withFileTypes: true })
    .filter(item => item.isDirectory() && fs.existsSync(path.join(root, 'crates', item.name, 'Cargo.toml')))
    .map(item => 'crates/' + item.name);
  return ['src-tauri', ...crates].map(owner => {
    const files = sources(owner + '/src');
    const links = files.flatMap(file => sourceLinks(file, read(file)));
    const includes = links.filter(link => link.kind === 'include').length;
    const external = links.filter(link => !link.target.startsWith(owner + '/'));
    return { owner, files: files.length, includes, external };
  });
}

// Windows 编译器不会解析 macOS 菜单里的调用。逐个比对直接调用的名称，
// 用作删除函数时的补充检查；参数、可见性和宏展开仍由目标平台编译器验证。
function nativeCommandReferences() {
  const functions = new Set();
  const calls = [];
  for (const file of sources('src-tauri/src')) {
    const src = read(file);
    if (file.startsWith('src-tauri/src/commands/')) {
      for (const match of src.matchAll(/\bfn\s+(\w+)\b/g)) functions.add(match[1]);
    }
    for (const match of src.matchAll(/\bcommands::(?:\w+::)+(\w+)\s*\(/g)) {
      calls.push({ file, command: match[1] });
    }
  }
  return { calls, missing: calls.filter(({ command }) => !functions.has(command)) };
}

function registrations() {
  const handler = read('src-tauri/src/lib.rs').split('tauri::generate_handler![')[1].split('])')[0];
  // 计入按平台编译的分支、modules 入口和嵌套命令。遇到新语法直接报错，防止静默少算。
  return handler.split('\n').map(line => line.split('//')[0].trim())
    .filter(line => line && !line.startsWith('#['))
    .map(line => {
      const match = line.match(/^(\w+)::([\w:]+)::(\w+),?$/);
      if (!match) throw Error('无法识别的 Tauri 注册项 ' + line);
      const [, namespace, module, command] = match;
      return { namespace, module, command };
    });
}

function instanceOperations() {
  const source = read('src/services/platform/createPlatformInstanceService.ts');
  return [...source.matchAll(/\bcommandFor\(prefix,\s*['"](\w+)['"]\)/g)].map(match => match[1]);
}

// 字符串命中只提供复核线索。动态拼接、Rust 直接调用和协议别名均需人工核对。
function inventory(graph = audit(root)) {
  const { app, all, orphaned, broken, ipcCalls } = graph;
  const commands = registrations();
  const byName = new Map(commands.map(row => [row.command, row]));
  const operations = instanceOperations();
  function index(group, files) {
    for (const file of files) {
      const source = read(file);
      for (const name of new Set(source.match(/\b[a-z][a-z0-9_]+\b/g))) {
        const row = byName.get(name);
        if (row) (row[group] ??= []).push(file);
      }
      if (group !== 'app' && group !== 'tests') continue;
      // 实例工厂用运行时前缀拼装 IPC，展开有字面量实参的调用，并单独记录证据来源。
      for (const [, fn, prefix] of source.matchAll(/\b(createPlatformInstanceService|readInstanceList)\(\s*['"](\w*)['"]/g)) {
        for (const op of fn === 'readInstanceList' ? ['list_instances'] : operations) {
          const row = byName.get(prefix ? prefix + '_' + op : op);
          if (!row) continue;
          const key = group === 'app' ? 'appFactory' : 'testFactory';
          const hits = row[key] ??= [];
          if (!hits.includes(file)) hits.push(file);
        }
      }
    }
  }
  const ts = files => [...files].filter(file => /\.tsx?$/.test(file));
  index('app', ts(app));
  index('tests', ts(all).filter(file => !app.has(file)));
  index('rustTests', ['src-tauri/tests', 'crates/cockpit-core/tests', 'crates/privacy-cockpit-core/tests'].flatMap(sources));
  index('cli', [...sources('crates/cockpit-cli/src'), ...sources('crates/cockpit-cli/tests')]);
  index('desktop', sources('src-tauri/src').filter(file =>
    file !== 'src-tauri/src/lib.rs' && !file.includes('/commands/')));
  index('protocol', ['crates/cockpit-core/src/modules/automation_protocol.rs',
    'crates/cockpit-core/src/modules/websocket.rs', ...sources('src-tauri/src/modules/automation')]);
  // 依赖图只说明文件可达，不能据此断言用户真的能触发这个导出函数。
  const unmatchedCalls = ipcCalls
    .filter(({ file, command }) => all.has(file) && !file.endsWith('.test.ts') && !byName.has(command))
    .map(call => ({ ...call, graph: app.has(call.file) ? 'app' : 'tests' }));
  const stores = {};
  for (const file of ts(all)) {
    const store = file.match(/^src\/stores\/(\w+)\/use\w+Store\.ts$/);
    if (store) stores[store[1]] = (stores[store[1]] ?? 0) + 1;
  }
  return {
    frontend: { stores, appTs: ts(app).length, appCss: [...app].filter(f => f.endsWith('.css')).length, orphaned, broken },
    rust: rustGraph(),
    ipc: {
      registered: commands.length,
      unmatchedCalls,
      unmatchedAppCalls: unmatchedCalls.filter(call => call.graph === 'app').length,
      topLevelCommands: commands.filter(row => row.namespace === 'commands' && !row.module.includes('::')).length,
      withoutAppName: commands.filter(row => !row.app).length,
      withoutAppOrFactory: commands.filter(row => !row.app && !row.appFactory).length,
      commands,
    },
  };
}

module.exports = { inventory, nativeCommandReferences, sourceLinks, rustGraph, registrations, instanceOperations };
if (require.main === module) {
  const report = inventory();
  if (!process.argv.includes('--full')) {
    delete report.ipc.commands;
    report.ipc.unmatchedCalls = report.ipc.unmatchedCalls.length;
    for (const row of report.rust) {
      row.external = row.external.length;
    }
  }
  console.log(JSON.stringify(report, null, 2));
}
