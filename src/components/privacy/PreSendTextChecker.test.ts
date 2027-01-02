import assert from 'node:assert/strict';
import test from 'node:test';
import { isValidElement, type ReactNode } from 'react';
import { deferred, loadHookModule, settlePromises } from '../../../tests/helpers/reactHookHarness';

interface ElementLike {
  type: unknown;
  props: Record<string, any>;
}

function walkElements(node: ReactNode, out: ElementLike[] = []): ElementLike[] {
  if (node == null || typeof node === 'boolean' || typeof node === 'string' || typeof node === 'number') {
    return out;
  }
  if (Array.isArray(node)) {
    for (const item of node) walkElements(item, out);
    return out;
  }
  if (isValidElement(node)) {
    const el = node as unknown as ElementLike;
    out.push(el);
    walkElements(el.props?.children, out);
  }
  return out;
}

function textContentOf(node: unknown): string {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textContentOf).join('');
  if (isValidElement(node)) {
    return textContentOf((node as unknown as ElementLike).props?.children);
  }
  if (typeof node === 'object' && 'props' in node) {
    return textContentOf((node as ElementLike).props?.children);
  }
  return '';
}

const ICON_STUBS = {
  AlertTriangle: 'icon-alert',
  CheckCircle2: 'icon-ok',
  ClipboardCheck: 'icon-clip-ok',
  Copy: 'icon-copy',
  ShieldAlert: 'icon-shield',
  Sparkles: 'icon-sparkles',
  Trash2: 'icon-trash',
  X: 'icon-x',
};

test('删除这些行并复制：剪贴板拒绝写入时保留输入框原文并明确提示剪贴板仍可能保留原文', async (ctx) => {
  let allowClipboard = false;
  const clipboardWrites: string[] = [];

  const fixture = loadHookModule(
    new URL('./PreSendTextChecker.tsx', import.meta.url),
    { 'lucide-react': ICON_STUBS },
    {
      navigator: {
        clipboard: {
          writeText: async (val: string) => {
            if (!allowClipboard) {
              throw new Error('Clipboard write denied');
            }
            clipboardWrites.push(val);
          },
        },
      },
    },
  );
  ctx.after(fixture.unmount);

  let tree = fixture.render(() => fixture.exports.PreSendTextChecker({}));
  const sampleSecret = [
    'Error: connect ETIMEDOUT',
    'OPENAI_API_KEY=sk-SYNTHETIC0000000000TESTONLY9999',
    'at runTask (src/worker.ts:12:4)',
  ].join('\n');

  const getTextarea = (root: ReactNode) =>
    walkElements(root).find((el) => el.type === 'textarea')!;
  const findButton = (root: ReactNode, label: string) =>
    walkElements(root).find((el) => el.type === 'button' && textContentOf(el).includes(label));

  getTextarea(tree).props.onChange({ target: { value: sampleSecret } });
  tree = fixture.flush();

  const removeAndCopyBtn = findButton(tree, '删除这些行并复制');
  assert.ok(removeAndCopyBtn, 'expected 删除这些行并复制 button');

  // 1. Clipboard rejects write: input MUST remain intact and explicit warning MUST show
  removeAndCopyBtn.props.onClick();
  await settlePromises();
  tree = fixture.flush();

  assert.equal(
    getTextarea(tree).props.value,
    sampleSecret,
    'textarea must retain original input when clipboard write fails',
  );
  assert.equal(clipboardWrites.length, 0);
  const alertEl = walkElements(tree).find((el) => el.props?.role === 'alert');
  assert.ok(alertEl, 'expected explicit role=alert warning on clipboard failure');
  assert.match(textContentOf(alertEl), /未能写入剪贴板/);
  assert.match(textContentOf(alertEl), /剪贴板中可能仍包含未清理的敏感原文/);

  // 2. Retry when clipboard succeeds: writes cleaned text first, then updates textarea and clears alert
  allowClipboard = true;
  findButton(tree, '删除这些行并复制')!.props.onClick();
  await settlePromises();
  tree = fixture.flush();

  const expectedClean = ['Error: connect ETIMEDOUT', 'at runTask (src/worker.ts:12:4)'].join('\n');
  assert.deepEqual(clipboardWrites, [expectedClean]);
  assert.equal(getTextarea(tree).props.value, expectedClean);
  assert.equal(
    walkElements(tree).find((el) => el.props?.role === 'alert'),
    undefined,
    'clipboard error alert should clear after successful copy',
  );
});

