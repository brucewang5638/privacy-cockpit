#!/usr/bin/env node

// Build a Windows portable archive from the files emitted by `tauri build`.
// On Windows, Tauri v2's `app.path().resource_dir()` resolves to the directory
// containing the executable, so all `bundle.resources` entries MUST be placed
// at `<archiveRoot>/<dstRel>` (NOT `<archiveRoot>/resources/<dstRel>`).

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const value = argv[index + 1];
    if (!value || value.startsWith('--')) {
      args[key] = 'true';
      continue;
    }
    args[key] = value;
    index += 1;
  }
  return args;
}

function requiredArg(args, key) {
  const value = args[key];
  if (!value) throw new Error(`Missing required argument --${key}`);
  return value;
}

function findExecutable(releaseDir, explicitPath) {
  const candidates = explicitPath
    ? [explicitPath]
    : [
        path.join(releaseDir, 'privacy-cockpit.exe'),
        path.join(releaseDir, 'Privacy Cockpit.exe'),
        path.join(releaseDir, 'Privacy.Cockpit.exe'),
      ];
  const executable = candidates.find((candidate) => fs.existsSync(candidate));
  if (!executable) {
    throw new Error(`Windows application executable not found in ${releaseDir}`);
  }
  return path.resolve(executable);
}

function loadDeclaredBundleResources(repoRoot) {
  const tauriConfPath = path.join(repoRoot, 'src-tauri', 'tauri.conf.json');
  const tauriConfDir = path.dirname(tauriConfPath);
  if (!fs.existsSync(tauriConfPath)) return [];
  const tauriConf = JSON.parse(fs.readFileSync(tauriConfPath, 'utf8'));
  const resourceMap = tauriConf?.bundle?.resources;
  if (!resourceMap || typeof resourceMap !== 'object' || Array.isArray(resourceMap)) {
    return [];
  }
  return Object.entries(resourceMap).map(([srcRel, dstRel]) => ({
    srcPath: path.resolve(tauriConfDir, srcRel),
    dstRel: String(dstRel).replaceAll('\\', '/').replace(/^\.\//, ''),
  }));
}

function collectPortableFiles({ releaseDir, executablePath }) {
  const files = [{ sourcePath: executablePath, archivePath: path.basename(executablePath) }];
  const cli = path.join(releaseDir, 'cockpit-cli.exe');
  if (!fs.statSync(cli, { throwIfNoEntry: false })?.isFile()) {
    throw new Error(`Bundled CLI not found in ${releaseDir}`);
  }
  files.push({ sourcePath: cli, archivePath: 'cockpit-cli-bundled.exe' });

  // 增量构建目录可能残留旧脚本、调试配置和已下线的程序。只按本次源码声明收集资源。
  const resources = loadDeclaredBundleResources(path.resolve(__dirname, '../..'));
  const seen = new Set([...files.map(file => file.archivePath.toLowerCase()),
    'cockpit-portable', 'readme.txt', 'webview2loader.dll']);
  for (const { srcPath, dstRel } of resources) {
    const key = dstRel.toLowerCase();
    if (seen.has(key) || dstRel.includes(':') || dstRel.split('/').some(p => !p || p === '.' || p === '..')) {
      throw new Error(`Invalid or duplicate portable path: ${dstRel}`);
    }
    if (!fs.statSync(srcPath, { throwIfNoEntry: false })?.isFile()) {
      throw new Error('Required portable bundle resource missing: ' + dstRel);
    }
    seen.add(key);
    files.push({ sourcePath: srcPath, archivePath: dstRel });
  }
  if (!resources.some(r => r.dstRel === 'scripts/claude-desktop-auth-helper.cjs')) {
    throw new Error('Required portable resource missing: scripts/claude-desktop-auth-helper.cjs');
  }

  // 仅部分工具链生成独立 WebView2 加载器，其他动态库须显式声明。
  const loader = path.join(path.dirname(executablePath), 'WebView2Loader.dll');
  if (fs.lstatSync(loader, { throwIfNoEntry: false })?.isFile()) {
    files.push({ sourcePath: loader, archivePath: 'WebView2Loader.dll' });
  }

  return files.sort((left, right) => left.archivePath.localeCompare(right.archivePath));
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(date = new Date()) {
  const year = Math.max(1980, date.getFullYear());
  return {
    date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
  };
}

function u16(value) {
  const buffer = Buffer.alloc(2);
  buffer.writeUInt16LE(value & 0xffff);
  return buffer;
}

function u32(value) {
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32LE(value >>> 0);
  return buffer;
}

function createZip(entries) {
  const localRecords = [];
  const centralRecords = [];
  let offset = 0;
  const timestamp = dosDateTime();

  for (const entry of entries) {
    const name = Buffer.from(entry.archivePath.replaceAll(path.sep, '/'));
    const source = Buffer.isBuffer(entry.content) ? entry.content : fs.readFileSync(entry.sourcePath);
    const compressed = zlib.deflateRawSync(source, { level: 9 });
    const checksum = crc32(source);
    const local = Buffer.concat([
      u32(0x04034b50),
      u16(20),
      u16(0),
      u16(8),
      u16(timestamp.time),
      u16(timestamp.date),
      u32(checksum),
      u32(compressed.length),
      u32(source.length),
      u16(name.length),
      u16(0),
      name,
      compressed,
    ]);
    localRecords.push(local);

    centralRecords.push(Buffer.concat([
      u32(0x02014b50),
      u16(20),
      u16(20),
      u16(0),
      u16(8),
      u16(timestamp.time),
      u16(timestamp.date),
      u32(checksum),
      u32(compressed.length),
      u32(source.length),
      u16(name.length),
      u16(0),
      u16(0),
      u16(0),
      u16(0),
      u32(0),
      u32(offset),
      name,
    ]));
    offset += local.length;
  }

  const centralDirectory = Buffer.concat(centralRecords);
  const localDirectory = Buffer.concat(localRecords);
  const end = Buffer.concat([
    u32(0x06054b50),
    u16(0),
    u16(0),
    u16(entries.length),
    u16(entries.length),
    u32(centralDirectory.length),
    u32(localDirectory.length),
    u16(0),
  ]);
  return Buffer.concat([localDirectory, centralDirectory, end]);
}

function buildWindowsPortableArchive({ releaseDir, outputDir, version, executable }) {
  const releaseRoot = path.resolve(releaseDir);
  const executablePath = findExecutable(releaseRoot, executable && path.resolve(executable));
  const files = collectPortableFiles({ releaseDir: releaseRoot, executablePath });
  const archiveRoot = `Privacy.Cockpit_${version}_x64-portable`;
  const entries = files.map((file) => ({
    sourcePath: file.sourcePath,
    archivePath: path.join(archiveRoot, file.archivePath),
  }));
  entries.push({
    archivePath: path.join(archiveRoot, 'cockpit-portable'),
    content: Buffer.alloc(0),
  });
  entries.push({
    archivePath: path.join(archiveRoot, 'README.txt'),
    content: Buffer.from(
      'Privacy Cockpit (隐私工作台) portable edition\r\n\r\n' +
        `Extract this folder and run ${path.basename(executablePath)}.\r\n` +
        'To update, download the new portable ZIP and extract all files together.\r\n' +
        'Windows 10/11 with Microsoft Edge WebView2 Runtime is required.\r\n' +
        '账号和配置独立保存在当前用户目录 ~/.privacy_cockpit 下，不会随 ZIP 文件夹自动迁移。\r\n',
      'utf8',
    ),
  });

  fs.mkdirSync(outputDir, { recursive: true });
  const outputPath = path.join(outputDir, `${archiveRoot}.zip`);
  fs.writeFileSync(outputPath, createZip(entries));
  return outputPath;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const outputPath = buildWindowsPortableArchive({
    releaseDir: requiredArg(args, 'release-dir'),
    outputDir: requiredArg(args, 'output-dir'),
    version: requiredArg(args, 'version'),
    executable: args.executable,
  });
  console.log(`Windows portable archive created: ${outputPath}`);
}

if (require.main === module) {
  main();
}

module.exports = {
  buildWindowsPortableArchive,
  collectPortableFiles,
  loadDeclaredBundleResources,
};
