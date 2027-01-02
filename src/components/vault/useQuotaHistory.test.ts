import assert from 'node:assert/strict';
import test from 'node:test';
import { deferred, loadHookModule, settlePromises } from '../../../tests/helpers/reactHookHarness';
import type { QuotaHistory } from '../../services/vault/quotaHistory';

test('切换账号或指标后旧的历史响应不会覆盖，重新读取失败也不会显示上一账号的数据', async () => {
  const requests: ReturnType<typeof deferred<QuotaHistory>>[] = [];
  const h = loadHookModule(new URL('./useQuotaHistory.ts', import.meta.url), {
    '../../services/vault/quotaHistory': { readQuotaHistory: () => {
      const request = deferred<QuotaHistory>();
      requests.push(request);
      return request.promise;
    } },
  });
  const select = (id: string) => h.render(() => h.exports.useQuotaHistory('codex', id, 7, null, 0));
  const state = () => h.flush() as ReturnType<typeof import('./useQuotaHistory').useQuotaHistory>;
  select('A');
  select('B');
  const response = { selected: 'weekly', series: [], points: [] };
  requests[1].resolve(response);
  await settlePromises();
  requests[0].resolve({ ...response, selected: 'short' });
  await settlePromises();
  assert.equal(state().data, response);
  select('C');
  assert.equal(state().data, undefined);
  requests[2].reject(new Error('failed'));
  await settlePromises();
  assert.equal(state().error, true);
  assert.equal(state().data, undefined);
});
