import assert from 'node:assert/strict';
import test from 'node:test';
import { isValidElement, type ReactNode } from 'react';
import { deferred, loadHookModule, settlePromises } from '../../../tests/helpers/reactHookHarness';
import type { SoftwarePaths } from '../../services/softwarePaths';

interface Control {
  children?: ReactNode;
  disabled: boolean;
  value: string;
  onClick(): void;
  onChange(event: { currentTarget: { value: string } }): void;
}

function controls(node: ReactNode, tag: 'input' | 'button'): Control[] {
  if (Array.isArray(node)) return node.flatMap(child => controls(child, tag));
  if (!isValidElement<Control>(node)) return [];
  return node.type === tag ? [node.props] : controls(node.props.children, tag);
}

function mount(desktop = true) {
  const read = deferred<SoftwarePaths>();
  const save = deferred<void>();
  const writes: SoftwarePaths[] = [];
  const notices: { text: string; error?: boolean }[] = [];
  const h = loadHookModule(new URL('./SoftwarePathsSection.tsx', import.meta.url), {
    '../../services/privacyShieldService': { isTauriRuntime: () => desktop },
    '../../services/softwarePaths': {
      softwarePathFields: [{ key: 'codex_app_path', label: 'Codex' }, { key: 'cursor_app_path', label: 'Cursor' }],
      readSoftwarePaths: () => read.promise,
      saveSoftwarePaths: (paths: SoftwarePaths) => { writes.push({ ...paths }); return save.promise; },
    },
    '../../utils/displayError': { displayError: () => '读写错误' },
  });
  const onNotice = (notice: typeof notices[number]) => notices.push(notice);
  h.render(() => h.exports.SoftwarePathsSection({ onNotice }));
  const inputs = () => controls(h.flush(), 'input');
  const submit = () => controls(h.flush(), 'button')[0].onClick();
  const edit = (value: string) => inputs()[0].onChange({ currentTarget: { value } });
  return { read, save, writes, notices, inputs, edit, submit, unmount: h.unmount };
}

test('软件路径先保存后读到旧值，保留已保存字段并补齐未编辑字段', async () => {
  const page = mount();
  page.edit('new');
  page.submit();
  assert.ok(page.inputs().every(input => input.disabled));
  page.save.resolve();
  await settlePromises();
  page.read.resolve({ codex_app_path: 'old', cursor_app_path: 'other' });
  await settlePromises();
  assert.deepEqual(Array.from(page.inputs(), input => input.value), ['new', 'other']);
  assert.deepEqual(page.writes, [{ codex_app_path: 'new' }]);
  assert.equal(page.notices[page.notices.length - 1]?.text, '软件路径已保存。');
  page.unmount();
});

test('保存失败时保留清空操作供重试，解除输入锁定', async () => {
  const page = mount();
  page.read.resolve({ codex_app_path: 'old' });
  await settlePromises();
  page.edit('');
  page.submit();
  page.save.reject(new Error('failed'));
  await settlePromises();
  assert.deepEqual(page.writes, [{ codex_app_path: '' }]);
  assert.equal(page.inputs()[0].value, '');
  assert.equal(page.inputs()[0].disabled, false);
  assert.equal(page.notices[page.notices.length - 1]?.error, true);
  page.unmount();
});

test('浏览器预览不提示保存成功，离开页面后迟到的错误不打扰用户', async () => {
  const preview = mount(false);
  preview.edit('path');
  preview.submit();
  assert.equal(preview.writes.length, 0);
  assert.match(preview.notices[0].text, /桌面端/);
  preview.unmount();

  const page = mount();
  page.unmount();
  page.read.reject(new Error('late'));
  await settlePromises();
  assert.deepEqual(page.notices, []);
});