test('异步复制尚未完成时用户修改了输入，过期复制回调不得覆盖用户新输入', async (ctx) => {
  const pendingWrite = deferred<void>();

  const fixture = loadHookModule(
    new URL('./PreSendTextChecker.tsx', import.meta.url),
    { 'lucide-react': ICON_STUBS },
    {
      navigator: {
        clipboard: {
          writeText: () => pendingWrite.promise,
        },
      },
    },
  );
  ctx.after(fixture.unmount);

  let tree = fixture.render(() => fixture.exports.PreSendTextChecker({}));
  const getTextarea = (root: ReactNode) =>
    walkElements(root).find((el) => el.type === 'textarea')!;
  const findButton = (root: ReactNode, label: string) =>
    walkElements(root).find((el) => el.type === 'button' && textContentOf(el).includes(label));

  const initialInput = [
    'Error: auth failed',
    'OPENAI_API_KEY=sk-SYNTHETIC0000000000TESTONLY9999',
  ].join('\n');
  getTextarea(tree).props.onChange({ target: { value: initialInput } });
  tree = fixture.flush();

  // Trigger async remove-and-copy (stays pending)
  findButton(tree, '删除这些行并复制')!.props.onClick();

  // User types fresh text before clipboard promise settles
  const newerUserText = 'New stack trace typed by user while clipboard was busy';
  getTextarea(tree).props.onChange({ target: { value: newerUserText } });
  tree = fixture.flush();
  assert.equal(getTextarea(tree).props.value, newerUserText);

  // Now old clipboard promise resolves — must NOT overwrite newerUserText!
  pendingWrite.resolve();
  await settlePromises();
  tree = fixture.flush();
  assert.equal(getTextarea(tree).props.value, newerUserText);
});

test('手动检查区分示例与原文，隐藏复制后提示回到原任务，纯敏感行不复制空字符串', async (ctx) => {
  const writes: string[] = [];
  const fixture = loadHookModule(new URL('./PreSendTextChecker.tsx', import.meta.url),
    { 'lucide-react': ICON_STUBS },
    { navigator: { clipboard: { writeText: async (value: string) => { writes.push(value); } } } });
  ctx.after(fixture.unmount);
  const render = () => fixture.render(() => fixture.exports.PreSendTextChecker({}));
  const edit = (value: string) => walkElements(render()).find((el) => el.type === 'textarea')!
    .props.onChange({ target: { value } });
  const button = (label: string) => walkElements(render()).find((el) =>
    el.type === 'button' && textContentOf(el) === label);
  const secret = 'DB_PASSWORD=SYNTHETIC_SECRET_VALUE_88421';
  edit(secret);
  assert.equal(button('删除这些行并复制')?.props.disabled, true);
  assert.ok(!button('试用示例'), '不能用示例直接覆盖手动输入');
  const report = 'Error 503\n' + secret + '\nat run()';
  edit(report);
  assert.match(textContentOf(render()), /第 2 行/);
  button('隐藏敏感内容并复制')!.props.onClick();
  await settlePromises();
  assert.equal(writes.length, 1);
  assert.ok(!writes[0].includes('88421'));
  assert.match(writes[0], /Error 503/);
  assert.match(textContentOf(render()), /回到原来的对话/);
  assert.equal(walkElements(render()).find((el) => el.type === 'textarea')!.props.value, report);
});
