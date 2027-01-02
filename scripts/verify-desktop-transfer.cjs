// 用真实导入器、隔离的账号库、独立 WebDAV 和 Claude Code 的下一次请求核验迁移。
// 只传入本地测试二进制和客户端路径，不接受个人账号、服务地址或登录信息。
require('tsx/cjs');
const assert = require('node:assert/strict');
const { execFile, spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { createInterface } = require('node:readline');
const { createTransport, openTransport, restoreTransport } = require('../src/services/selectedAccountTransfer.ts');
const { exportFullEnvironmentBackup, inspectFullEnvironmentBackup, importFullEnvironmentBackup } = require('../src/services/fullEnvironmentBackupService.ts');
const { groupsFor, restoreGroups } = require('../src/services/portableAccountGroups.ts');
const { exportPortableAccount, importPortableAccount } = require('../src/services/accountTransferService.ts');
const { invalidateCodexModelProviderCache } = require('../src/services/codexModelProviderService.ts');
const { mockIPC, clearMocks } = require('@tauri-apps/api/mocks');

const binary = fs.realpathSync(process.argv[2]);
const mode = process.argv[3];
const exchange = mode === '--send' || mode === '--receive';
const claude = exchange || mode === '--webdav' ? undefined : fs.realpathSync(mode);
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-delivery-')));
const [source, target, restored] = ['source', 'target', 'restored'].map(name => path.join(root, name));
const code = 'claude_manager';
const password = 'fixture only password';
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const write = (file, data) => fs.writeFileSync(file, JSON.stringify(data));
function scoped(store) {
  return {
    COCKPIT_TRANSFER_TEST_ROOT: root, COCKPIT_TOOLS_DATA_DIR: store, COCKPIT_TOOLS_TEST_DATA_DIR: store,
    HOME: store, USERPROFILE: store, APPDATA: store, LOCALAPPDATA: store,
    TEMP: store, TMP: store, TMPDIR: store, XDG_CONFIG_HOME: store, XDG_DATA_HOME: store,
    CODEX_HOME: path.join(store, 'codex'), CLAUDE_CONFIG_DIR: path.join(store, 'code'),
    SystemRoot: process.env.SystemRoot, COMSPEC: process.env.COMSPEC, PATH: process.env.PATH,
    HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', NO_PROXY: '127.0.0.1',
  };
}

// 每次操作单独启动，读取结果不能复用上次进程的内存数据。
function step(store, action, data = {}) {
  const result = path.join(store, 'result.json');
  fs.rmSync(result, { force: true });
  write(path.join(store, 'step.json'), { ...data, action });
  const child = spawnSync(binary, ['commands::system::delivery_tests::isolated_transfer_step',
    '--ignored', '--exact', '--test-threads=1'], {
    cwd: store, env: scoped(store), encoding: 'utf8', windowsHide: true, timeout: 45000,
  });
  if (child.status !== 0 || !child.stdout.includes('1 passed')) {
    const location = child.stdout?.match(/panicked at ([^:\r\n]+:\d+:\d+)/)?.[1];
    throw Error(action + ' failed ' + (location ?? child.error?.code ?? ''));
  }
  return read(result);
}

async function startDav(server) {
  const lines = createInterface({ input: server.stdout });
  const timer = setTimeout(() => server.kill(), 15000);
  try {
    for await (const line of lines) {
      if (/^\d+$/.test(line)) return Number(line);
    }
    throw Error('无法启动本机 WebDAV，请检查 WsgiDAV 和 cheroot 依赖');
  } finally { clearTimeout(timer); lines.close(); }
}

function sample(label, url) {
  return label === 'codex' ? {
    id: 'codex-fixture', email: 'fixture', created_at: 1, last_used: 1,
    auth_mode: 'apikey', openai_api_key: 'sk-synthetic-test-only-00000000000000',
    api_provider_mode: 'custom', api_provider_name: 'Example', api_base_url: 'https://example.invalid/v1',
    api_model_catalog: ['model-1'], api_model_mappings: [{ client_model: 'alias', upstream_model: 'model-1' }],
    api_model_context_windows: { 'model-1': 64000 }, api_instance_access_mode: 'direct',
    api_startup_model: 'model-1', api_wire_api: 'responses', tokens: { access_token: '', id_token: '' },
  } : {
    email: 'Fixture ' + label, api_key: 'sk-ant-test-only-' + label, api_base_url: url,
    api_provider_name: 'Local', api_extra_env: { COCKPIT_TEST_LABEL: label },
    ...(label === 'gateway'
      ? { auth_mode: 'desktop_gateway', desktop_gateway_models: ['claude-sonnet-4-6'] }
      : { auth_mode: 'api_key', api_key_field: 'ANTHROPIC_API_KEY', api_model_catalog: ['claude-sonnet-4-6'] }),
  };
}

const { restoreAccountPolicy } = require('../src/services/accountPolicyRestore.ts');
const { readStoredPrivacyProfile, useAccountPrivacyStore } = require('../src/stores/privacy/useAccountPrivacyStore.ts');
const policy = { networkPolicy: 'dedicated_egress', useCustomProxy: false, proxyUrl: '', telemetryBlocked: true };
const exported = (store, platform, id) => step(store, 'export', { platform, id });
function verifyFields(expected, actual) {
  for (const field of Object.keys(expected)) {
    if (['created_at', 'last_used', 'token_updated_at', 'desktop_gateway_config_id',
      'claude_credentials_raw', 'claude_config_raw'].includes(field)) continue;
    assert.ok(require('node:util').isDeepStrictEqual(expected[field], actual[field]), '字段不一致 ' + field);
  }
}

// 分组转给真实存储命令。隐私设置仅模拟桌面 IPC 和 WebView 存储，不访问本机系统钥匙串。
function useStore(store, entries = []) {
  const rows = new Map(entries.map(entry => [entry.id, JSON.parse(entry.raw)[0]]));
  const applied = {};
  const ui = { values: store === target ? { 'agtools.codex_show_code_review_quota': '1' } : {}, revisions: {} };
  const progress = { revision: 0, complete: true, offset: 0, sourceId: null };
  invalidateCodexModelProviderCache();
  const policies = new Map();
  const storage = new Map();
  global.window = { dispatchEvent: () => true, localStorage: {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: key => storage.delete(key),
  } };
  Object.defineProperty(global, 'localStorage', { configurable: true, value: window.localStorage });
  useAccountPrivacyStore.setState({ profiles: {} });
  mockIPC((command, args) => {
    // 账号和分组由 Rust 落盘。系统自启动、预热、钥匙串与界面偏好只在测试内存中读写。
    if (command === 'codex_discover_remote_service') return null;
    if (command === 'list_claude_accounts') return [...rows.values()].filter(row => row.api_key);
    if (command === 'list_codex_accounts') return [...rows.values()].filter(row => !row.api_key);
    if (/^list_(.*_)?accounts$/.test(command)) return [];
    if (command === 'load_user_memory') return { dismissed: {}, lists: {} };
    if (command === 'save_user_memory_list') return;
    if (command === 'load_ui_preferences' || command === 'migrate_ui_preference_values') return structuredClone(ui);
    if (command === 'update_ui_preference') {
      ui.values[args.key] = args.value;
      ui.revisions[args.key] = (ui.revisions[args.key] ?? 0) + 1;
      return structuredClone(ui);
    }
    if (command === 'read_mfa_vault') return { progress, records: [], removed: [] };
    if (command === 'change_mfa_vault') return { ...progress, revision: 1 };
    if (command === 'data_transfer_get_user_config') return step(store, 'read-config');
    if (command === 'data_transfer_apply_user_config') {
      // 保留 Tauri 系统自启动和托盘的测试替身，用户配置本身由 Rust 在隔离目录写盘。
      step(store, 'restore-config', { config: args.config });
      return false;
    }
    if (command === 'get_general_config') return { codex_app_path: '', unrelated: 'never-export' };
    if (command === 'patch_general_config') { applied.paths = args.updates; return; }
    if (command === 'get_group_settings') return { groupMappings: { model: 'g' }, groupNames: { g: '自定义' }, groupOrder: ['g'] };
    if (command === 'data_transfer_get_instance_store') return { defaultSettings: { extraArgs: '' }, instances: [] };
    if (command === 'codex_wakeup_get_cli_status') return {};
    if (['wakeup_initialize_state', 'wakeup_load_state', 'codex_wakeup_get_state'].includes(command)) {
      return { enabled: false, rulesRevision: 1, tasks: [] };
    }
    if (['save_group_settings', 'save_account_groups',
      'data_transfer_replace_instance_store', 'wakeup_sync_state', 'codex_wakeup_save_state'].includes(command)) {
      applied[command] = args;
      return args;
    }
    if (command === 'load_account_group_snapshot' && !['codex', code].includes(args.platform)) return { revision: 0, data: '[]' };
    if (['load_account_group_snapshot', 'save_codex_account_groups', 'save_platform_account_groups'].includes(command)) {
      return step(store, command, args);
    }
    if (command === 'export_claude_accounts' || command === 'export_codex_accounts') {
      const platform = command === 'export_claude_accounts' ? code : 'codex';
      const ids = args.accountIds;
      const json = JSON.stringify(ids.flatMap(id => JSON.parse(exported(store, platform, id))));
      if (!args.includeReport) return json;
      return { json, requestedIds: ids, exported: JSON.parse(json).length, exportedIds: ids, failedIds: [], excludedIds: [] };
    }
    if (command === 'import_claude_from_json' || command === 'import_codex_from_json') {
      const platform = command === 'import_claude_from_json' ? code : 'codex';
      const imported = JSON.parse(args.jsonContent).map(row => {
        const id = step(store, 'import', { platform, text: JSON.stringify([row]) });
        return JSON.parse(exported(store, platform, id))[0];
      });
      for (const row of imported) rows.set(row.id, row);
      return platform === code ? { imported, failed: [] } : imported;
    }
    const providers = path.join(store, 'codex_model_providers.json');
    if (command === 'load_codex_model_providers') return fs.existsSync(providers) ? fs.readFileSync(providers, 'utf8') : '[]';
    if (command === 'save_codex_model_providers') return fs.writeFileSync(providers, args.data);
    if (command === 'privacy_list_account_egress_policies') return [...policies.values()];
    if (command === 'privacy_save_account_egress_policy') {
      const saved = { ...args.input, hasCredentials: false, proxyHostUrl: '' };
      policies.set(saved.platformId + ':' + saved.accountId, saved);
      return saved;
    }
    throw Error('unexpected IPC ' + command);
  });
  return {
    applied, ui, exportOne: exportPortableAccount,
    groupsFor, restoreGroups, settingsFor: ({ platformId, id }) => {
      const { networkPolicy, useCustomProxy, proxyUrl, telemetryBlocked } = readStoredPrivacyProfile(platformId, id);
      return { networkPolicy, useCustomProxy, proxyUrl, telemetryBlocked };
    },
    restoreSettings: restoreAccountPolicy,
    restoreMetadata: async (platform, id, { tags, note }) => step(store, 'metadata', { platform, id, tags, text: note }),
    importOne: importPortableAccount,
  };
}

async function verifyMigration(url) {
  const from = useStore(source);
  const selected = [];
  for (const label of ['A', 'B', 'gateway', 'codex']) {
    const platformId = label === 'codex' ? 'codex' : code;
    const row = sample(label, url);
    const id = await from.importOne(platformId, JSON.stringify([row]));
    const extras = { tags: ['工作', label], note: process.platform + ' 备注 ' + label };
    await from.restoreMetadata(platformId, id, extras);
    await restoreGroups(platformId, id, ['组 ' + label]);
    await restoreAccountPolicy(platformId, id, label, policy);
    const saved = JSON.parse(exported(source, platformId, id))[0];
    assert.ok(saved.tags.includes(label) && saved.account_note === extras.note);
    if (platformId === 'codex') {
      assert.deepEqual(saved.api_model_mappings, row.api_model_mappings);
      assert.deepEqual(saved.api_model_context_windows, row.api_model_context_windows);
    } else {
      assert.deepEqual(saved.api_extra_env, row.api_extra_env);
    }
    selected.push({ platformId, id, label, extras });
  }
  const other = JSON.stringify([sample('other', url)]);
  await from.importOne(code, other);
  const pack = await createTransport(selected, password, from);
  assert.ok(!pack.includes('test-only') && !pack.includes('备注'));
  await assert.rejects(openTransport(pack, password + 'x'));
  const broken = JSON.parse(pack);
  broken.payload = (broken.payload[0] === 'A' ? 'B' : 'A') + broken.payload.slice(1);
  await assert.rejects(openTransport(JSON.stringify(broken), password));
  const entries = await openTransport(pack, password);
  assert.equal(entries.length, selected.length);
  assert.ok(!JSON.stringify(entries).includes('test-only-other'));
  clearMocks();
  if (mode === '--send') {
    // 只输出脚本本次生成的合成样本，不枚举已有账号目录，不上传临时用户文件。
    fs.writeFileSync('fixture.songsong', pack, { flag: 'wx' });
    console.log('PASS prepared', process.platform, entries.length);
  }
  const into = useStore(target);
  const excluded = await into.importOne(code, other);
  const untouched = exported(target, code, excluded);
  const ids = new Map();
  for (const pass of ['new', 'existing']) {
    const report = await restoreTransport(entries, into);
    assert.deepEqual(report, { imported: entries.length, warnings: [] });
    for (const entry of entries) {
      const { platformId, id, label } = entry;
      const original = JSON.parse(entry.raw)[0];
      const current = JSON.parse(exported(target, platformId, id))[0];
      verifyFields(original, current);
      assert.deepEqual(await groupsFor(platformId, id), ['组 ' + label]);
      assert.deepEqual(into.settingsFor(entry), policy);
      ids.set(label, current.id);
    }
    assert.equal(exported(target, code, excluded), untouched);
    console.log('PASS selected', pass, entries.length, 'accounts, groups, policies, unselected unchanged');
  }
  // 由接收端重新打包，再回到原库复核，避免只证明单向写入。
  const back = await openTransport(await createTransport(selected, password, into), password);
  clearMocks();
  const original = useStore(source);
  assert.deepEqual(await restoreTransport(back, original), { imported: entries.length, warnings: [] });
  for (const entry of entries) {
    verifyFields(JSON.parse(entry.raw)[0], JSON.parse(exported(source, entry.platformId, entry.id))[0]);
    assert.deepEqual(await groupsFor(entry.platformId, entry.id), ['组 ' + entry.label]);
  }
  console.log('PASS return migration', back.length, 'accounts');
  clearMocks();
  return { entries, ids };
}

async function verifySwitch(store, accounts, url, requests) {
  const directory = scoped(store).CLAUDE_CONFIG_DIR;
  fs.mkdirSync(directory, { recursive: true });
  const settings = path.join(directory, 'settings.json');
  write(settings, { env: { KEEP_ME: 'original' }, language: 'english' });
  const marker = path.join(store, 'project.txt');
  fs.writeFileSync(marker, 'retain project');
  const env = { ...scoped(store), CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_MAX_RETRIES: '0' };
  // 只检查登录方式和状态。不要在失败日志输出客户端返回的用户目录或账号信息。
  function checkAuth(expected) {
    const result = spawnSync(claude, ['auth', 'status', '--json'], {
      cwd: store, env, encoding: 'utf8', windowsHide: true, timeout: 15000,
    });
    assert.equal(result.status, expected ? 0 : 1);
    const info = JSON.parse(result.stdout);
    assert.equal(info.loggedIn, expected);
    assert.equal(info.authMethod, expected ? 'api_key' : 'none');
    if (expected) assert.equal(info.apiKeySource, 'ANTHROPIC_API_KEY');
  }
  checkAuth(false);
  const gatewayId = accounts.get('gateway');
  const desktopBefore = exported(store, code, gatewayId);
  async function checkRequest(label) {
    const config = read(settings);
    assert.equal(config.env.KEEP_ME, 'original');
    assert.equal(config.language, 'english');
    assert.equal(config.env.ANTHROPIC_BASE_URL, url);
    assert.equal(config.env.COCKPIT_TEST_LABEL, label);
    assert.ok(config.env.ANTHROPIC_API_KEY === sample(label, url).api_key);
    requests.length = 0;
    checkAuth(true);
    // 不给客户端注入密钥或服务地址，避免环境变量覆盖切号后生成的配置。
    await new Promise((resolve, reject) => {
      const child = execFile(claude, ['--print', '--no-session-persistence', '--tools', '',
        '--strict-mcp-config', '--setting-sources', 'user', '--permission-mode', 'dontAsk',
        '--model', 'claude-sonnet-4-6', 'fixture request ' + label],
      { cwd: store, env, windowsHide: true, timeout: 50000 }, error => {
        if (error?.killed || error?.code === 'ENOENT') reject(Error('Claude Code 未完成'));
        else resolve();
      });
      child.stdin.end();
    });
    assert.ok(requests.length && requests.every(id => id === label), 'Claude Code 请求与目标账号不符');
    assert.equal(fs.readFileSync(marker, 'utf8'), 'retain project');
    assert.ok(exported(store, code, gatewayId) === desktopBefore, '切换 Code 不应改写 Desktop 网关账号');
    console.log('PASS Claude Code auth status + API key', label, 'requests', requests.length);
  }
  async function switchAndCheck(label) {
    step(store, 'switch-code', { id: accounts.get(label) });
    await checkRequest(label);
  }
  if (store === restored) {
    // 从完整备份复原后首次启用 B，失败切换不能清空 B 或悄悄换回 A。
    await switchAndCheck('B');
    const before = fs.readFileSync(settings);
    assert.equal(step(store, 'reject-missing-code'), true);
    assert.ok(before.equals(fs.readFileSync(settings)), '不存在的账号不应改写登录设置');
    await checkRequest('B');
    console.log('PASS Claude Code after full restore, rejected missing account, next request still B');
    return;
  }
  for (const label of ['A', 'B', 'A']) await switchAndCheck(label);
  // 仅修改隔离目录的合成授权，验证本地密钥丢失后重选同一账号，避免触及系统钥匙串。
  const missingKey = read(settings);
  delete missingKey.env.ANTHROPIC_API_KEY;
  write(settings, missingKey);
  checkAuth(false);
  await switchAndCheck('A');
  console.log('PASS restored local Code authorization, Desktop gateway account unchanged');
}

function verifyInterruptedDav(port) {
  const remote = path.join(root, 'dav', 'pause');
  fs.mkdirSync(remote);
  const old = path.join(remote, 'cockpit_auto_backup_full_old.zip');
  const uploaded = path.join(remote, 'cockpit_auto_backup_full_interrupted.zip');
  const probe = ['PROPFIND'];
  const sent = [...probe, 'PUT'];
  const cleanup = [...sent, 'PROPFIND', 'PROPFIND'];
  // 暂停第 N 次请求，设置保存之前已发出的请求允许完成，之后不能继续用旧授权。
  const probes = [
    ['network', probe], ['sync', probe], ['restart', probe], ['allowlist', probe],
    ['network', sent], ['directory', sent], ['read-dir', ['GET']],
    ['retention', cleanup], ['unrelated', [...cleanup, 'DELETE']],
  ];
  const failures = [];
  for (const [index, [change, expected]] of probes.entries()) {
    const store = path.join(root, 'isolated-sync-' + index);
    fs.mkdirSync(store);
    fs.writeFileSync(old, 'synthetic backup');
    const oldTime = new Date(Date.now() - 30 * 86400000);
    fs.utimesSync(old, oldTime, oldTime);
    if (change !== 'read-dir') fs.rmSync(uploaded, { force: true });
    else assert.ok(fs.existsSync(uploaded));
    const stop = change !== 'unrelated';
    fs.writeFileSync(path.join(root, 'pause-at'), String(stop ? expected.length : 1));
    fs.writeFileSync(path.join(root, 'methods'), '');
    const result = step(store, 'interrupt-dav', { port, change });
    const methods = fs.readFileSync(path.join(root, 'methods'), 'ascii').trim().split(/\s+/);
    const saved = step(store, 'read-config');
    if (change === 'network') assert.equal(saved.external_network_enabled, false);
    if (change === 'sync' || change === 'restart') assert.equal(saved.webdav_sync_enabled, change === 'restart');
    if (change.endsWith('dir') || change === 'directory') assert.equal(saved.webdav_sync_remote_dir, 'different');
    if (change === 'unrelated') assert.equal(saved.language, 'en');
    const correct = methods.join() === expected.join() && result.stopped === stop && result.local &&
      fs.existsSync(old) === stop && fs.existsSync(uploaded) === (expected.includes('PUT') || change === 'read-dir') &&
      Boolean(saved.webdav_sync_last_upload_at) === !stop && !saved.webdav_sync_last_download_at;
    if (!correct) failures.push(change + '/' + expected.length);
    console.log(correct ? 'PASS' : 'FAIL', 'WebDAV', change, 'after', stop ? expected.length : 1,
      methods.join(','), 'upload history', Boolean(saved.webdav_sync_last_upload_at),
      'download history', Boolean(saved.webdav_sync_last_download_at), 'old backup retained', fs.existsSync(old));
  }
  assert.deepEqual(failures, [], '设置变化后 WebDAV 仍有后续请求、历史错写或文件状态不符 ' + failures.join(','));
}

async function verifyDav(port, entries) {
  const codexIds = entries.filter(entry => entry.platformId === 'codex').map(entry => entry.id);
  step(target, 'seed-config', { config: {
    language: 'en', auto_backup_enabled: true, codex_auto_switch_selected_account_ids: codexIds,
    auto_backup_retention_days: process.platform === 'win32' ? 17 : 23,
    backup_directory: 'local-only', webdav_sync_password: 'never-export',
    webdav_sync_username: 'fixture-owner', webdav_sync_url: 'https://example.invalid/private-dav',
    webdav_sync_remote_dir: '/fixture-only', webdav_sync_last_upload_file_name: 'private-file.zip',
  } });
  useStore(target, entries);
  // 和设置页共用完整导出入口，快照以外的本地字段不能进入归档。
  useAccountPrivacyStore.setState({ profiles: Object.fromEntries(entries.map(({ platformId, id, policy: saved }) =>
    [platformId + ':' + id, { platformId, accountId: id, ...saved }])) });
  const ambient = { enabled: true, active: 'workbench', fixtureOrigin: process.platform };
  window.localStorage.setItem('songsong.ambient.v1', JSON.stringify(ambient));
  const { json: text, accountCount, platformCount } = await exportFullEnvironmentBackup();
  assert.equal(accountCount, entries.length);
  assert.equal(platformCount, 2);
  const snapshot = JSON.parse(text);
  assert.ok(snapshot.privacy_cockpit_extras.selfPrivacy);
  // 恢复必须沿用目标机的备份目的地，导出也不应暴露源机器的地址、用户和历史文件名。
  assert.deepEqual(Object.keys(snapshot.config.user_config).filter(key =>
    key.startsWith('webdav_sync_') || key === 'backup_directory'), []);
  assert.ok(!text.includes('never-export') && !text.includes('local-only'));
  clearMocks();
  step(source, 'denied', { port });
  step(source, 'upload', { port, text });
  const downloaded = step(restored, 'read', { port });
  assert.ok(downloaded === text);
  const file = path.join(root, 'dav', 'roundtrip', '工作台 备份', 'cockpit_manual_backup_full_roundtrip.zip');
  if (mode === '--send') {
    // 仅复制本轮合成账号经 WebDAV 上传的 ZIP，不读取本机备份目录。
    fs.copyFileSync(file, 'fixture-full.zip', fs.constants.COPYFILE_EXCL);
    console.log('PASS exported synthetic full backup ZIP', process.platform);
  }
  await restoreSnapshot(restored, downloaded, entries, process.platform);
  if (mode === '--receive') {
    const peer = process.platform === 'win32' ? 'darwin' : 'win32';
    const foreign = path.join(root, 'foreign');
    fs.mkdirSync(foreign);
    // 替换回环服务中的样本文件，用新用户目录重新下载并恢复，不能沿用刚才的接收端配置。
    fs.copyFileSync('incoming/fixture-full.zip', file);
    const snapshot = step(foreign, 'read', { port });
    assert.ok(snapshot !== downloaded);
    await restoreSnapshot(foreign, snapshot, entries, peer);
    console.log('PASS full backup ZIP', peer, '->', process.platform, 'restored via WebDAV');
  }
  // 模拟远端同长度损坏，原文仍然是合法 JSON，错误必须在恢复前被发现。
  const bytes = fs.readFileSync(file);
  const at = bytes.indexOf('Fixture A');
  assert.ok(at > 0);
  bytes[at] = 88;
  fs.writeFileSync(file, bytes);
  step(restored, 'reject', { port });
  step(source, 'cleanup', { port });
  assert.ok(!fs.existsSync(file));
  console.log('PASS WebDAV auth, Unicode path, upload, list, read, restore, damaged payload rejected, delete');
}

async function restoreSnapshot(store, downloaded, entries, origin) {
  assert.equal(inspectFullEnvironmentBackup(downloaded).accountCount, entries.length);
  const ambient = { enabled: true, active: 'workbench', fixtureOrigin: origin };
  const destination = {
    backup_directory: 'target-backup', webdav_sync_enabled: true,
    webdav_sync_url: 'https://example.invalid/target', webdav_sync_username: 'target-user',
    webdav_sync_password: 'target-synthetic-only', webdav_sync_remote_dir: 'target-folder',
    webdav_sync_retention_days: 14, webdav_sync_last_upload_at: '2026-04-01T00:00:00Z',
    webdav_sync_last_upload_file_name: 'old-upload.zip', webdav_sync_last_download_at: '2026-04-02T00:00:00Z',
    webdav_sync_last_download_file_name: 'old-download.zip',
  };
  step(store, 'seed-config', { config: { language: 'zh', auto_backup_enabled: false, ...destination } });
  const into = useStore(store);
  assert.equal(window.localStorage.getItem('songsong.ambient.v1'), null);
  const report = await importFullEnvironmentBackup(downloaded);
  assert.deepEqual(JSON.parse(window.localStorage.getItem('songsong.ambient.v1')), ambient);
  assert.equal(report.importedAccountCount, entries.length);
  assert.deepEqual(report.warnings, []);
  assert.ok(report.restoredPrivacyExtras && report.restoredConfig);
  const user = step(store, 'read-config');
  assert.equal(user.language, 'en');
  assert.equal(user.auto_backup_enabled, true);
  assert.equal(user.auto_backup_retention_days, origin === 'win32' ? 17 : 23);
  for (const [key, value] of Object.entries(destination)) {
    assert.ok(user[key] === value, '接收端备份配置被覆盖 ' + key);
  }
  console.log('PASS fresh process reloaded restored settings and retained destination fields', Object.keys(destination).length);
  assert.deepEqual(into.applied.paths, { codex_app_path: '' });
  assert.equal(window.localStorage.getItem('app-language'), JSON.parse(downloaded).privacy_cockpit_extras.language);
  assert.deepEqual(user.codex_auto_switch_selected_account_ids, [entries.find(entry => entry.platformId === 'codex').id]);
  assert.equal(into.applied.save_group_settings.groupNames.g, '自定义');
  assert.equal(into.applied.wakeup_sync_state.enabled, false);
  assert.equal(into.applied.codex_wakeup_save_state.enabled, false);
  assert.equal(into.ui.values['agtools.codex_show_code_review_quota'], '1');
  console.log('PASS full configuration, account references, preferences, schedules and group settings');
  for (const entry of entries) {
    verifyFields(JSON.parse(entry.raw)[0], JSON.parse(exported(store, entry.platformId, entry.id))[0]);
    assert.deepEqual(into.settingsFor(entry), policy);
    assert.deepEqual(await groupsFor(entry.platformId, entry.id), ['组 ' + entry.label]);
  }
  clearMocks();
}

async function receive() {
  const peer = process.platform === 'win32' ? 'darwin' : 'win32';
  const entries = await openTransport(fs.readFileSync('incoming/fixture.songsong', 'utf8'), password);
  assert.deepEqual(entries.map(item => item.label), ['A', 'B', 'gateway', 'codex']);
  const into = useStore(target);
  const report = await restoreTransport(entries, into);
  assert.deepEqual(report, { imported: entries.length, warnings: [] });
  for (const entry of entries) {
    const expected = JSON.parse(entry.raw)[0];
    assert.equal(expected.account_note, peer + ' 备注 ' + entry.label);
    verifyFields(expected, JSON.parse(exported(target, entry.platformId, entry.id))[0]);
    assert.deepEqual(await groupsFor(entry.platformId, entry.id), ['组 ' + entry.label]);
    assert.deepEqual(into.settingsFor(entry), policy);
  }
  clearMocks();
  console.log('PASS', peer, '->', process.platform, entries.length, 'accounts');
  return entries;
}

async function main() {
  fs.writeFileSync(path.join(root, 'fixture-only'), '');
  for (const store of [source, target, restored]) fs.mkdirSync(store);
  const requests = [];
  const receiver = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url.split('?')[0] === '/v1/messages') {
      requests.push(['A', 'B'].find(label => req.headers['x-api-key'] === sample(label, '').api_key));
    }
    req.resume();
    res.writeHead(400, { 'Content-Type': 'application/json', Connection: 'close' });
    res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'synthetic stop' } }));
  });
  const server = spawn(process.env.PYTHON || 'python', ['-B', '-u', path.join(__dirname, 'fixtures', 'loopback-webdav.py')], {
    cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...scoped(root), PYTHONPATH: process.env.PYTHONPATH },
  });
  const exited = once(server, 'close');
  try {
    const port = await startDav(server);
    if (mode === '--send') {
      const { entries } = await verifyMigration('http://127.0.0.1:1');
      await verifyDav(port, entries);
      return;
    }
    verifyInterruptedDav(port);
    if (mode === '--webdav') return;
    if (mode === '--receive') {
      await verifyDav(port, await receive());
      return;
    }
    receiver.listen(0, '127.0.0.1');
    await once(receiver, 'listening');
    const url = 'http://127.0.0.1:' + receiver.address().port;
    const { entries, ids } = await verifyMigration(url);
    await verifySwitch(target, ids, url, requests);
    await verifyDav(port, entries);
    await verifySwitch(restored, ids, url, requests);
  } finally {
    receiver.close();
    server.kill();
    await exited;
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
}
main().catch(error => { console.error(error.message, error.stack?.split('\n')[1]); process.exitCode = 1; });
