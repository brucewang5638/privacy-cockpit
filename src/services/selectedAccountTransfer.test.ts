import test from 'node:test';
import assert from 'node:assert/strict';
import { createTransport, openTransport, restoreTransport, type TransferIO } from './selectedAccountTransfer';

const password = 'testing-only-long-pass';
const record = '[{"id":"one","api_key":"test-only","user_id":9007199254740993,"tags":["one"],"notes":"test"}]';
const account = { id: 'one', label: 'Example', platformId: 'codex' as const };
const settings = { networkPolicy: 'dedicated_egress' as const, useCustomProxy: true, proxyUrl: 'http://example.invalid:1234', telemetryBlocked: true };
function fixture() {
  const writes: string[] = [];
  const io: TransferIO = {
    exportOne: async (platform, id) => {
      assert.equal(platform, 'codex');
      if (id === 'target-id') return record.replace('"id":"one"', '"id":"target-id"');
      assert.equal(id, 'one');
      return record;
    },
    settingsFor: () => settings,
    importOne: async (_platform, raw) => { writes.push(raw); return 'target-id'; },
    restoreSettings: async (_platform, id, _label, policy) => {
      assert.deepEqual(policy, settings);
      writes.push(id);
    },
  };
  return { io, writes };
}
test('选中账号加密包逐条恢复，保留超大整数、标签和备注，按目标电脑的新 ID 写入账号配置', async () => {
  const { io, writes } = fixture();
  const encrypted = await createTransport([account, account], password, io);
  for (const secret of ['test-only', 'example.invalid', 'Example', password]) assert.ok(!encrypted.includes(secret));
  const preview = await openTransport(encrypted, password);
  assert.equal(preview.length, 1);
  assert.equal(writes.length, 0);
  assert.deepEqual(await restoreTransport(preview, io), { imported: 1, warnings: [] });
  assert.deepEqual(writes, [record, 'target-id']);
});
test('错误口令、文件篡改和不完整选择均不写入，禁止混入未选账号', async () => {
  const { io, writes } = fixture();
  const encrypted = await createTransport([account], password, io);
  await assert.rejects(openTransport(encrypted, password + 'x'));
  const data = JSON.parse(encrypted);
  data.payload = data.payload.slice(0, -8) + 'AAAAAAAA';
  await assert.rejects(openTransport(JSON.stringify(data), password));
  for (const raw of ['[]', '[{"id":"two"}]', '[{},{}]']) {
    await assert.rejects(createTransport([account], password, { ...io, exportOne: async () => raw }));
  }
  assert.deepEqual(writes, []);
});
test('导入失败时不套用设置，配置写入失败时单独报告已落盘账号', async () => {
  const { io, writes } = fixture();
  const preview = await openTransport(await createTransport([account], password, io), password);
  const failed = await restoreTransport(preview, { ...io, importOne: async () => { throw Error('private'); } });
  assert.equal(failed.imported, 0);
  assert.equal(failed.warnings.length, 1);
  assert.ok(!failed.warnings.join().includes('private'));
  assert.deepEqual(writes, []);
  const partial = await restoreTransport(preview, { ...io, restoreSettings: async () => { throw Error('offline'); } });
  assert.equal(partial.imported, 1);
  assert.equal(partial.warnings.length, 1);
});

test('导入器重建 ID 后，标签与备注恢复到返回的账号，失败须明确报告', async () => {
  const { io } = fixture();
  const item = { ...account, extras: { tags: ['alpha', '用户'], note: '保持备注' } };
  const preview = await openTransport(await createTransport([item], password, io), password);
  const restored: unknown[] = [];
  const result = await restoreTransport(preview, { ...io, restoreMetadata: async (...args) => { restored.push(args); } });
  assert.deepEqual(restored, [['codex', 'target-id', { tags: ['one'], note: 'test' }]]);
  assert.deepEqual(result.warnings, []);
  const partial = await restoreTransport(preview, { ...io, restoreMetadata: async () => { throw Error(); } });
  assert.equal(partial.imported, 1);
  assert.match(partial.warnings.join(), /标签或备注/);
});

test('按目标 ID 复读落盘结果，平台静默漏写、写到其他账号都要提示', async () => {
  const { io } = fixture();
  const preview = await openTransport(await createTransport([
    { ...account, extras: { tags: [], note: '' } },
  ], password, io), password);
  for (const raw of ['[{"id":"target-id","user_id":9007199254740993,"tags":["one"]}]', record, '[]']) {
    const result = await restoreTransport(preview, {
      ...io, restoreMetadata: async () => {}, exportOne: async () => raw,
    });
    const validTarget = raw.includes('target-id');
    assert.equal(result.imported, validTarget ? 1 : 0);
    assert.match(result.warnings.join(), validTarget ? /标签或备注/ : /身份/);
  }
});

