import assert from 'node:assert/strict';
import test from 'node:test';
import { deferred, loadHookModule } from '../../../tests/helpers/reactHookHarness';

function renderPreview(load: (file: string, target: string) => Promise<unknown>) {
  const harness = loadHookModule(new URL('./useSessionImportPreview.ts', import.meta.url), {
    '../../utils/displayError': { displayError: String },
  });
  const flow = harness.render(() => harness.exports.useSessionImportPreview(load));
  return { ...harness, flow };
}

test('更换实例失败时不能沿用上一实例的可导入会话', async t => {
  const h = renderPreview(async (_, target) => {
    if (target === 'b') throw new Error('实例不可用');
    return { targetInstanceId: target, items: [{ sessionId: 's', status: 'ready' }] };
  });
  t.after(h.unmount);
  await h.flow.open('a.zip', async () => 'a');
  assert.equal(h.flush().dialog.preview.items.length, 1);
  const change = h.flow.open('a.zip', async () => 'b');
  assert.equal(h.flush().dialog.preview, null);
  await change;
  const { dialog } = h.flush();
  assert.equal(dialog.target, 'b');
  assert.equal(dialog.preview, null);
  assert.match(dialog.error, /实例不可用/);
  assert.equal(dialog.loading, false);
});

test('关闭重开后，旧的成功或失败响应不能覆盖新预览', async t => {
  const first = deferred<unknown>();
  const second = deferred<unknown>();
  const firstStarted = deferred<boolean>();
  const secondStarted = deferred<boolean>();
  const h = renderPreview(async file => {
    if (file === 'a.zip') {
      firstStarted.resolve(true);
      return first.promise;
    }
    if (file === 'b.zip') {
      secondStarted.resolve(true);
      return second.promise;
    }
    return { targetInstanceId: 'c' };
  });
  t.after(h.unmount);
  const a = h.flow.open('a.zip', async () => 'a');
  await firstStarted.promise;
  h.flow.close();
  const b = h.flow.open('b.zip', async () => 'b');
  await secondStarted.promise;
  h.flow.close();
  await h.flow.open('c.zip', async () => 'c');
  second.reject(new Error('过期错误'));
  first.resolve({ targetInstanceId: 'a' });
  await Promise.all([a, b]);
  assert.equal(h.flush().dialog.preview.targetInstanceId, 'c');
  assert.equal(h.flush().dialog.error, null);
});

test('关闭正在刷新实例的弹窗后不再读取会话包', async t => {
  let calls = 0;
  const h = renderPreview(async () => { calls++; });
  t.after(h.unmount);
  const pending = h.flow.open('a.zip', async () => 'a');
  h.flow.close();
  await pending;
  assert.equal(calls, 0);
  assert.equal(h.flush().dialog, null);
});
