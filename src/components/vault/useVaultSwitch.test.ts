import assert from 'node:assert/strict';
import test from 'node:test';
import { deferred, loadHookModule } from '../../../tests/helpers/reactHookHarness';
import type { UnifiedVaultAccount } from '../../services/vault/vaultTypes';
import * as preflight from '../../services/vault/switchPreflightModel';
import * as feedback from '../../services/vault/switchUiFeedback';

test('没有身份探测的平台也要核对五项，取消不写入，重复确认只切换一次', async () => {
  const done = deferred<void>();
  const events: string[] = [];
  const item = { id: 'test', platformId: 'cursor', label: 'switch@example.invalid' } as UnifiedVaultAccount;
  const h = loadHookModule(new URL('./useVaultSwitch.ts', import.meta.url), {
    '../../services/vault/switchPreflightModel': preflight,
    '../../services/vault/switchUiFeedback': feedback,
    '../../services/vault/vaultClientRestartService': { supportsClientRestart: () => true },
    '../../utils/displayError': { displayError: String },
  });
  h.render(() => h.exports.useVaultSwitch({
    items: [item], activeStates: {}, labelFor: () => 'Cursor', setNotice() {},
    switchTo: async () => { events.push('switch'); await done.promise; return { accountStatus: 'confirmed', message: '' }; },
    refreshFingerprints: async () => { events.push('refresh'); },
  }));
  const state = () => h.flush() as ReturnType<typeof import('./useVaultSwitch').useVaultSwitch>;
  state().requestSwitchAccount(item);
  assert.equal(state().preflightPlan?.checks.length, 5);
  state().cancelSwitch();
  await state().confirmSwitch();
  assert.deepEqual(events, []);
  state().requestSwitchAccount(item);
  const confirm = state().confirmSwitch;
  const first = confirm();
  const second = confirm();
  done.resolve();
  await Promise.all([first, second]);
  assert.deepEqual(events, ['switch', 'refresh']);
  assert.ok(state().switchBanner);
});

test('Claude 核对目标固定到 Code，弹框期间同 ID 被换成 Desktop 时拒绝写入', async () => {
  const item = { id: 'same', platformId: 'claude_manager', claudeClient: 'claude_code', label: 'same@example.test' } as UnifiedVaultAccount;
  const events: string[] = [];
  const items = [item];
  const h = loadHookModule(new URL('./useVaultSwitch.ts', import.meta.url), {
    '../../services/vault/switchPreflightModel': preflight,
    '../../services/vault/switchUiFeedback': feedback,
    '../../services/vault/vaultClientRestartService': { supportsClientRestart: () => false },
    '../../utils/displayError': { displayError: String },
  });
  h.render(() => h.exports.useVaultSwitch({
    items, activeStates: { claude_code: { runtimeClient: { status: 'read_error' } } },
    labelFor: () => 'Claude', setNotice: (notice: { text: string }) => events.push(notice.text),
    switchTo: async () => events.push('switch'),
  }));
  const state = () => h.flush() as ReturnType<typeof import('./useVaultSwitch').useVaultSwitch>;
  state().requestSwitchAccount(item);
  assert.equal(state().preflightPlan?.platformLabel, 'Claude Code');
  assert.equal(state().preflightPlan?.checks[0].status, 'warn');
  assert.match(state().preflightPlan?.boundaryNote ?? '', /不切换 Claude Desktop/);
  items[0] = { ...item, claudeClient: 'claude_desktop' };
  await state().confirmSwitch();
  assert.equal(events.length, 1);
  assert.match(events[0], /重新选择/);
});
