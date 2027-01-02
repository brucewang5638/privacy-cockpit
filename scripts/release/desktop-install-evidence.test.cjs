const test = require('node:test');
const assert = require('node:assert/strict');
const { verifyRun, verifyReceipt, verifyReplacement, requireHosted } = require('./desktop-install-evidence.cjs');

const repo = 'brucewang5638/privacy-cockpit';
const run = { id: 22, path: '.github/workflows/release.yml', event: 'workflow_dispatch',
  head_repository: { full_name: repo }, head_sha: 'a'.repeat(40), conclusion: 'success' };
const artifact = { name: 'desktop-pair-0.1.2', expired: false, id: 1, digest: 'sha256:' + 'b'.repeat(64) };

test('安装演练拒绝分叉仓库、错误工作流、失败或过期的候选和重复来源', () => {
  assert.equal(verifyRun(run, [artifact], repo, '22').version, '0.1.2');
  for (const change of [{ path: 'pull-request.yml' }, { id: 33 }, { event: 'pull_request' },
    { head_repository: { full_name: 'other/repo' } }, { conclusion: 'cancelled' }]) {
    assert.throws(() => verifyRun({ ...run, ...change }, [artifact], repo, '22'));
  }
  for (const list of [[], [artifact, artifact], [{ ...artifact, expired: true }],
    [{ ...artifact, digest: '' }], [{ ...artifact, name: 'desktop-pair-../escape' }]]) {
    assert.throws(() => verifyRun(run, list, repo, '22'));
  }
  assert.throws(() => verifyReplacement('a', 'a'));
  assert.doesNotThrow(() => verifyReplacement('a', 'b'));
});

test('用户电脑与自托管机器不能直接运行安装卸载演练', () => {
  const env = { GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'github-hosted', GITHUB_REPOSITORY: repo };
  requireHosted(env);
  for (const input of [{}, { ...env, RUNNER_ENVIRONMENT: 'self-hosted' }, { ...env, GITHUB_REPOSITORY: 'other/repo' }]) {
    assert.throws(() => requireHosted(input));
  }
});

test('Mac 安装后的 WKWebView 必须来自指定程序并稳定完成，禁止空窗和业务进程冒充', () => {
  const identity = { executable: '/test/app', pid: 44, artifactSha256: 'A'.repeat(64) };
  const snapshot = { readyState: 'complete', rootChildren: 1, mainVisible: true, appVisible: true,
    hasIndexScript: true, indexScriptLoaded: true, styleSheets: 1, fatalErrors: [], resourceErrors: [] };
  const ok = { ...identity, status: 'Passed', frontendReady: true, eventLoopExited: true,
    productionHandlersRegistered: false, productionPluginsRegistered: false, nonPersistentWebview: true,
    stableForMs: 2000, consecutiveValidSnapshots: 2, snapshots: [snapshot, snapshot],
    frontendStages: ['script_loaded'], pageLoads: [{ event: 'Finished', url: 'tauri://localhost/' }] };
  verifyReceipt(ok, identity);
  // WKWebView 的自定义协议可以把根页面序列化为没有尾斜线的 URL。
  verifyReceipt({ ...ok, pageLoads: [{ event: 'Finished', url: 'tauri://localhost' }] }, identity);
  for (const change of [{ pid: 77 }, { executable: '/other' }, { artifactSha256: 'wrong' }, { stableForMs: 1 },
    { eventLoopExited: false }, { nonPersistentWebview: false }, { productionPluginsRegistered: true },
    { productionHandlersRegistered: true }, { pageLoads: [] },
    { pageLoads: [{ event: 'Finished', url: 'tauri://localhost.invalid/' }] },
    { pageLoads: [{ event: 'Finished', url: 'https://example.invalid/' }] }, { snapshots: [] },
    { snapshots: [snapshot, { ...snapshot, resourceErrors: ['missing'] }] }]) {
    assert.throws(() => verifyReceipt({ ...ok, ...change }, identity));
  }
});
