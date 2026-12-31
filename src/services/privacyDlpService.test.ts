import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_DLP_ACTIONS,
  SYNTHETIC_ERROR_LOG_SAMPLE,
  expandFindingLineNumbers,
  formatLineRanges,
  removeFindingsLines,
  removeSensitiveLines,
  scanSensitiveText,
} from './privacyDlpService';

const SYNTHETIC_KEY_BODY_1 = 'MIIEowIBAAKCAQEAsyntheticLineOneAAAAAAAAAAAAAAAA';
const SYNTHETIC_KEY_BODY_2 = 'syntheticLineTwoBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';
const SYNTHETIC_KEY_BODY_3 = 'syntheticLineThreeCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC';
const SYNTHETIC_KEY_SHORT_TAIL = '9fK2mQ==';

const SAMPLE_WITH_PEM = [
  'Error: ECONNREFUSED 127.0.0.1:5432',
  'Debug dump:',
  '-----BEGIN OPENSSH PRIVATE KEY-----',
  SYNTHETIC_KEY_BODY_1,
  SYNTHETIC_KEY_BODY_2,
  SYNTHETIC_KEY_BODY_3,
  '-----END OPENSSH PRIVATE KEY-----',
  'at connectDatabase (src/db.ts:42:11)',
].join('\n');

test('scanSensitiveText reports exact 1-based line numbers and safe keyHint without leaking secret values', () => {
  const result = scanSensitiveText(SYNTHETIC_ERROR_LOG_SAMPLE, DEFAULT_DLP_ACTIONS);
  assert.ok(result.findings.length >= 2);

  const dbFinding = result.findings.find(
    (f) => f.categoryId === 'env_secret' && f.keyHint === 'DB_PASSWORD',
  );
  assert.ok(dbFinding, 'expected env_secret finding with safe keyHint DB_PASSWORD');
  assert.equal(dbFinding.line, 3);
  assert.match(dbFinding.lineHeadline, /第 3 行/);
  assert.match(dbFinding.remediationStep, /DB_PASSWORD/);
  assert.match(dbFinding.keepSafeHint, /保留错误码和出错位置/);

  const apiFinding = result.findings.find((f) => f.categoryId === 'api_key_jwt');
  assert.ok(apiFinding, 'expected api_key_jwt finding');
  assert.equal(apiFinding.line, 4);

  // Raw secret values must NEVER appear in keyHint, maskedPreview, lineHeadline, or remediationStep.
  for (const f of result.findings) {
    assert.ok(!f.keyHint?.includes('SYNTHETIC_DEMO_PASS_9999'));
    assert.ok(!f.maskedPreview.includes('SYNTHETIC_DEMO_PASS_9999'));
    assert.ok(!f.lineHeadline.includes('SYNTHETIC_DEMO_PASS_9999'));
    assert.ok(!f.remediationStep.includes('SYNTHETIC_DEMO_PASS_9999'));
    assert.ok(!f.maskedPreview.includes('TESTONLY9999'));
  }
});

test('removeSensitiveLines removes only specified lines and preserves error code and stack location', () => {
  const cleaned = removeSensitiveLines(SYNTHETIC_ERROR_LOG_SAMPLE, [3, 4]);
  const lines = cleaned.split('\n');
  assert.deepEqual(lines, [
    'Error: ECONNREFUSED 127.0.0.1:5432',
    'Failed to initialize database client with current env:',
    'at connectDatabase (src/db.ts:42:11)',
  ]);
  assert.ok(!cleaned.includes('DB_PASSWORD'));
  assert.ok(!cleaned.includes('OPENAI_API_KEY'));
});

