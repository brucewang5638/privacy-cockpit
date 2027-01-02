import test from 'node:test';
import assert from 'node:assert/strict';
import { isValidElement } from 'react';
import { loadHookModule, settlePromises } from '../../../tests/helpers/reactHookHarness';

function tools() {
  const calls: any[] = [];
  const fixture = loadHookModule(new URL('./DesktopTools.tsx', import.meta.url), {
    '@tauri-apps/api/core': { invoke: async (name: string, args: unknown) => {
      calls.push([name, args]);
      if (name === 'jetbrains_list_targets') return [
        { configDir: 'A', name: 'IDEA', pluginInstalled: true },
        { configDir: 'B', name: 'PyCharm', pluginInstalled: false },
      ];
      if (name === 'inject_codebuddy_cn_to_jetbrains') return { ok: true, count: 1, written: ['A'], target: 'jetbrains' };
      if (name.includes('terminal_follow')) return { profilePaths: ['test'], installedProfilePaths: name.endsWith('_install') ? ['test'] : [] };
      return { supported: true, bundled: true, installed: name !== 'desktop_cli_status', canAddToPath: true, installPath: 'demo' };
    } },
    '../../services/codebuddyCnService': { issueInjectConfirmToken: async (target: string) => {
      calls.push(['confirm', target]); return 'once';
    } },
  });
  function view(ide = false) {
    const buttons = new Map<string, any>();
    function walk(n: any): void {
      if (Array.isArray(n)) return n.forEach(walk);
      if (!isValidElement<any>(n)) return;
      if (n.type === 'button') buttons.set(n.props.children, n.props);
      walk(n.props.children);
    }
    walk(fixture.render(() => ide
      ? fixture.exports.JetBrainsConnection({ accountId: 'account', label: 'demo' })
      : fixture.exports.DesktopTools({ enabled: true })));
    return buttons;
  }
  async function click(label: string, ide = false) {
    const button = view(ide).get(label);
    assert.ok(button && !button.disabled, label);
    button.onClick();
    await settlePromises();
  }
  return { calls, view, click, unmount: fixture.unmount };
}
test('CLI 安装和 PATH 分开确认，取消不会改动，终端跟随可撤销', async ctx => {
  const t = tools(); ctx.after(t.unmount);
  t.view();
  assert.equal(t.calls.length, 0);
  await t.click('检查工具');
  await t.click('安装 CLI');
  await t.click('取消');
  assert.equal(t.calls.length, 2);
  for (const label of ['安装 CLI', '确认安装', '添加到 PATH', '确认添加', '启用终端跟随', '确认启用', '关闭终端跟随', '确认关闭']) {
    await t.click(label);
  }
  assert.deepEqual(t.calls.map(a => a[0]), ['desktop_cli_status', 'codebuddy_cli_terminal_follow_status',
    'desktop_cli_install', 'desktop_cli_add_to_path', 'codebuddy_cli_terminal_follow_install', 'codebuddy_cli_terminal_follow_uninstall']);
});
test('JetBrains 只对安装插件的选定目标取一次性确认，预览与取消不写', async ctx => {
  const t = tools(); ctx.after(t.unmount);
  await t.click('查找 IDE', true);
  assert.ok(!t.view(true).has('选择 PyCharm'));
  await t.click('选择 IDEA', true);
  await t.click('取消', true);
  assert.equal(t.calls.length, 1);
  await t.click('选择 IDEA', true);
  await t.click('确认写入', true);
  assert.equal(JSON.stringify(t.calls.slice(1)), JSON.stringify([['confirm', 'jetbrains'],
    ['inject_codebuddy_cn_to_jetbrains', { accountId: 'account', configDir: 'A', confirmToken: 'once' }]]));
});
