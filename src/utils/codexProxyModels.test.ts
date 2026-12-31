import assert from 'node:assert/strict';
import test from 'node:test';
import type { ProxyCatalogGroup, ProxyCatalogSource } from '../services/codexProxyCatalogService';
import {
  proxyPickerPrimarySelector,
  proxyPickerTarget,
  proxySourceInspectable,
} from './codexProxyPickerModel';
import {
  appendRuntimeSnapshot,
  proxyPreviewBinding,
  proxyRuntimeChanges,
  proxyRuntimeLabelKey,
  proxyRuntimeRows,
} from './codexProxyPreview';
import {
  PROXY_IMPORT_MAX_BYTES,
  detectProxyInputKind,
  emptyProxyForm,
  isSubscriptionProxy,
  proxyFormUrl,
  proxySummary,
} from './codexProxyPresentation';
import {
  PROXY_ACCOUNT_PLATFORMS,
  isInternationalMinimaxCodeAccount,
  isInternationalZcodeAccount,
  isProviderProxyPlatform,
} from './proxyManagementNavigation';

const group = (id: string, name: string, kind: string, members: string[]): ProxyCatalogGroup => ({
  id,
  name,
  kind,
  members,
  supported: true,
  error: null,
});

const source: ProxyCatalogSource = {
  id: 'src-1',
  name: 'Example',
  kind: 'subscription',
  revision: '1',
  updatedAt: 0,
  lastAttemptAt: null,
  autoUpdate: false,
  error: null,
  default: null,
  defaultInvalidated: false,
  nodes: [{ id: 'us-node', name: 'US', protocol: 'http', supported: true, error: null }],
  groups: [
    group('outer', 'Outer', 'select', ['Inner', 'US']),
    group('inner', 'Inner', 'select', ['US', 'Auto']),
    group('auto', 'Auto', 'url-test', ['US']),
  ],
};

test('detectProxyInputKind classifies clash install links and URLs with paths/queries as subscriptions', () => {
  for (const input of [
    'clash://install-config?url=https://sub.invalid/?a=b&c=d',
    ' CLASH-VERGE://install-config?name=Lab&url=https%253A%252F%252Fsub.invalid ',
    'https://sub.invalid:8443/config&target=clash',
    'https://sub.invalid/?token=x',
  ]) {
    assert.equal(detectProxyInputKind(input), 'subscription', input);
  }
  for (const input of [
    'https://user:pass@localhost:7890',
    'http://127.0.0.1:8080',
    'socks5://localhost:7890',
    'https://first.invalid/\nhttps://second.invalid/',
  ]) {
    assert.equal(detectProxyInputKind(input), 'manual', input);
  }
});

test('proxySummary never leaks credentials and proxyFormUrl validates host/port/auth strictly', () => {
  assert.equal(PROXY_IMPORT_MAX_BYTES, 4 * 1024 * 1024);
  assert.equal(proxySummary(null), '');
  assert.equal(
    proxySummary({ protocol: 'http', sourceName: 'Sub', name: 'HK-01' }),
    'Sub · HK-01',
  );
  assert.equal(
    proxySummary({ protocol: 'socks5', server: '::1', port: 1080 }),
    'SOCKS5 · [::1]:1080',
  );

  const blank = emptyProxyForm();
  assert.equal(proxyFormUrl(blank), null);
  assert.equal(proxyFormUrl({ ...blank, host: '127.0.0.1', port: '0' }), null);
  assert.equal(proxyFormUrl({ ...blank, host: '127.0.0.1', port: '8080', password: 'only' }), null);
  assert.equal(proxyFormUrl({ ...blank, host: 'bad/host', port: '8080' }), null);
  assert.equal(
    proxyFormUrl({ protocol: 'http', host: '127.0.0.1', port: '8080', username: 'u', password: 'p' }),
    'http://u:p@127.0.0.1:8080',
  );
  assert.equal(
    proxyFormUrl({ protocol: 'socks5', host: '::1', port: '1080', username: '', password: '' }),
    'socks5://[::1]:1080',
  );

  assert.equal(isSubscriptionProxy('http://127.0.0.1:7890'), true);
  assert.equal(isSubscriptionProxy('socks5://127.0.0.1:1080'), true);
  assert.equal(isSubscriptionProxy('socks5://127.0.0.1'), false);
  assert.equal(isSubscriptionProxy('https://example.invalid/path?token=1'), false);
});