test('scanSensitiveText honors off category actions and allowlist fingerprints', () => {
  const customActions = { ...DEFAULT_DLP_ACTIONS, env_secret: 'off' as const };
  const skipped = scanSensitiveText(SYNTHETIC_ERROR_LOG_SAMPLE, customActions);
  assert.ok(!skipped.findings.some((f) => f.categoryId === 'env_secret'));

  // Standalone token (no overlapping env_secret rule) verifies allowlist skips redaction cleanly.
  const standaloneSample = 'Here is a test token: sk-SYNTHETIC0000000000TESTONLY9999';
  const full = scanSensitiveText(standaloneSample, DEFAULT_DLP_ACTIONS);
  const target = full.findings.find((f) => f.categoryId === 'api_key_jwt');
  assert.ok(target);

  const allowlisted = scanSensitiveText(standaloneSample, DEFAULT_DLP_ACTIONS, [
    target.fingerprint,
  ]);
  const ignored = allowlisted.findings.find((f) => f.fingerprint === target.fingerprint);
  assert.ok(ignored?.ignored);
  assert.ok(allowlisted.redactedText.includes('sk-SYNTHETIC0000000000TESTONLY9999'));
});

test('private key redaction, remove-all, remove-single, and rescan never leak body bytes', () => {
  const scan = scanSensitiveText(SAMPLE_WITH_PEM);
  const keyFinding = scan.findings.find((f) => f.categoryId === 'private_key');
  assert.ok(keyFinding, 'expected private_key finding');
  assert.equal(keyFinding.line, 3);
  assert.equal(keyFinding.endLine, 7);
  assert.match(keyFinding.lineHeadline, /第 3–7 行/);

  // 1. Hide sensitive content and copy (redactedText)
  for (const leak of [SYNTHETIC_KEY_BODY_1, SYNTHETIC_KEY_BODY_2, SYNTHETIC_KEY_BODY_3]) {
    assert.ok(!scan.redactedText.includes(leak), `redactedText leaked ${leak}`);
  }
  assert.ok(scan.redactedText.includes('Error: ECONNREFUSED'));
  assert.ok(scan.redactedText.includes('at connectDatabase'));

  // 2. Remove all sensitive lines and copy
  const removedAll = removeFindingsLines(SAMPLE_WITH_PEM, scan.findings);
  for (const leak of [
    'BEGIN OPENSSH PRIVATE KEY',
    'END OPENSSH PRIVATE KEY',
    SYNTHETIC_KEY_BODY_1,
    SYNTHETIC_KEY_BODY_2,
    SYNTHETIC_KEY_BODY_3,
  ]) {
    assert.ok(!removedAll.includes(leak), `removeFindingsLines(all) leaked ${leak}`);
  }
  assert.ok(removedAll.includes('Error: ECONNREFUSED'));
  assert.ok(removedAll.includes('at connectDatabase'));

  // 3. Remove single private key finding
  const removedSingle = removeFindingsLines(SAMPLE_WITH_PEM, [keyFinding]);
  assert.equal(removedSingle, removedAll);

  // 4. Rescan after removal yields 0 findings and 0 leaked body bytes
  const rescan = scanSensitiveText(removedAll);
  assert.equal(rescan.findings.length, 0);
  assert.equal(formatLineRanges(expandFindingLineNumbers(scan.findings)), '第 3–7 行');
});

test('truncated PEM private key without END marker is fully detected and removed', () => {
  const truncated = [
    'Error: deploy failed',
    '-----BEGIN RSA PRIVATE KEY-----',
    'Proc-Type: 4,ENCRYPTED',
    SYNTHETIC_KEY_BODY_1,
    SYNTHETIC_KEY_BODY_2,
    '',
    'Retry aborted at line 99',
  ].join('\n');

  const scan = scanSensitiveText(truncated);
  const keyFinding = scan.findings.find((f) => f.categoryId === 'private_key');
  assert.ok(keyFinding, 'expected truncated private_key finding');
  assert.equal(keyFinding.line, 2);
  assert.equal(keyFinding.endLine, 5);

  const cleaned = removeFindingsLines(truncated, scan.findings);
  assert.ok(!cleaned.includes(SYNTHETIC_KEY_BODY_1));
  assert.ok(!cleaned.includes(SYNTHETIC_KEY_BODY_2));
  assert.ok(!cleaned.includes('Proc-Type:'));
  assert.ok(cleaned.includes('Error: deploy failed'));
  assert.ok(cleaned.includes('Retry aborted at line 99'));
  assert.equal(scanSensitiveText(cleaned).findings.length, 0);
});

