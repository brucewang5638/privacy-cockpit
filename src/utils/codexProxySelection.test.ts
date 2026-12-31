import assert from 'node:assert/strict';
import test from 'node:test';
import type {
  ProxyCatalog,
  ProxyCatalogGroup,
  ProxyCatalogSource,
} from '../services/codexProxyCatalogService';
import { restoreExitChoice, resolveExitMode } from './codexProxyDraft';
import { defaultProxySelections, sourceDefaultDraft } from './codexProxySelection';

const group = (
  id: string,
  name: string,
  kind: string,
  members: string[],
): ProxyCatalogGroup => ({
  id,
  name,
  kind,
  members,
  supported: true,
  error: null,
});

const source: ProxyCatalogSource = {
  id: 'source',
  name: 'Example',
  kind: 'subscription',
  revision: '1',
  updatedAt: 0,
  lastAttemptAt: null,
  autoUpdate: false,
  error: null,
  default: null,
  defaultInvalidated: false,
  nodes: [{ id: 'us', name: 'US node', protocol: 'http', supported: true, error: null }],
  groups: [
    group('region', 'US group', 'select', [
      'Automatic',
      'US node',
      'REJECT',
      'DIRECT',
      'PASS',
    ]),
    group('auto', 'Automatic', 'url-test', ['US node', 'REJECT']),
    {
      ...group('unsupported', 'Unsupported group', 'url-test', ['US node', 'Missing']),
      supported: false,
      error: 'SUBSCRIPTION_GROUP_UNAVAILABLE',
    },
  ],
};

test('defaultProxySelections resolves automatic policies and rejects implicit DIRECT fallbacks or cycles', () => {
  assert.deepEqual(
    defaultProxySelections(source, 'region', { region: 'Automatic' }),
    { region: 'Automatic' },
  );
  assert.deepEqual(defaultProxySelections(source, 'auto'), {});
  assert.equal(defaultProxySelections(source, 'region', { region: 'DIRECT' }), null);
  assert.equal(defaultProxySelections(source, 'region', { region: 'PASS' }), null);
  assert.deepEqual(defaultProxySelections(source, 'region', { region: 'REJECT' }), {
    region: 'REJECT',
  });
  assert.equal(defaultProxySelections(source, 'unsupported'), null);
});

test('restoreExitChoice and resolveExitMode never guess a replacement when a saved catalog item disappears', () => {
  const catalog: ProxyCatalog = { sources: [source] };
  const validBinding = {
    protocol: 'RESOURCE' as const,
    sourceId: 'source',
    itemId: 'region',
    selectedName: 'US node',
  };
  const restored = restoreExitChoice(catalog, validBinding);
  assert.equal(restored.sourceId, 'source');
  assert.equal(restored.itemId, 'region');
  assert.deepEqual(restored.selections, { region: 'US node' });
  assert.equal(
    resolveExitMode(validBinding, { catalog, loading: false, failed: false }, false),
    'independent',
  );

  const missingBinding = {
    protocol: 'RESOURCE' as const,
    sourceId: 'source',
    itemId: 'deleted-node',
  };
  assert.equal(restoreExitChoice(catalog, missingBinding).itemId, '');
  assert.equal(
    resolveExitMode(missingBinding, { catalog, loading: false, failed: false }, false),
    'stale',
  );
  assert.equal(
    resolveExitMode(missingBinding, { catalog, loading: true, failed: false }, false),
    'independent',
  );
});

test('sourceDefaultDraft returns null for unreachable defaults instead of inventing a node', () => {
  assert.equal(sourceDefaultDraft(source), null);
  assert.equal(
    sourceDefaultDraft({
      ...source,
      default: { itemId: 'region', groupId: 'region', selections: { region: 'DIRECT' } },
    }),
    null,
  );
  assert.deepEqual(
    sourceDefaultDraft({
      ...source,
      default: { itemId: 'region', groupId: 'region', selections: { region: 'US node' } },
    }),
    { itemId: 'region', groupId: 'region', selections: { region: 'US node' } },
  );
});
