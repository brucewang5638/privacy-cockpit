const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { assemble } = require('./assemble-desktop-release.cjs');
const { verifyPairedDownload } = require('./verify-paired-download.cjs');

function inputs(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-pair-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const incoming = path.join(root, 'in');
  const output = path.join(root, 'out');
  const version = '1.2.3';
  const groups = {
    windows: ['1.2.3_x64_en-US.msi', '1.2.3_x64-setup.exe', '1.2.3_x64-portable.zip'],
    aarch64: ['1.2.3_aarch64.dmg', 'aarch64.app.tar.gz'],
    x64: ['1.2.3_x64.dmg', 'x64.app.tar.gz'],
  };
  for (const [key, names] of Object.entries(groups)) {
    const dir = path.join(incoming, key);
    fs.mkdirSync(dir, {recursive: true});
    for (const name of names) {
      const file = path.join(dir, 'Privacy.Cockpit_' + name);
      fs.writeFileSync(file, name);
      if (!/zip|dmg/.test(name)) fs.writeFileSync(file + '.sig', 'signature-' + name);
    }
  }
  const notesFile = path.join(root, 'notes');
  fs.writeFileSync(notesFile, 'release notes');
  return {incoming, output, version, repo: 'owner/repo', publishedAt: '2027-01-01T00:00:00Z', notesFile,
    signed: true, verify: (file, sig, expectedVersion) => {
      assert.equal(expectedVersion, version);
      assert.equal(fs.readFileSync(sig,'utf8'), 'signature-' + fs.readFileSync(file,'utf8'));
    }};
}

test('单一候选包含双端四个更新目标与完整校验和', t => {
  const args = inputs(t);
  assemble(args);
  const read = file => fs.readFileSync(path.join(args.output, file));
  const files = fs.readdirSync(args.output);
  const sums = read('SHA256SUMS.txt').toString();
  for (const file of files.filter(f => f !== 'SHA256SUMS.txt')) {
    assert.ok(sums.includes(crypto.createHash('sha256').update(read(file)).digest('hex') + '  ' + file));
  }
  for (const target of ['windows-x86_64-msi','windows-x86_64-nsis','darwin-aarch64-app','darwin-x86_64-app']) {
    const m = JSON.parse(read('latest-' + target + '.json'));
    const asset = path.basename(m.url);
    assert.equal(m.version, args.version);
    assert.equal(m.signature, read(asset + '.sig').toString());
    assert.equal(m.url, 'https://github.com/owner/repo/releases/download/v1.2.3/' + asset);
  }
});
for (const [scenario, change] of [
  ['缺少 Intel 包', root => fs.rmSync(path.join(root, 'x64'), { recursive: true })],
  ['混入旧版', root => fs.writeFileSync(path.join(root, 'windows', 'Privacy.Cockpit_1.0.0_x64-setup.exe'), 'old')],
  ['签名错配', root => fs.writeFileSync(path.join(root, 'aarch64', 'Privacy.Cockpit_aarch64.app.tar.gz.sig'), 'bad')],
  ['缺少签名', root => fs.unlinkSync(path.join(root, 'windows', 'Privacy.Cockpit_1.2.3_x64_en-US.msi.sig'))],
  ['损坏文件', root => fs.truncateSync(path.join(root, 'aarch64', 'Privacy.Cockpit_1.2.3_aarch64.dmg'))],
]) test(scenario + '不能产出候选目录', t => {
  const args = inputs(t);
  change(args.incoming);
  assert.throws(() => assemble(args));
  assert.ok(!fs.existsSync(args.output));
});
test('无密钥的验证构建只收集安装件，没有可分发的更新清单', t => {
  const args = inputs(t);
  for (const dir of fs.readdirSync(args.incoming)) {
    const folder = path.join(args.incoming, dir);
    for (const name of fs.readdirSync(folder)) if (/sig$|tar.gz$/.test(name)) fs.unlinkSync(path.join(folder, name));
  }
  assemble({...args, signed:false});
  assert.equal(fs.readdirSync(args.output).length, 6);
  assert.equal(verifyPairedDownload(args.output, args.version).length, 5);
  assert.throws(() => verifyPairedDownload(args.output, '1.2.4'), /不匹配/);
  const manifest = path.join(args.output, 'SHA256SUMS.txt');
  const original = fs.readFileSync(manifest, 'utf8');
  const entries = original.trimEnd().split('\n');
  // 行数正确也可能重复列出同一个包，漏掉另一个目标。
  fs.writeFileSync(manifest, [entries[0], ...entries.slice(0, -1)].join('\n'));
  assert.throws(() => verifyPairedDownload(args.output, args.version), /清单/);
  fs.writeFileSync(manifest, original);
  const dmg = path.join(args.output, 'Privacy.Cockpit_1.2.3_aarch64.dmg');
  const bytes = fs.readFileSync(dmg);
  bytes[0] ^= 1;
  fs.writeFileSync(dmg, bytes);
  assert.throws(() => verifyPairedDownload(args.output, args.version), /校验失败/);
});

