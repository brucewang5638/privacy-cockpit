import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mergePartialEntry, useDataManagerStore } from './useDataManagerStore';
import type { AgentStorageEntry } from '../services/dataManagerService';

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
