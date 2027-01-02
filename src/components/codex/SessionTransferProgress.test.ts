import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { loadHookModule } from '../../../tests/helpers/reactHookHarness';

function progressView() {
  return loadHookModule(new URL('./SessionTransferProgress.tsx', import.meta.url), {
    'react-i18next': {
      useTranslation: () => ({
        t: (_: string, value: string | { defaultValue: string }) =>
          typeof value === 'string' ? value : value.defaultValue,
      }),
    },
    '../../hooks/useDialogControls': {
      useDialogControls: (_: boolean, _close: unknown, escape: boolean) => ({
        role: 'dialog', 'data-escape': String(escape),
      }),
    },
  });
}

test('运行中的导入弹窗保留当前会话名称和最小化操作，进度不超出范围', t => {
  const view = progressView();
  t.after(view.unmount);
  const task = {
    operation: 'import', status: 'running',
    progress: { phase: 'write', currentLabel: '会话 A', current: 4, total: 4, percent: 101 },
  };
  const html = renderToStaticMarkup(view.render(() =>
    view.exports.SessionTransferDialog({ task, onClose() {} })));
  assert.match(html, /正在写入目标实例/);
  assert.match(html, /会话 A/);
  assert.match(html, /width:100%/);
  assert.match(html, /aria-label="最小化"/);
  assert.match(html, /data-escape="false"/);
});

test('任务结束后支持关闭和清除，失败内容仍能在弹窗中查看', t => {
  const view = progressView();
  t.after(view.unmount);
  const task = {
    operation: 'export', status: 'error', error: '导出失败',
    progress: { phase: 'collect', current: 1, total: 4, percent: 25 },
  };
  const modal = renderToStaticMarkup(view.render(() =>
    view.exports.SessionTransferDialog({ task, onClose() {} })));
  assert.match(modal, /导出失败/);
  assert.match(modal, /aria-label="关闭"/);
  assert.match(modal, /data-escape="true"/);
  const summary = renderToStaticMarkup(view.render(() =>
    view.exports.SessionTransferSummary({ task, onClose() {}, onReopen() {} })));
  assert.match(summary, /任务失败/);
  assert.match(summary, /查看进度/);
  assert.match(summary, /清除/);
});
