const test = require('node:test');
const assert = require('node:assert/strict');
const { verifyService } = require('./desktop-startup.cjs');

test('正常启动须核对服务记录与同一 PID 真实监听，不能接受旧记录或外网绑定', () => {
  const app = { pid: 47, port: 19528, enabled: true };
  const record = { pid: 47, ws_port: 19528 };
  const socket = [{ port: 19528, address: '127.0.0.1' }];
  verifyService(app, record, socket);
  for (const invalid of [null, { ...record, pid: 42 }, { ...record, ws_port: 1 }]) {
    assert.throws(() => verifyService(app, invalid, socket));
  }
  for (const sockets of [[], [{ port: 19528, address: '0.0.0.0' }],
    [...socket, { port: 18081, address: '127.0.0.1' }]]) {
    assert.throws(() => verifyService(app, record, sockets));
  }
  const disabled = { ...app, enabled: false };
  verifyService(disabled, null, []);
  assert.throws(() => verifyService(disabled, record, []));
  assert.throws(() => verifyService(disabled, null, socket));
});
