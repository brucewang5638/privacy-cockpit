import assert from 'node:assert/strict';
import test from 'node:test';
import { buildSwitchPreflightPlan } from './switchPreflightModel';
import type { UnifiedVaultAccount } from './vaultTypes';

const makeAcc = (platformId: UnifiedVaultAccount['platformId'], label: string): UnifiedVaultAccount => ({
  id: 'acc-1',
  platformId,
  label,
  active: false,
  authStatus: 'ok',
  resourceStatus: 'healthy',
  syncStatus: 'ok',
  quotaSnapshot: {
    authStatus: 'ok',
    resourceStatus: 'healthy',
    refreshStatus: 'succeeded',
    freshness: 'fresh',
    source: 'live',
    remainingPercent: 80,
    lastSuccessAt: 1_700_000_000_000,
    lastAttemptAt: 1_700_000_000_000,
    requestVersion: 0,
    errorCode: null,
    errorMessage: null,
    hasCachedData: true,
  },
  alerts: [],
  quotaPct: 80,
  quotaMetrics: [],
  provenance: { addedSource: 'oauth' },
  extras: { tags: [], note: '', detailFields: [] },
  capabilities: {
    platformId,
    label: String(platformId),
    supportsSwitch: true,
    supportsSingleRefresh: true,
    supportsAllRefresh: true,
    supportsOAuth: true,
    supportsLocalImport: true,
    supportsJsonImport: true,
    supportsApiKeyImport: true,
    supportsExport: true,
    supportsTags: true,
    supportsNotes: true,
    supportsCliLaunch: true,
    supportsSubscriptionRefresh: false,
    supportsExtensionSync: false,
    supportsAgyToolsImport: false,
  },
  source: 'live',
});

test('切号前必须包含全部 5 项核对且不承诺绝对隔离', () => {
  const plan = buildSwitchPreflightPlan({
    targetAccount: makeAcc('codex', 'work@example.com'),
    platformLabel: 'Codex',
    fingerprintSyncEnabled: true,
  });
  assert.deepEqual(
    plan.checks.map((c) => c.id),
    [
      'running_tasks',
      'project_files',
      'history_sessions',
      'next_request_account',
      'unconfirmed_items',
    ],
  );
  assert.match(plan.boundaryNote, /不复制项目与对话数据/);
  assert.match(plan.boundaryNote, /仍可能共用客户端设置/);
  assert.doesNotMatch(plan.boundaryNote, /账号分身|彼此不串号|像在不同电脑/);
  assert.equal(plan.unconfirmedCount, 2);
});

test('Antigravity IDE 切号前明确说明不支持软件设备编号写入', () => {
  const plan = buildSwitchPreflightPlan({
    targetAccount: makeAcc('antigravity_ide', 'ide@example.com'),
    platformLabel: 'Antigravity IDE',
    fingerprintSyncEnabled: true,
  });
  const nextReq = plan.checks.find((c) => c.id === 'next_request_account')!;
  assert.match(nextReq.detail, /暂不支持软件设备编号写入/);
});

test('运行态 read_error 或 conflict 绝不能判为通过，且默认脱敏邮箱', () => {
  const errPlan = buildSwitchPreflightPlan({
    targetAccount: makeAcc('codex', 'alice.secret@company.com'),
    platformLabel: 'Codex',
    fingerprintSyncEnabled: false,
    activeState: {
      platformId: 'codex',
      selectedAccountId: 'acc-1',
      localConfig: {
        status: 'confirmed',
        accountId: 'acc-1',
        displayHint: null,
        conflictAccountIds: [],
        reasonCode: null,
        detail: null,
        checkedAt: 1_700_000_000,
      },
      runtimeClient: {
        status: 'read_error',
        accountId: null,
        displayHint: null,
        conflictAccountIds: [],
        reasonCode: 'PROC_READ_ERR',
        detail: '无法访问进程列表',
        checkedAt: 1_700_000_000,
      },
    },
  });
  const rt = errPlan.checks.find((c) => c.id === 'running_tasks')!;
  assert.equal(rt.status, 'warn');
  assert.match(rt.summary, /失败/);
  assert.doesNotMatch(errPlan.maskedTargetLabel, /alice\.secret@company\.com/);
  const nextReq = errPlan.checks.find((c) => c.id === 'next_request_account')!;
  assert.doesNotMatch(nextReq.summary, /alice\.secret@company\.com/);
});
