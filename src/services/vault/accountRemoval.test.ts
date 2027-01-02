import assert from 'node:assert/strict';
import test from 'node:test';
import { confirmAccountRemoval, recycleBinFor } from './accountRemoval';

const personal = { platformId: 'codex', id: 'a', label: 'private@example.org', active: true,
  planBadge: 'Plus' } as const;
const other = { ...personal, platformId: 'cursor', id: 'b', active: false } as const;

test('单条移除须先说明范围和恢复条件，取消不写入，账号默认脱敏', async () => {
  const calls: string[] = [];
  const result = await confirmAccountRemoval([personal], {
    labelFor: () => 'Codex',
    confirm: async message => {
      calls.push('ask');
      assert.match(message, /Codex.*Plus/);
      assert.doesNotMatch(message, /private@example.org/);
      assert.match(message, /当前账号/);
      assert.match(message, /项目文件/);
      assert.match(message, /回收站.*恢复/);
      return false;
    },
    remove: async () => { calls.push('remove'); },
  });
  assert.equal(result, null);
  assert.deepEqual(calls, ['ask']);
});

test('混合移除明确永久移除数量，只执行确认时的范围，Antigravity 两个目标共用回收站', async () => {
  assert.equal(recycleBinFor('antigravity_ide'), 'antigravity');
  assert.equal(recycleBinFor('gemini_desktop'), 'gemini_desktop');
  assert.equal(recycleBinFor('cursor'), null);
  const selection = [personal, other];
  const calls: string[] = [];
  const result = await confirmAccountRemoval(selection, {
    labelFor: id => id,
    confirm: async message => {
      assert.match(message, /1 个.*无法.*回收站/);
      assert.match(message, /重新登录/);
      selection.pop();
      return true;
    },
    remove: async targets => { calls.push(...targets.map(t => t.id)); },
  });
  assert.deepEqual(calls, ['a', 'b']);
  assert.match(result!, /2 个/);
});
