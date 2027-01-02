import assert from 'node:assert/strict';
import test from 'node:test';
import { loadHookModule } from '../../../tests/helpers/reactHookHarness';
import {
  auditAccountEgressConsistency,
  makeAccountPrivacyKey,
  maskDeviceId,
  type AccountPrivacyProfile,
} from './useAccountPrivacyStore';
import { DEFAULT_DLP_ACTIONS } from '../../services/privacyDlpService';

function makeMemoryWindow() {
  const map = new Map<string, string>();
  return {
    map,
    localStorage: {
      get length() { return map.size; },
      key: (idx: number) => Array.from(map.keys())[idx] ?? null,
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => { map.set(key, value); },
      removeItem: (key: string) => { map.delete(key); },
    },
  };
}

test('useAccountPrivacyStore helpers mask IDs and detect only tested egress IP conflicts', () => {
  assert.equal(makeAccountPrivacyKey('codex', 'acc-1'), 'codex:acc-1');
  assert.equal(maskDeviceId(''), '未检测到');
  assert.equal(maskDeviceId('short-id'), '••••');
  assert.equal(maskDeviceId('1234567890abcdef'), '1234••••cdef');

  const profiles: Record<string, AccountPrivacyProfile> = {
    'codex:a1': {
      accountKey: 'codex:a1',
      platformId: 'codex',
      accountId: 'a1',
      accountLabel: 'A1',
      networkPolicy: 'dedicated_egress',
      useCustomProxy: true,
      proxyUrl: 'http://proxy-a:8080',
      lastTestOk: true,
      lastTestedIp: '198.51.100.1',
      telemetryBlocked: true,
      updatedAt: 1,
    },
    'codex:a2': {
      accountKey: 'codex:a2',
      platformId: 'codex',
      accountId: 'a2',
      accountLabel: 'A2',
      networkPolicy: 'standard',
      useCustomProxy: true,
      proxyUrl: 'http://proxy-b:8080',
      lastTestOk: true,
      lastTestedIp: '198.51.100.1',
      telemetryBlocked: true,
      updatedAt: 1,
    },
    'codex:a3': {
      accountKey: 'codex:a3',
      platformId: 'codex',
      accountId: 'a3',
      accountLabel: 'A3',
      networkPolicy: 'dedicated_egress',
      useCustomProxy: true,
      proxyUrl: 'http://proxy-a:8080',
      lastTestOk: false,
      lastTestedIp: '198.51.100.1',
      telemetryBlocked: true,
      updatedAt: 1,
    },
  };

  const report = auditAccountEgressConsistency(profiles, [
    { key: 'codex:a1', label: 'A1' },
    { key: 'codex:a2', label: 'A2' },
    { key: 'codex:a3', label: 'A3' },
  ]);
  assert.deepEqual(report.sameTestedIpMap.get('codex:a1'), ['A2']);
  assert.deepEqual(report.policyConflicts.get('codex:a1'), ['A2']);
  assert.equal(report.policyConflicts.has('codex:a2'), false);
  assert.equal(report.policyConflicts.has('codex:a3'), false);
  assert.equal(report.policyConflictCount, 1);
  assert.equal(report.sharedInfoCount, 1);
  assert.equal(report.dedicatedConfiguredKeys.size, 3);
});

test('usePrivacyAuditStore caps history at 200 entries and marks events reverted', () => {
  const win = makeMemoryWindow();
  const mod = loadHookModule(new URL('./usePrivacyAuditStore.ts', import.meta.url), {}, { window: win });
  const store = mod.exports.usePrivacyAuditStore;

  for (let i = 0; i < 205; i += 1) {
    store.getState().addEvent({
      module: 'dlp',
      action: `scan-${i}`,
      resultStatus: 'verified',
      summary: `synthetic-${i}`,
    });
  }
  const events = store.getState().events;
  assert.equal(events.length, 200);
  assert.equal(events[0].action, 'scan-204');

  const firstId = events[0].id;
  store.getState().markReverted(firstId);
  assert.equal(store.getState().events[0].reverted, true);

  store.getState().clearEvents();
  assert.equal(store.getState().events.length, 0);
});

test('useSelfPrivacyStore defaults fail-closed and inspects only app storage keys', async () => {
  const win = makeMemoryWindow();
  win.localStorage.setItem(
    'songsong.self_privacy.v1',
    JSON.stringify({
      basicUsageStatsEnabled: true,
      localSemanticAnalysisEnabled: true,
      syncFingerprintOnAccountSwitch: false,
    }),
  );
  win.localStorage.setItem('agtools.codex.accounts.cache', '12345');
  win.localStorage.setItem('unrelated.key', 'should-be-ignored');

  const mod = loadHookModule(
    new URL('./useSelfPrivacyStore.ts', import.meta.url),
    {
      '../../services/privacyDlpService': { DEFAULT_DLP_ACTIONS },
      '../../services/privacyShieldService': {
        fetchConsentFromBackend: async () => null,
        syncConsentToBackend: async () => { throw new Error('offline'); },
      },
    },
    { window: win },
  );

  const state = mod.exports.useSelfPrivacyStore.getState();
  // Never trust cached consent toggles from localStorage on boot.
  assert.equal(state.basicUsageStatsEnabled, false);
  assert.equal(state.localSemanticAnalysisEnabled, false);
  assert.equal(state.cloudSemanticEnabled, false);
  assert.equal(state.storeRawTranscripts, false);
  assert.equal(state.productTelemetryEnabled, false);
  assert.equal(state.syncFingerprintOnAccountSwitch, false);

  await mod.exports.useSelfPrivacyStore.getState().hydrateConsentFromBackend();
  assert.equal(mod.exports.useSelfPrivacyStore.getState().consentHydrated, true);
  assert.equal(mod.exports.useSelfPrivacyStore.getState().basicUsageStatsEnabled, false);

  const usage = mod.exports.inspectLocalStorageUsage();
  assert.equal(usage.items.some((item: { key: string }) => item.key === 'unrelated.key'), false);
  assert.equal(usage.items.length, 2);
  assert.ok(usage.totalBytes > 0);
});
