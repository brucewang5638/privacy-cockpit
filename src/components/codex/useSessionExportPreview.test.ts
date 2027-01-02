import assert from 'node:assert/strict';
import test from 'node:test';
import { deferred, loadHookModule } from '../../../tests/helpers/reactHookHarness';

test('预览关闭重开后，过期错误和过期内容都不能替换新会话', async t => {
  const h = loadHookModule(new URL('./useSessionExportPreview.ts', import.meta.url), {
    '../../utils/displayError': { displayError: String },
  });
  t.after(h.unmount);
  const first = deferred<string>();
  const second = deferred<string>();
  const latest = deferred<string>();
  const pending = [first, second, latest];
  const state = h.render(() => h.exports.useSessionExportPreview(() => pending.shift()!.promise));
  const a = state.open(['a']);
  state.close();
  const b = state.open(['b']);
  state.close();
  const c = state.open(['c']);
  second.reject('旧请求错误');
  await b;
  assert.equal(h.flush().dialog.loading, true);
  latest.resolve('c');
  await c;
  first.resolve('a');
  await a;
  assert.equal(h.flush().dialog.preview, 'c');
  assert.equal(h.flush().dialog.previewError, null);
  state.close();
  assert.equal(h.flush().dialog, null);
});
