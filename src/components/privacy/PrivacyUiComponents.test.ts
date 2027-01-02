import assert from 'node:assert/strict';
import test from 'node:test';
import { Children, isValidElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { loadHookModule } from '../../../tests/helpers/reactHookHarness';
import { maskAccountLabel } from '../../utils/privacy';

function findElement(
  node: ReactNode,
  predicate: (el: { type: unknown; props: Record<string, any> }) => boolean,
): { type: unknown; props: Record<string, any> } | undefined {
  if (!isValidElement<Record<string, any>>(node)) return;
  if (predicate(node)) return node;
  for (const child of Children.toArray(node.props.children)) {
    const found = findElement(child, predicate);
    if (found) return found;
  }
}

test('LeakRemediationModal renders secret warning and hides when closed', () => {
  const harness = loadHookModule(
    new URL('./LeakRemediationModal.tsx', import.meta.url),
    {},
    { window: new EventTarget() },
  );
  const { LeakRemediationModal } = harness.exports;

  const closed = renderToStaticMarkup(
    harness.render(() => LeakRemediationModal({
      open: false,
      onClose: () => {},
      onOpenTextChecker: () => {},
      onOpenScenario: () => {},
      onOpenTab: () => {},
    })),
  );
  assert.equal(closed, '');

  const openHtml = renderToStaticMarkup(
    harness.render(() => LeakRemediationModal({
      open: true,
      onClose: () => {},
      onOpenTextChecker: () => {},
      onOpenScenario: () => {},
      onOpenTab: () => {},
    })),
  );
  assert.match(openHtml, /role="dialog"/);
  assert.match(openHtml, /不要把真实密钥粘贴到这里核对/);
  assert.match(openHtml, /删除聊天记录无法让已泄露的密钥失效/);
});

test('PrivacyChangePreview displays 4-item reversibility guarantee and stale warning', () => {
  const harness = loadHookModule(new URL('./PrivacyChangePreview.tsx', import.meta.url), {});
  const { PrivacyChangePreview } = harness.exports;

  const html = renderToStaticMarkup(
    harness.render(() => PrivacyChangePreview({
      plan: {
        planId: 'p1',
        headline: '将更新 1 项配置',
        scopeWarning: '仅影响 Codex',
        targets: [
          {
            targetId: 't1',
            title: '关闭遥测',
            summary: '写入 analytics.enabled = false',
            scopeNote: 'Codex',
            filePath: '~/.codex/config.toml',
            actionKind: 'merge_update',
            selectedDefault: true,
            preservedItems: ['保留原有模型设置'],
            diffPreview: ['- analytics = true', '+ analytics = false'],
          },
          {
            targetId: 't2',
            title: '受阻目标',
            summary: '无法写入',
            blockedReason: '文件解析失败',
            scopeNote: 'Claude',
            filePath: '~/.claude/settings.json',
            actionKind: 'blocked',
            selectedDefault: false,
            preservedItems: [],
            diffPreview: [],
          },
        ],
      },
      stale: false,
      applying: false,
      onCancel: () => {},
      onRegenerate: () => {},
      onConfirmApply: () => {},
    })),
  );

  assert.match(html, /应用前确认：影响范围与恢复条件/);
  assert.match(html, /修改什么：/);
  assert.match(html, /不受影响：/);
  assert.match(html, /能否恢复：/);
  assert.match(html, /恢复条件：/);
  assert.match(html, /文件解析失败/);

  const staleHtml = renderToStaticMarkup(
    harness.render(() => PrivacyChangePreview({
      plan: { planId: 'p1', headline: '旧预览', scopeWarning: '', targets: [] },
      stale: true,
      applying: false,
      onCancel: () => {},
      onRegenerate: () => {},
      onConfirmApply: () => {},
    })),
  );
  assert.match(staleHtml, /此预览已过期/);
  assert.match(staleHtml, /重新生成预览/);
});

test('SwitchPreflightDialog renders 5-item checklist with masked target label', () => {
  const harness = loadHookModule(new URL('../vault/SwitchPreflightDialog.tsx', import.meta.url), {
    '../../presentation/platformPlanBadge': { platformPlanBadgeClasses: () => 'plan-badge' },
  });
  const { SwitchPreflightDialog } = harness.exports;

  const html = renderToStaticMarkup(
    harness.render(() => SwitchPreflightDialog({
      plan: {
        platformLabel: 'Codex',
        targetAccount: { platformId: 'codex', planBadge: 'Plus' },
        maskedTargetLabel: 'de***1@e***e.invalid',
        unconfirmedCount: 1,
        boundaryNote: '不会修改历史会话正文',
        checks: [
          { id: '1', title: '目标账号', summary: '已确认', detail: 'ok', status: 'ok' },
          { id: '2', title: '出口网络', summary: '未实测', detail: 'warn', status: 'warn' },
          { id: '3', title: '发送前检查', summary: '未知', detail: 'unknown', status: 'unknown' },
        ],
      },
      onCancel: () => {},
      onConfirm: () => {},
    })),
  );
  assert.match(html, /核对 5 项/);
  assert.match(html, /Plus/);
  assert.match(html, /de\*\*\*1@e\*\*\*e\.invalid/);
  assert.match(html, /1 项暂无法确认/);
  assert.match(html, /不会修改历史会话正文/);
});

test('AccountDetailDrawer masks email by default and toggles full label on click', () => {
  const harness = loadHookModule(
    new URL('../vault/AccountDetailDrawer.tsx', import.meta.url),
    {
      './QuotaHistoryPanel': { QuotaHistoryPanel: () => null },
      '../../utils/displayError': { displayError: (e: unknown) => String(e) },
      '../../presentation/platformPlanBadge': { platformPlanBadgeClasses: () => 'plan-badge' },
    },
  );
  const { AccountDetailDrawer } = harness.exports;
  const account = {
    id: 'acc-1',
    platformId: 'codex',
    label: 'alice.synthetic@example.invalid',
    active: true,
    authStatus: 'ok',
    resourceStatus: 'healthy',
    syncStatus: 'ok',
    capabilities: { label: 'Codex', supportsTags: true, supportsNotes: true, supportsWarmup: false },
    extras: { tags: ['work'], note: 'demo', detailFields: [] },
    provenance: { addedSource: 'manual' },
    alerts: [],
    quotaMetrics: [],
  };

  const renderDrawer = () => AccountDetailDrawer({
    account,
    maskText: maskAccountLabel,
    onClose: () => {},
    onSwitch: () => {},
    onRefresh: () => {},
    onRefreshSubscription: () => {},
    onOpenPrivacy: () => {},
    onDelete: () => {},
    onSaveTags: async () => {},
    onSaveNote: async () => {},
  });

  const tree = harness.render(renderDrawer);
  const initialHtml = renderToStaticMarkup(tree);
  assert.doesNotMatch(initialHtml, /alice\.synthetic@example\.invalid/);
  assert.match(initialHtml, /al\*\*\*c@e\*\*\*e\.invalid/);

  const emailBtn = findElement(tree, (el) => el.props.className === 'ss-drawer-email-btn');
  assert.ok(emailBtn);
  emailBtn.props.onClick();
  const revealedHtml = renderToStaticMarkup(harness.flush());
  assert.match(revealedHtml, /alice\.synthetic@example\.invalid/);
});
