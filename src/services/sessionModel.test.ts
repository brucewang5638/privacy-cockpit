import assert from 'node:assert/strict';
import test from 'node:test';
import {
  adaptAgentSessionToUnified,
  adaptCodexSessionToUnified,
  getSessionCapabilitiesForPlatform,
} from './dataManagerService';
import { groupUnifiedSessionsByProject } from '../components/data-manager/agentSessionGrouping';

test('Codex 与通用平台会话适配保留各自专属能力声明', () => {
  const codexUnified = adaptCodexSessionToUnified({
    sessionId: 'c-1',
    title: 'Fix login race',
    cwd: 'C:\\work\\alpha',
    rolloutPath: 'C:\\Users\\u\\.codex\\sessions\\c-1.jsonl',
    updatedAt: 1_700_000_000,
    sizeBytes: 2048,
    messageCount: 12,
  });
  assert.equal(codexUnified.updatedAtMs, 1_700_000_000_000);
  assert.equal(codexUnified.capabilities.supportsTrashRestore, true);
  assert.equal(codexUnified.capabilities.supportsVisibilityRepair, true);
  assert.equal(codexUnified.capabilities.supportsMigration, true);

  const claudeUnified = adaptAgentSessionToUnified({
    sessionId: 'cl-1',
    agentId: 'claude_manager',
    title: 'Review PR',
    workspacePath: 'C:\\work\\alpha',
    sourcePath: 'C:\\Users\\u\\.claude\\projects\\cl-1.jsonl',
    storageKind: 'conversation',
    sizeBytes: 1024,
    updatedAtMs: 1_700_000_100_000,
    canExport: false,
    canDeleteSingle: true,
  });
  assert.equal(claudeUnified.capabilities.supportsExport, false);
  assert.equal(claudeUnified.capabilities.supportsTrashRestore, false);
  assert.equal(getSessionCapabilitiesForPlatform('antigravity').supportsSearch, true);
});

test('5,000 条统一会话按项目分组检索性能健康（防算法退化）', () => {
  const records = Array.from({ length: 5000 }, (_, i) =>
    adaptCodexSessionToUnified({
      sessionId: `s-${i}`,
      title: `Session ${i} ${i % 5 === 0 ? 'privacy' : 'general'}`,
      cwd: `C:\\projects\\repo-${i % 50}`,
      updatedAt: 1_700_000_000 + i,
      sizeBytes: 512,
    }),
  );
  const start = performance.now();
  const groups = groupUnifiedSessionsByProject(records, 'privacy');
  const elapsedMs = performance.now() - start;
  const totalMatched = groups.reduce((acc, g) => acc + g.sessions.length, 0);
  assert.equal(totalMatched, 1000);
  assert.equal(groups.length, 10);
  assert.ok(elapsedMs < 500, `expected grouping < 500ms, got ${elapsedMs.toFixed(1)}ms`);
});
