import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { loadHookModule } from '../../../tests/helpers/reactHookHarness';

function renderHeader(options: { classic: boolean; remote?: boolean }) {
  const registered: Array<{ platform?: string; pages?: unknown }> = [];
  const harness = loadHookModule(new URL('./AccountPageHeader.tsx', import.meta.url), {
    'react-i18next': { useTranslation: () => ({ t: (key: string) => key }) },
    '../layout/InterfaceLayout': { useInterfaceLayout: () => ({ classic: options.classic }) },
    '../workspace/workspaceShortcuts': { focusWorkspaceTab: () => {} },
    '../ManualHelpIconButton': {
      ManualHelpIconButton: (props: { className?: string }) =>
        createElement('button', { type: 'button', className: props.className }, 'help'),
    },
    '../../stores/shell/useRemoteEnvironmentStore': {
      LOCAL_ENVIRONMENT_ID: 'local',
      useRemoteEnvironmentStore: (selector: (state: { activeEnvironmentId: string }) => unknown) =>
        selector({ activeEnvironmentId: options.remote ? 'remote-1' : 'local' }),
    },
    '../workspace/WorkspaceProvider': {
      WorkspacePlatformTools: (props: { platform: string }) =>
        createElement('div', { className: 'workspace-tools-stub' }, props.platform),
      useWorkspacePageLinks: (platform: string, pages: unknown) => {
        registered.push({ platform, pages });
      },
      useWorkspaceVisit: () => () => {},
    },
  });

  const html = renderToStaticMarkup(
    harness.render(() => harness.exports.AccountPageHeader({
      platform: 'codex',
      pages: [{ key: 'accounts', label: 'Accounts', active: true }],
      navigationClass: 'custom-nav',
      children: createElement('nav', { className: 'page-tabs' }, 'tabs'),
    })),
  );
  return { html, registered };
}

test('AccountPageHeader renders classic layout strip and registers links without pin controls', () => {
  const { html, registered } = renderHeader({ classic: true, remote: false });
  assert.match(html, /classic-account-header/);
  assert.match(html, /page-top-strip/);
  assert.match(html, /settings\.general\.accountManagement/);
  assert.match(html, /platform-header-help/);
  assert.doesNotMatch(html, /workspace-tools-stub/);
  assert.equal(registered.length, 1);
  assert.equal(registered[0].platform, 'codex');
});

test('AccountPageHeader renders workspace utilities and hides manual help on remote environments', () => {
  const local = renderHeader({ classic: false, remote: false });
  assert.match(local.html, /workspace-platform-header/);
  assert.match(local.html, /workspace-tools-stub/);
  assert.match(local.html, /workspace-icon-btn/);
  assert.match(local.html, /custom-nav/);

  const remote = renderHeader({ classic: false, remote: true });
  assert.doesNotMatch(remote.html, /workspace-icon-btn/);
  assert.match(remote.html, /workspace-tools-stub/);
});
