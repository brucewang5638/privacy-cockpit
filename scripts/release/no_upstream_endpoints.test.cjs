const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const repoRoot = path.resolve(__dirname, '../..');

function read(relPath) {
  return fs.readFileSync(path.join(repoRoot, relPath), 'utf8');
}

const ACTIVE_TARGETS = [
  'src-tauri/tauri.conf.json',
  'src-tauri/tauri.dev.conf.json',
  'src-tauri/src/lib.rs',
  'src-tauri/src/modules/announcement.rs',
  'src-tauri/src/modules/remote_config.rs',
  'src-tauri/src/modules/codex_model_catalog.rs',
  'src-tauri/src/modules/privacy_vault.rs',
  'src-tauri/src/modules/agent_data_manager.rs',
  'src-tauri/src/modules/tray.rs',
  'src-tauri/src/modules/update_checker.rs',
  'src-tauri/src/modules/ssh_server.rs',
  'src-tauri/src/modules/ssh_shell.rs',
  'src-tauri/src/modules/linux_updater.rs',
  'src-tauri/src/modules/external_import.rs',
  'src-tauri/windows/nsis/installer-hooks.nsh',
  'crates/cockpit-core/src/modules/data_paths.rs',
  'src/utils/updaterReleaseNotes.ts',
  '.github/workflows/build-matrix.yml',
  '.github/workflows/release.yml',
];

const FORBIDDEN_PATTERNS = [
  /raw\.githubusercontent\.com\/jlcodes99\/cockpit-tools/i,
  /github\.com\/jlcodes99\/cockpit-tools\/releases/i,
  /com\.jlcodes\.cockpit-tools(?!\.dev\b)/,
];

test('active runtime configs, modules, and workflows contain no upstream update/feed endpoints', () => {
  const hits = [];
  for (const rel of ACTIVE_TARGETS) {
    const full = path.join(repoRoot, rel);
    if (!fs.existsSync(full)) continue;
    const content = read(rel);
    for (const pattern of FORBIDDEN_PATTERNS) {
      if (pattern.test(content)) {
        // Allow explicit test fixtures asserting upstream dirs are ignored.
        if (rel === 'src-tauri/src/modules/agent_data_manager.rs' && pattern.source.includes('com\\.jlcodes')) {
          const codeBeforeTests = content.split('#[cfg(test)]')[0];
          if (!pattern.test(codeBeforeTests)) continue;
        }
        hits.push(`${rel} matched ${pattern}`);
      }
    }
  }
  assert.deepEqual(hits, [], `Unexpected upstream endpoint/identifier references:\n${hits.join('\n')}`);
});

test('tauri.conf.json uses Privacy Cockpit identity, isolated scheme, and independent updater config', () => {
  const conf = JSON.parse(read('src-tauri/tauri.conf.json'));
  assert.equal(conf.productName, 'Privacy Cockpit');
  assert.equal(conf.identifier, 'io.github.brucewang5638.privacycockpit');
  assert.equal(conf.bundle?.createUpdaterArtifacts, true);
  const updater = conf.plugins?.updater;
  assert.ok(updater && typeof updater === 'object');
  assert.equal(typeof updater.pubkey, 'string');
  assert.ok(updater.pubkey.trim().length > 0);
  assert.notEqual(
    updater.pubkey.trim(),
    'dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IEMxRkU1RTdBRDdCRUUzM0QKUldROTQ3N1hlbDcrd1ZVQ2E3b1ZoVUdXL3BWQmpjdzNnWllNUW1LNHVwcE9wdGI1Q1UxQmdnQ0oK',
  );
  assert.ok(Array.isArray(updater.endpoints) && updater.endpoints.length > 0);
  for (const endpoint of updater.endpoints) {
    assert.equal(typeof endpoint, 'string');
    assert.ok(endpoint.startsWith('https://github.com/brucewang5638/privacy-cockpit/releases/'));
  }
  assert.deepEqual(conf.plugins?.['deep-link']?.desktop?.schemes, ['privacy-cockpit', 'zcode']);
});
