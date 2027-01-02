// 只在一次性 Mac 上把镜像里的 App 安装到本轮独占目录。保留上一份副本用于回退。
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const { createDmgMounts } = require('./dmg-mounts.cjs');
const { fileDigest } = require('./staged_release.cjs');
const { requireHosted, verifyReceipt, verifyReplacement } = require('./desktop-install-evidence.cjs');

requireHosted();
assert.equal(process.platform, 'darwin');
const arch = process.argv[2];
assert.ok(['arm64', 'x64'].includes(arch));
assert.equal(process.arch, arch);
const root = fs.realpathSync(process.env.PAIR_DIR);
assert.equal(path.dirname(root), fs.realpathSync(process.env.RUNNER_TEMP));
const pair = JSON.parse(fs.readFileSync(path.join(root, 'pair.json')));
const mounts = createDmgMounts();
mounts.installExitHandlers();
const work = fs.mkdtempSync(path.join(root, 'Applications-'));
const name = 'Privacy Cockpit.app';
const installed = path.join(work, name);
const retained = path.join(work, 'prior.app');
const data = path.join(require('node:os').homedir(), '.privacy_cockpit');
fs.mkdirSync(data);
const marker = path.join(data, 'acceptance-fixture.txt');
fs.writeFileSync(marker, 'isolated-data', { flag: 'wx' });
const checkData = () => assert.equal(fs.readFileSync(marker, 'utf8'), 'isolated-data');

function install(label) {
  const dmg = path.join(root, label, 'Privacy.Cockpit_' + pair[label].version +
    (arch === 'arm64' ? '_aarch64.dmg' : '_x64.dmg'));
  const volume = fs.mkdtempSync(path.join(root, 'mount-'));
  const handle = mounts.attach(volume, dmg, { readOnly: true });
  try {
    assert.ok(!fs.existsSync(installed));
    execFileSync('/usr/bin/ditto', [path.join(handle.mountPoint, name), installed]);
  } finally {
    mounts.detach(handle);
    fs.rmdirSync(volume);
  }
}

function smoke(phase) {
  const folder = path.join(installed, 'Contents');
  const binary = execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleExecutable',
    path.join(folder, 'Info.plist')], { encoding: 'utf8' }).trim();
  assert.equal(path.basename(binary), binary);
  const executable = path.join(folder, 'MacOS', binary);
  const cli = path.join(folder, 'MacOS', 'cockpit-cli-bundled');
  for (const file of [executable, cli]) {
    fs.accessSync(file, fs.constants.X_OK);
    execFileSync('lipo', [file, '-verify_arch', arch === 'arm64' ? 'arm64' : 'x86_64']);
  }
  const digest = fileDigest(executable);
  const dir = fs.mkdtempSync(path.join(root, 'webview-'));
  fs.writeFileSync(path.join(dir, 'frontend-smoke.allowed'), 'cockpit-frontend-smoke-v1');
  const result = spawnSync(executable, ['--frontend-smoke-test', dir], { stdio: 'inherit', timeout: 70000 });
  assert.equal(result.status, 0, 'WKWebView failed at ' + phase);
  verifyReceipt(JSON.parse(fs.readFileSync(path.join(dir, 'webview-evidence.json'))), {
    executable, pid: result.pid, artifactSha256: digest.slice(7).toUpperCase(),
  });
  assert.equal(fileDigest(executable), digest);
  checkData();
  console.log('PASS installed WKWebView', arch, phase, digest, 'data retained');
  return digest;
}

install('previous');
const previous = smoke('previous');
fs.renameSync(installed, retained);
install('current');
const current = smoke('current');
verifyReplacement(previous, current);
fs.renameSync(installed, path.join(work, 'removed.app'));
checkData();
install('current');
assert.equal(smoke('reinstall'), current);
fs.renameSync(installed, path.join(work, 'reinstalled.app'));
fs.renameSync(retained, installed);
assert.equal(smoke('rollback'), previous);
