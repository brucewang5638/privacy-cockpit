const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const repoRoot = path.resolve(__dirname, '../..');
const workflow = fs.readFileSync(path.join(repoRoot, '.github', 'workflows', 'release.yml'), 'utf8');
const buildMatrix = fs.readFileSync(path.join(repoRoot, '.github', 'workflows', 'build-matrix.yml'), 'utf8');
const cacheAction = fs.readFileSync(path.join(repoRoot, '.github', 'actions', 'host-build-cache', 'action.yml'), 'utf8');
const caskPath = path.join(repoRoot, 'Casks', 'cockpit-tools.rb');

test('release workflow is dual-platform, draft-only, and contains no upstream references', () => {
  assert.match(workflow, /build-windows-x64:/);
  assert.match(workflow, /TITLE="Privacy Cockpit v\$\{VERSION\}（隐私工作台）"/);
  assert.match(workflow, /gh release create "\$\{TAG\}" --draft/);
  assert.doesNotMatch(workflow, /--draft=false/);
  assert.doesNotMatch(workflow, /update-homebrew-cask/);
  assert.doesNotMatch(workflow, /macos-transfer/);
  assert.doesNotMatch(workflow, /jlcodes99\/cockpit-tools/i);
  assert.match(workflow, /verify-windows-runtime\.ps1/);
  assert.match(workflow, /build_windows_portable\.cjs/);
  assert.match(workflow, /SHA256SUMS\.txt/);
  assert.match(workflow, /upload_release_assets\.cjs/);
});

test('release workflow enforces version alignment and fail-closed signing gate', () => {
  assert.match(workflow, /Version mismatch: package\.json=/);
  assert.match(workflow, /Refusing to publish: independent plugins\.updater\.pubkey\/endpoints and TAURI_SIGNING_PRIVATE_KEY/);
  assert.match(workflow, /Refusing to overwrite an already-published release/);
});

test('build-matrix and release workflows share host-build-cache and modern action versions', () => {
  assert.match(buildMatrix, /uses: \.\/\.github\/actions\/host-build-cache/);
  assert.match(workflow, /uses: \.\/\.github\/actions\/host-build-cache/);
  assert.match(buildMatrix, /cargo test --locked .*--package privacy-cockpit --lib/);
  assert.match(buildMatrix, /cargo test --locked .*--package cockpit-core/);
  assert.match(cacheAction, /uses: actions\/cache@v6/);
  assert.doesNotMatch(buildMatrix, /actions\/(checkout|setup-node|cache|upload-artifact|download-artifact)@v4/);
  assert.doesNotMatch(workflow, /actions\/(checkout|setup-node|cache|upload-artifact|download-artifact)@v4/);
});

test('Homebrew Cask formula is paused and does not point to upstream releases', () => {
  const cask = fs.readFileSync(caskPath, 'utf8');
  assert.doesNotMatch(cask, /https:\/\/github\.com\/jlcodes99\/cockpit-tools/i);
});

test('双端同版通过后才可写入唯一草稿，验证模式不使用签名材料', () => {
  const jobs = workflow.slice(workflow.indexOf('jobs:')).split(/^  (?=[a-z][a-z0-9-]+:\s*$)/m);
  const builds = jobs.filter(block => /^build-(macos|windows)/.test(block));
  assert.equal(builds.length, 2);
  for (const block of builds) {
    assert.doesNotMatch(block, /contents: write|gh release/);
    assert.match(block, /build-inputs-release-frontend/);
    assert.match(block, /createUpdaterArtifacts.*false/);
  }
  const merge = jobs.find(job => job.startsWith('assemble-release:'));
  assert.ok(merge);
  assert.match(merge, /needs: .*build-windows-x64.*build-macos/);
  assert.match(merge, /assemble-desktop-release.cjs/);
  assert.ok(merge.indexOf('verifyDraft(view(') > merge.indexOf('upload_release_assets.cjs'));
  assert.ok(merge.indexOf('assemble-desktop-release.cjs') < merge.indexOf('gh release create'));
  assert.match(workflow, /aarch64-apple-darwin/);
  assert.match(workflow, /x86_64-apple-darwin/);
  assert.match(workflow, /codesign --verify/);
  assert.match(workflow, /stapler validate/);
  assert.match(workflow, /Get-AuthenticodeSignature/);
  assert.match(workflow, /cockpit-cli-bundled/);
});

test('Windows 发布先验实际便携包和内嵌前端再暂存，不能跳过失败', () => {
  const windows = workflow.slice(workflow.indexOf('  build-windows-x64:'), workflow.indexOf('  build-macos:'));
  const verify = windows.indexOf('verify-windows-portable.ps1');
  assert.ok(verify > windows.indexOf('build_windows_portable.cjs'));
  assert.ok(verify < windows.indexOf('stage_release_assets.cjs'));
  assert.match(windows, /verify-embedded-frontend\.ps1/);
  assert.doesNotMatch(windows, /continue-on-error: true/);
});

test('Mac 两种架构都要只读核对最终镜像，再暂存发布件', () => {
  const mac = workflow.slice(workflow.indexOf('  build-macos:'), workflow.indexOf('  assemble-release:'));
  const check = mac.indexOf('verify-macos-dmg.cjs');
  // -verify_arch 后所有参数都会被当作架构，文件必须置于该选项之前。
  const lipo = mac.indexOf('lipo "$file" -verify_arch ${{ matrix.cpu }}');
  assert.ok(lipo >= 0 && check > lipo);
  assert.ok(check < mac.indexOf('stage_release_assets.cjs'));
  assert.match(mac, /hdiutil verify/);
});

test('Windows 核对实际安装件内的应用与 CLI，正式版检查同一证书', () => {
  const windows = workflow.slice(workflow.indexOf('  build-windows-x64:'), workflow.indexOf('  build-macos:'));
  const verify = windows.indexOf('verify-windows-installers.ps1');
  assert.ok(verify > windows.indexOf('scripts/tauri.cjs build'));
  assert.ok(verify < windows.indexOf('stage_release_assets.cjs'));
  assert.match(windows, /signtool\.exe/);
  assert.match(windows, /Get-Item .*privacy-cockpit\.exe.*cockpit-cli\.exe/);
});

test('托管验证补跑 Windows 控制台隔离和发布签名往返', () => {
  const front = workflow.slice(workflow.indexOf('  prepare-frontend:'), workflow.indexOf('  build-windows-x64:'));
  assert.match(front, /install --yes minisign/);
  assert.match(front, /node --test scripts\/release\/assemble-desktop-release.test.cjs/);
  assert.doesNotMatch(front, /secrets\./);
  const consoleStep = buildMatrix.split(/\n      - name:/)
    .find(step => step.includes('forced_console_descendant_uses_the_private_desktop'));
  assert.ok(consoleStep);
  assert.match(consoleStep, /runner\.os == 'Windows'.*runner\.environment == 'github-hosted'/);
  assert.match(consoleStep, /--ignored --exact/);
});
