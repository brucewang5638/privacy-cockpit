import test from 'node:test';
import assert from 'node:assert/strict';

import {
  annotateCrossSourceDuplicates,
  deduplicatePickedForImport,
  defaultSelectedAccountKeys,
  defaultSelectedCandidateIds,
  filterMergedByTab,
  filterPendingMergedAccounts,
  getCandidateDedupKey,
  groupAndOrderCandidates,
  groupMergedByAgent,
  groupThirdPartyTools,
  isCcSwitchMissingDbWarning,
  matchesAgentScope,
  mergeCandidatesByAccount,
  resolveCandidateForScope,
  selectNewAccountKeysForScope,
  selectNewIdsForTab,
  supportsManualApiKey,
} from './vaultScanHelpers';
import type { DiscoveredToolSource, ExtractedAccountCandidate } from './vaultTypes';

const SAMPLE_ITEMS: ExtractedAccountCandidate[] = [
  {
    id: 'cc-1',
    sourceId: 'cc_switch',
    sourceName: 'CC Switch',
    category: 'migration_tool',
    kind: 'provider',
    platformId: 'codex',
    label: 'CodexRelay',
    detail: 'https://relay.example.com/v1',
    status: 'new',
    reason: '可迁移',
    importAction: 'cc_switch_provider',
    ccItemId: 'p1',
    hasApiKey: true,
  },
  {
    id: 'ext-cb',
    sourceId: 'codebuddy_vscode_ext',
    sourceName: 'CodeBuddy VS Code 插件',
    category: 'ide_extension',
    kind: 'account',
    platformId: 'codebuddy',
    label: 'cb@example.com',
    detail: '扩展会话',
    status: 'new',
    reason: '已识别',
    importAction: 'codebuddy_vscode_ext',
    hasApiKey: false,
  },
  {
    id: 'ext-cx',
    sourceId: 'codex_vscode_ext',
    sourceName: 'VS Code · Codex 扩展',
    category: 'ide_extension',
    kind: 'account',
    platformId: 'codex',
    label: 'cx-ext@example.com',
    detail: 'VS Code 扩展',
    status: 'duplicate',
    reason: '已存在',
    importAction: 'local_import',
    hasApiKey: false,
  },
  {
    id: 'cli-cx',
    sourceId: 'codex_cli',
    sourceName: 'Codex CLI (~/.codex)',
    category: 'cli',
    kind: 'account',
    platformId: 'codex',
    label: 'cx@example.com',
    detail: 'Codex OAuth',
    status: 'new',
    reason: '已识别',
    importAction: 'local_import',
    hasApiKey: false,
  },
  {
    id: 'app-ag',
    sourceId: 'antigravity_app',
    sourceName: 'Antigravity App',
    category: 'desktop_app',
    kind: 'account',
    platformId: 'antigravity_ide',
    label: 'ag@example.com',
    detail: '本机 App',
    status: 'new',
    reason: '已识别',
    importAction: 'local_import',
    hasApiKey: false,
  },
];

