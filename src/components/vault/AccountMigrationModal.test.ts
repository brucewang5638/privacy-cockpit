import assert from 'node:assert/strict';
import test from 'node:test';
import { loadHookModule } from '../../../tests/helpers/reactHookHarness';

test('添加账号的 Esc 仅关闭空闲发现页，使用原关闭逻辑并保留导入和授权草稿', () => {
  let dismiss: (() => void) | undefined;
  let setBusy!: (busy: boolean) => void;
  let closed = 0;
  let cancelled = 0;
  const scan = { invalidate() {}, resetScan() {}, ccFilePath: '' };
  const harness = loadHookModule(new URL('./AccountMigrationModal.tsx', import.meta.url), {
    './VaultDiscoveryStep': { VaultDiscoveryStep: () => null },
    './VaultJsonStep': { VaultJsonStep: () => null },
    './VaultLoginStep': { VaultLoginStep: () => null },
    './VaultImportReport': { VaultImportReport: () => null },
    './useVaultDiscovery': { useVaultDiscovery: (props: { setBusy: typeof setBusy }) => {
      setBusy = props.setBusy;
      return scan;
    } },
    './useVaultOAuthLogin': { useVaultOAuthLogin: () => ({
      resetLogin() {}, cancelActiveOAuth() { cancelled++; },
    }) },
    '../../hooks/useDialogControls': {
      useDialogControls(open: boolean, close: () => void, allowed = true) {
        dismiss = open && allowed ? close : undefined;
        return { tabIndex: -1, role: 'dialog', 'aria-modal': true };
      },
    },
  });
  const props = { open: true, scopeAgent: 'all', platformId: 'codex', onClose: () => { closed++; } };
  const render = () => harness.render(() => harness.exports.AccountMigrationModal(props));
  const modal = render().props.children;
  assert.equal(modal.props.tabIndex, -1);
  assert.ok(dismiss);
  dismiss();
  assert.equal(closed, 1);
  assert.equal(cancelled, 1);
  setBusy(true);
  harness.flush();
  assert.equal(dismiss, undefined);
  setBusy(false);
  scan.ccFilePath = 'fixture.json';
  harness.flush();
  assert.equal(dismiss, undefined);
  scan.ccFilePath = '';
  harness.flush();
  assert.equal(typeof dismiss, 'function');
  harness.render(() => harness.exports.AccountMigrationModal({
    ...props, reauthTarget: { accountId: 'test', platformId: 'codex', label: 'test' },
  }));
  assert.equal(dismiss, undefined);
  harness.unmount();
});