test('proxyPickerPrimarySelector and proxyPickerTarget follow only explicit manual chains', () => {
  assert.equal(
    proxyPickerPrimarySelector(source, 'outer', { outer: 'Inner', inner: 'US' })?.id,
    'inner',
  );
  assert.equal(proxyPickerTarget(source, 'outer', { outer: 'Inner', inner: 'US' })?.id, 'us-node');
  assert.equal(proxyPickerTarget(source, 'outer', { outer: 'Inner', inner: 'Auto' })?.id, 'auto');
  assert.equal(proxySourceInspectable(source), true);
  assert.equal(
    proxySourceInspectable({ ...source, nodes: [], groups: [], needsRefresh: false }),
    false,
  );
  assert.equal(
    proxySourceInspectable({ ...source, nodes: [], groups: [], needsRefresh: true }),
    true,
  );
});

test('proxyRuntimeRows merges identical channels and preserves entry failure states', () => {
  const unified = {
    account: 'running' as const,
    sidecar: 'running' as const,
    desktop: 'running' as const,
    accountPort: 7890,
    sidecarPort: 7890,
    desktopPort: 7890,
    accountNode: 'US',
    sidecarNode: 'US',
    desktopNode: 'US',
    sharedEntry: true,
    proxySource: 'account' as const,
  };
  const rows = proxyRuntimeRows(unified);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].kind, 'shared');
  assert.equal(proxyRuntimeLabelKey(rows[0].kind), 'codex.proxy.sharedRuntime');

  const withFailedEntry = {
    ...unified,
    desktopEntry: {
      state: 'failed' as const,
      port: 7891,
      requestCount: 0,
      lastRequestState: 'failed' as const,
      lastError: 'bind failed',
    },
  };
  assert.equal(proxyRuntimeRows(withFailedEntry, true)[0].state, 'entry_failed');
  assert.equal(proxyRuntimeChanges(withFailedEntry, unified).length > 0, true);
  assert.equal(appendRuntimeSnapshot([{ timestamp: 1, status: unified }], unified, 2).length, 1);
  assert.equal(appendRuntimeSnapshot([{ timestamp: 1, status: unified }], withFailedEntry, 2).length, 2);

  assert.equal(proxyPreviewBinding({ protocol: 'http', server: '1.2.3.4' }, null).source, 'account');
  assert.equal(proxyPreviewBinding(null, null).source, 'unknown');
  assert.equal(proxyPreviewBinding(null, { ...unified, proxySource: 'none' }).summary, null);
});

test('proxyManagementNavigation distinguishes provider platforms and international accounts', () => {
  assert.equal(isProviderProxyPlatform('codex'), false);
  assert.equal(isProviderProxyPlatform('antigravity'), false);
  assert.equal(isProviderProxyPlatform('unknown-platform'), false);
  for (const p of PROXY_ACCOUNT_PLATFORMS) {
    if (p !== 'codex' && p !== 'antigravity') {
      assert.equal(isProviderProxyPlatform(p), true, p);
    }
  }
  assert.equal(isInternationalZcodeAccount({ provider: 'zai' }), true);
  assert.equal(isInternationalZcodeAccount({ provider: 'bigmodel' }), false);
  assert.equal(isInternationalMinimaxCodeAccount({ region: 'en' }), true);
  assert.equal(isInternationalMinimaxCodeAccount({ region: 'cn' }), false);
});
