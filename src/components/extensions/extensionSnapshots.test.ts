import assert from 'node:assert/strict';
import test from 'node:test';
import {
  detectPostSnapshotModifications,
  fingerprintMcpSpec,
  loadSnapshots,
  saveSnapshot,
  verifyWrittenReadback,
  type CapabilitySnapshot,
} from './extensionSnapshots';
import type { McpServerSpec } from '../../types/clientExtensions';
import type { Row } from '../client-extensions/matrix';

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value); },
    removeItem: (key: string) => { map.delete(key); },
  };
}

const baseSpec: McpServerSpec = {
  transport: 'stdio',
  command: 'npx',
  args: ['-y', 'demo-mcp'],
  cwd: null,
  env: { API_KEY: 'sk-SYNTHETIC', Z_KEY: 'z' },
  bearerTokenEnvVar: null,
  url: null,
  headers: {},
  disabled: false,
};

test('fingerprintMcpSpec ignores secret env values and sorts keys deterministically', () => {
  const fp1 = fingerprintMcpSpec(baseSpec, true);
  const fp2 = fingerprintMcpSpec(
    {
      ...baseSpec,
      env: { Z_KEY: 'different', API_KEY: 'different-secret' },
    },
    true,
  );
  const fpDisabled = fingerprintMcpSpec(baseSpec, false);
  assert.equal(fp1, fp2);
  assert.notEqual(fp1, fpDisabled);
  assert.equal(fp1.includes('sk-SYNTHETIC'), false);
});

test('saveSnapshot and loadSnapshots persist at most 10 unique snapshots and tolerate corruption', (t) => {
  const previousStorage = (globalThis as { localStorage?: unknown }).localStorage;
  const storage = createMemoryStorage();
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true, writable: true });
  t.after(() => {
    Object.defineProperty(globalThis, 'localStorage', { value: previousStorage, configurable: true, writable: true });
  });

  storage.setItem('songsong.capability_snapshots.v1', '{broken-json');
  assert.deepEqual(loadSnapshots(), []);

  for (let i = 0; i < 12; i += 1) {
    saveSnapshot({ id: `snap-${i}`, createdAt: `2026-01-${String(i + 1).padStart(2, '0')}`, label: `S${i}`, items: [] });
  }
  const loaded = loadSnapshots();
  assert.equal(loaded.length, 10);
  assert.equal(loaded[0].id, 'snap-11');
  assert.equal(loaded[loaded.length - 1]?.id, 'snap-2');
});

test('detectPostSnapshotModifications and verifyWrittenReadback validate real content fingerprints', () => {
  const fp = fingerprintMcpSpec(baseSpec, true);
  const snapshot: CapabilitySnapshot = {
    id: 's1',
    createdAt: '2026-01-01',
    label: 'test',
    items: [
      { kind: 'mcp', entryId: 'srv-1', targetId: 'codex', targetLabel: 'Codex', existedBefore: false, postWriteFingerprint: fp },
      { kind: 'skills', entryId: 'sk-1', targetId: 'claude', targetLabel: 'Claude', existedBefore: false, postWriteFingerprint: 'hash-v1' },
    ],
  };

  const unchangedMcpRow = {
    id: 'srv-1',
    sites: new Map([['codex', { spec: baseSpec, enabled: true }]]),
  } as unknown as Row;
  const changedSkillRow = {
    id: 'sk-1',
    sites: new Map([['claude', { contentHash: 'hash-v2' }]]),
  } as unknown as Row;

  const mods = detectPostSnapshotModifications(snapshot, [unchangedMcpRow], [changedSkillRow]);
  assert.equal(mods.length, 1);
  assert.equal(mods[0].entryId, 'sk-1');
  assert.match(mods[0].reason, /发生变化/);

  const removedMods = detectPostSnapshotModifications(snapshot, [], []);
  assert.equal(removedMods.length, 2);
  assert.match(removedMods[0].reason, /移除/);

  assert.equal(
    verifyWrittenReadback({ kind: 'mcp', targetId: 'codex', intendedMcpSpec: baseSpec, readbackRow: unchangedMcpRow }),
    true,
  );
  assert.equal(
    verifyWrittenReadback({
      kind: 'mcp',
      targetId: 'codex',
      intendedMcpSpec: baseSpec,
      readbackRow: { id: 'srv-1', sites: new Map([['codex', { spec: baseSpec, enabled: false }]]) } as unknown as Row,
    }),
    false,
  );
  assert.equal(
    verifyWrittenReadback({ kind: 'skills', targetId: 'claude', sourceSkillHash: 'hash-v1', readbackRow: changedSkillRow }),
    false,
  );
  assert.equal(
    verifyWrittenReadback({ kind: 'skills', targetId: 'claude', sourceSkillHash: 'hash-v2', readbackRow: changedSkillRow }),
    true,
  );
});
