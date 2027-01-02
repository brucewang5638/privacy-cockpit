import assert from 'node:assert/strict';
import test from 'node:test';
import { Children, isValidElement, type ReactNode } from 'react';
import { loadHookModule, settlePromises } from '../../../tests/helpers/reactHookHarness';

type Control = { children?: ReactNode; onClick(): void; onChange(event: unknown): void; disabled: boolean };
function controls(node: ReactNode, tag: string): Control[] {
  if (!isValidElement<Control>(node)) return [];
  if (node.type === tag) return [node.props];
  return Children.toArray(node.props.children).flatMap(child => controls(child, tag));
}

test('用户可就地调整配额提醒，保存失败后保留草稿，成功后可撤销', async t => {
  const original = { enabled: true, primary: '25' };
  const patches: unknown[] = [];
  let fail = true;
  const h = loadHookModule(new URL('./QuotaAlertSettingsDialog.tsx', import.meta.url), {
    '../../hooks/useDialogControls': { useDialogControls: () => ({}) },
    'lucide-react': { X: () => null },
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key }) },
    '../../utils/displayError': { displayError: String },
    '../../services/quotaAlertSettings': {
      readQuotaPreferences: async () => original,
      validThreshold: (value: string) => Number(value) <= 100,
      saveQuotaPreferences: async (platform: string, _before: unknown, after: object) => {
        assert.equal(platform, 'claude');
        if (fail) throw new Error('保存失败');
        patches.push({ ...after });
      },
    },
  });
  t.after(h.unmount);
  h.render(() => h.exports.QuotaAlertSettingsDialog({ platform: 'claude', label: 'Claude', onClose() {} }));
  await settlePromises();
  const button = (key: string) => controls(h.flush(), 'button').find(item => item.children === key)!;
  const change = (value: string) => controls(h.flush(), 'input')[1].onChange({ target: { value } });
  change('101');
  assert.equal(button('common.save').disabled, true);
  change('42');
  button('common.save').onClick();
  await settlePromises();
  assert.equal(button('common.save').disabled, false);
  fail = false;
  button('common.save').onClick();
  await settlePromises();
  button('common.undo').onClick();
  await settlePromises();
  assert.deepEqual(patches, [{ enabled: true, primary: '42' }, original]);
});