test('草稿复核必须拒绝缺包、残留旧文件、已公开或下载摘要不一致', t => {
  const { verifyDraft } = require('./assemble-desktop-release.cjs');
  const args = inputs(t);
  assemble(args);
  const assets = fs.readdirSync(args.output).map(name => ({
    name, state: 'uploaded', digest: 'sha256:' + crypto.createHash('sha256')
      .update(fs.readFileSync(path.join(args.output, name))).digest('hex'),
  }));
  const draft = {tagName: 'v1.2.3', isDraft: true, assets};
  const check = changes => verifyDraft({...draft, ...changes}, args.version, args.output);
  check({});
  assert.throws(() => check({isDraft: false}));
  assert.throws(() => check({tagName: 'v2.0.0'}));
  assert.throws(() => check({assets: assets.slice(1)}));
  assert.throws(() => check({assets: [...assets,{name:'stale.msi'}]}));
  assert.throws(() => check({assets: [{...assets[0],digest:'wrong'}, ...assets.slice(1)]}));
});

// 在独立测试进程生成一次性材料，绝不读取工作区的发布密钥或调用发布 API。
function withTestSigner(t, check) {
  const { execFileSync, spawnSync } = require('node:child_process');
  if (spawnSync('minisign', ['-v'], { windowsHide: true }).error?.code === 'ENOENT') {
    return t.skip('使用安装了 minisign 的环境执行签名回归');
  }
  const { verifySignature } = require('./assemble-desktop-release.cjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-updater-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^TAURI_SIGNING_/i.test(key)) delete env[key];
  const signer = (...args) => execFileSync(process.execPath, [
    path.resolve(__dirname, '../../node_modules/@tauri-apps/cli/tauri.js'), 'signer', ...args,
  ], { cwd: dir, env, stdio: 'ignore', windowsHide: true, timeout: 30000 });
  const key = path.join(dir, 'fixture.key');
  signer('generate', '--ci', '--write-keys', key, '--password', '');
  const publicKey = fs.readFileSync(key + '.pub', 'utf8').trim();
  return check({
    dir, publicKey, verifySignature,
    sign: (file, version) => signer('sign', '--private-key-path', key, '--password', '', '--app-version', version, file),
  });
}

test('Tauri 真实签名交给发布校验器，内容改变后必须拒绝', t => withTestSigner(t, ({
  dir, publicKey, verifySignature, sign,
}) => {
  const file = path.join(dir, 'fixture.msi');
  fs.writeFileSync(file, 'local updater fixture');
  sign(file, '1.2.3');
  verifySignature(file, file + '.sig', '1.2.3', publicKey);
  // 即便包本身的签名有效，签名中绑定的版本仍须与本次发行号一致。
  assert.throws(() => verifySignature(file, file + '.sig', '1.2.4', publicKey), /version mismatch/);
  fs.appendFileSync(file, ' changed');
  assert.throws(() => verifySignature(file, file + '.sig', '1.2.3', publicKey), /minisign/);
}));

test('同版本的四个更新目标逐件验签，跨架构串用签名时中止整批组装', t => withTestSigner(t, ({
  publicKey, verifySignature, sign,
}) => {
  const args = inputs(t);
  const packages = [
    ['windows', '1.2.3_x64_en-US.msi'], ['windows', '1.2.3_x64-setup.exe'],
    ['aarch64', 'aarch64.app.tar.gz'], ['x64', 'x64.app.tar.gz'],
  ].map(([arch, name]) => path.join(args.incoming, arch, 'Privacy.Cockpit_' + name));
  for (const file of packages) {
    fs.unlinkSync(file + '.sig');
    sign(file, args.version);
  }
  args.verify = (file, sig, version) => verifySignature(file, sig, version, publicKey);
  const armSignature = fs.readFileSync(packages[2] + '.sig');
  // 同一密钥、同一版本的签名也不能互换，必须覆盖正确架构的原始字节。
  fs.copyFileSync(packages[3] + '.sig', packages[2] + '.sig');
  assert.throws(() => assemble(args), /minisign/);
  assert.equal(fs.existsSync(args.output), false);
  fs.writeFileSync(packages[2] + '.sig', armSignature);
  assemble(args);
  const manifests = fs.readdirSync(args.output).filter(file => file.startsWith('latest-'));
  assert.equal(manifests.length, 4);
  for (const name of manifests) {
    const entry = JSON.parse(fs.readFileSync(path.join(args.output, name), 'utf8'));
    const file = path.join(args.output, path.basename(entry.url));
    assert.equal(entry.signature, fs.readFileSync(file + '.sig', 'utf8').trim());
    verifySignature(file, file + '.sig', args.version, publicKey);
  }
}));
