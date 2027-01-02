import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { mergePartialEntry, sanitizeAgentOverview, useDataManagerStore } from './useDataManagerStore';
import { SELF_APP_AGENT_ID, type AgentStorageEntry } from '../../services/dataManagerService';

function makeEntry(id: string, cache: number, sessions: number, core: number): AgentStorageEntry {
  const safeCleanable = cache;
  const total = cache + sessions + core;
  return {
    agentId: id,
    name: id,
    detected: true,
    roots: [`/home/${id}`],
    sizes: { cache, logs: 0, temp: 0, sessions, core, total, safeCleanable },
    cleanableTargets: [],
    incomplete: false,
  };
}

test('mergePartialEntry inserts, replaces, sorts, and aggregates totals accurately', () => {
  const first = mergePartialEntry(null, makeEntry('codex', 100, 200, 50));
  assert.equal(first.agents.length, 1);
  assert.equal(first.totalBytes, 350);
  assert.equal(first.safeCleanableBytes, 100);
  assert.equal(first.sessionsBytes, 200);
  assert.equal(first.coreBytes, 50);

  const second = mergePartialEntry(first, makeEntry('claude_manager', 500, 100, 100));
  assert.equal(second.agents[0].agentId, 'claude_manager');
  assert.equal(second.totalBytes, 1050);

  const updated = mergePartialEntry(second, makeEntry('codex', 0, 200, 50));
  assert.equal(updated.agents.length, 2);
  assert.equal(updated.safeCleanableBytes, 500);
  assert.equal(updated.totalBytes, 950);
});

test('applyScanProgress updates store progress and partial overview live', () => {
  useDataManagerStore.setState({ overview: null, scanProgress: null });
  useDataManagerStore.getState().applyScanProgress({
    scanId: 's1',
    completedAgents: 1,
    totalAgents: 2,
    currentAgentId: 'codex',
    currentAgentName: 'Codex',
    percent: 50,
    partialEntry: makeEntry('codex', 4096, 1024, 512),
  });
  const state = useDataManagerStore.getState();
  assert.equal(state.scanProgress?.percent, 50);
  assert.equal(state.overview?.agents.length, 1);
  assert.equal(state.overview?.totalBytes, 5632);
});

test('sanitizeAgentOverview and mergePartialEntry strictly exclude songsong_desk', () => {
  const selfEntry = makeEntry(SELF_APP_AGENT_ID, 4096, 1024, 2048);
  const codexEntry = makeEntry('codex', 1000, 2000, 500);

  const sanitized = sanitizeAgentOverview({
    scannedAtMs: 123,
    totalBytes: selfEntry.sizes.total + codexEntry.sizes.total,
    safeCleanableBytes: 5096,
    sessionsBytes: 3024,
    coreBytes: 2548,
    agents: [selfEntry, codexEntry],
    largeItems: [
      { agentId: SELF_APP_AGENT_ID, agentName: '隐私工作台', label: 'self', path: '/s', category: 'cache', bytes: 4096 },
      { agentId: 'codex', agentName: 'Codex', label: 'codex', path: '/c', category: 'cache', bytes: 1000 },
    ],
  });
  assert.equal(sanitized.agents.length, 1);
  assert.equal(sanitized.agents[0].agentId, 'codex');
  assert.equal(sanitized.totalBytes, 3500);
  assert.equal(sanitized.safeCleanableBytes, 1000);
  assert.equal(sanitized.sessionsBytes, 2000);
  assert.equal(sanitized.coreBytes, 500);
  assert.equal(sanitized.largeItems?.length, 1);
  assert.equal(sanitized.largeItems?.[0].agentId, 'codex');

  const afterMergeSelf = mergePartialEntry(sanitized, selfEntry);
  assert.equal(afterMergeSelf.agents.length, 1);
  assert.equal(afterMergeSelf.agents[0].agentId, 'codex');
});

test('self-app data and maintenance live in Settings, not DataManagerPage', () => {
  const root = process.cwd();
  const dataManagerSrc = fs.readFileSync(path.join(root, 'src/pages/DataManagerPage.tsx'), 'utf8');
  const settingsSrc = fs.readFileSync(path.join(root, 'src/pages/SongsongSettingsPage.tsx'), 'utf8');

  assert.equal(dataManagerSrc.includes('songsong_desk'), false);
  assert.equal(dataManagerSrc.includes('隐私工作台专项清理'), false);
  assert.equal(dataManagerSrc.includes('scanOrphanInstances'), false);
  assert.equal(dataManagerSrc.includes('scanAcpCache'), false);

  assert.equal(settingsSrc.includes('scanSelfAppStorage'), true);
  assert.equal(settingsSrc.includes('getDataDirectorySettings'), true);
  assert.match(settingsSrc, /<SpecialStorageCleanup /);
  const cleanup = fs.readFileSync(path.join(root, 'src/components/settings/SpecialStorageCleanup.tsx'), 'utf8');
  assert.equal(cleanup.includes('scanOrphanInstances'), true);
  assert.equal(cleanup.includes('scanAcpCache'), true);
});
