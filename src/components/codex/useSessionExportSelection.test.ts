import assert from 'node:assert/strict';
import test from 'node:test';
import { loadHookModule } from '../../../tests/helpers/reactHookHarness.ts';

test('会话导出按预览顺序计算选择、移除、筛选和重置后的实际范围', t => {
  const translate = (key: string) => key;
  const h = loadHookModule(new URL('./useSessionExportSelection.ts', import.meta.url), {
    'react-i18next': { useTranslation: () => ({ t: translate }) },
  });
  t.after(h.unmount);
  const preview = { items: ['a', 'b', 'c'].map((sessionId, i) => ({
    sessionId, sizeBytes: i + 1, sourceInstanceId: i === 0 ? 'x' : 'y',
  })) };
  let view = h.render(() => h.exports.useSessionExportSelection(preview));
  view.selectPreview(preview);
  view = h.flush();
  assert.equal(view.exportSelectedSizeBytes, 6);
  view.setExportSourceFilter('x');
  view.removeExportItems([preview.items[0]]);
  view = h.flush();
  assert.equal(view.exportSourceFilter, 'all');
  assert.deepEqual([...view.exportableSessionIds], ['b', 'c']);
  view.restoreRemovedExportItems();
  view.setExportSourceFilter('y');
  view.toggleExportSession('c');
  view = h.flush();
  assert.equal(view.exportAvailableSizeBytes, 6);
  assert.equal(view.exportSelectedSizeBytes, 2);
  view.keepFilteredExportItems();
  view = h.flush();
  assert.deepEqual([...view.exportableSessionIds], ['b', 'c']);
  view.resetExportModalSelection();
  view = h.flush();
  assert.equal(view.exportableSessionIds.length, 0);
  assert.equal(view.exportAvailableItems.length, 3);
});
