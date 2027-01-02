const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const {
  buildWindowsPortableArchive,
  collectPortableFiles,
  loadDeclaredBundleResources,
} = require('./build_windows_portable.cjs');

function readZipEntryNames(zipPath) {
  const buf = fs.readFileSync(zipPath);
  const eocdOffset = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(eocdOffset >= 0, 'ZIP EOCD record missing');
  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  const names = [];
  let cursor = cdOffset;
  for (let i = 0; i < totalEntries; i += 1) {
    assert.equal(buf.readUInt32LE(cursor), 0x02014b50, 'invalid central directory header');
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    names.push(buf.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8'));
    cursor += 46 + nameLen + extraLen + commentLen;
  }
  return names;
}

test('builds a portable archive with Tauri Windows root-relative resource_dir() layout (25/25)', () => {
  const repoRoot = path.resolve(__dirname, '..', '..');
  const declaredResources = loadDeclaredBundleResources(repoRoot);
  assert.ok(declaredResources.length >= 25, `expected at least 25 declared bundle resources, got ${declaredResources.length}`);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-portable-'));
  const releaseDir = path.join(root, 'release');
  const outputDir = path.join(root, 'output');
  fs.mkdirSync(path.join(releaseDir, 'resources', 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(releaseDir, 'privacy-cockpit.exe'), 'exe');
  fs.writeFileSync(path.join(releaseDir, 'cockpit-cli.exe'), 'cli');
  fs.writeFileSync(path.join(releaseDir, 'WebView2Loader.dll'), 'dll');
  fs.writeFileSync(path.join(releaseDir, 'cockpit-cliproxy.exe'), 'retired Go engine');
  fs.writeFileSync(path.join(releaseDir, 'resources', 'sidecar.exe'), 'sidecar');
  // Simulate a stale releaseDir/resources/scripts/claude-desktop-auth-helper.cjs layout
  fs.writeFileSync(
    path.join(releaseDir, 'resources', 'scripts', 'claude-desktop-auth-helper.cjs'),
    'helper',
  );

  const collected = collectPortableFiles({
    releaseDir,
    executablePath: path.join(releaseDir, 'privacy-cockpit.exe'),
  }).map((file) => file.archivePath);

  assert.ok(collected.includes('privacy-cockpit.exe'));
  assert.ok(collected.includes('cockpit-cli-bundled.exe'));
  assert.ok(collected.includes('WebView2Loader.dll'));
  assert.ok(!collected.includes('resources/sidecar.exe'), 'unlisted sidecar must not ship');
  assert.ok(
    collected.includes('scripts/claude-desktop-auth-helper.cjs'),
    'Claude Desktop helper must live at root-relative scripts/ path matching Tauri resource_dir()',
  );
  assert.ok(
    !collected.includes('resources/scripts/claude-desktop-auth-helper.cjs'),
    'bundle.resources must not be nested under resources/',
  );
  assert.ok(!collected.includes('cockpit-cliproxy.exe'), 'retired engine must not be bundled');

  const archivePath = buildWindowsPortableArchive({
    releaseDir,
    outputDir,
    version: '1.2.3',
  });
  const archiveName = path.basename(archivePath);
  assert.equal(archiveName, 'Privacy.Cockpit_1.2.3_x64-portable.zip');

  const archivePrefix = 'Privacy.Cockpit_1.2.3_x64-portable/';
  const zipEntries = readZipEntryNames(archivePath);
  const zipEntrySet = new Set(zipEntries);

  for (const res of declaredResources) {
    const expected = `${archivePrefix}${res.dstRel}`;
    assert.ok(zipEntrySet.has(expected), `missing root-relative bundle resource in ZIP: ${expected}`);
    assert.ok(
      !zipEntrySet.has(`${archivePrefix}resources/${res.dstRel}`),
      `bundle resource must not be duplicated under resources/: ${res.dstRel}`,
    );
  }
  assert.ok(zipEntrySet.has(`${archivePrefix}privacy-cockpit.exe`));
  assert.ok(zipEntrySet.has(`${archivePrefix}cockpit-cli-bundled.exe`));
  assert.ok(zipEntrySet.has(`${archivePrefix}README.txt`));
  assert.ok(zipEntrySet.has(`${archivePrefix}cockpit-portable`));
  assert.ok(!zipEntries.some((entry) => entry.includes('cockpit-cliproxy')));
});

test('便携包只采用当前声明的资源，排除增量构建残留与旧授权脚本', (t) => {
  const releaseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-stale-'));
  t.after(() => fs.rmSync(releaseDir, { recursive: true, force: true }));
  const executablePath = path.join(releaseDir, 'privacy-cockpit.exe');
  const helper = 'scripts/claude-desktop-auth-helper.cjs';
  for (const name of ['privacy-cockpit.exe', 'cockpit-cli.exe', helper, 'scripts/old.cjs',
    'licenses/stale.txt', 'resources/auth.json', 'resources/old.exe', 'obsolete.dll']) {
    const file = path.join(releaseDir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'stale');
  }
  const files = collectPortableFiles({ releaseDir, executablePath });
  const resources = loadDeclaredBundleResources(path.resolve(__dirname, '../..'));
  assert.deepEqual(files.map(file => file.archivePath).sort(),
    ['privacy-cockpit.exe', 'cockpit-cli-bundled.exe', ...resources.map(r => r.dstRel)].sort());
  for (const { srcPath, dstRel } of resources) {
    assert.deepEqual(fs.readFileSync(files.find(f => f.archivePath === dstRel).sourcePath),
      fs.readFileSync(srcPath), dstRel);
  }
});

test('从成品 ZIP 复核内容，拒绝错版 CLI 和缺失的便携标记', (t) => {
  const { spawnSync } = require('node:child_process');
  if (process.platform !== 'win32' && spawnSync('pwsh', ['-Version']).error) {
    return t.skip('需要 PowerShell 7');
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-verify-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'privacy-cockpit.exe'), 'app');
  const cli = path.join(root, 'cockpit-cli.exe');
  fs.writeFileSync(cli, 'cli');
  const version = require('../../src-tauri/tauri.conf.json').version;
  const zip = buildWindowsPortableArchive({ releaseDir: root, outputDir: root, version });
  const verify = () => spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-File',
    path.join(__dirname, 'verify-windows-portable.ps1'), '-Archive', zip, '-ReleaseDir', root],
    { windowsHide: true, encoding: 'utf8', timeout: 30000 });
  const good = verify();
  assert.equal(good.status, 0, good.stderr || good.error?.message);
  fs.writeFileSync(cli, 'old');
  assert.match(verify().stderr, /Content mismatch.*cockpit-cli-bundled/);
  fs.writeFileSync(cli, 'cli');
  const bytes = fs.readFileSync(zip);
  const offset = bytes.lastIndexOf('cockpit-portable');
  assert.ok(offset > 0);
  bytes[offset] = 0x78;
  fs.writeFileSync(zip, bytes);
  assert.match(verify().stderr, /Unexpected.*xockpit-portable/);
});
