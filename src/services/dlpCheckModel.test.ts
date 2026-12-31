import assert from 'node:assert/strict';
import test from 'node:test';
import { inspectTextBeforeSend } from './dlpCheckModel';

test('主动粘贴检查能行级定位并生成脱敏文本，且不得误导为客户端已拦截', () => {
  const sample = [
    'Error: request failed at C:\\Users\\bruce\\app\\index.ts',
    'Authorization: Bearer sk-1234567890abcdefghij',
    'Contact: owner@company.com',
  ].join('\n');

  const res = inspectTextBeforeSend(sample, { hookClientVerified: false });
  assert.equal(res.hasRisk, true);
  assert.equal(res.protectionBoundary, 'paste_check_only');
  assert.match(res.boundaryNote, /不能据此推断消息一定未发出/);
  assert.ok(res.findings.some((f) => f.line === 1 && f.category === '本机用户目录路径'));
  assert.ok(res.findings.some((f) => f.line === 2 && f.severity === 'high'));
  assert.ok(res.findings.some((f) => f.line === 3 && f.category === '邮箱地址'));
  assert.doesNotMatch(res.redactedText, /sk-1234567890abcdefghij/);
  assert.doesNotMatch(res.redactedText, /bruce/);
  assert.doesNotMatch(res.redactedText, /owner@company\.com/);
});

test('客户端已确认验证时如实标注 hook_client_verified 边界', () => {
  const res = inspectTextBeforeSend('hello clean text', { hookClientVerified: true });
  assert.equal(res.hasRisk, false);
  assert.equal(res.protectionBoundary, 'hook_client_verified');
  assert.match(res.boundaryNote, /已由你确认验证/);
});

test('多行 PEM 私钥块整块脱敏，不残留 Base64 正文', () => {
  const sample = [
    'log line 1',
    '-----BEGIN RSA PRIVATE KEY-----',
    'MIIEowIBAAKCAQEASECRETBODYLINE111111',
    'ANOTHERSECRETBODYLINE22222222222222',
    '-----END RSA PRIVATE KEY-----',
    'after line sk-1234567890abcdefghij',
  ].join('\n');

  const res = inspectTextBeforeSend(sample);
  assert.equal(res.hasRisk, true);
  assert.ok(res.findings.some((f) => f.line === 2 && f.category === '私钥片段' && f.severity === 'high'));
  assert.ok(res.findings.some((f) => f.line === 6 && f.category === 'API 密钥 / Token'));
  assert.doesNotMatch(res.redactedText, /SECRETBODYLINE111111/);
  assert.doesNotMatch(res.redactedText, /SECRETBODYLINE222222/);
  assert.doesNotMatch(res.redactedText, /END RSA PRIVATE KEY/);
  assert.match(res.redactedText, /\[已移除私钥块\]/);
  assert.doesNotMatch(res.redactedText, /sk-1234567890abcdefghij/);
});

test('截断私钥（含空行、缩进与短尾行）在 inspectTextBeforeSend 中同样整块脱敏不残留正文', () => {
  const sample = [
    'deploy log start',
    '  -----BEGIN OPENSSH PRIVATE KEY-----',
    '  Proc-Type: 4,ENCRYPTED',
    '',
    '    MIIEowIBAAKCAQEATRUNCATEDSECRETBODY1111',
    '    9fK2mQ==',
    'after line: Error ECONNRESET',
  ].join('\n');

  const res = inspectTextBeforeSend(sample);
  assert.equal(res.hasRisk, true);
  assert.ok(res.findings.some((f) => f.line === 2 && f.category === '私钥片段'));
  assert.doesNotMatch(res.redactedText, /TRUNCATEDSECRETBODY1111/);
  assert.doesNotMatch(res.redactedText, /9fK2mQ==/);
  assert.match(res.redactedText, /after line: Error ECONNRESET/);
});
