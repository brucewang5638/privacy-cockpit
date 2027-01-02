const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { fileDigest } = require('./staged_release.cjs');
const { verifyPairedDownload } = require('./verify-paired-download.cjs');

const repository = 'brucewang5638/privacy-cockpit';

function requireHosted(env = process.env) {
  assert.equal(env.GITHUB_ACTIONS, 'true');
  assert.equal(env.RUNNER_ENVIRONMENT, 'github-hosted');
  assert.equal(env.GITHUB_REPOSITORY, repository);
}

function verifyRun(run, artifacts, repo, id) {
  assert.equal(repo, repository);
  assert.equal(run.head_repository.full_name, repo);
  assert.equal(String(run.id), id);
  assert.equal(run.path, '.github/workflows/release.yml');
  assert.equal(run.event, 'workflow_dispatch');
  assert.equal(run.conclusion, 'success');
  assert.match(run.head_sha, /^[0-9a-f]{40}$/);
  const matches = artifacts.filter(item => item.name.startsWith('desktop-pair-'));
  assert.equal(matches.length, 1);
  const item = matches[0];
  assert.equal(item.expired, false);
  assert.ok(Number.isSafeInteger(item.id) && item.id > 0);
  assert.match(item.digest, /^sha256:[0-9a-f]{64}$/);
  const version = /^desktop-pair-(\d+\.\d+\.\d+(?:-[\w.-]+)?)$/.exec(item.name)?.[1];
  assert.ok(version);
  return { version, digest: item.digest, id: item.id, commit: run.head_sha };
}

function verifyReplacement(previous, current) {
  assert.ok(previous && current && previous !== current, '两批候选必须能区分，拒绝将重复执行同一文件记作替换');
}

function verifyReceipt(record, identity) {
  for (const key of ['pid', 'executable', 'artifactSha256']) assert.equal(record[key], identity[key], key);
  assert.equal(record.status, 'Passed');
  assert.equal(record.frontendReady, true);
  assert.equal(record.eventLoopExited, true);
  assert.equal(record.productionHandlersRegistered, false);
  assert.equal(record.productionPluginsRegistered, false);
  assert.equal(record.nonPersistentWebview, true);
  assert.ok(record.pageLoads.some(load => load.event === 'Finished' &&
    /^tauri:\/\/localhost(?:\/.*)?$/.test(load.url)), 'Missing finished local navigation: ' +
    JSON.stringify(record.pageLoads.map(load => [load.event, load.url.split(/[?#]/)[0]])));
  assert.ok(record.frontendStages.includes('script_loaded'));
  assert.ok(record.stableForMs >= 2000 && record.consecutiveValidSnapshots >= 2 && record.snapshots.length >= 2);
  for (const snapshot of record.snapshots.slice(-2)) {
    assert.equal(snapshot.readyState, 'complete');
    assert.ok(snapshot.rootChildren > 0 && snapshot.mainVisible && snapshot.appVisible);
    assert.ok(snapshot.hasIndexScript && snapshot.indexScriptLoaded && snapshot.styleSheets > 0);
    assert.deepEqual(snapshot.resourceErrors, []);
    assert.deepEqual(snapshot.fatalErrors, []);
  }
}

// 只接受同仓库发布工作流的成套产物。先用 GitHub 返回的外层摘要验包，再逐件核对内部清单。
function download(root, label, id) {
  assert.match(id, /^\d+$/);
  const api = 'repos/' + repository + '/actions/';
  const fetch = suffix => JSON.parse(execFileSync('gh', ['api', api + suffix], { encoding: 'utf8' }));
  const location = 'runs/' + id;
  const meta = verifyRun(fetch(location), fetch(location + '/artifacts').artifacts, repository, id);
  const zip = path.join(root, label + '.zip');
  const fd = fs.openSync(zip, 'wx');
  try {
    execFileSync('gh', ['api', api + 'artifacts/' + meta.id + '/zip'], { stdio: ['ignore', fd, 'inherit'] });
  } finally { fs.closeSync(fd); }
  assert.equal(fileDigest(zip), meta.digest);
  const destination = path.join(root, label);
  fs.mkdirSync(destination);
  execFileSync('tar', ['-xf', zip, '-C', destination]);
  verifyPairedDownload(destination, meta.version);
  console.log('PASS verified', label, id, meta.commit, meta.version);
  return meta;
}

if (require.main === module) {
  requireHosted();
  const root = fs.mkdtempSync(path.join(fs.realpathSync(process.env.RUNNER_TEMP), 'desktop-acceptance-'));
  const previous = download(root, 'previous', process.env.PREVIOUS_RUN);
  const current = download(root, 'current', process.env.CURRENT_RUN);
  verifyReplacement(previous.commit, current.commit);
  console.log(previous.version === current.version ? 'Same-version replacement' : 'Cross-version rehearsal');
  fs.writeFileSync(path.join(root, 'pair.json'), JSON.stringify({ previous, current }));
  fs.appendFileSync(process.env.GITHUB_ENV, 'PAIR_DIR=' + root + '\n');
}

module.exports = { download, requireHosted, verifyRun, verifyReceipt, verifyReplacement };
