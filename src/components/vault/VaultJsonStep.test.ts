import assert from 'node:assert/strict';
import test from 'node:test';
import { deferred, loadHookModule, settlePromises } from '../../../tests/helpers/reactHookHarness';
import type { JsonDraft } from './VaultJsonStep';

function setup() {
  const h = loadHookModule(new URL('./VaultJsonStep.tsx', import.meta.url), {});
  const changes: JsonDraft[] = [];
  const calls: string[] = [];
  const saved = deferred<number>();
  const form = h.render(() => h.exports.VaultJsonStep({
    scopeAgent: 'claude_manager', draft: { platform: 'codex', content: '[]', fileName: '' },
    onChange: (draft: JsonDraft) => changes.push(draft),
    onImportJson: (platform: string) => { calls.push(platform); return saved.promise; },
    onAfterImport: async () => { calls.push('refresh'); },
    onComplete: () => calls.push('report'),
    setBusy: () => {}, setError: () => {},
  }));
  function find(node: any, type: string, label?: string): any {
    if (node?.type === type && (!label || node.props.children === label)) return node.props;
    const children = node?.props?.children ?? [];
    for (const child of Array.isArray(children) ? children : [children]) {
      const result = find(child, type, label);
      if (result) return result;
    }
  }
  const file = find(form, 'input');
  const select = (name: string, text: Promise<string>) =>
    file.onChange({ target: { files: [{ name, text: () => text }] } });
  const submit = find(form, 'button', '开始批量导入').onClick;
  return { ...h, changes, calls, select, saved, submit, textarea: find(form, 'textarea') };
}

test('慢文件读取不能覆盖之后选择的文件或粘贴的新内容', async () => {
  const h = setup();
  const first = deferred<string>();
  h.select('old.json', first.promise);
  h.select('new.json', Promise.resolve('second'));
  await settlePromises();
  first.resolve('old');
  await settlePromises();
  assert.deepEqual(h.changes.map(row => [row.fileName, row.content]), [['new.json', 'second']]);
  const third = deferred<string>();
  h.select('third.json', third.promise);
  h.textarea.onChange({ target: { value: 'typed' } });
  third.resolve('third');
  await settlePromises();
  assert.deepEqual(h.changes.map(row => row.content), ['second', 'typed']);
  h.unmount();
});

test('固定平台优先于上次草稿，关闭后已保存的导入只刷新账号列表', async () => {
  const h = setup();
  h.submit();
  h.unmount();
  h.saved.resolve(1);
  await settlePromises();
  assert.deepEqual(h.calls, ['claude_manager', 'refresh']);
  assert.equal(h.changes.length, 0);
});
