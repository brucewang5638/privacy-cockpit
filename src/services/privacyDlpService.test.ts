import assert from 'node:assert/strict';
import test from 'node:test';
import {
  expandFindingLineNumbers,
  formatLineRanges,
  removeFindingsLines,
  scanSensitiveText,
} from './privacyDlpService';

const SYNTHETIC_KEY_BODY_1 = 'MIIEowIBAAKCAQEAsyntheticLineOneAAAAAAAAAAAAAAAA';
const SYNTHETIC_KEY_BODY_2 = 'syntheticLineTwoBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';
const SYNTHETIC_KEY_BODY_3 = 'syntheticLineThreeCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC';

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
