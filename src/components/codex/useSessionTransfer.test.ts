import assert from 'node:assert/strict';
import test from 'node:test';
import { deferred, loadHookModule, settlePromises } from '../../../tests/helpers/reactHookHarness';

function setup() {
  const ready = deferred<() => void>();
  let onProgress: (event: { payload: unknown }) => void;
  const harness = loadHookModule(new URL('./useSessionTransfer.ts', import.meta.url), {
    '@tauri-apps/api/event': {
      listen(name: string, callback: typeof onProgress) {
        assert.equal(name, 'codex:session-transfer-progress');
        onProgress = callback;
        return ready.promise;
      },
    },
  });
  const flow = harness.render(() => harness.exports.useSessionTransfer());
  const emit = (transferId: string, operation = 'export') => onProgress({
    payload: { transferId, operation, running: true, current: 1, total: 4, percent: 25, phase: 'write' },
  });
  return { ...harness, ready, flow, emit };
}

test('导出完成后，迟到的进度和失败通知都不能把任务重新打开', t => {
  const h = setup();
  t.after(h.unmount);
  const id = h.flow.start('export', 4);
  h.emit(id);
  assert.equal(h.flush().task.progress.percent, 25);
  h.flow.succeed(id, '已导出');
  h.emit(id);
  h.flow.fail(id, '过期错误');
  const { task } = h.flush();
  assert.equal(task.status, 'success');
  assert.equal(task.progress.percent, 100);
  assert.equal(task.progress.current, 4);
  assert.equal(task.progress.running, false);
  assert.equal(task.message, '已导出');
});

test('切换导入任务后忽略旧任务和其他操作的进度，失败后不会退回运行中', t => {
  const h = setup();
  t.after(h.unmount);
  const old = h.flow.start('export', 4);
  const current = h.flow.start('import', 4);
  h.emit(old);
  h.emit(current, 'export');
  h.flow.succeed(old, '过期结果');
  assert.equal(h.flush().task.progress.percent, 0);
  h.emit(current, 'import');
  h.flow.fail(current, '导入失败');
  h.emit(current, 'import');
  const { task } = h.flush();
  assert.equal(task.status, 'error');
  assert.equal(task.progress.percent, 25);
  assert.equal(task.error, '导入失败');
  assert.equal(task.progress.running, false);
});

test('运行中关闭只最小化，重开并清除已结束任务后不会收到旧进度', t => {
  const h = setup();
  t.after(h.unmount);
  const id = h.flow.start('import', 4);
  assert.equal(h.flush().open, true);
  h.flow.close();
  assert.equal(h.flush().open, false);
  assert.equal(h.flush().task.id, id);
  h.flow.reopen();
  assert.equal(h.flush().open, true);
  h.flow.succeed(id, '已完成');
  h.flush().close();
  h.emit(id, 'import');
  assert.equal(h.flush().task, null);
  assert.equal(h.flush().open, false);
});

test('页面卸载后才完成注册的事件监听器也会被释放', async () => {
  const h = setup();
  let calls = 0;
  h.unmount();
  h.ready.resolve(() => { calls++; });
  await settlePromises();
  assert.equal(calls, 1);
});
