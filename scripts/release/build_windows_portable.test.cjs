const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { buildWindowsPortableArchive, collectPortableFiles } = require('./build_windows_portable.cjs');

test('builds a portable archive with the executable, resources and loader DLL', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-portable-'));
  const releaseDir = path.join(root, 'release');
  const outputDir = path.join(root, 'output');
  fs.mkdirSync(path.join(releaseDir, 'resources', 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(releaseDir, 'privacy-cockpit.exe'), 'exe');
  fs.writeFileSync(path.join(releaseDir, 'cockpit-cli.exe'), 'cli');
  fs.writeFileSync(path.join(releaseDir, 'WebView2Loader.dll'), 'dll');
  fs.writeFileSync(path.join(releaseDir, 'cockpit-cliproxy.exe'), 'retired Go engine');
  fs.writeFileSync(path.join(releaseDir, 'resources', 'sidecar.exe'), 'sidecar');
  fs.writeFileSync(path.join(releaseDir, 'resources', 'scripts', 'helper.cjs'), 'helper');

  const collected = collectPortableFiles({
    releaseDir,
    executablePath: path.join(releaseDir, 'privacy-cockpit.exe'),
  }).map((file) => file.archivePath);
  for (const required of [
    'cockpit-cli-bundled.exe',
    'privacy-cockpit.exe',
    'resources/scripts/helper.cjs',
    'resources/scripts/claude-desktop-auth-helper.cjs',
    'resources/sidecar.exe',
    'WebView2Loader.dll',
  ]) {
    assert.ok(collected.includes(required), `missing required archive entry: ${required}`);
  }
  assert.ok(collected.some((p) => p.startsWith('resources/licenses/')), 'missing licenses');
  assert.ok(collected.some((p) => p.startsWith('resources/native-menu-icons/')), 'missing native-menu-icons');
  assert.ok(!collected.includes('cockpit-cliproxy.exe'), 'retired engine must not be bundled');

  const archivePath = buildWindowsPortableArchive({
    releaseDir,
    outputDir,
    version: '1.2.3',
  });
  assert.equal(path.basename(archivePath), 'Privacy.Cockpit_1.2.3_x64-portable.zip');
  const archive = fs.readFileSync(archivePath).toString('latin1');
  assert.match(archive, /Privacy\.Cockpit_1\.2\.3_x64-portable\/privacy-cockpit\.exe/);
  assert.match(archive, /Privacy\.Cockpit_1\.2\.3_x64-portable\/cockpit-cli-bundled\.exe/);
  assert.match(archive, /Privacy\.Cockpit_1\.2\.3_x64-portable\/resources\/sidecar\.exe/);
  assert.match(archive, /Privacy\.Cockpit_1\.2\.3_x64-portable\/README\.txt/);
  assert.match(archive, /Privacy\.Cockpit_1\.2\.3_x64-portable\/cockpit-portable/);
  assert.doesNotMatch(archive, /cockpit-cliproxy/);
});