test('truncated private key with short tail line leaves zero residue across redact and line removal', () => {
  const sample = [
    'Error: SSH handshake failed',
    '-----BEGIN OPENSSH PRIVATE KEY-----',
    SYNTHETIC_KEY_BODY_1,
    SYNTHETIC_KEY_BODY_2,
    SYNTHETIC_KEY_SHORT_TAIL,
    'at sshConnect (src/ssh.ts:19:5)',
  ].join('\n');

  const scan = scanSensitiveText(sample);
  const keyFinding = scan.findings.find((f) => f.categoryId === 'private_key');
  assert.ok(keyFinding);
  assert.equal(keyFinding.line, 2);
  assert.equal(keyFinding.endLine, 5);

  assert.ok(!scan.redactedText.includes(SYNTHETIC_KEY_BODY_1));
  assert.ok(!scan.redactedText.includes(SYNTHETIC_KEY_SHORT_TAIL));
  assert.ok(scan.redactedText.includes('at sshConnect (src/ssh.ts:19:5)'));

  const cleaned = removeFindingsLines(sample, scan.findings);
  assert.ok(!cleaned.includes(SYNTHETIC_KEY_BODY_1));
  assert.ok(!cleaned.includes(SYNTHETIC_KEY_SHORT_TAIL));
  assert.ok(cleaned.includes('Error: SSH handshake failed'));
  assert.ok(cleaned.includes('at sshConnect (src/ssh.ts:19:5)'));
  assert.equal(scanSensitiveText(cleaned).findings.length, 0);
});

test('truncated private key with blank lines between header/armor-headers and body leaves zero residue', () => {
  const sample = [
    'Context before key',
    '-----BEGIN RSA PRIVATE KEY-----',
    'Proc-Type: 4,ENCRYPTED',
    'DEK-Info: AES-128-CBC,0123456789ABCDEF0123456789ABCDEF',
    '',
    SYNTHETIC_KEY_BODY_1,
    SYNTHETIC_KEY_BODY_2,
    'Ab3=',
    'UnhandledPromiseRejection: socket closed',
  ].join('\n');

  const scan = scanSensitiveText(sample);
  const keyFinding = scan.findings.find((f) => f.categoryId === 'private_key');
  assert.ok(keyFinding);
  assert.equal(keyFinding.line, 2);
  assert.equal(keyFinding.endLine, 8);

  assert.ok(!scan.redactedText.includes(SYNTHETIC_KEY_BODY_1));
  assert.ok(!scan.redactedText.includes('Ab3='));
  assert.ok(scan.redactedText.includes('UnhandledPromiseRejection: socket closed'));

  const cleaned = removeFindingsLines(sample, scan.findings);
  assert.deepEqual(cleaned.split('\n'), [
    'Context before key',
    'UnhandledPromiseRejection: socket closed',
  ]);
  assert.equal(scanSensitiveText(cleaned).findings.length, 0);
});

