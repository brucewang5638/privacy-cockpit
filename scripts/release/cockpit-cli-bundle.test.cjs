const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { prepareCockpitCliBundle } = require('../cockpit-cli-bundle.cjs');

function fixture(t) {
  const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-cli-bundle-'));
  t.after(() => fs.rmSync(repoRoot, { recursive: true, force: true }));
  return repoRoot;
}

test('stages the selected Windows CLI and inserts its Tauri config before Cargo arguments', (t) => {
  const repoRoot = fixture(t);
  const target = 'aarch64-pc-windows-msvc';
  const tauriArgs = ['build', '--target', target, '--config', 'src-tauri/frontend.conf.json'];
  const forwardedArgs = ['--', '--locked'];
  const output = prepareCockpitCliBundle({
    args: [...tauriArgs, ...forwardedArgs], platform: 'win32', repoRoot,
    run(command, cargoArgs) {
      assert.equal(command, 'cargo');
      assert.deepEqual(cargoArgs, ['build', '--locked', '--package', 'cockpit-cli', '--release', '--target', target]);
      const release = path.join(repoRoot, 'target', target, 'release');
      fs.mkdirSync(release, { recursive: true });
      fs.writeFileSync(path.join(release, 'cockpit-cli.exe'), 'arm64 CLI');
    },
  });
  const configPath = path.join('.tmp', 'cockpit-cli', 'release', `tauri.${target}.conf.json`);
  assert.deepEqual(output, [...tauriArgs, '--config', configPath, ...forwardedArgs]);
  const config = JSON.parse(fs.readFileSync(path.resolve(repoRoot, configPath)));
  const [sidecar] = config.bundle.externalBin;
  assert.equal(fs.readFileSync(path.resolve(repoRoot, 'src-tauri', `${sidecar}-${target}.exe`), 'utf8'), 'arm64 CLI');
});

test('bundles the existing Universal CLI without rebuilding', (t) => {
  const repoRoot = fixture(t);
  const target = 'universal-apple-darwin';
  const release = path.join(repoRoot, 'target', target, 'release');
  fs.mkdirSync(release, { recursive: true });
  fs.writeFileSync(path.join(release, 'cockpit-cli'), 'universal CLI');
  const args = prepareCockpitCliBundle({
    args: ['bundle', '--target', target], platform: 'darwin', repoRoot,
    run: () => assert.fail('CLI should already have been merged'),
  });
  const config = JSON.parse(fs.readFileSync(path.resolve(repoRoot, args.at(-1))));
  assert.equal(fs.readFileSync(path.resolve(repoRoot, 'src-tauri', `${config.bundle.externalBin[0]}-${target}`), 'utf8'), 'universal CLI');
});

test('keeps Linux, developer startup and unbundled builds on their existing paths', () => {
  for (const [platform, args] of [
    ['linux', ['build']], ['darwin', ['dev']], ['darwin', ['build', '--no-bundle']],
  ]) {
    assert.equal(prepareCockpitCliBundle({ args, platform }), args);
  }
});

test('verified macOS bundle uses the supplied CLI and never silently rebuilds a missing one', t => {
  const repoRoot = fixture(t);
  for (const target of ['aarch64-apple-darwin', 'x86_64-apple-darwin']) {
    const input = { args: ['bundle', '--target', target], repoRoot, platform: 'darwin',
      toolchainOptions: { env: { COCKPIT_PREBUILT_MAC_CLI: '1' } },
      run: () => assert.fail('unexpected Cargo invocation') };
    assert.throws(() => prepareCockpitCliBundle(input), /ENOENT/);
    const dir = path.join(repoRoot, 'target', target, 'release');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'cockpit-cli'), target);
    prepareCockpitCliBundle(input);
    const staged = path.join(repoRoot, '.tmp/cockpit-cli/release', 'cockpit-cli-bundled-' + target);
    assert.equal(fs.readFileSync(staged, 'utf8'), target);
    let builds = 0;
    const run = () => { builds++; };
    prepareCockpitCliBundle({ ...input, run, toolchainOptions: {} });
    prepareCockpitCliBundle({ ...input, run, args: ['build', '--target', target] });
    assert.equal(builds, 2);
  }
});

test('正式 Windows 构建在分发前签署 CLI，缺少证书指纹立即失败', t => {
  const repoRoot = fixture(t);
  const target = 'x86_64-pc-windows-msvc';
  const release = path.join(repoRoot, 'target', target, 'release');
  fs.mkdirSync(release, { recursive: true });
  const cli = path.join(release, 'cockpit-cli.exe');
  const env = { RELEASE_PUBLISH: 'true', WINDOWS_SIGNTOOL: 'signtool.exe' };
  const input = {
    args: ['build', '--target', target], platform: 'win32', repoRoot,
    toolchainOptions: { env },
    run(command, args) {
      if (command === 'cargo') return fs.writeFileSync(cli, 'current build');
      assert.equal(command, 'signtool.exe');
      assert.equal(args[args.indexOf('/sha1') + 1], env.CERT_THUMBPRINT);
      assert.equal(args[args.indexOf('/fd') + 1], 'sha256');
      assert.equal(args[args.indexOf('/td') + 1], 'sha256');
      assert.equal(args.at(-1), cli);
      fs.appendFileSync(cli, ' signed');
    },
  };
  assert.throws(() => prepareCockpitCliBundle(input), /CERT_THUMBPRINT/);
  env.CERT_THUMBPRINT = 'D'.repeat(40);
  prepareCockpitCliBundle(input);
  const copied = path.join(repoRoot, '.tmp/cockpit-cli/release/cockpit-cli-bundled-' + target + '.exe');
  assert.equal(fs.readFileSync(copied, 'utf8'), 'current build signed');
  env.RELEASE_PUBLISH = 'false';
  prepareCockpitCliBundle(input);
  assert.equal(fs.readFileSync(copied, 'utf8'), 'current build');
});
