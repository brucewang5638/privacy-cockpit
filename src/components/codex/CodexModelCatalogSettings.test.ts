import assert from 'node:assert/strict';
import test from 'node:test';
import { Children, isValidElement, type ReactNode } from 'react';
import { loadHookModule, settlePromises } from '../../../tests/helpers/reactHookHarness';

type Button = { children?: ReactNode; onClick(): void; disabled: boolean };

function buttons(node: ReactNode): Button[] {
  if (!isValidElement<Button>(node)) return [];
  if (node.type === 'button') return [node.props];
  return Children.toArray(node.props.children).flatMap(buttons);
}

test('启用模型目录需要确认，取消不写入，保存后采用服务返回值并通知一次', async t => {
  const window = new EventTarget();
  const translate = (key: string) => key;
  let confirm = false;
  let confirmations = 0;
  let changes = 0;
  const writes: unknown[][] = [];
  window.addEventListener('config-updated', () => changes++);
  const config = {
    experimental_model_catalog_available: true,
    experimental_model_catalog_enabled: false,
    experimental_model_catalog_models: [{ id: 'local' }],
    experimental_model_catalog_default_model_id: 'local',
  };
  const h = loadHookModule(new URL('./CodexModelCatalogSettings.tsx', import.meta.url), {
    'react-i18next': { useTranslation: () => ({ t: translate }) },
    'lucide-react': { Zap: () => null },
    '@tauri-apps/plugin-dialog': { confirm: async () => { confirmations++; return confirm; } },
    '../../services/codexService': {
      getCodexQuickConfig: async () => config,
      saveCodexModelCatalog: async (...args: unknown[]) => {
        writes.push(args);
        return { ...config, experimental_model_catalog_enabled: args[0],
          experimental_model_catalog_default_model_id: null };
      },
    },
    '../../utils/codexExperimentalModel': {},
    './CodexExperimentalModelEditor': { CodexExperimentalModelEditor: () => null },
  }, { window, Event });
  t.after(h.unmount);
  const first = h.render(h.exports.CodexModelCatalogSettings);
  assert.equal(buttons(first)[0].disabled, true);
  await settlePromises();
  const toggle = async () => {
    const button = buttons(h.flush())[0];
    assert.equal(button.disabled, false);
    button.onClick();
    await settlePromises();
  };
  await toggle();
  assert.equal(writes.length, 0);
  assert.equal(changes, 0);
  confirm = true;
  await toggle();
  assert.deepEqual(writes, [[true, config.experimental_model_catalog_models, 'local']]);
  assert.equal(changes, 1);
  assert.equal(buttons(h.flush())[0].children, 'codex.modelManagement.disable');
  await toggle();
  assert.equal(confirmations, 2);
  assert.deepEqual(writes[1], [false, config.experimental_model_catalog_models, null]);
  assert.equal(changes, 2);
});