test('truncated private key with indented body lines leaves zero residue and preserves surrounding config', () => {
  const sample = [
    'sshConfig:',
    '  privateKey: |',
    '    -----BEGIN PRIVATE KEY-----',
    '',
    `      ${SYNTHETIC_KEY_BODY_1}`,
    `      ${SYNTHETIC_KEY_BODY_2}`,
    `      ${SYNTHETIC_KEY_SHORT_TAIL}`,
    '  timeoutMs: 5000',
  ].join('\n');

  const scan = scanSensitiveText(sample);
  const keyFinding = scan.findings.find((f) => f.categoryId === 'private_key');
  assert.ok(keyFinding);
  assert.equal(keyFinding.line, 3);
  assert.equal(keyFinding.endLine, 7);

  assert.ok(!scan.redactedText.includes(SYNTHETIC_KEY_BODY_1));
  assert.ok(!scan.redactedText.includes(SYNTHETIC_KEY_SHORT_TAIL));
  assert.ok(scan.redactedText.includes('timeoutMs: 5000'));

  const cleaned = removeFindingsLines(sample, scan.findings);
  assert.deepEqual(cleaned.split('\n'), [
    'sshConfig:',
    '  privateKey: |',
    '  timeoutMs: 5000',
  ]);
  assert.equal(scanSensitiveText(cleaned).findings.length, 0);
});

test('overlapping findings on a private key never orphan key body bytes when deleted individually', () => {
  // Overlapping env_secret on line 1 + Base64 body containing phone-like / token-like substrings
  const bodyWithSubPatterns = 'MIIEowIBAAKCAQEA13800138000+AIzaSySyntheticInsideKeyBody123456';
  const sample = [
    'Error: key parse failure',
    'SSH_PRIVATE_KEY="-----BEGIN RSA PRIVATE KEY-----',
    bodyWithSubPatterns,
    SYNTHETIC_KEY_SHORT_TAIL,
    'at loadKey (src/auth.ts:10:3)',
  ].join('\n');

  const scan = scanSensitiveText(sample);
  assert.ok(scan.findings.length >= 1);
  // Inner Base64 bytes must not produce spurious phone or API key sub-findings
  assert.ok(!scan.findings.some((f) => f.categoryId === 'personal_pii'));
  assert.ok(!scan.findings.some((f) => f.categoryId === 'api_key_jwt'));

  // Deleting ANY individual finding must remove the entire private key block (lines 2..4)
  for (const finding of scan.findings) {
    const cleaned = removeFindingsLines(sample, [finding], scan.findings);
    assert.ok(!cleaned.includes(bodyWithSubPatterns), `finding ${finding.categoryId} leaked body`);
    assert.ok(!cleaned.includes(SYNTHETIC_KEY_SHORT_TAIL), `finding ${finding.categoryId} leaked tail`);
    assert.ok(cleaned.includes('Error: key parse failure'));
    assert.ok(cleaned.includes('at loadKey (src/auth.ts:10:3)'));
    assert.equal(scanSensitiveText(cleaned).findings.length, 0);
  }
});

test('truncated private key short-tail matcher removes Base64 tails without swallowing plain code keywords', () => {
  for (const tail of [SYNTHETIC_KEY_SHORT_TAIL, 'ABCD']) {
    const sample = [
      'Error: SSH connect failed',
      '-----BEGIN OPENSSH PRIVATE KEY-----',
      SYNTHETIC_KEY_BODY_1,
      SYNTHETIC_KEY_BODY_2,
      tail,
      'return',
      'finally',
      'at connectSsh (src/ssh.ts:44:7)',
    ].join('\n');

    const scan = scanSensitiveText(sample);
    const keyFinding = scan.findings.find((f) => f.categoryId === 'private_key');
    assert.ok(keyFinding, `expected private_key finding for tail=${tail}`);
    assert.equal(keyFinding.line, 2);
    assert.equal(keyFinding.endLine, 5);

    assert.ok(!scan.redactedText.includes(SYNTHETIC_KEY_BODY_1));
    assert.ok(!scan.redactedText.includes(tail));
    assert.ok(scan.redactedText.includes('\nreturn\nfinally\nat connectSsh (src/ssh.ts:44:7)'));

    const cleaned = removeFindingsLines(sample, scan.findings);
    assert.deepEqual(cleaned.split('\n'), [
      'Error: SSH connect failed',
      'return',
      'finally',
      'at connectSsh (src/ssh.ts:44:7)',
    ]);
    assert.equal(scanSensitiveText(cleaned).findings.length, 0);
  }
});
