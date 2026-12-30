import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import postcss from 'postcss';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  Badge,
  Button,
  Checkbox,
  EmptyState,
  FilterChip,
  Notice,
  SearchInput,
  SegmentedControl,
  ToggleSwitch,
} from './index';
import { Drawer, Modal } from './Modal';

function read(relPath: string): string {
  return readFileSync(new URL(relPath, import.meta.url), 'utf8');
}

test('privacy-theme.css defines unified --dt-* tokens for dark and daytime polarities', () => {
  const sheet = postcss.parse(read('../../styles/privacy-theme.css'));
  const rootProps: Record<string, string> = {};
  const dayProps: Record<string, string> = {};

  sheet.walkRules((rule) => {
    if (rule.parent !== sheet) return;
    if (rule.selectors.includes(':root')) {
      rule.walkDecls((decl) => {
        rootProps[decl.prop] = decl.value;
      });
    }
    if (rule.selectors.includes('html[data-period="dawn"]')) {
      rule.walkDecls((decl) => {
        dayProps[decl.prop] = decl.value;
      });
    }
  });

  const requiredRootTokens = [
    '--dt-text-2xs',
    '--dt-text-xs',
    '--dt-text-sm',
    '--dt-text-base',
    '--dt-text-md',
    '--dt-text-lg',
    '--dt-text-xl',
    '--dt-radius-xs',
    '--dt-radius-sm',
    '--dt-radius-md',
    '--dt-radius-lg',
    '--dt-radius-pill',
    '--dt-control-height',
    '--dt-control-height-sm',
    '--dt-control-radius',
    '--dt-backdrop',
    '--dt-shadow-sm',
    '--dt-shadow-md',
    '--dt-shadow-lg',
    '--dt-info',
    '--dt-info-bg',
    '--dt-teal',
    '--dt-teal-bg',
    '--dt-purple',
    '--dt-purple-bg',
    '--dt-ok',
    '--dt-warn',
    '--dt-err',
  ];
  for (const token of requiredRootTokens) {
    assert.ok(rootProps[token], `Missing root token ${token}`);
  }

  for (const token of ['--dt-info', '--dt-teal', '--dt-purple', '--dt-shadow-md', '--dt-shadow-lg']) {
    assert.ok(dayProps[token], `Missing daytime polarity token ${token}`);
  }
});

test('active page stylesheets avoid hardcoded status hexes and broken --dt-font-mono references', () => {
  const pageCssFiles = [
    '../../pages/SongsongHomePage.css',
    '../../pages/SongsongAccountVaultPage.css',
    '../../pages/PrivacyShieldPage.css',
    '../../pages/ExtensionsHubPage.css',
    '../../pages/DataManagerPage.css',
    '../../pages/AgentProfileInsightsPage.css',
    '../../pages/SongsongSettingsPage.css',
    '../privacy/PreSendTextChecker.css',
  ];
  const forbiddenHex = /#(?:3b82f6|2563eb|ef4444|dc2626|22c55e|16a34a|10b981|059669|f59e0b|d97706|8b5cf6|7c3aed|9470d8|06b6d4|0891b2|6366f1|4f46e5|dc6262|e4ae52)\b/i;

  for (const file of pageCssFiles) {
    const css = read(file);
    assert.doesNotMatch(css, /--dt-font-mono\b/, `${file} uses --dt-font-mono instead of --dt-mono`);
    assert.doesNotMatch(css, forbiddenHex, `${file} contains hardcoded status hex color`);
  }
});

test('active pages and global dialogs use unified dt-* button and modal classes', () => {
  const tsxFiles = [
    '../GlobalModal.tsx',
    '../UpdateNotification.tsx',
    '../../pages/SongsongHomePage.tsx',
    '../../pages/SongsongAccountVaultPage.tsx',
    '../../pages/PrivacyShieldPage.tsx',
    '../../pages/ExtensionsHubPage.tsx',
    '../../pages/DataManagerPage.tsx',
    '../../pages/AgentProfileInsightsPage.tsx',
    '../../pages/SongsongSettingsPage.tsx',
    '../vault/AccountDetailDrawer.tsx',
    '../vault/AccountMigrationModal.tsx',
    '../extensions/ExtensionDetailDrawer.tsx',
    '../extensions/ExtensionModals.tsx',
  ];

  for (const file of tsxFiles) {
    const src = read(file);
    assert.doesNotMatch(
      src,
      /(?<![-\w])btn-(?:primary|secondary|danger|outline)\b/,
      `${file} still uses legacy btn-* class`,
    );
    assert.doesNotMatch(src, /ss-vault-(?:backdrop|modal)\b/, `${file} still uses ss-vault-backdrop/modal`);
    assert.doesNotMatch(src, /\bex-checkbox\b/, `${file} still uses ex-checkbox`);
  }
});

