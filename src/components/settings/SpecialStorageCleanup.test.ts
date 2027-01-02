import test from 'node:test';
import assert from 'node:assert/strict';
import { isValidElement } from 'react';
import { loadHookModule, settlePromises } from '../../../tests/helpers/reactHookHarness';

function setup() {
  const calls: unknown[] = [];
  const service = {
    formatBytes: (v: number) => v + ' B',
    scanOrphanInstances: async () => ({ directories: [
      { path: 'one', platform: 'codex', bytes: 55 },
      { path: 'two', platform: 'claude', bytes: null, sizeError: 'busy' },
    ], skippedClients: ['cursor'] }),
    deleteOrphanInstances: async (paths: string[]) => {
      calls.push(paths);
      return { deleted: ['one'], failed: [{ path: 'two', error: 'busy' }], skippedClients: ['cursor'] };
    },
    scanAcpCache: async () => ({ id: 'receipt', runtimeBytes: 20, totalBytes: 99, activeBytes: 60, recoveryBytes: 19, more: true }),
    clearAcpCache: async (...args: unknown[]) => { calls.push(args); return { bytes: 15, skipped: true }; },
  };
  const fixture = loadHookModule(new URL('./SpecialStorageCleanup.tsx', import.meta.url), {
    '../../services/dataManagerService': service,
  });
  function view() {
    let copy = '';
    const buttons: Record<string, any> = {};
    function walk(n: any): void {
      if (Array.isArray(n)) return n.forEach(walk);
      if (typeof n === 'string' || typeof n === 'number') copy += String(n);
      if (!isValidElement<any>(n)) return;
      if (n.type === 'button') buttons[n.props.children] = n.props;
      walk(n.props.children);
    }
    walk(fixture.render(() => fixture.exports.SpecialStorageCleanup({ enabled: true, onClean: () => {} })));
    return { copy, buttons };
  }
  async function click(label: string) {
    const button = view().buttons[label];
    assert.ok(button && !button.disabled, label);
    button.onClick();
    await settlePromises();
  }
  return { calls, service, view, click, unmount: fixture.unmount };
}
test('闲置目录使用真实返回字段，两次确认前不删，逐项反馈部分失败', async ctx => {
  const s = setup(); ctx.after(s.unmount);
  await s.click('扫描目录');
  assert.match(s.view().copy, /cursor/);
  await s.click('核对目录');
  assert.match(s.view().copy, /one.*two/);
  await s.click('取消');
  assert.equal(s.calls.length, 0);
  await s.click('核对目录');
  await s.click('确认永久删除');
  assert.equal(JSON.stringify(s.calls), '[["one","two"]]');
  assert.match(s.view().copy, /已删除 1.*失败 1.*two.*busy/);
  assert.ok(!s.view().buttons['确认永久删除']);
});
test('ACP 只清预览的运行缓存，实际删除量与跳过状态来自后端', async ctx => {
  const s = setup(); ctx.after(s.unmount);
  await s.click('扫描缓存');
  assert.match(s.view().copy, /20 B/);
  await s.click('核对缓存');
  await s.click('确认清理缓存');
  assert.deepEqual(s.calls, [['receipt', false]]);
  assert.match(s.view().copy, /15 B.*跳过/);
});
test('空扫描和过期预览不可执行，重新占用时不能报告成功', async ctx => {
  const s = setup(); ctx.after(s.unmount);
  s.service.scanOrphanInstances = async () => ({directories: [], skippedClients: []});
  await s.click('扫描目录');
  assert.ok(!s.view().buttons['核对目录']);
  s.service.clearAcpCache = async () => { throw Error('ACP_PREVIEW_EXPIRED'); };
  await s.click('扫描缓存');
  await s.click('核对缓存');
  await s.click('确认清理缓存');
  assert.match(s.view().copy, /重新扫描/);
  assert.ok(!s.view().buttons['核对缓存']);
});
test('全部失败保留每个原因和重新扫描入口', async ctx => {
  const s = setup(); ctx.after(s.unmount);
  s.service.deleteOrphanInstances = async () => ({ deleted: [], skippedClients: [], failed: [
    { path: 'one', error: 'access denied' }, { path: 'two', error: 'in use' },
  ] });
  await s.click('扫描目录');
  await s.click('核对目录');
  await s.click('确认永久删除');
  assert.match(s.view().copy, /已删除 0.*失败 2.*access denied.*in use/);
  assert.ok(s.view().buttons['扫描目录']);
});
