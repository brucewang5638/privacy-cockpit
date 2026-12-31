import assert from 'node:assert/strict';
import test from 'node:test';
import { loadHookModule, settlePromises } from '../../tests/helpers/reactHookHarness';
import {
  CLIENT_EXTENSIONS_UPDATED_EVENT,
  emitClientExtensionsUpdated,
} from './extensionCoverageService';

test('emitClientExtensionsUpdated dispatches typed CustomEvent on window', (t) => {
  const previousWindow = (globalThis as { window?: unknown }).window;
  const win = new EventTarget();
  const received: Array<{ kind: string }> = [];
  win.addEventListener(CLIENT_EXTENSIONS_UPDATED_EVENT, (ev) => {
    received.push((ev as CustomEvent<{ kind: string }>).detail);
  });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
  t.after(() => {
    Object.defineProperty(globalThis, 'window', { value: previousWindow, configurable: true, writable: true });
  });

  emitClientExtensionsUpdated('mcp');
  emitClientExtensionsUpdated('skills');
  assert.deepEqual(received, [{ kind: 'mcp' }, { kind: 'skills' }]);
});

test('useExtensionCoverage excludes source-only and read-only targets and reloads on update events', async () => {
  const win = new EventTarget();
  let mcpCalls = 0;
  const harness = loadHookModule(
    new URL('./extensionCoverageService.ts', import.meta.url),
    {
      './privacyShieldService': { isTauriRuntime: () => true },
      '../components/client-extensions/matrix': {
        platformAliases: { claude_code: 'claude_manager', codex: 'codex' },
      },
      './clientExtensionsService': {
        getMcpSnapshot: async () => {
          mcpCalls += 1;
          return {
            targets: [
              { targetId: 't-codex', platformKey: 'codex', supportsMcp: true, mcpReadOnly: false, detected: true },
              { targetId: 't-cache', platformKey: 'plugin_cache', supportsMcp: true, mcpReadOnly: false, detected: true },
              { targetId: 't-ro', platformKey: 'claude_code', supportsMcp: true, mcpReadOnly: true, detected: true },
            ],
            entries: [
              { serverId: 'user-srv', inLibrary: true, isBuiltin: false, placements: [{ targetId: 't-codex', enabled: true }] },
              { serverId: 'builtin-srv', inLibrary: false, isBuiltin: true, placements: [{ targetId: 't-cache', enabled: true }] },
            ],
          };
        },
        getSkillsSnapshot: async () => ({
          targets: [
            { targetId: 's-claude', platformKey: 'claude_code', supportsSkills: true, skillsReadOnly: false, detected: true },
          ],
          entries: [
            { skillId: 'sk-1', name: 'Helper', inLibrary: true, isBuiltin: false, placements: [{ targetId: 's-claude', disabled: false }] },
          ],
        }),
      },
    },
    { window: win },
  );

  let latest: any;
  latest = harness.render(() => harness.exports.useExtensionCoverage());
  await settlePromises();
  await settlePromises();
  latest = harness.flushPending() ?? latest;

  assert.equal(mcpCalls, 1);
  assert.equal(latest.mcpTotal, 1);
  assert.equal(latest.skillsTotal, 1);
  assert.equal(latest.builtinMcpCount, 1);
  assert.equal(latest.byAgent.codex.mcpInstalled, 1);
  assert.equal(latest.byAgent.claude_manager.skillsInstalled, 1);

  win.dispatchEvent(new CustomEvent(CLIENT_EXTENSIONS_UPDATED_EVENT, { detail: { kind: 'mcp' } }));
  await settlePromises();
  await settlePromises();
  assert.equal(mcpCalls, 2);
  harness.unmount();
});

test('useExtensionCoverage stays empty without calling IPC in browser preview', async () => {
  const harness = loadHookModule(new URL('./extensionCoverageService.ts', import.meta.url), {
    './privacyShieldService': { isTauriRuntime: () => false },
    '../components/client-extensions/matrix': { platformAliases: {} },
    './clientExtensionsService': {
      getMcpSnapshot: async () => { throw new Error('MUST_NOT_CALL'); },
      getSkillsSnapshot: async () => { throw new Error('MUST_NOT_CALL'); },
    },
  });
  const snap = harness.render(() => harness.exports.useExtensionCoverage());
  await settlePromises();
  assert.equal(snap.loading, false);
  assert.equal(snap.totalItems, 0);
  assert.equal(snap.error, null);
});
