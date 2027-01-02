const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { nativeCommandReferences, sourceLinks, rustGraph, registrations, instanceOperations } = require('./architecture-report.cjs');

test('工作区各库只能通过 Cargo 依赖共享 Rust 代码', () => {
  const graph = rustGraph();
  assert.ok(graph.some(row => row.owner === 'src-tauri'));
  // 禁止跨库引用源码，新增模块也不能借用既有白名单。
  for (const { owner, external } of graph) assert.deepEqual(external, [], owner);
});

test('更新服务只调用已注册的桌面命令', () => {
  const registered = new Set(registrations().map(row => row.command));
  const source = fs.readFileSync(path.join(__dirname, '../src/services/updateService.ts'), 'utf8');
  const calls = [...source.matchAll(/\binvoke(?:<[^;()]+>)?\(['"](\w+)['"]/g)].map(match => match[1]);
  assert.ok(calls.includes('patch_update_settings'));
  assert.ok(calls.includes('relaunch_after_update'));
  for (const name of calls) assert.ok(registered.has(name), name);
});

test('精简实例写操作后仍可列出、启动和停止已有实例', () => {
  const registered = new Set(registrations().map(row => row.command));
  for (const platform of ['windsurf', 'github_copilot', 'codebuddy', 'codebuddy_cn', 'cursor',
    'grok', 'minimax_code', 'workbuddy', 'codex', 'trae', 't3code']) {
    for (const op of ['list_instances', 'start_instance', 'stop_instance']) {
      const command = platform + '_' + op;
      assert.ok(registered.has(command), command);
    }
  }
});

test('覆盖直接注册的模块、深层子模块和运行时拼接的实例命令', () => {
  const registered = new Set(registrations().map(row => row.command));
  assert.ok(registered.has('sync_mascot_perch'));
  assert.ok(registered.has('codex_switch_instance_account'));
  const operations = instanceOperations();
  assert.ok(operations.includes('create_instance') && operations.includes('list_instances'));
  for (const prefix of ['codex', 't3code']) {
    for (const op of operations) assert.ok(registered.has(prefix + '_' + op), prefix + '_' + op);
  }
});

test('跨目录检查覆盖多行原始字符串、Windows 路径和无法解析的动态包含', () => {
  const file = 'src-tauri/src/modules/mod.rs';
  const edges = sourceLinks(file, String.raw`
    #[path = r#"..\..\..\crates\core\src\model.rs"#]
    mod model;
    include!(
      "../../../crates/core/src/index.rs"
    );
    // include!("ignored.rs");
  `);
  assert.deepEqual(edges.map(edge => edge.target), ['crates/core/src/model.rs', 'crates/core/src/index.rs']);
  assert.throws(() => sourceLinks(file, 'include!(concat!(env!("ROOT"), "/other.rs"));'), /无法静态解析/);
});

test('下线的旧入口不再注册，替代入口和双方回收站仍可用', () => {
  const names = new Set(registrations().map(row => row.command));
  const retired = [
    'codex_ssh_list_servers',
    'codex_ssh_upsert_server',
    'codex_ssh_delete_server',
    'codex_ssh_select_server',
    'codex_ssh_test_connection',
    'codex_ssh_sync_current',
    'codex_managed_lb_provider_id',
    'set_claude_app_scan_roots',
    'set_trae_app_scan_roots',
    'set_codex_local_access_entry_visible',
    'delete_corrupted_file',
    'chatgpt_plan_list_accounts',
    'load_codex_account_groups',
    'codebuddy_list_sessions',
    'save_ui_preferences',
    'migrate_workbuddy_ai_auto_checkin_config',
  ];
  assert.deepEqual(retired.filter(name => names.has(name)), []);
  for (const name of [
    'codebuddy_list_session_overview',
    'load_ui_preferences', 'update_ui_preference', 'migrate_ui_preference_values',
    'get_workbuddy_ai_auto_checkin_config', 'save_workbuddy_ai_auto_checkin_config',
    'migrate_workbuddy_auto_checkin_config',
    'list_ssh_servers', 'upsert_ssh_server', 'delete_ssh_server', 'select_ssh_servers',
    'set_ssh_server_selected', 'test_ssh_server_connection', 'sync_current_codex_account_to_ssh_server',
    'patch_general_config', 'load_platform_account_groups', 'start_antigravity_batch_delete',
    'empty_codex_recycle_bin', 'delete_codex_recycled_account', 'delete_antigravity_recycled_accounts',
  ]) assert.ok(names.has(name), name);
  for (const platform of ['codex', 'antigravity']) {
    for (const name of ['list_' + platform + '_recycled_accounts', 'restore_' + platform + '_recycled_account',
      'export_' + platform + '_recycled_accounts']) assert.ok(names.has(name), name);
  }
});

test('原生菜单和后台任务直接调用的桌面命令存在对应函数', () => {
  const { calls, missing } = nativeCommandReferences();
  assert.ok(calls.some(row => row.file.endsWith('/macos_native_menu_actions.rs')
    && row.command === 'switch_codex_account'));
  assert.deepEqual(missing, []);
});

test('273 条已核查命令逐条对应注册、实现文件和处置依据', () => {
  const review = fs.readFileSync(path.join(__dirname, '../docs/ipc-review.md'), 'utf8');
  const rows = review.split('\n').filter(line => /^\| \d{3} \|/.test(line))
    .map(line => line.split('|').slice(1, -1).map(value => value.trim()));
  const names = registrations().map(row => row.command);
  const dispositions = new Set(['前端分发', '界面调用', '原生直调', '共享实现', '测试图引用', '保留契约', '移除']);
  const readSource = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
  const recycle = readSource('src/services/accountRecycleBinService.ts');
  const reviewed = [];
  for (const [index, [id, label, decision, reason, location, evidence]] of rows.entries()) {
    assert.equal(id, String(index + 1).padStart(3, '0'));
    const name = label.match(/^\x60(\w+)\x60$/)?.[1];
    assert.ok(name && reason && dispositions.has(decision), label);
    reviewed.push(name);
    assert.equal(names.filter(n => n === name).length, decision === '移除' ? 0 : 1, name);
    const link = cell => cell.match(/\]\(\.\.\/([\w./-]+)\)$/)?.[1];
    if (evidence !== '—') assert.ok(fs.existsSync(path.join(__dirname, '..', link(evidence))), name);
    if (decision === '移除') continue;
    const file = link(location);
    assert.ok(file?.startsWith('src-tauri/src/'), name);
    assert.match(readSource(file), new RegExp('\\bfn\\s+' + name + '\\s*\\('), name);
    if (decision === '前端分发') assert.ok(recycle.includes("'" + name + "'"), name);
    if (decision === '原生直调') {
      assert.match(readSource(link(evidence)), new RegExp('::' + name + '\\s*\\('), name);
    }
  }
  assert.equal(new Set(reviewed).size, 273);
  // 固定最初的命令顺序和集合。替换一项再补足计数，也不能掩盖漏审。
  assert.equal(require('node:crypto').createHash('sha256').update(reviewed.join('\n')).digest('hex'),
    '6a7e1fa0ed8434cb885cf2b0b7766a65f5dc7ffbd177dcb36030c6b997e094c0');
});

test('业务代码的静态 IPC 必须有注册，已废弃的功能不能靠白名单跳过', () => {
  const { inventory } = require('./architecture-report.cjs');
  const { frontend, ipc } = inventory();
  assert.deepEqual(frontend.broken, []);
  assert.deepEqual(frontend.orphaned, []);
  assert.deepEqual(ipc.unmatchedCalls, []);
});

test('IPC 检查追踪命名别名和同文件的透传函数，忽略注释、字符串和动态名称', t => {
  const { audit } = require('./frontend-graph.cjs');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'cockpit-ipc-'));
  const main = path.join(root, 'src/main.tsx');
  fs.mkdirSync(path.dirname(main));
  fs.mkdirSync(path.join(root, 'tests'));
  t.after(() => {
    fs.unlinkSync(main);
    fs.rmdirSync(path.dirname(main));
    fs.rmdirSync(path.join(root, 'tests'));
    fs.rmdirSync(root);
  });
  fs.writeFileSync(main, `
    import { invoke as desktop } from '@tauri-apps/api/core';
    import { accountExporter as exporter } from './accountExport';
    exporter('export_accounts');
    function call(name: string) { return forward(name); }
    const forward = (cmd: string) => desktop(cmd);
    function unrelated(value: string) { return () => desktop(value); }
    const comment = "desktop('ignore_string')";
    // desktop('ignore_comment')
    desktop('direct');
    forward('one_hop');
    call('two_hops');
    call(computeName());
    unrelated('not_forwarded');
  `);
  assert.deepEqual(audit(root).ipcCalls.map(call => call.command), ['export_accounts', 'direct', 'one_hop', 'two_hops']);
});

test('原 30 处调用逐项核对接回、合并与下线，补充核对包装器中的 3 处调用', () => {
  const root = path.join(__dirname, '..');
  const review = fs.readFileSync(path.join(root, 'docs/ipc-review.md'), 'utf8');
  const rows = review.split('\n').filter(line => /^\| R\d{2} \|/.test(line))
    .map(line => line.split('|').slice(1, -1).map(cell => cell.trim().replaceAll('\x60', '')));
  const { ipcCalls } = require('./frontend-graph.cjs').audit(root);
  const calls = ipcCalls.filter(call => call.file.startsWith('src/') && !call.file.endsWith('.test.ts'));
  const registered = registrations().map(row => row.command);
  function expectActive(command) {
    assert.equal(registered.filter(name => name === command).length, 1, command);
    assert.ok(calls.some(call => call.command === command), command);
  }
  function expectRetired(command) {
    assert.ok(!registered.includes(command), command);
    assert.ok(!calls.some(call => call.command === command), command);
  }
  const baseline = [];
  for (const [index, [id, location, command, action, reason]] of rows.entries()) {
    assert.equal(id, 'R' + String(index + 1).padStart(2, '0'));
    assert.ok(reason, id);
    baseline.push([location, command].join(' '));
    if (action === '接回') {
      expectActive(command);
    } else {
      expectRetired(command);
      if (action !== '移除') {
        assert.equal(action, '并入 warmup_antigravity_account');
        expectActive('warmup_antigravity_account');
      }
    }
  }
  // 同步规则同时服务于设置和备份，不能只验证去重后的命令名。
  const syncCalls = calls.filter(call => call.command === 'wakeup_sync_state');
  assert.equal(new Set(syncCalls.map(call => call.file)).size, 2);
  assert.equal(rows.length, 30);
  assert.equal(require('node:crypto').createHash('sha256').update(baseline.join('\n')).digest('hex'),
    '2cb7084548ea2e9e9889328b283c14010f3fe4b993927e755df59c31e1a88bb9');
  expectRetired('gemini_desktop_windows_login_complete');
  expectActive('get_codex_prediction_settings');
  expectActive('set_codex_prediction_policy');

  // 这两组 Tauri 命令只使用普通命名参数，默认把 Rust 下划线字段映射成前端驼峰字段。
  // 两处同步规则来自不同页面，逐个调用检查，避免一个传对了掩盖另一个。
  const adapters = registrations().filter(row => ['account_warmup', 'codex_prediction'].includes(row.module));
  assert.equal(adapters.length, 14);
  for (const { module, command } of adapters) {
    const source = fs.readFileSync(path.join(root, 'src-tauri/src/commands', module + '.rs'), 'utf8');
    const signature = source.match(new RegExp('\\bfn\\s+' + command + '\\s*\\(([^)]*)\\)'));
    assert.ok(signature, command);
    const expected = Array.from(signature[1].matchAll(/(?:^|,)\s*(\w+)\s*:/g), match =>
      match[1].replace(/_([a-z])/g, (_, letter) => letter.toUpperCase())).sort();
    const consumers = calls.filter(call => call.command === command);
    assert.ok(consumers.length > 0, command);
    for (const call of consumers) {
      assert.deepEqual(call.argumentKeys, expected, command + ' ' + call.file + ':' + call.line);
    }
  }
});

test('245 条待复核 IPC 的注册、参数、引用和下线范围逐条一致', () => {
  const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
  const link = cell => cell.match(/\]\(\.\.\/([\w./-]+)#L\d+\)/)?.[1];
  const review = read('docs/ipc-review-current.md').split('\n')
    .filter(line => /^\| \d{3} \|/.test(line))
    .map(line => line.split('|').slice(1, -1).map(cell => cell.trim()));
  const { commands } = require('./architecture-report.cjs').inventory().ipc;
  const pending = commands.filter(row => !row.app && !row.appFactory);
  const tools = require('./frontend-graph.cjs').audit(path.join(__dirname, '..')).ipcCalls
    .filter(call => call.file === 'src/components/settings/DesktopTools.tsx');
  const names = [];
  const retained = [];
  const retired = new Map([
    ['get_display_groups', 'get_group_settings'],
    ['open_folder', 'open_local_path'],
    ['qoder_create_instance', 'qoder_start_instance'],
    ['qoder_delete_instance', 'qoder_start_instance'],
    ['zcode_create_instance', 'zcode_start_instance'],
    ['zcode_delete_instance', 'zcode_start_instance'],
    ['antigravity_legacy_create_instance', 'antigravity_legacy_start_instance'],
    ['antigravity_legacy_delete_instance', 'antigravity_legacy_start_instance'],
    ['save_ui_preferences', 'update_ui_preference'],
    ['codebuddy_list_sessions', 'codebuddy_list_session_overview'],
    ['migrate_workbuddy_ai_auto_checkin_config', 'save_workbuddy_ai_auto_checkin_config'],
  ]);

  for (const [index, [id, label, status, scope, args, source, evidence]] of review.entries()) {
    assert.equal(id, String(index + 1).padStart(3, '0'));
    const name = label.match(/^\x60(\w+)\x60$/)?.[1];
    assert.ok(name && scope, label);
    names.push(name);
    const match = commands.filter(row => row.command === name);
    const proof = link(evidence);
    if (retired.has(name)) {
      assert.equal(status, '下线', name);
      assert.equal(match.length, 0, name);
      assert.ok(read(proof).includes(retired.get(name)), name);
      assert.ok(commands.some(row => row.command === retired.get(name)), name);
      continue;
    }
    if (status !== '界面调用') retained.push(name);
    assert.equal(match.length, 1, name);
    const [row] = match;
    const signature = read(link(source)).match(new RegExp('\\bfn\\s+' + name + '\\s*\\(([^)]*)\\)'));
    assert.ok(signature, name);
    const params = [...signature[1].matchAll(/\b(\w+)\s*:(?!:)/g)].map(m => m[1]);
    assert.equal(args.replace(/\x60/g, ''), params.join(', ') || '无', name);

    // 测试图中的字符串、动态拼接和 Rust 函数调用都不能当作应用内实际调用。
    if (status === '界面调用') {
      // 核对静态调用和实际参数，避免仅凭命令名字符串认定界面已经接通。
      const calls = tools.filter(call => call.command === name);
      assert.ok(row.app?.includes(proof) && calls.length > 0, name);
      const expected = params.map(key => key.replace(/_([a-z])/g, (_, c) => c.toUpperCase())).sort();
      for (const call of calls) assert.deepEqual(call.argumentKeys, expected, name);
    } else if (status === '原生直调') {
      assert.match(read(proof), new RegExp('(?<!fn )\\b' + name + '\\s*\\('), name);
    } else if (status === '共享实现') {
      const operation = name.replace(/^codex_pelican_(.)/, (_, first) => 'CodexPelican' + first.toUpperCase());
      assert.ok(read(proof).includes(operation), name);
    } else if (row.tests) {
      assert.equal(status, '测试图引用', name);
      assert.ok(row.tests.includes(proof), name);
    } else if (row.testFactory) {
      assert.equal(status, '测试工厂', name);
      assert.ok(row.testFactory.includes(proof), name);
    } else {
      assert.equal(status, '保留契约', name);
      if (row.desktop) assert.ok(row.desktop.includes(proof), name);
      else assert.equal(evidence, '未见调用', name);
    }
  }
  // 冻结清理前的名称与顺序，避免用同数量的其他命令替换掉漏审项。
  assert.equal(new Set(names).size, 245);
  assert.equal(require('node:crypto').createHash('sha256').update(names.join('\n')).digest('hex'),
    '2489e9a20617c36965631565a764c9234a7e6e2fb765554289a37c62b78b2d1f');
  assert.deepEqual(pending.map(row => row.command).sort(), retained.sort());
});

// 原编号跨批次保持稳定。仅按数量比对，会漏掉新增入口顶替旧入口的情况。
test('V1 收尾覆盖主界面的全部页面和入口别名', () => {
  const { pageMounts } = require('./v1-product-audit.cjs');
  const mounts = pageMounts();
  assert.deepEqual(mounts.map(row => row.component).sort(), [
    'AgentProfileInsightsPage', 'DataManagerPage', 'ExtensionsHubPage', 'ExtensionsHubPage',
    'ExtensionsHubPage', 'PrivacyShieldPage', 'SongsongAccountVaultPage', 'SongsongHomePage',
    'SongsongSettingsPage',
  ]);
  assert.deepEqual(mounts.map(row => row.condition).sort(), [
    'data-manager', 'dashboard', 'extensions-hub', 'isVaultPage(page)', 'mcp-manager',
    'privacy-shield', 'settings', 'skills-manager', 'usage-forecast',
  ].sort());
});

test('V1 的 149 条命令逐行对应原编号、实现与处置', () => {
  const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
  const parse = file => read(file).split('\n').filter(line => /^\| \d{3} \|/.test(line))
    .map(line => line.split('|').slice(1, -1).map(cell => cell.trim().replaceAll('\x60', '')));
  const review = parse('docs/ipc-review-current.md');
  const batch = parse('docs/v1-ipc-review.md');
  const active = new Set(registrations().map(row => row.command));
  const names = [];
  for (const [i, [serial, id, name, action, group, reason, source]] of batch.entries()) {
    const original = review[Number(id) - 1];
    assert.equal(serial, String(i + 1).padStart(3, '0'));
    assert.equal(original[0], id);
    assert.equal(original[1], name);
    assert.ok(group && reason, name);
    assert.ok(['下线', '保留', '待定', '已接入'].includes(action), name);
    assert.equal(active.has(name), action !== '下线', name);
    assert.equal(original[2], action === '下线' ? '下线' : action === '已接入' ? '界面调用' : '保留契约', name);
    assert.equal(source, original[action === '下线' ? 6 : 5], name);
    names.push(name);
  }
  assert.equal(new Set(names).size, 149);
  assert.equal(require('node:crypto').createHash('sha256').update(names.join('\n')).digest('hex'),
    '4b2e66a4d3eec5d8e0003fe0860b379743cda24805ecf92aca24acd60b4d8dc6');
});
