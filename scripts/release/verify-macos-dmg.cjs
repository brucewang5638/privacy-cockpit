const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fileDigest } = require('./staged_release.cjs');
const { createDmgMounts } = require('./dmg-mounts.cjs');

function verifyDmg(app, binary, image, mounts) {
  if (!binary || path.basename(binary) !== binary || binary === '..') throw Error('Invalid app binary');
  const volume = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-release-'));
  const handle = mounts.attach(volume, image, { readOnly: true });
  try {
    // 从最终镜像重读关键文件，确保同一份已核对架构的程序和资源真正进入安装包。
    const contents = path.join(handle.mountPoint, 'Privacy Cockpit.app', 'Contents');
    const resources = Object.values(require('../../src-tauri/tauri.conf.json').bundle.resources);
    const files = ['Info.plist', 'MacOS/' + binary, 'MacOS/cockpit-cli-bundled',
      ...resources.map(name => 'Resources/' + name)];
    for (const name of files) {
      const file = path.join(contents, name);
      const stat = fs.lstatSync(file, { throwIfNoEntry: false });
      if (!stat?.isFile() || !stat.size || fileDigest(file) !== fileDigest(path.join(app, name))) {
        throw Error('DMG content mismatch: ' + name);
      }
      if (name.startsWith('MacOS/')) fs.accessSync(file, fs.constants.X_OK);
    }
  } finally {
    // 卸载失败时保留挂载点，绝不递归删除其下文件。
    mounts.detach(handle);
    fs.rmdirSync(volume);
  }
}

if (require.main === module) {
  const [app, binary, image] = process.argv.slice(2);
  const mounts = createDmgMounts();
  mounts.installExitHandlers();
  verifyDmg(app, binary, image, mounts);
  console.log('Verified mounted DMG against the validated app');
}

module.exports = { verifyDmg };
