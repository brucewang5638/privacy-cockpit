import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('复制试用请求不会授予单文件权限，无法限定范围时提示停止', () => {
  const source = readFileSync(new URL('./ExtensionDetailDrawer.tsx', import.meta.url), 'utf8');
  assert.match(source, /复制请求不会改变插件权限/);
  assert.match(source, /无法限制到单个文件时，请勿授权整个目录/);
  assert.ok(source.includes('copyString(usageGuide.samplePrompt'));
});
