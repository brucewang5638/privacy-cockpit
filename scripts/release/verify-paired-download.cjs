#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const { fileDigest } = require('./staged_release.cjs');

// 复核下载到本机的无签名候选。只访问已知文件名，不能让清单控制读取路径。
function verifyPairedDownload(directory, version) {
  const expected = ['aarch64.dmg', 'x64.dmg', 'x64_en-US.msi', 'x64-setup.exe', 'x64-portable.zip']
    .map(suffix => 'Privacy.Cockpit_' + version + '_' + suffix);
  const list = 'SHA256SUMS.txt';
  const files = fs.readdirSync(directory, { withFileTypes: true });
  if (files.length !== expected.length + 1 ||
    !files.every(file => file.isFile() && (file.name === list || expected.includes(file.name)))) {
    throw Error('候选版本或文件不匹配，请在独立目录下载同一次构建的全部产物。');
  }
  const lines = fs.readFileSync(path.join(directory, list), 'utf8').trimEnd().split(/\r?\n/);
  if (lines.length !== expected.length || !expected.every(name => lines.some(line => line.endsWith('  ' + name)))) {
    throw Error('校验清单缺失或重复。');
  }
  for (const name of expected) {
    const file = path.join(directory, name);
    if (!fs.statSync(file).size || !lines.includes(fileDigest(file).slice(7) + '  ' + name)) {
      throw Error('校验失败 ' + name);
    }
  }
  return expected;
}

if (require.main === module) {
  if (!process.argv[2]) throw Error('请选择已解压的 desktop-pair 候选目录。');
  for (const name of verifyPairedDownload(process.argv[2], require('../../package.json').version)) {
    console.log('PASS SHA256', name);
  }
}
module.exports = { verifyPairedDownload };
