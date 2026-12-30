import assert from 'node:assert/strict';
import test from 'node:test';
import { Children, isValidElement } from 'react';
import { loadHookModule } from '../../tests/helpers/reactHookHarness';

function setup(previewing = false) {
  const component = loadHookModule(new URL('./DesktopTabs.tsx', import.meta.url), {});
  const tabs = ['概览', '文件', '记录'].map((label) => ({ id: label, label, icon: null }));
  let selected = '文件';
  let focused = '';
  const view = component.render(() => component.exports.DesktopTabs({
    label: '测试页面',
    tabs,
    value: selected,
    previewing,
    onChange: (id: string) => { selected = id; },
  }));
  type TabButton = {
    'aria-selected': boolean;
    tabIndex: number;
    ref: (node: { focus(): void }) => void;
    onKeyDown: (event: { key: string; preventDefault(): void }) => void;
    onClick: () => void;
  };
  const buttons = Children.toArray(view.props.children).map((child) => {
    assert.ok(isValidElement<TabButton>(child));
    return child.props;
  });
  // 模拟浏览器给按钮挂载的焦点方法，确保选中项和键盘焦点同步移动。
  for (const [i, tab] of tabs.entries()) {
    buttons[i].ref({ focus() { focused = tab.id; } });
  }
  return { buttons, selected: () => selected, focused: () => focused };
}

test('主页面页签支持首尾跳转、左右循环，保留 Tab 键的默认行为', () => {
  const { buttons, selected, focused } = setup();
  assert.equal(buttons[1]['aria-selected'], true);
  for (const [from, key, to] of [
    [1, 'End', '记录'], [2, 'ArrowRight', '概览'],
    [0, 'ArrowLeft', '记录'], [2, 'Home', '概览'],
  ] as const) {
    let prevented = false;
    buttons[from].onKeyDown({ key, preventDefault() { prevented = true; } });
    assert.ok(prevented);
    assert.equal(selected(), to);
    assert.equal(focused(), to);
  }
  buttons[0].onKeyDown({ key: 'Tab', preventDefault() { assert.fail('不能拦截 Tab'); } });
  assert.equal(selected(), '概览');
});

test('预览改动时原页签仍可用键盘进入，选择其他页签可离开预览', () => {
  const { buttons, selected } = setup(true);
  for (const [i, button] of buttons.entries()) {
    assert.equal(button['aria-selected'], false);
    assert.equal(button.tabIndex, i === 1 ? 0 : -1);
  }
  buttons[2].onClick();
  assert.equal(selected(), '记录');
});
