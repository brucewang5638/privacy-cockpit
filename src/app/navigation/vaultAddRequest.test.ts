import assert from 'node:assert/strict';
import test from 'node:test';
import { requestOpenVaultAddModal, subscribeVaultAddModal } from './vaultAddRequest';

test('账号页延迟挂载时仅消费一次添加请求，卸载后不再接收事件', t => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { value: new EventTarget(), configurable: true });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'window', original);
    else Reflect.deleteProperty(globalThis, 'window');
  });

  let opened = 0;
  requestOpenVaultAddModal();
  requestOpenVaultAddModal();
  const unsubscribe = subscribeVaultAddModal(() => { opened++; });
  assert.equal(opened, 1);
  requestOpenVaultAddModal();
  assert.equal(opened, 2);
  unsubscribe();
  const dispose = subscribeVaultAddModal(() => { opened++; });
  assert.equal(opened, 2);
  dispose();
  requestOpenVaultAddModal();
  assert.equal(opened, 2);
  subscribeVaultAddModal(() => { opened++; })();
  assert.equal(opened, 3);
});
