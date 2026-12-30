import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import {
  UNASSIGNED_PROJECT_KEY,
  UNASSIGNED_PROJECT_LABEL,
  filterAndGroupAgentSessions,
  formatShortSessionId,
  isNativeSessionManagerAgent,
} from './agentSessionGrouping';
import type { AgentSessionItem } from '../../services/dataManagerService';

function makeSession(overrides: Partial<AgentSessionItem>): AgentSessionItem {
  return {
    sessionId: 'sess-default-1234567890',
    agentId: 'claude_manager',
    title: 'Untitled',
    workspacePath: '/repo/app-a',
    projectName: 'app-a',
    sessionKind: 'conversation',
    updatedAtMs: 1_000,
    sizeBytes: 100,
    messageCount: 4,
    sourcePath: '/home/.claude/projects/app-a/sess.jsonl',
    storageKind: 'conversation',
    canExport: true,
    canDeleteSingle: true,
    ...overrides,
  };
}

test('isNativeSessionManagerAgent routes Codex and CodeBuddy suite to native managers', () => {
  assert.equal(isNativeSessionManagerAgent('codex'), true);
  assert.equal(isNativeSessionManagerAgent('codebuddy'), true);
  assert.equal(isNativeSessionManagerAgent('codebuddy_cn'), true);
  assert.equal(isNativeSessionManagerAgent('workbuddy'), true);

  assert.equal(isNativeSessionManagerAgent('claude_manager'), false);
  assert.equal(isNativeSessionManagerAgent('antigravity'), false);
  assert.equal(isNativeSessionManagerAgent('cursor'), false);
});

test('filterAndGroupAgentSessions groups by project, sorts, filters by kind and keyword', () => {
  const sessions: AgentSessionItem[] = [
    makeSession({
      sessionId: 's1',
      title: 'Refactor auth middleware',
      workspacePath: 'C:\\Projects\\alpha',
      projectName: 'alpha',
      updatedAtMs: 5_000,
      sizeBytes: 200,
    }),
    makeSession({
      sessionId: 's2',
      title: 'Subagent inspect files',
      workspacePath: 'c:/projects/alpha/',
      projectName: 'alpha',
      sessionKind: 'subagent',
      updatedAtMs: 6_000,
      sizeBytes: 800,
    }),
    makeSession({
      sessionId: 's3',
      title: 'Build privacy shield',
      workspacePath: '/repo/beta',
      projectName: 'beta',
      updatedAtMs: 3_000,
      sizeBytes: 5_000,
    }),
    makeSession({
      sessionId: 's4',
      title: 'Quick question',
      workspacePath: null,
      projectName: null,
      updatedAtMs: 9_000,
      sizeBytes: 50,
    }),
  ];

  // Recent sort: assigned projects first (by latestUpdatedAt desc), unassigned last.
  const recentGroups = filterAndGroupAgentSessions(sessions, {
    query: '',
    kind: 'all',
    sort: 'recent',
  });
  assert.equal(recentGroups.length, 3);
  assert.equal(recentGroups[0].projectName, 'alpha');
  assert.equal(recentGroups[0].sessions.length, 2);
  assert.equal(recentGroups[0].sessions[0].sessionId, 's2');
  assert.equal(recentGroups[1].projectName, 'beta');
  assert.equal(recentGroups[2].cwd, UNASSIGNED_PROJECT_KEY);
  assert.equal(recentGroups[2].projectName, UNASSIGNED_PROJECT_LABEL);

  // Size sort: beta (5000) before alpha (1000), unassigned still last.
  const sizeGroups = filterAndGroupAgentSessions(sessions, {
    query: '',
    kind: 'all',
    sort: 'size',
  });
  assert.equal(sizeGroups[0].projectName, 'beta');
  assert.equal(sizeGroups[1].projectName, 'alpha');
  assert.equal(sizeGroups[1].sessions[0].sessionId, 's2');

  // Kind filter: conversation excludes subagent.
  const mainOnly = filterAndGroupAgentSessions(sessions, {
    query: '',
    kind: 'conversation',
    sort: 'recent',
  });
  assert.equal(mainOnly[0].sessions.length, 1);
  assert.equal(mainOnly[0].sessions[0].sessionId, 's1');

  // Search matches title, projectName, or sessionId.
  const searched = filterAndGroupAgentSessions(sessions, {
    query: 'privacy',
    kind: 'all',
    sort: 'recent',
  });
  assert.equal(searched.length, 1);
  assert.equal(searched[0].sessions[0].sessionId, 's3');
});

test('formatShortSessionId truncates long UUIDs cleanly', () => {
  assert.equal(formatShortSessionId('short-id'), 'short-id');
  assert.equal(
    formatShortSessionId('12345678-1234-1234-1234-1234567890ab'),
    '12345678...7890ab',
  );
});

test('DataManagerPage integrates native session managers and removes raw file storage badges', () => {
  const root = process.cwd();
  const pageSrc = fs.readFileSync(path.join(root, 'src/pages/DataManagerPage.tsx'), 'utf8');
  assert.equal(pageSrc.includes('CodexSessionManager'), true);
  assert.equal(pageSrc.includes('CodebuddySessionManager'), true);
  assert.equal(pageSrc.includes('AgentSessionGroupList'), true);
  assert.equal(pageSrc.includes('SQLite 工作区'), false);
  assert.equal(pageSrc.includes("storageKind === 'sqlite_db'"), false);
  assert.equal(pageSrc.includes("storageKind === 'directory'"), false);
});
