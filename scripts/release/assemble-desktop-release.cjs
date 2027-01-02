#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { buildTargetManifests } = require('./build_target_latest_json.cjs');
const { fileDigest } = require('./staged_release.cjs');

const targets = ['windows-x86_64-msi', 'windows-x86_64-nsis', 'darwin-aarch64-app', 'darwin-x86_64-app'];

// Tauri 的公钥与签名文件是 base64 封装的 minisign 文本。校验实际安装件，拒绝混用签名密钥。
function verifySignature(file, signature, version, pub = require('../../src-tauri/tauri.conf.json').plugins.updater.pubkey) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-release-'));
  try {
    const key = path.join(dir, 'public.key');
    const sig = path.join(dir, 'package.minisig');
    fs.writeFileSync(key, Buffer.from(pub, 'base64'));
    fs.writeFileSync(sig, Buffer.from(fs.readFileSync(signature, 'utf8').trim(), 'base64'));
    // -Q 仅返回已验签的受信注释。拒绝旧包改名、缺少版本号或多个版本号。
    const comment = execFileSync('minisign', ['-V', '-Q', '-m', file, '-p', key, '-x', sig],
      { encoding: 'utf8', stdio: 'pipe', windowsHide: true });
    const versions = comment.trimEnd().split('\t').filter(field => field.startsWith('version:'));
    if (versions.length !== 1 || versions[0] !== 'version:' + version) {
      throw Error('Signed version mismatch: ' + path.basename(file));
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function assemble({ incoming, output, version, repo, notesFile, publishedAt, signed, verify = verifySignature }) {
  if (!/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version) || typeof signed !== 'boolean') throw Error('Invalid release input');
  const base = 'Privacy.Cockpit_' + version;
  const packages = [];
  const files = new Map();
  // 每个构建下载到独立目录。先验证全部文件再组装，避免同名覆盖或混入上次产物。
  for (const arch of ['windows', 'aarch64', 'x64']) {
    const dir = path.join(incoming, arch);
    const names = fs.readdirSync(dir);
    const installers = arch === 'windows'
      ? [base + '_x64_en-US.msi', base + '_x64-setup.exe', base + '_x64-portable.zip']
      : [base + '_' + arch + '.dmg'];
    const expected = [...installers];
    if (signed) {
      const current = arch === 'windows' ? installers.slice(0, 2) : ['Privacy.Cockpit_' + arch + '.app.tar.gz'];
      for (const name of current) {
        if (arch !== 'windows') expected.push(name);
        expected.push(name + '.sig');
        packages.push(path.join(dir, name));
      }
    }
    if (names.length !== expected.length || expected.some(name => !names.includes(name))) {
      throw Error('Unexpected release contents for ' + arch + ': ' + names.join(', '));
    }
    for (const name of names) {
      const file = path.join(dir, name);
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || !stat.size || files.has(name)) throw Error('Invalid asset ' + name);
      files.set(name, file);
    }
  }
  for (const file of packages) verify(file, file + '.sig', version);
  if (fs.existsSync(output)) throw Error('Output directory must be new');
  const tmp = fs.mkdtempSync(output + '-');
  try {
    for (const [name, file] of files) fs.copyFileSync(file, path.join(tmp, name));
    if (signed) {
      buildTargetManifests({ version, repo, notesFile, publishedAt, assetsDir: tmp, outputDir: tmp, targets });
    }
    const sums = fs.readdirSync(tmp).sort().map(name => fileDigest(path.join(tmp, name)).slice(7) + '  ' + name);
    fs.writeFileSync(path.join(tmp, 'SHA256SUMS.txt'), sums.join('\n') + '\n');
    fs.renameSync(tmp, output);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// 草稿可能来自上次中断的作业。不要自动删除未知文件，也不能接受缺失、过期或内容不同的产物。
function verifyDraft(release, version, output) {
  if (!release.isDraft || release.tagName !== 'v' + version) throw Error('Unexpected release status or version');
  const names = fs.readdirSync(output);
  if (names.length !== release.assets.length) throw Error('Draft contains missing or unexpected assets');
  for (const name of names) {
    const found = release.assets.find(item => item.name === name && item.state === 'uploaded');
    if (found?.digest !== fileDigest(path.join(output, name))) throw Error('Draft digest mismatch: ' + name);
  }
}

if (require.main === module) {
  const { VERSION: version, GITHUB_REPOSITORY: repo, RELEASE_PUBLISH: publish } = process.env;
  if (!['true', 'false'].includes(publish)) throw Error('Release mode missing');
  assemble({incoming: 'incoming', output: 'release-assets', version, repo, signed: publish === 'true',
    notesFile: 'release-metadata/release-notes.md',
    publishedAt: fs.readFileSync('release-metadata/published-at.txt', 'utf8').trim()});
}
module.exports = { assemble, verifyDraft, verifySignature };