test('多选导入合并到同一目标账号时提示冲突，避免再次覆盖标签和配置', async () => {
  const { io, writes } = fixture();
  const all = await createTransport([account, { ...account, id: 'two', label: 'Second' }], password, {
    ...io, exportOne: async (_, id) => JSON.stringify([{ id }]),
  });
  const result = await restoreTransport(await openTransport(all, password), io);
  assert.equal(result.imported, 1);
  assert.match(result.warnings.join(), /合并/);
  assert.equal(writes.filter(item => item === 'target-id').length, 1);
});

test('界面遗留的含密码代理地址和掩码均不能冒充可迁移配置', async () => {
  const { io } = fixture();
  for (const proxyUrl of ['http://secret:pass@example.invalid', 'https://••••:••••@example.invalid']) {
    await assert.rejects(createTransport([account], password, {
      ...io, settingsFor: () => ({ ...settings, proxyUrl }),
    }));
  }
});

test('Zed 仅迁移所选记录，剔除源电脑当前账号指针并保留长整数', async () => {
  const { io } = fixture();
  const source = '{"version":"1.0","current_account_id":"unselected","accounts":' + record + '}';
  const preview = await openTransport(await createTransport([{ ...account, platformId: 'zed' }], password, {
    ...io, exportOne: async () => source,
  }), password);
  assert.equal(preview[0].raw, record);
  await assert.rejects(restoreTransport([{ ...preview[0], raw: source }], io));
});

test('跨机复核忽略目标 ID 和额度时间，仅报告被平台丢弃的可迁移配置，不显示密钥', async () => {
  const { io } = fixture();
  const source = { id: 'one', email: 'a@example.invalid', api_provider_name: 'test',
    openai_api_key: 'TEST-SENSITIVE', api_model_catalog: [{ name: 'first', enabled: true }],
    api_supports_vision: false, last_used: 120 };
  const preview = await openTransport(await createTransport([account], password, {
    ...io, exportOne: async () => JSON.stringify([source]),
  }), password);
  const restore = (patch: object) => restoreTransport(preview, {
    ...io, exportOne: async () => JSON.stringify([{ ...source, ...patch, id: 'target-id', last_used: 500 }]),
  });
  assert.deepEqual((await restore({api_model_catalog: [{enabled: true, name: 'first'}]})).warnings, []);
  for (const patch of [{ api_model_catalog: [] }, { openai_api_key: 'changed' }, { api_supports_vision: true }]) {
    const { warnings } = await restore(patch);
    assert.match(warnings.join(), /配置|凭据/);
    assert.doesNotMatch(warnings.join(), /TEST-SENSITIVE|changed/);
  }
});

test('平台返回了其他账号的 ID 时拒绝向该账号写入标签和策略', async () => {
  const { io, writes } = fixture();
  const source = { ...account, extras: {tags: [], note: ''} };
  const preview = await openTransport(await createTransport([source], password, {
    ...io, exportOne: async () => '[{"id":"one","email":"a@example.invalid"}]',
  }), password);
  const result = await restoreTransport(preview, {
    ...io, exportOne: async () => '[{"id":"target-id","email":"b@example.invalid"}]',
    restoreMetadata: async () => { writes.push('metadata'); },
  });
  assert.equal(result.imported, 0);
  assert.match(result.warnings.join(), /身份/);
  assert.equal(writes.length, 1);
});

test('导入器无返回凭据时不把同一邮箱的另一组织认成已恢复', async () => {
  const { io, writes } = fixture();
  const preview = await openTransport(await createTransport([account], password, {
    ...io, exportOne: async () => '[{"id":"one","email":"a@example.invalid","organization_id":"org1"}]',
  }), password);
  const result = await restoreTransport(preview, {
    ...io, exportOne: async () => '[{"id":"target-id","email":"a@example.invalid","organization_id":"org2"}]',
  });
  assert.equal(result.imported, 0);
  assert.equal(writes.length, 1);
});

test('选中包仅携带本账号的分组名称，跨电脑按新 ID 合并且不改其他组成员', async () => {
  const { io } = fixture();
  const source = { ...io, groupsFor: async () => ['项目 A'] };
  const preview = await openTransport(await createTransport([account], password, source), password);
  const membership: Record<string, string[]> = { '项目 A': ['existing'] };
  const result = await restoreTransport(preview, {
    ...io,
    restoreGroups: async (_platform, id, groups) => {
      for (const name of groups) membership[name].push(id);
    },
  });
  assert.deepEqual(membership, { '项目 A': ['existing', 'target-id'] });
  assert.deepEqual(result.warnings, []);
  const failure = await restoreTransport(preview, { ...io, restoreGroups: async () => { throw Error('path'); } });
  assert.match(failure.warnings.join(), /分组/);
  assert.doesNotMatch(failure.warnings.join(), /path/);
});