const CROSS_SOURCE_ITEMS: ExtractedAccountCandidate[] = [
  {
    id: 'app-cx-same',
    sourceId: 'codex_app',
    sourceName: 'Codex App',
    category: 'desktop_app',
    kind: 'account',
    platformId: 'codex',
    label: 'Same@Example.com',
    detail: 'Codex Desktop',
    status: 'new',
    reason: '已识别',
    importAction: 'local_import',
    hasApiKey: false,
  },
  {
    id: 'cli-cx-same',
    sourceId: 'codex_cli',
    sourceName: 'Codex CLI (~/.codex)',
    category: 'cli',
    kind: 'account',
    platformId: 'codex',
    label: 'same@example.com',
    detail: 'Codex OAuth',
    status: 'new',
    reason: '已识别',
    importAction: 'local_import',
    hasApiKey: false,
  },
  {
    id: 'ext-cx-same',
    sourceId: 'codex_vscode_ext',
    sourceName: 'VS Code · Codex 扩展',
    category: 'ide_extension',
    kind: 'account',
    platformId: 'codex',
    label: 'same@example.com',
    detail: 'VS Code 扩展',
    status: 'new',
    reason: '已识别',
    importAction: 'local_import',
    hasApiKey: false,
  },
  {
    id: 'cc-cx-same',
    sourceId: 'cc_switch',
    sourceName: 'CC Switch',
    category: 'migration_tool',
    kind: 'account',
    platformId: 'codex',
    label: 'same@example.com',
    detail: '官方账号提示',
    status: 'needs_auth',
    reason: '需重新授权',
    importAction: 'cc_switch_account',
    ccItemId: 'a1',
    hasApiKey: false,
  },
  {
    id: 'ag-app',
    sourceId: 'antigravity_app',
    sourceName: 'Antigravity App',
    category: 'desktop_app',
    kind: 'account',
    platformId: 'antigravity_ide',
    label: 'ag-shared@example.com',
    detail: 'Antigravity IDE',
    status: 'new',
    reason: '已识别',
    importAction: 'local_import',
    hasApiKey: false,
  },
  {
    id: 'ag-agy-tools',
    sourceId: 'agy_tools',
    sourceName: 'Antigravity Tools (agy-tools)',
    category: 'migration_tool',
    kind: 'account',
    platformId: 'antigravity',
    label: 'AG-SHARED@example.com',
    detail: 'Pro',
    status: 'new',
    reason: '可迁移',
    importAction: 'agy_tools',
    ccItemId: 'ag-1',
    hasApiKey: false,
  },
  {
    id: 'cc-prov-1',
    sourceId: 'cc_switch',
    sourceName: 'CC Switch',
    category: 'migration_tool',
    kind: 'provider',
    platformId: 'codex',
    label: 'RelayOne',
    detail: 'https://relay.example.com/v1',
    status: 'new',
    reason: '可迁移',
    importAction: 'cc_switch_provider',
    ccItemId: 'p-1',
    hasApiKey: true,
  },
];

test('groupAndOrderCandidates orders strictly: 本机 App -> CLI -> 插件扩展 -> 第三方工具', () => {
  const groups = groupAndOrderCandidates(SAMPLE_ITEMS, 'all');
  assert.deepEqual(
    groups.map((g) => g.key),
    ['desktop_app', 'cli', 'ide_extension', 'migration_tool'],
  );
  assert.deepEqual(
    groups.map((g) => g.label),
    ['本机 App', 'CLI', '插件扩展', '第三方工具'],
  );
});

test('groupAndOrderCandidates strictly scopes to selected Agent (e.g., codex)', () => {
  const groups = groupAndOrderCandidates(SAMPLE_ITEMS, 'codex');
  assert.deepEqual(
    groups.map((g) => g.key),
    ['cli', 'ide_extension', 'migration_tool'],
  );
  const flat = groups.flatMap((g) => g.items);
  assert.equal(flat.length, 3);
  assert.ok(flat.every((item) => item.platformId === 'codex'));
  assert.ok(!flat.some((item) => item.id === 'ext-cb'));
  assert.ok(!flat.some((item) => item.id === 'app-ag'));
});

test('matchesAgentScope pairs antigravity and antigravity_ide while isolating others', () => {
  assert.equal(matchesAgentScope('antigravity', 'antigravity_ide'), true);
  assert.equal(matchesAgentScope('antigravity_ide', 'antigravity'), true);
  assert.equal(matchesAgentScope('codex', 'claude_manager'), false);
  assert.equal(matchesAgentScope('all', 'qoder'), true);
});

test('defaultSelectedCandidateIds only pre-selects new items and skips duplicates', () => {
  const selected = defaultSelectedCandidateIds(SAMPLE_ITEMS);
  assert.ok(selected.has('cc-1'));
  assert.ok(selected.has('cli-cx'));
  assert.ok(selected.has('ext-cb'));
  assert.ok(selected.has('app-ag'));
  assert.equal(selected.has('ext-cx'), false);
});

test('annotateCrossSourceDuplicates preserves every item and marks peers across sources', () => {
  const annotated = annotateCrossSourceDuplicates(CROSS_SOURCE_ITEMS);
  // ZERO items dropped or hidden!
  assert.equal(annotated.length, CROSS_SOURCE_ITEMS.length);

  const byId = new Map(annotated.map((e) => [e.item.id, e]));
  const appCx = byId.get('app-cx-same')!;
  const cliCx = byId.get('cli-cx-same')!;
  const extCx = byId.get('ext-cx-same')!;
  const ccCx = byId.get('cc-cx-same')!;

  assert.equal(appCx.dedup.groupSize, 4);
  assert.equal(appCx.dedup.isPrimaryInGroup, true);
  assert.equal(appCx.dedup.isCrossSourceDuplicate, false);
  assert.equal(appCx.dedup.peerSources.length, 3);

  for (const dup of [cliCx, extCx, ccCx]) {
    assert.equal(dup.dedup.groupSize, 4);
    assert.equal(dup.dedup.isPrimaryInGroup, false);
    assert.equal(dup.dedup.isCrossSourceDuplicate, true);
    assert.equal(dup.dedup.primaryCandidateId, 'app-cx-same');
    assert.equal(dup.dedup.primaryCategoryLabel, '本机 App');
  }
});

