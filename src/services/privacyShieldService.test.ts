import assert from 'node:assert/strict';
import test from 'node:test';
import { loadHookModule } from '../../tests/helpers/reactHookHarness';

function loadShield(options: { tauri: boolean; invokeImpl?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> }) {
  const win = options.tauri ? { __TAURI_INTERNALS__: {} } : { __COCKPIT_BROWSER_PREVIEW__: true };
  return loadHookModule(
    new URL('./privacyShieldService.ts', import.meta.url),
    {
      '@tauri-apps/api/core': {
        invoke: options.invokeImpl ?? (async () => { throw new Error('MUST_NOT_CALL'); }),
      },
    },
    { window: win },
  );
}

test('privacyShieldService fails closed honestly in browser preview without fabricating green state', async () => {
  const { exports: api } = loadShield({ tauri: false });
  assert.equal(api.isTauriRuntime(), false);

  const report = await api.scanPrivacyAudit('C:/demo');
  assert.equal(report.backendConnected, false);
  assert.equal(report.scannedAt, 0);
  assert.equal(report.workspace.workspacePath, 'C:/demo');
  assert.equal(report.environment.os, 'browser-preview');

  await assert.rejects(() => api.buildChangePlan({ scope: 'all', actions: [] }), /桌面端/);
  await assert.rejects(() => api.applyChangePlan({ planId: 'p1', expectedScope: 'all', selectedTargetIds: [] }), /桌面端/);
  await assert.rejects(() => api.restorePrivacyOperation({ opId: 'op1', targetIds: [] }), /桌面端/);
  const previewPolicy = { enabled: true };
  assert.equal(await api.saveDlpPolicy(previewPolicy), previewPolicy);
  await assert.rejects(() => api.addDlpAllowlist('private_key', 'sample', 'note'), /桌面端/);
  assert.equal(await api.verifyFileProtection('C:/demo'), null);
  await assert.rejects(() => api.exportWindowsSandboxWsb(), /桌面端/);
  await assert.rejects(() => api.observeClientConnections(), /桌面端/);
});

test('privacyShieldService dispatches expected Tauri IPC commands and payloads', async () => {
  const calls: Array<{ cmd: string; args?: Record<string, unknown> }> = [];
  const { exports: api } = loadShield({
    tauri: true,
    invokeImpl: async (cmd, args) => {
      calls.push({ cmd, args });
      if (cmd === 'privacy_scan_audit') {
        return { scannedAt: 42, proxyEnabled: false, proxyUrlMasked: '', dimensions: [], localIds: [], telemetrySwitches: [], workspace: {}, environment: {}, safetyBoundaryNote: '' };
      }
      return { ok: true };
    },
  });

  assert.equal(api.isTauriRuntime(), true);
  const scan = await api.scanPrivacyAudit('  C:/work  ');
  assert.equal(scan.backendConnected, true);

  await api.buildChangePlan({ scope: 'codex', workspacePath: 'C:/work', actions: ['telemetry'] });
  await api.applyChangePlan({ planId: 'p1', expectedScope: 'codex', selectedTargetIds: ['t1'], retentionDays: 30 });
  await api.restorePrivacyOperation({ opId: 'op1', targetIds: ['t1'], forceOverwrite: false });
  await api.saveDlpPolicy({ enabled: true, categoryActions: {} });
  await api.addDlpAllowlist('api_key_jwt', 'sample-token', 'synthetic', 7);
  await api.verifyFileProtection('C:/work');
  await api.exportWindowsSandboxWsb('C:/work');
  await api.observeClientConnections();

  const plainCalls = JSON.parse(JSON.stringify(calls));
  assert.deepEqual(plainCalls.map((c: { cmd: string }) => c.cmd), [
    'privacy_scan_audit',
    'privacy_build_change_plan',
    'privacy_apply_change_plan',
    'privacy_restore_operation',
    'privacy_save_dlp_policy',
    'privacy_add_dlp_allowlist',
    'privacy_verify_file_protection',
    'privacy_export_windows_sandbox_wsb',
    'privacy_observe_client_connections',
  ]);
  assert.equal(plainCalls[0].args.workspacePath, 'C:/work');
  assert.equal(plainCalls[2].args.expectedScope, 'codex');
  assert.equal(plainCalls[5].args.categoryId, 'api_key_jwt');
});
