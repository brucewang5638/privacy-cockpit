import assert from 'node:assert/strict';
import test from 'node:test';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import { groupsFor, restoreGroups } from './portableAccountGroups';
import { invalidatePlatformGroupCache } from './platformGroupService';

test('分组从磁盘复读，复用同名组、保留其他账号和分组偏好，遇同名冲突停止', async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {} });
  let revision = 1;
  let groups = [
    { id: 'old', name: '源组', accountIds: ['source', 'other'], createdAt: 1, quotaAutoRefreshMinutes: 10 },
    { id: 'keep', name: '目标机原组', accountIds: ['destination', 'unrelated'], createdAt: 1, quotaAutoRefreshMinutes: 0 },
  ];
  try {
    mockIPC((command, payload) => {
      if (command === 'load_account_group_snapshot') return { data: JSON.stringify(groups), revision };
      if (command !== 'save_codex_account_groups') throw Error('unexpected');
      const item = payload as { expectedRevision: number; data: string };
      assert.equal(item.expectedRevision, revision);
      groups = JSON.parse(item.data);
      return ++revision;
    });
    const names = await groupsFor('codex', 'source');
    assert.deepEqual(names, ['源组']);
    await restoreGroups('codex', 'destination', [...names, '新组']);
    assert.deepEqual(groups.find(group => group.id === 'old')?.accountIds, ['source', 'other', 'destination']);
    assert.equal(groups.find(group => group.id === 'old')?.quotaAutoRefreshMinutes, 10);
    assert.deepEqual(groups.find(group => group.id === 'keep')?.accountIds, ['unrelated']);
    assert.deepEqual(groups.find(group => group.name === '新组')?.accountIds, ['destination']);
    const before = revision;
    groups.push({ ...groups[0], id: 'collision', name: '源组' });
    await assert.rejects(restoreGroups('codex', 'destination', names), /同名/);
    assert.equal(revision, before);
  } finally {
    invalidatePlatformGroupCache('codex');
    clearMocks();
    if (original) Object.defineProperty(globalThis, 'window', original);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});