test('SingleSelectDropdown and SessionNavigator share the flat dt-* control style', () => {
  const dropdownCss = read('../SingleSelectDropdown.css');
  assert.match(dropdownCss, /--dt-control-height/);
  assert.match(dropdownCss, /--dt-control-radius/);
  assert.doesNotMatch(dropdownCss, /min-height:\s*46px/);
  assert.doesNotMatch(dropdownCss, /border-radius:\s*14px/);
  assert.doesNotMatch(dropdownCss, /rgba\(255,\s*255,\s*255,\s*0\.98\)/);

  const navSrc = read('../workspace/features/SessionNavigator.tsx');
  assert.match(navSrc, /className="dt-btn"/);
  assert.match(navSrc, /variant="compact"/);
});

test('UI primitives render canonical dt-* classes and ARIA semantics', () => {
  const btn = renderToStaticMarkup(
    createElement(Button, { variant: 'primary', danger: true, size: 'sm' }, '删除'),
  );
  assert.match(btn, /type="button"/);
  assert.match(btn, /class="dt-btn-primary dt-btn-sm dt-danger"/);

  const search = renderToStaticMarkup(
    createElement(SearchInput, { value: 'codex', onChange: () => {}, placeholder: '搜索平台' }),
  );
  assert.match(search, /class="dt-search"/);
  assert.match(search, /type="search"/);
  assert.match(search, /aria-label="清空搜索"/);

  const checkbox = renderToStaticMarkup(createElement(Checkbox, { checked: true, onChange: () => {} }));
  assert.match(checkbox, /type="checkbox"/);
  assert.match(checkbox, /class="dt-checkbox"/);

  const toggle = renderToStaticMarkup(
    createElement(ToggleSwitch, { checked: true, onChange: () => {}, 'aria-label': '自动检查' }),
  );
  assert.match(toggle, /role="switch"/);
  assert.match(toggle, /aria-checked="true"/);
  assert.match(toggle, /class="dt-switch"/);

  const badge = renderToStaticMarkup(createElement(Badge, { tone: 'info', pill: true, children: '运行中' }));
  assert.match(badge, /class="dt-badge is-pill is-info"/);

  const chip = renderToStaticMarkup(createElement(FilterChip, { active: true }, '全部'));
  assert.match(chip, /class="dt-chip is-active"/);
  assert.match(chip, /aria-pressed="true"/);

  const seg = renderToStaticMarkup(
    createElement(SegmentedControl, {
      options: [
        { value: 'a', label: '全部' },
        { value: 'b', label: '仅异常' },
      ],
      value: 'a',
      onChange: () => {},
      ariaLabel: '筛选',
    }),
  );
  assert.match(seg, /class="dt-segmented"/);
  assert.match(seg, /class="dt-seg-btn is-active"/);

  const notice = renderToStaticMarkup(
    createElement(Notice, { tone: 'error', variant: 'callout', children: '操作失败' }),
  );
  assert.match(notice, /role="alert"/);
  assert.match(notice, /class="dt-callout is-err"/);

  const empty = renderToStaticMarkup(
    createElement(EmptyState, { title: '暂无数据', description: '请先添加账号', inline: true }),
  );
  assert.match(empty, /class="dt-empty is-inline"/);

  const modal = renderToStaticMarkup(
    createElement(Modal, { open: true, title: '确认操作', size: 'sm', onClose: () => {}, children: '内容' }),
  );
  assert.match(modal, /class="dt-modal-backdrop"/);
  assert.match(modal, /class="dt-modal is-sm"/);
  assert.match(modal, /role="dialog" aria-modal="true"/);

  const drawer = renderToStaticMarkup(
    createElement(Drawer, { open: true, title: '详情', wide: true, onClose: () => {}, children: '内容' }),
  );
  assert.match(drawer, /class="dt-drawer-panel is-wide"/);
  assert.match(drawer, /role="dialog" aria-modal="true"/);
});
