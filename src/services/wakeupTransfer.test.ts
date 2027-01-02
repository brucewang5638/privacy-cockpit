import assert from 'node:assert/strict';
import test from 'node:test';
import {
  importCodexWakeupState,
  exportCodexWakeupState,
  importAntigravityWakeupState,
  type ExportedCodexWakeupState,
} from './wakeupTransfer';

const task = {
  id: 'one', name: 'once', enabled: true, account_refs: [{ platform: 'codex' as const }],
  created_at: 1, updated_at: 1, schedule: { kind: 'startup' as const, weekly_days: [] },
};

test('备份中只有账号引用，恢复后使用本机账号 ID，不携带旧进度', () => {
  const original = {
    ...task, account_ids: ['old-id'], stagger_progress: {
      round_id: 'r', anchor_account_id: 'old-id', anchor_reset_at: 0, total_count: 1,
      completed_count: 0, success_count: 0, failure_count: 0, skipped_count: 0,
    },
  };
  const copy = exportCodexWakeupState({
    enabled: true, tasks: [original], model_presets: [], model_preset_migrations: [],
  }, () => [{ platform: 'codex', email: 'user@example.test' }], {});
  assert.ok(!JSON.stringify(copy).includes('old-id'));
  const restored = importCodexWakeupState(copy, () => ({ ids: ['new-id'], unresolved: 0 }));
  assert.deepEqual(restored.state.tasks[0].account_ids, ['new-id']);
  assert.equal(restored.state.tasks[0].enabled, true);
  assert.deepEqual(original.account_ids, ['old-id']);
});

test('找不到关联账号时停用任务，导入的 CLI 路径只触发提示', () => {
  const backup: ExportedCodexWakeupState = {
    enabled: true, tasks: [task], model_presets: [], runtime: { codex_cli_path: '/tmp/untrusted' },
  };
  const restored = importCodexWakeupState(backup, () => ({ ids: [], unresolved: 1 }));
  assert.equal(restored.disabledTasks, 1);
  assert.equal(restored.unresolved, 1);
  assert.equal(restored.state.tasks[0].enabled, false);
  assert.ok(!('runtime' in restored.state));
  assert.equal(restored.hasLocalPaths, true);
});

test('Antigravity 导入不会复用无法匹配的账号或修改备份原件', () => {
  const task = { id: 't', enabled: true, schedule: { selectedAccountRefs: [{ platform: 'antigravity' }] } };
  const restored = importAntigravityWakeupState({ enabled: true, tasks: [task] }, () => ({ ids: [], unresolved: 1 }));
  assert.equal(restored.disabledTasks, 1);
  assert.equal(restored.state.tasks[0].enabled, false);
  assert.deepEqual(restored.state.tasks[0].schedule?.selectedAccounts, []);
  assert.ok(task.enabled);
  assert.equal(task.schedule.selectedAccountRefs.length, 1);
});
