import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_DLP_ACTIONS,
  SYNTHETIC_ERROR_LOG_SAMPLE,
  removeSensitiveLines,
  scanSensitiveText,
} from './privacyDlpService';

test('scanSensitiveText reports exact 1-based line numbers and safe keyHint without leaking secret values', () => {
  const result = scanSensitiveText(SYNTHETIC_ERROR_LOG_SAMPLE, DEFAULT_DLP_ACTIONS);
  assert.ok(result.findings.length >= 2);

  const dbFinding = result.findings.find((f) => f.categoryId === 'env_secret' && f.keyHint === 'DB_PASSWORD');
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

  const allowlisted = scanSensitiveText(standaloneSample, DEFAULT_DLP_ACTIONS, [target.fingerprint]);
  const ignored = allowlisted.findings.find((f) => f.fingerprint === target.fingerprint);
  assert.ok(ignored?.ignored);
  assert.ok(allowlisted.redactedText.includes('sk-SYNTHETIC0000000000TESTONLY9999'));
});