test('antigravity and antigravity_ide share dedup keys across App and Antigravity Tools', () => {
  const annotated = annotateCrossSourceDuplicates(CROSS_SOURCE_ITEMS);
  const byId = new Map(annotated.map((e) => [e.item.id, e]));
  const appAg = byId.get('ag-app')!;
  const agyTools = byId.get('ag-agy-tools')!;

  assert.equal(appAg.dedup.dedupKey, agyTools.dedup.dedupKey);
  assert.equal(appAg.dedup.isPrimaryInGroup, true);
  assert.equal(agyTools.dedup.isCrossSourceDuplicate, true);
  assert.equal(agyTools.dedup.primaryCategoryLabel, '本机 App');
});

test('placeholder labels pointing to the same shared auth file deduplicate cleanly', () => {
  const items: ExtractedAccountCandidate[] = [
    {
      id: 'app-ph',
      sourceId: 'codex_app',
      sourceName: 'Codex App',
      category: 'desktop_app',
      kind: 'account',
      platformId: 'codex',
      label: 'Codex App（待导入识别）',
      detail: '',
      status: 'new',
      reason: '',
      importAction: 'local_import',
      hasApiKey: false,
      sourcePath: 'C:\\Users\\alice\\.codex\\auth.json',
    },
    {
      id: 'cli-ph',
      sourceId: 'codex_cli',
      sourceName: 'Codex CLI',
      category: 'cli',
      kind: 'account',
      platformId: 'codex',
      label: 'Codex CLI（待导入识别）',
      detail: '',
      status: 'new',
      reason: '',
      importAction: 'local_import',
      hasApiKey: false,
      sourcePath: 'C:/Users/alice/.codex/auth.json',
    },
  ];
  assert.equal(getCandidateDedupKey(items[0]), getCandidateDedupKey(items[1]));
  const annotated = annotateCrossSourceDuplicates(items);
  assert.equal(annotated[0].dedup.isPrimaryInGroup, true);
  assert.equal(annotated[1].dedup.isCrossSourceDuplicate, true);
});

test('defaultSelectedCandidateIds pre-selects only one primary new item per cross-source group', () => {
  const selected = defaultSelectedCandidateIds(CROSS_SOURCE_ITEMS);
  assert.ok(selected.has('app-cx-same'));
  assert.equal(selected.has('cli-cx-same'), false);
  assert.equal(selected.has('ext-cx-same'), false);
  assert.equal(selected.has('cc-cx-same'), false);
  assert.ok(selected.has('ag-app'));
  assert.equal(selected.has('ag-agy-tools'), false);
  assert.ok(selected.has('cc-prov-1'));
});

test('selectNewIdsForTab scopes selection to active tab and specific third-party tool', () => {
  const annotated = annotateCrossSourceDuplicates(CROSS_SOURCE_ITEMS);

  // App tab only selects App items
  const appIds = selectNewIdsForTab(annotated, 'desktop_app');
  assert.deepEqual(Array.from(appIds).sort(), ['ag-app', 'app-cx-same']);

  // CLI tab lets user explicitly select CLI duplicate when working only on CLI tab
  const cliIds = selectNewIdsForTab(annotated, 'cli');
  assert.deepEqual(Array.from(cliIds), ['cli-cx-same']);

  // Third-party tool sub-filter isolates CC Switch vs Antigravity Tools
  const ccIds = selectNewIdsForTab(annotated, 'migration_tool', 'cc_switch');
  assert.deepEqual(Array.from(ccIds), ['cc-prov-1']);

  const agyIds = selectNewIdsForTab(annotated, 'migration_tool', 'agy_tools');
  assert.deepEqual(Array.from(agyIds), ['ag-agy-tools']);
});

