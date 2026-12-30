const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const repoRoot = path.resolve(__dirname, '../..');
const workflow = fs.readFileSync(path.join(repoRoot, '.github', 'workflows', 'release.yml'), 'utf8');
const buildMatrix = fs.readFileSync(path.join(repoRoot, '.github', 'workflows', 'build-matrix.yml'), 'utf8');
const cacheAction = fs.readFileSync(path.join(repoRoot, '.github', 'actions', 'host-build-cache', 'action.yml'), 'utf8');
const caskPath = path.join(repoRoot, 'Casks', 'cockpit-tools.rb');

test('release workflow is Windows x64-first, draft-only, and contains no upstream references', () => {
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
