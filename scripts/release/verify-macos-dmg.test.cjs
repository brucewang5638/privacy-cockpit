const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const test = require('node:test');
const { verifyDmg } = require('./verify-macos-dmg.cjs');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-dmg-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const contents = path.join('Privacy Cockpit.app', 'Contents');
  const app = path.join(dir, 'macos', contents);
  const mounted = path.join(dir, 'mounted');
  const dmg = path.join(dir, 'test.dmg');
  const resources = Object.values(require('../../src-tauri/tauri.conf.json').bundle.resources);
  for (const name of ['Info.plist', 'MacOS/app', 'MacOS/cockpit-cli-bundled', ...resources.map(r => 'Resources/' + r)]) {
    const file = path.join(app, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, name, { mode: 0o755 });
  }
  fs.cpSync(path.join(dir, 'macos'), mounted, { recursive: true });
  let detached = false;
  const mounts = {
    attach(location, image, options) {
      assert.equal(image, dmg);
      assert.equal(options.readOnly, true);
      return { mountPoint: mounted };
    },
    detach(image) { assert.equal(image.mountPoint, mounted); detached = true; },
  };
  return { app, dmg, verify: () => verifyDmg(app, 'app', dmg, mounts),
    image: path.join(mounted, contents), detached: () => detached };
}

test('DMG 只读挂载，核对版本文件、双程序和声明的资源', t => {
  const sample = fixture(t);
  sample.verify();
  assert.equal(sample.detached(), true);
});

for (const name of ['Info.plist', 'MacOS/app', 'MacOS/cockpit-cli-bundled', 'Resources/scripts/claude-desktop-auth-helper.cjs']) {
  test('DMG 对照拒绝不一致的 ' + name + ' 并卸载', t => {
    const sample = fixture(t);
    fs.writeFileSync(path.join(sample.image, name), 'different bytes');
    assert.throws(sample.verify, /DMG content mismatch/);
    assert.equal(sample.detached(), true);
  });
}

if (process.platform === 'darwin') {
  test('在 macOS 原生工具上检验带空格路径、双架构识别以及 DMG 挂载与卸载', t => {
    const { execFileSync } = require('node:child_process');
    const { createDmgMounts } = require('./dmg-mounts.cjs');
    const { app, dmg } = fixture(t);
    const mounts = createDmgMounts();
    const source = path.dirname(path.dirname(app));
    // 编译无业务逻辑的最小程序，错误架构也必须能被检出。
    for (const [binary, cpu, other] of [['app', 'arm64', 'x86_64'], ['cockpit-cli-bundled', 'x86_64', 'arm64']]) {
      const file = path.join(app, 'MacOS', binary);
      execFileSync('clang', ['-arch', cpu, '-x', 'c', '-', '-o', file], { input: 'int main(void){return 0;}' });
      execFileSync('lipo', [file, '-verify_arch', cpu]);
      assert.throws(() => execFileSync('lipo', [file, '-verify_arch', other], { stdio: 'pipe' }));
    }
    execFileSync('hdiutil', ['create', '-fs', 'HFS+', '-srcfolder', source, '-format', 'UDZO', dmg]);
    execFileSync('hdiutil', ['verify', dmg]);
    try {
      verifyDmg(app, 'app', dmg, mounts);
    } finally {
      mounts.cleanup();
      mounts.assertImageUnmounted(dmg);
    }
  });
}