test('groupThirdPartyTools separates CC Switch and Antigravity Tools and detects missing default db', () => {
  const annotated = annotateCrossSourceDuplicates(CROSS_SOURCE_ITEMS);
  const groups = groupThirdPartyTools(annotated, [], []);
  assert.deepEqual(
    groups.map((g) => g.sourceId),
    ['cc_switch', 'agy_tools'],
  );
  assert.equal(groups[0].displayName, 'CC Switch');
  assert.equal(groups[0].providerCount, 1);
  assert.equal(groups[0].accountCount, 1);
  assert.equal(groups[0].missingDefaultDb, false);
  assert.equal(groups[1].displayName, 'Antigravity Tools');
  assert.equal(groups[1].accountCount, 1);
  assert.equal(groups[1].providerCount, 0);

  // When CC Switch is detected on disk with NO items / missing default db
  const ccDetected: DiscoveredToolSource[] = [
    {
      id: 'cc_switch',
      name: 'CC Switch',
      category: 'migration_tool',
      platformId: null,
      importAction: 'cc_switch',
      detected: true,
      detectedPaths: ['C:\\Users\\alice\\.cc-switch'],
      supportsAccounts: true,
      supportsProviders: true,
      description: '',
      authNote: '',
    },
  ];
  const emptyGroups = groupThirdPartyTools(
    [],
    ccDetected,
    ['未找到 cc-switch.db，请选择官方导出的 .sql 备份文件或手动定位 .db 文件。'],
  );
  assert.equal(emptyGroups.length, 1);
  assert.equal(emptyGroups[0].sourceId, 'cc_switch');
  assert.equal(emptyGroups[0].missingDefaultDb, true);
  assert.equal(isCcSwitchMissingDbWarning('未找到 cc-switch.db，请手动定位。'), true);
  assert.equal(isCcSwitchMissingDbWarning('其他提示'), false);
});

test('deduplicatePickedForImport keeps primary candidate and skips co-selected duplicates', () => {
  const annotated = annotateCrossSourceDuplicates(CROSS_SOURCE_ITEMS);
  const picked = annotated.filter((e) =>
    ['cli-cx-same', 'app-cx-same', 'ext-cx-same', 'cc-prov-1'].includes(e.item.id),
  );
  const { toImport, skippedDuplicates } = deduplicatePickedForImport(picked);

  assert.deepEqual(
    toImport.map((e) => e.item.id).sort(),
    ['app-cx-same', 'cc-prov-1'],
  );
  assert.equal(skippedDuplicates.length, 2);
  assert.ok(skippedDuplicates.every((s) => s.keptBy.item.id === 'app-cx-same'));
});

test('supportsManualApiKey respects global Agent scope', () => {
  assert.equal(supportsManualApiKey('all'), true);
  assert.equal(supportsManualApiKey('codex'), true);
  assert.equal(supportsManualApiKey('claude_manager'), true);
  assert.equal(supportsManualApiKey('cursor'), false);
  assert.equal(supportsManualApiKey('codebuddy'), false);
});

test('mergeCandidatesByAccount collapses same account into one row with all source badges', () => {
  const merged = mergeCandidatesByAccount(CROSS_SOURCE_ITEMS);
  // 4 copies of same@example.com -> 1, 2 copies of ag-shared@example.com -> 1, 1 RelayOne -> 1
  assert.equal(merged.length, 3);

  const codexSame = merged.find((e) => e.label.toLowerCase() === 'same@example.com')!;
  assert.equal(codexSame.platformId, 'codex');
  assert.equal(codexSame.primaryCandidate.id, 'app-cx-same');
  assert.deepEqual(
    codexSame.sources.map((s) => s.badgeLabel),
    ['本机 App', 'CLI', '插件扩展', 'CC Switch'],
  );

  const agShared = merged.find((e) => e.label.toLowerCase() === 'ag-shared@example.com')!;
  assert.equal(agShared.platformId, 'antigravity');
  assert.equal(agShared.primaryCandidate.id, 'ag-app');
  assert.deepEqual(
    agShared.sources.map((s) => s.badgeLabel),
    ['本机 App', 'Antigravity Tools'],
  );
});

