import assert from 'node:assert/strict';
import test from 'node:test';
import { loadHookModule } from '../../tests/helpers/reactHookHarness';
import {
  adaptAgentSessionToUnified,
  adaptCodexSessionToUnified,
  formatBytes,
  formatRelativeTime,
  getSessionCapabilitiesForPlatform,
} from './dataManagerService';

test('formatBytes and formatRelativeTime handle boundaries and invalid inputs', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(-10), '0 B');
  assert.equal(formatBytes(Number.NaN), '0 B');
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(1024), '1.0 KB');
  assert.equal(formatBytes(150 * 1024), '150 KB');
  assert.equal(formatBytes(5 * 1024 * 1024), '5.0 MB');
  assert.equal(formatBytes(2 * 1024 * 1024 * 1024), '2.0 GB');

  assert.equal(formatRelativeTime(null), '—');
  assert.equal(formatRelativeTime(undefined), '—');
  assert.equal(formatRelativeTime(Date.now() - 10_000), '刚刚');
  assert.equal(formatRelativeTime(Date.now() - 5 * 60_000), '5 分钟前');
  assert.equal(formatRelativeTime(Date.now() - 2 * 3_600_000), '2 小时前');
  assert.match(formatRelativeTime(Date.now() - 3 * 86_400_000), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
});

test('session capability flags and adapters normalize Codex and generic agent sessions', () => {
  const codexCaps = getSessionCapabilitiesForPlatform('codex');
  assert.equal(codexCaps.supportsExport, true);
  assert.equal(codexCaps.supportsTrashRestore, true);
  assert.equal(codexCaps.supportsVisibilityRepair, true);
  assert.equal(codexCaps.supportsMigration, true);

  const cursorCaps = getSessionCapabilitiesForPlatform('cursor', { supportsExport: true, supportsSingleDelete: false });
  assert.equal(cursorCaps.supportsExport, true);
  assert.equal(cursorCaps.supportsSingleDelete, false);
  assert.equal(cursorCaps.supportsTrashRestore, false);

  const generic = adaptAgentSessionToUnified({
    sessionId: 's-1',
    agentId: 'workbuddy',
    title: 'Debug build',
    workspacePath: 'C:/repo',
    projectName: 'repo',
    sessionKind: 'conversation',
    updatedAtMs: 1700000000000,
    sizeBytes: 2048,
    messageCount: 12,
    sourcePath: 'C:/data/s-1.json',
    storageKind: 'conversation',
    canExport: true,
    canDeleteSingle: true,
  });
  assert.equal(generic.id, 's-1');
  assert.equal(generic.platformId, 'workbuddy');
  assert.equal(generic.capabilities.supportsExport, true);
  assert.equal(generic.capabilities.supportsTrashRestore, false);

  // Seconds timestamps are converted to milliseconds; blank title falls back to sessionId.
  const codex = adaptCodexSessionToUnified({
    sessionId: 'cx-99',
    title: '   ',
    updatedAt: 1_700_000_000,
    isSubagent: true,
  });
  assert.equal(codex.title, 'cx-99');
  assert.equal(codex.updatedAtMs, 1_700_000_000_000);
  assert.equal(codex.sessionKind, 'subagent');
  assert.equal(codex.storageKind, 'rollout_jsonl');
});

test('dataManagerService enforces browser-preview fail-closed guards and forwards Tauri IPC contracts', async () => {
  const preview = loadHookModule(new URL('./dataManagerService.ts', import.meta.url), {
    '@tauri-apps/api/core': { invoke: async () => { throw new Error('MUST_NOT_CALL'); } },
    '@tauri-apps/api/event': { listen: async () => () => {} },
    './privacyShieldService': { isTauriRuntime: () => false },
  });
  assert.equal(await preview.exports.scanAgentDataOverview(), null);
  assert.equal(await preview.exports.scanOrphanInstances(), null);
  assert.equal(await preview.exports.scanAcpCache(), null);
  assert.equal(await preview.exports.scanSelfAppStorage(), null);
  await assert.rejects(() => preview.exports.cleanAgentDataTargets(['t1'], false), /浏览器预览/);
  await assert.rejects(() => preview.exports.deleteAgentSessions('codex', ['p']), /浏览器预览/);
  await assert.rejects(() => preview.exports.exportAgentBackup({}), /浏览器预览/);
  await assert.rejects(() => preview.exports.previewAgentBackup('x.zip'), /浏览器预览/);
  await assert.rejects(() => preview.exports.importAgentBackup({ archivePath: 'x.zip', previewId: 'preview', conflictPolicy: 'skip' }), /浏览器预览/);
  await assert.rejects(() => preview.exports.cleanSelfAppTargets(['c1']), /浏览器预览/);

  const calls: Array<{ cmd: string; args?: Record<string, unknown> }> = [];
  const desktop = loadHookModule(new URL('./dataManagerService.ts', import.meta.url), {
    '@tauri-apps/api/core': {
      invoke: async (cmd: string, args?: Record<string, unknown>) => {
        calls.push({ cmd, args });
        return { ok: true };
      },
    },
    '@tauri-apps/api/event': { listen: async () => () => {} },
    './privacyShieldService': { isTauriRuntime: () => true },
  });

  await desktop.exports.scanAgentDataOverview('scan-1');
  await desktop.exports.cleanAgentDataTargets(['t1'], true);
  await desktop.exports.deleteAgentSessions('codex', ['/tmp/s.jsonl']);
  await desktop.exports.exportAgentBackup({ includeSessions: true });
  await desktop.exports.previewAgentBackup('b.zip');
  await desktop.exports.importAgentBackup({ archivePath: 'b.zip', previewId: 'checked', conflictPolicy: 'skip' });
  await desktop.exports.scanOrphanInstances();
  await desktop.exports.deleteOrphanInstances(['/tmp/orphan']);
  await desktop.exports.scanAcpCache();
  await desktop.exports.clearAcpCache('prev-1', true);
  await desktop.exports.scanSelfAppStorage();
  await desktop.exports.cleanSelfAppTargets(['self-cache']);

  const plainCalls = JSON.parse(JSON.stringify(calls));
  assert.deepEqual(plainCalls.map((c: { cmd: string }) => c.cmd), [
    'agent_data_scan_overview',
    'agent_data_clean_targets',
    'agent_data_delete_sessions',
    'agent_data_export_backup',
    'agent_data_preview_backup',
    'agent_data_import_backup',
    'scan_orphan_instance_dirs',
    'delete_orphan_instance_dirs',
    'scan_acp_storage',
    'clear_acp_storage',
    'self_app_scan_storage',
    'self_app_clean_targets',
  ]);
  assert.equal(plainCalls[1].args.deleteMode, 'trash');
  assert.equal(plainCalls[2].args.backupBeforeDelete, true);
  assert.equal(plainCalls[5].args.request.previewId, 'checked');
  assert.equal(plainCalls[9].args.includeRecovery, true);
});
