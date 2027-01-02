import assert from 'node:assert/strict';
import test from 'node:test';
import { deferred, loadHookModule, settlePromises } from '../../../tests/helpers/reactHookHarness';
import type { UnifiedScanResult } from '../../services/vault/vaultTypes';

function setup() {
  const scans: ReturnType<typeof deferred<UnifiedScanResult>>[] = [];
  const errors: string[] = [];
  const h = loadHookModule(new URL('./useVaultDiscovery.ts', import.meta.url), {
    '../../services/vault/vaultMigrationService': {
      scanExtractableAccounts() {
        const task = deferred<UnifiedScanResult>();
        scans.push(task);
        return task.promise;
      },
    },
  });
  h.render(() => h.exports.useVaultDiscovery({
    scopeAgent: 'all', initialTab: 'all', existingAccounts: [], existingProviders: [],
    discoveredTools: [], setError: (error: string | null) => { if (error) errors.push(error); },
  }));
  return { ...h, scans, errors };
}

test('重新扫描成功后，之前扫描的迟到错误不能清空当前结果', async () => {
  const h = setup();
  h.flush().resetScan();
  const next = h.flush().runUnifiedScan();
  h.scans[1].resolve({ warnings: ['new'], detectedSources: [], items: [] });
  await next;
  h.scans[0].reject(new Error('old'));
  await settlePromises();
  assert.deepEqual(h.errors, []);
  assert.equal(h.flush().scanWarnings[0], 'new');
  assert.equal(h.flush().scanning, false);
  h.unmount();
});

test('关闭后重新打开时，旧扫描完成不能提前结束新扫描', async () => {
  const h = setup();
  h.flush().resetScan();
  h.flush().invalidate();
  h.flush().resetScan();
  h.scans[0].resolve({ warnings: ['old'], detectedSources: [], items: [] });
  await settlePromises();
  assert.equal(h.flush().scanning, true);
  assert.equal(h.flush().scanWarnings.length, 0);
  h.scans[1].resolve({ warnings: [], detectedSources: [], items: [] });
  await settlePromises();
  assert.equal(h.flush().scanDone, true);
  h.unmount();
});