test('groupMergedByAgent groups accounts by Agent in canonical order', () => {
  const merged = mergeCandidatesByAccount([
    ...CROSS_SOURCE_ITEMS,
    {
      id: 'cb-1',
      sourceId: 'codebuddy_cli',
      sourceName: 'CodeBuddy CLI',
      category: 'cli',
      kind: 'account',
      platformId: 'codebuddy',
      label: 'cb@example.com',
      detail: '',
      status: 'new',
      reason: '',
      importAction: 'codebuddy_cli',
      hasApiKey: false,
    },
    {
      id: 'cl-1',
      sourceId: 'claude_cli',
      sourceName: 'Claude CLI',
      category: 'cli',
      kind: 'account',
      platformId: 'claude_manager',
      label: 'cl@example.com',
      detail: '',
      status: 'new',
      reason: '',
      importAction: 'local_import',
      hasApiKey: false,
    },
  ]);

  const agentGroups = groupMergedByAgent(merged);
  assert.deepEqual(
    agentGroups.map((g) => g.platformId),
    ['codex', 'claude_manager', 'antigravity', 'codebuddy'],
  );
  assert.equal(agentGroups[0].items.length, 2); // same@example.com + RelayOne
  assert.equal(agentGroups[2].items.length, 1); // ag-shared@example.com
});

test('filterMergedByTab preserves sibling source badges and resolveCandidateForScope picks tab source', () => {
  const merged = mergeCandidatesByAccount(CROSS_SOURCE_ITEMS);

  const cliList = filterMergedByTab(merged, 'cli');
  assert.equal(cliList.length, 1);
  assert.equal(cliList[0].sources.length, 4); // All sibling badges kept!
  assert.equal(resolveCandidateForScope(cliList[0], 'cli').id, 'cli-cx-same');
  assert.equal(resolveCandidateForScope(cliList[0], 'all').id, 'app-cx-same');

  const agyList = filterMergedByTab(merged, 'migration_tool', 'agy_tools');
  assert.equal(agyList.length, 1);
  assert.equal(agyList[0].label.toLowerCase(), 'ag-shared@example.com');
  assert.equal(resolveCandidateForScope(agyList[0], 'migration_tool', 'agy_tools').id, 'ag-agy-tools');

  const ccList = filterMergedByTab(merged, 'migration_tool', 'cc_switch');
  assert.equal(ccList.length, 2); // same@example.com (needs_auth) + RelayOne (new)
  assert.equal(defaultSelectedAccountKeys(merged).size, 3);
  assert.deepEqual(
    Array.from(selectNewAccountKeysForScope(merged, 'migration_tool', 'cc_switch')),
    ['provider::codex::relayone'],
  );
});

test('filterPendingMergedAccounts hides already-imported duplicates including multi-source entries', () => {
  const mixed: ExtractedAccountCandidate[] = [
    ...SAMPLE_ITEMS,
    {
      id: 'cli-dup-peer',
      sourceId: 'codex_cli',
      sourceName: 'Codex CLI (~/.codex)',
      category: 'cli',
      kind: 'account',
      platformId: 'codex',
      label: 'shared-imported@example.com',
      detail: 'Codex CLI',
      status: 'new',
      reason: '可导入',
      importAction: 'local_import',
      hasApiKey: false,
    },
    {
      id: 'cc-dup-peer',
      sourceId: 'cc_switch',
      sourceName: 'CC Switch',
      category: 'migration_tool',
      kind: 'account',
      platformId: 'codex',
      label: 'shared-imported@example.com',
      detail: 'CC Switch',
      status: 'duplicate',
      reason: '已存在',
      importAction: 'cc_switch_account',
      hasApiKey: false,
    },
    {
      id: 'needs-auth-keep',
      sourceId: 'cc_switch',
      sourceName: 'CC Switch',
      category: 'migration_tool',
      kind: 'account',
      platformId: 'codex',
      label: 'reauth@example.com',
      detail: '官方账号提示',
      status: 'needs_auth',
      reason: '需授权',
      importAction: 'cc_switch_account',
      hasApiKey: false,
    },
  ];

  const merged = mergeCandidatesByAccount(mixed);
  const { pending, hiddenImportedCount } = filterPendingMergedAccounts(merged);

  assert.equal(hiddenImportedCount, 2); // cx-ext@example.com + shared-imported@example.com
  assert.ok(!pending.some((e) => e.label === 'cx-ext@example.com'));
  assert.ok(!pending.some((e) => e.label === 'shared-imported@example.com'));
  assert.ok(pending.some((e) => e.label === 'reauth@example.com'));
  assert.ok(pending.some((e) => e.label === 'cx@example.com'));
});
