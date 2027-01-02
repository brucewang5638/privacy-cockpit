import assert from 'node:assert/strict';
import test from 'node:test';
import { executeVaultImport, type ImportActions } from './vaultImport';
import type { ExtractedAccountCandidate, VaultMigrationReport } from './vaultTypes';

function candidate(importAction: ExtractedAccountCandidate['importAction'], id: string, platformId = 'codex'): ExtractedAccountCandidate {
  return {
    id, sourceId: id, sourceName: 'extension', category: 'cli', platformId,
    importAction, ccItemId: id, label: 'user@example.test', kind: 'account',
    status: 'new', reason: '授权', detail: '', hasApiKey: false,
  };
}

const options = {
  scopeAgent: 'all' as const, ccFilePath: ' custom.db ', authorizeApiKeys: false,
  existingAccounts: [], existingProviders: [],
};

function actions(calls: string[]): ImportActions {
  return {
    async onImportLocal(pid) { calls.push(pid); return 'ok'; },
    async onImportExtension() { calls.push('extension'); return 2; },
    async importCodebuddyExtension(mode) { calls.push(mode); return 'ok'; },
    async importCcSwitchSource(params) {
      calls.push('cc');
      assert.deepEqual(params, {
        filePath: 'custom.db', selectedProviderIds: ['p'], selectedAccountIds: ['a'],
        existingProviders: [], existingAccounts: [], conflictStrategy: 'skip', authorizeApiKeys: false,
      });
      throw new Error('cc failed');
    },
    async importAgyToolsSource(accounts, ids) {
      calls.push('agy');
      assert.deepEqual([accounts, ids], [[], ['g']]);
      return { items: [{ id: 'g', kind: 'account', platformId: 'antigravity', name: 'agy', status: 'existing', message: '' }] } as VaultMigrationReport;
    },
  };
}

test('同源只执行一次，CodeBuddy 各地区、CLI 和不同平台分别导入', async () => {
  const calls: string[] = [];
  const items = [
    candidate('local_import', 'l'), candidate('extension_sync', 'e'),
    candidate('codebuddy_cli', 'c'), candidate('codebuddy_cn_vscode_ext', 'cn'),
    candidate('codebuddy_vscode_ext', 'global'), candidate('local_import', 'l2', 'claude_manager'),
  ];
  const report = await executeVaultImport([...items, ...items], options, actions(calls));
  assert.deepEqual(calls, ['codex', 'extension', 'cli', 'cn', 'global', 'claude_manager']);
  assert.equal(report.importedAccounts, 6);
  assert.equal(report.importedProviders, 0);
});

test('需授权项不自动导入，批量来源失败保留其他结果和用户授权选择', async () => {
  const calls: string[] = [];
  const report = await executeVaultImport([
    candidate('cc_switch_provider', 'p'), candidate('cc_switch_account', 'a'),
    candidate('agy_tools', 'g'), candidate('oauth_only', 'o'), candidate('local_import', 'l'),
  ], options, actions(calls));
  assert.deepEqual(calls, ['codex', 'cc', 'agy']);
  assert.deepEqual([report.needsAuth, report.succeeded, report.failed, report.existing], [1, 1, 1, 1]);
  assert.equal(report.items[2].id, 'cc_switch');
  assert.ok(report.items[2].message);
  assert.doesNotMatch(report.items[2].message, /cc failed/);
});
