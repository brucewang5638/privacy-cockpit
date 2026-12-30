import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { McpSnapshot, SkillsSnapshot } from '../../types/clientExtensions';
import { rowsFor, type Target } from '../client-extensions/matrix';
import {
  buildCapabilityItems,
  buildCapabilityTransferPlan,
  formatTargetLabel,
  hasMeaningfulMcpDiff,
  rankAndFilterCapabilities,
  sanitizeMcpSpecForCopy,
} from './extensionsModel';
import { suggestAlternativeQueries } from './capabilityCatalog';
import {
  detectPostSnapshotModifications,
  fingerprintMcpSpec,
  verifyWrittenReadback,
} from './extensionSnapshots';

const makeTarget = (overrides: Partial<Target>): Target => ({
  targetId: 't1',
  platformKey: 'claude_code',
  displayName: 'Claude Code',
  isInstance: false,
  isDefaultInstance: true,
  detected: true,
  supportsMcp: true,
  mcpReadOnly: false,
  mcpLocalDisable: false,
  mcpConfigPath: 'C:\\Users\\a\\.claude.json',
  mcpFormat: 'json',
  supportsSkills: true,
  skillsReadOnly: false,
  skillsDirPath: 'C:\\Users\\a\\.claude\\skills',
  resolvedSkillsDirPath: null,
  sharedSkillsGroupKey: null,
  sharedSkillsTargetIds: [],
  readsAgentSkills: true,
  ...overrides,
});

const targets: Target[] = [
  makeTarget({ targetId: 'cc', platformKey: 'claude_code', displayName: 'Claude Code' }),
  makeTarget({ targetId: 'cx', platformKey: 'codex', displayName: 'Codex', mcpFormat: 'toml' }),
];

test('120-item sample: searching 审代码 finds code-review at top with Chinese usage & local-only note, 查 PR finds github', () => {
  const skillEntries: SkillsSnapshot['entries'] = [
    {
      skillId: 'code-review',
      name: 'code-review',
      description: 'Review code changes for defects',
      isBuiltin: false,
      inLibrary: false,
      hasVariantConflict: false,
      canonicalSourceTargetId: 'cx',
      placements: [
        {
          targetId: 'cc',
          skillPath: 'C:\\Users\\a\\.agents\\skills\\code-review',
          isSharedLink: true,
          inheritedFrom: 'agents',
          disabled: false,
          fileCount: 1,
          contentHash: 'h1',
          matchesCanonical: true,
        },
        {
          targetId: 'cx',
          skillPath: 'C:\\Users\\a\\.agents\\skills\\code-review',
          isSharedLink: true,
          disabled: false,
          fileCount: 1,
          contentHash: 'h1',
          matchesCanonical: true,
        },
      ],
    },
  ];

  // Add 118 unknown English skills to verify >100 items scaling & zero fabricated Chinese
  for (let i = 0; i < 118; i++) {
    skillEntries.push({
      skillId: `custom-skill-${i}`,
      name: `custom-skill-${i}`,
      description: `Helper utility number ${i}`,
      isBuiltin: false,
      inLibrary: false,
      hasVariantConflict: false,
      canonicalSourceTargetId: 'cx',
      placements: [
        {
          targetId: 'cx',
          skillPath: `C:\\Users\\a\\.codex\\skills\\custom-skill-${i}`,
          isSharedLink: false,
          disabled: false,
          fileCount: 1,
          contentHash: `h-${i}`,
          matchesCanonical: true,
        },
      ],
    });
  }

  const mcpSnapshot: McpSnapshot = {
    targets,
    warnings: [],
    entries: [
      {
        serverId: 'github',
        isBuiltin: false,
        inLibrary: false,
        builtinAvailable: false,
        description: 'GitHub remote MCP server',
        hasVariantConflict: false,
        canonicalSpec: {
          transport: 'http',
          command: null,
          args: [],
          url: 'https://api.githubcopilot.com/mcp',
          env: {},
          headers: { Authorization: 'Bearer secret-token' },
          cwd: null,
          bearerTokenEnvVar: 'GITHUB_TOKEN',
          disabled: false,
        },
        placements: [
          {
            targetId: 'cx',
            enabled: true,
            matchesCanonical: true,
            spec: {
              transport: 'http',
              command: null,
              args: [],
              url: 'https://api.githubcopilot.com/mcp',
              env: {},
              headers: { Authorization: 'Bearer secret-token' },
              cwd: null,
              bearerTokenEnvVar: 'GITHUB_TOKEN',
              disabled: false,
            },
          },
        ],
      },
    ],
  };

  const items = buildCapabilityItems({
    mcpRows: rowsFor(mcpSnapshot),
    skillRows: rowsFor({ targets, warnings: [], entries: skillEntries }),
    mcpTargets: targets,
    skillTargets: targets,
    selectedAgent: 'claude_manager',
    selectedAgentLabel: 'Claude',
    userMetaByUid: {},
  });
  assert.equal(items.length, 120);

  const reviewHits = rankAndFilterCapabilities({
    items,
    kindFilter: 'all',
    originTab: 'user',
    categoryFilter: 'all',
    statusFilter: 'all',
    sortOrder: 'recommended',
    query: '审代码',
    isScopedAgent: true,
  });
  assert.ok(reviewHits.length >= 1);
  assert.equal(reviewHits[0].rawName, 'code-review');
  assert.equal(reviewHits[0].displayTitle, '代码审查');
  assert.equal(reviewHits[0].status.label, '已安装 · 共享');
  assert.equal(reviewHits[0].usageGuide.isGenericPrompt, false);
  assert.ok(reviewHits[0].usageGuide.localOnlyNote?.includes('无需额外接入 GitHub'));

  const unknown = items.find((i) => i.rawName === 'custom-skill-5')!;
  assert.equal(unknown.zhTitle, null); // Never fabricates Chinese names
  assert.equal(unknown.usageGuide.isGenericPrompt, true);

  const prHits = rankAndFilterCapabilities({
    items,
    kindFilter: 'all',
    originTab: 'user',
    categoryFilter: 'all',
    statusFilter: 'all',
    sortOrder: 'recommended',
    query: '查 PR',
    isScopedAgent: true,
  });
  assert.equal(prHits[0].rawName, 'github');
  assert.equal(prHits[0].searchGroup, 'other_tools');
});

test('sanitizeMcpSpecForCopy strips secrets while keeping safe runtime fields', () => {
  const { spec, strippedKeys } = sanitizeMcpSpecForCopy({
    transport: 'http',
    command: null,
    args: [],
    url: 'https://api.githubcopilot.com/mcp',
    env: { API_KEY: 's1', NODE_ENV: 'prod', GITHUB_TOKEN: 's2' },
    headers: { Authorization: 'Bearer abc', 'X-Client': 'ok' },
    cwd: null,
    bearerTokenEnvVar: 'GITHUB_TOKEN',
    disabled: false,
  });
  assert.deepEqual(strippedKeys, ['API_KEY', 'Authorization', 'GITHUB_TOKEN']);
  assert.deepEqual(spec.env, { NODE_ENV: 'prod' });
  assert.deepEqual(spec.headers, { 'X-Client': 'ok' });
  assert.equal(spec.bearerTokenEnvVar, 'GITHUB_TOKEN');
});

test('buildCapabilityTransferPlan handles Codex -> Claude Code mixed transfer accurately', () => {
  const mcpSnapshot: McpSnapshot = {
    targets,
    warnings: [],
    entries: [
      {
        serverId: 'github',
        isBuiltin: false,
        inLibrary: false,
        builtinAvailable: false,
        description: 'GitHub',
        hasVariantConflict: false,
        canonicalSpec: {
          transport: 'http',
          command: null,
          args: [],
          url: 'https://api.githubcopilot.com/mcp',
          env: {},
          headers: { Authorization: 'Bearer secret' },
          cwd: null,
          bearerTokenEnvVar: 'GITHUB_TOKEN',
          disabled: false,
        },
        placements: [
          {
            targetId: 'cx',
            enabled: true,
            matchesCanonical: true,
            spec: {
              transport: 'http',
              command: null,
              args: [],
              url: 'https://api.githubcopilot.com/mcp',
              env: {},
              headers: { Authorization: 'Bearer secret' },
              cwd: null,
              bearerTokenEnvVar: 'GITHUB_TOKEN',
              disabled: false,
            },
          },
        ],
      },
      {
        serverId: 'blender',
        isBuiltin: false,
        inLibrary: false,
        builtinAvailable: false,
        description: 'Blender',
        hasVariantConflict: true,
        canonicalSpec: {
          transport: 'stdio',
          command: 'uvx',
          args: ['mcp-for-blender'],
          url: null,
          env: {},
          headers: {},
          cwd: null,
          bearerTokenEnvVar: null,
          disabled: false,
        },
        placements: [
          {
            targetId: 'cx',
            enabled: true,
            matchesCanonical: true,
            spec: {
              transport: 'stdio',
              command: 'uvx',
              args: ['mcp-for-blender'],
              url: null,
              env: {},
              headers: {},
              cwd: null,
              bearerTokenEnvVar: null,
              disabled: false,
            },
          },
          {
            targetId: 'cc',
            enabled: true,
            matchesCanonical: false,
            spec: {
              transport: 'stdio',
              command: 'npx', // Real difference!
              args: ['mcp-for-blender'],
              url: null,
              env: {},
              headers: {},
              cwd: null,
              bearerTokenEnvVar: null,
              disabled: false,
            },
          },
        ],
      },
      {
        serverId: 'uvx-path-only',
        isBuiltin: false,
        inLibrary: false,
        builtinAvailable: false,
        description: 'Path only diff',
        hasVariantConflict: true,
        canonicalSpec: {
          transport: 'stdio',
          command: 'uvx',
          args: ['foo'],
          url: null,
          env: {},
          headers: {},
          cwd: null,
          bearerTokenEnvVar: null,
          disabled: false,
        },
        placements: [
          {
            targetId: 'cc',
            enabled: true,
            matchesCanonical: false,
            spec: {
              transport: 'stdio',
              command: 'C:\\Users\\a\\.local\\bin\\uvx.EXE',
              args: ['foo'],
              url: null,
              env: {},
              headers: {},
              cwd: null,
              bearerTokenEnvVar: null,
              disabled: false,
            },
          },
        ],
      },
    ],
  };

  const skillsSnapshot: SkillsSnapshot = {
    targets,
    warnings: [],
    entries: [
      {
        skillId: 'code-review',
        name: 'code-review',
        description: 'Review code',
        isBuiltin: false,
        inLibrary: false,
        hasVariantConflict: false,
        canonicalSourceTargetId: 'cx',
        placements: [
          {
            targetId: 'cx',
            skillPath: 'C:\\Users\\a\\.agents\\skills\\code-review',
            isSharedLink: true,
            disabled: false,
            fileCount: 1,
            contentHash: 'h1',
            matchesCanonical: true,
          },
          {
            targetId: 'cc',
            skillPath: 'C:\\Users\\a\\.agents\\skills\\code-review',
            isSharedLink: true,
            inheritedFrom: 'agents',
            disabled: false,
            fileCount: 1,
            contentHash: 'h1',
            matchesCanonical: true,
          },
        ],
      },
    ],
  };

  const mcpRows = rowsFor(mcpSnapshot);
  const skillRows = rowsFor(skillsSnapshot);
  assert.equal(hasMeaningfulMcpDiff(mcpRows.find((r) => r.id === 'uvx-path-only')!), false);
  assert.equal(hasMeaningfulMcpDiff(mcpRows.find((r) => r.id === 'blender')!), true);

  const items = buildCapabilityItems({
    mcpRows,
    skillRows,
    mcpTargets: targets,
    skillTargets: targets,
    selectedAgent: 'claude_manager',
    selectedAgentLabel: 'Claude',
    userMetaByUid: {},
  });

  // Honest status: unverified MCP is NOT counted as needsAttention
  const github = items.find((i) => i.rawName === 'github')!;
  assert.equal(github.status.needsAttention, false);

  const plan = buildCapabilityTransferPlan({
    items: items.filter((i) => ['code-review', 'github', 'blender'].includes(i.rawName)),
    destinationTargets: [targets[0]], // Claude Code
    sourceByUid: new Map([
      ['mcp:github', 'cx'],
      ['mcp:blender', 'cx'],
      ['skills:code-review', 'cx'],
    ]),
    replaceUids: new Set(),
    allMcpTargets: targets,
    allSkillTargets: targets,
  });

  assert.equal(plan.addCount, 1); // github
  assert.equal(plan.skipCount, 1); // shared code-review
  assert.equal(plan.keepDiffCount, 1); // blender preserved by default
  assert.equal(plan.actionableCount, 1);
  assert.deepEqual(plan.strippedSecretSummary, ['Authorization']);
  // Cross-format Codex (TOML) -> Claude Code (JSON) must strip TOML-only bearerTokenEnvVar
  const githubReq = plan.mcpRequests.find((r) => r.serverId === 'github' && r.targetIds.includes('cc'));
  assert.ok(githubReq, 'expected github MCP request targeting Claude Code');
  assert.equal(githubReq.spec.bearerTokenEnvVar, null);

  // Opt-in replace on blender
  const planWithReplace = buildCapabilityTransferPlan({
    items: items.filter((i) => ['code-review', 'github', 'blender'].includes(i.rawName)),
    destinationTargets: [targets[0]],
    sourceByUid: new Map([
      ['mcp:github', 'cx'],
      ['mcp:blender', 'cx'],
      ['skills:code-review', 'cx'],
    ]),
    replaceUids: new Set(['mcp:blender']),
    allMcpTargets: targets,
    allSkillTargets: targets,
  });
  assert.equal(planWithReplace.actionableCount, 2);
  assert.equal(planWithReplace.replaceCount, 1);
});

test('detectPostSnapshotModifications flags subsequent edits before restore', () => {
  const baseSpec = {
    transport: 'stdio' as const,
    command: 'uvx',
    args: ['mcp-for-blender'],
    url: null,
    env: {},
    headers: {},
    cwd: null,
    bearerTokenEnvVar: null,
    disabled: false,
  };
  const mcpRows = rowsFor({
    targets,
    warnings: [],
    entries: [
      {
        serverId: 'blender',
        isBuiltin: false,
        inLibrary: false,
        builtinAvailable: false,
        description: '',
        hasVariantConflict: false,
        canonicalSpec: baseSpec,
        placements: [
          {
            targetId: 'cc',
            enabled: true,
            matchesCanonical: true,
            spec: { ...baseSpec, args: ['modified-arg'] },
          },
        ],
      },
    ],
  });

  const mods = detectPostSnapshotModifications(
    {
      id: 'snap-1',
      createdAt: '2026-12-29T00:00:00Z',
      label: 'test',
      items: [
        {
          kind: 'mcp',
          entryId: 'blender',
          targetId: 'cc',
          targetLabel: 'Claude Code',
          existedBefore: false,
          postWriteFingerprint: fingerprintMcpSpec(baseSpec, true),
        },
      ],
    },
    mcpRows,
    [],
  );
  assert.equal(mods.length, 1);
  assert.equal(mods[0].reason, '该配置在变更后又被修改过');
});

test('PDF review guarantees: exact intent ranking, zero false PR/review/long-query hits, neutral unverified MCP, and target labels', () => {
  const skillEntries: SkillsSnapshot['entries'] = [
    {
      skillId: 'code-review',
      name: 'code-review',
      description: 'Review code changes for defects',
      isBuiltin: false,
      inLibrary: false,
      hasVariantConflict: false,
      canonicalSourceTargetId: 'cc',
      placements: [
        {
          targetId: 'cc',
          skillPath: 'C:\\Users\\a\\.agents\\skills\\code-review',
          isSharedLink: true,
          inheritedFrom: 'agents',
          disabled: false,
          fileCount: 1,
          contentHash: 'h1',
          matchesCanonical: true,
        },
      ],
    },
    {
      skillId: 'qa-review',
      name: 'qa-review',
      description: 'Production QA gate for Blender assets',
      isBuiltin: false,
      inLibrary: false,
      hasVariantConflict: false,
      canonicalSourceTargetId: 'cc',
      placements: [
        {
          targetId: 'cc',
          skillPath: 'C:\\Users\\a\\.claude\\skills\\qa-review',
          isSharedLink: false,
          disabled: false,
          fileCount: 1,
          contentHash: 'h2',
          matchesCanonical: true,
        },
      ],
    },
    {
      skillId: 'improve-codebase-architecture',
      name: 'improve-codebase-architecture',
      description: 'Scan codebase for deepening opportunities',
      isBuiltin: false,
      inLibrary: false,
      hasVariantConflict: false,
      canonicalSourceTargetId: 'cc',
      placements: [
        {
          targetId: 'cc',
          skillPath: 'C:\\Users\\a\\.claude\\skills\\improve',
          isSharedLink: false,
          disabled: false,
          fileCount: 1,
          contentHash: 'h3',
          matchesCanonical: true,
        },
      ],
    },
    {
      skillId: 'prototype',
      name: 'prototype',
      description: 'Build a throwaway prototype',
      isBuiltin: false,
      inLibrary: false,
      hasVariantConflict: false,
      canonicalSourceTargetId: 'cc',
      placements: [
        {
          targetId: 'cc',
          skillPath: 'C:\\Users\\a\\.claude\\skills\\prototype',
          isSharedLink: false,
          disabled: false,
          fileCount: 1,
          contentHash: 'h4',
          matchesCanonical: true,
        },
      ],
    },
    {
      skillId: 'setup-pre-commit',
      name: 'setup-pre-commit',
      description: 'Set up Husky pre-commit hooks',
      isBuiltin: false,
      inLibrary: false,
      hasVariantConflict: false,
      canonicalSourceTargetId: 'cc',
      placements: [
        {
          targetId: 'cc',
          skillPath: 'C:\\Users\\a\\.claude\\skills\\pre-commit',
          isSharedLink: false,
          disabled: false,
          fileCount: 1,
          contentHash: 'h5',
          matchesCanonical: true,
        },
      ],
    },
  ];

  const mcpSnapshot: McpSnapshot = {
    targets,
    warnings: [],
    entries: [
      {
        serverId: 'github',
        isBuiltin: false,
        inLibrary: false,
        builtinAvailable: false,
        description: 'GitHub remote MCP server',
        hasVariantConflict: false,
        canonicalSpec: {
          transport: 'http',
          command: null,
          args: [],
          url: 'https://api.githubcopilot.com/mcp',
          env: {},
          headers: {},
          cwd: null,
          bearerTokenEnvVar: null,
          disabled: false,
        },
        placements: [
          {
            targetId: 'cx',
            enabled: true,
            matchesCanonical: true,
            spec: {
              transport: 'http',
              command: null,
              args: [],
              url: 'https://api.githubcopilot.com/mcp',
              env: {},
              headers: {},
              cwd: null,
              bearerTokenEnvVar: null,
              disabled: false,
            },
          },
        ],
      },
      {
        serverId: 'blender',
        isBuiltin: false,
        inLibrary: false,
        builtinAvailable: false,
        description: 'Blender MCP',
        hasVariantConflict: false,
        canonicalSpec: {
          transport: 'stdio',
          command: 'uvx',
          args: ['mcp-for-blender'],
          url: null,
          env: {},
          headers: {},
          cwd: null,
          bearerTokenEnvVar: null,
          disabled: false,
        },
        placements: [
          {
            targetId: 'cc',
            enabled: true,
            matchesCanonical: true,
            spec: {
              transport: 'stdio',
              command: 'uvx',
              args: ['mcp-for-blender'],
              url: null,
              env: {},
              headers: {},
              cwd: null,
              bearerTokenEnvVar: null,
              disabled: false,
            },
          },
        ],
      },
    ],
  };

  const items = buildCapabilityItems({
    mcpRows: rowsFor(mcpSnapshot),
    skillRows: rowsFor({ targets, warnings: [], entries: skillEntries }),
    mcpTargets: targets,
    skillTargets: targets,
    selectedAgent: 'claude_manager',
    selectedAgentLabel: 'Claude',
    userMetaByUid: {},
  });

  // A1: 审代码 -> code-review only, NOT Blender qa-review
  const reviewHits = rankAndFilterCapabilities({
    items,
    kindFilter: 'all',
    originTab: 'user',
    categoryFilter: 'all',
    statusFilter: 'all',
    sortOrder: 'recommended',
    query: '审代码',
    isScopedAgent: true,
  });
  assert.equal(reviewHits[0].rawName, 'code-review');
  assert.ok(!reviewHits.some((h) => h.rawName === 'qa-review'));

  // A2: 查 PR / 查PR / 查看 pull request -> github first, code-review second, ZERO improve/prototype/pre-commit!
  for (const q of ['查 PR', '查PR', '查看 pull request']) {
    const prHits = rankAndFilterCapabilities({
      items,
      kindFilter: 'all',
      originTab: 'user',
      categoryFilter: 'all',
      statusFilter: 'all',
      sortOrder: 'recommended',
      query: q,
      isScopedAgent: true,
    });
    assert.equal(prHits[0].rawName, 'github', `Expected github first for ${q}`);
    assert.ok(prHits.some((h) => h.rawName === 'code-review'), `Expected code-review related for ${q}`);
    assert.ok(
      !prHits.some((h) =>
        ['improve-codebase-architecture', 'prototype', 'setup-pre-commit'].includes(h.rawName),
      ),
      `False substring hit leaked for ${q}: ${prHits.map((h) => h.rawName).join(', ')}`,
    );
  }

  // A3: Long unknown query -> 0 direct hits, opt-in suggestion ['测试']
  const zeroHits = rankAndFilterCapabilities({
    items,
    kindFilter: 'all',
    originTab: 'user',
    categoryFilter: 'all',
    statusFilter: 'all',
    sortOrder: 'recommended',
    query: '不存在的测试能力xyz',
    isScopedAgent: true,
  });
  assert.equal(zeroHits.length, 0);
  assert.deepEqual(suggestAlternativeQueries('不存在的测试能力xyz'), ['测试']);

  // C1: configured_unverified MCP is neutral info tone, NOT green safe
  const blender = items.find((i) => i.rawName === 'blender')!;
  assert.equal(blender.status.label, '已配置 · 未验证');
  assert.equal(blender.status.tone, 'info');
  assert.ok((blender.usageGuide.verificationSteps?.length ?? 0) >= 2);

  // target label dedup
  const vscodeDup = makeTarget({
    targetId: 'vs',
    platformKey: 'vscode',
    displayName: 'VS Code',
    isDefaultInstance: false,
  });
  const codexWork = makeTarget({
    targetId: 'cx-work',
    platformKey: 'codex',
    displayName: 'Work',
    isDefaultInstance: false,
  });
  assert.equal(
    formatTargetLabel(vscodeDup, [{ key: 'vscode', title: 'VS Code' }]),
    'VS Code',
  );
  assert.equal(
    formatTargetLabel(codexWork, [{ key: 'codex', title: 'Codex' }]),
    'Codex · Work',
  );

  // B2: 5-bucket sum === entries.length
  const plan = buildCapabilityTransferPlan({
    items: [blender, items.find((i) => i.rawName === 'github')!],
    destinationTargets: [
      makeTarget({ targetId: 'cd', platformKey: 'claude_desktop', displayName: 'Claude Desktop', supportsSkills: false }),
    ],
    sourceByUid: new Map(),
    replaceUids: new Set(),
    allMcpTargets: targets,
    allSkillTargets: targets,
  });
  assert.equal(
    plan.addCount + plan.replaceCount + plan.skipCount + plan.keepDiffCount + plan.unsupportedCount,
    plan.entries.length,
  );
});

test('reverse search tests: 查 PR excludes skill-installer, 从 GitHub 安装技能 finds skill-installer, and coveredClients counts concrete clients', () => {
  const clientTargets: Target[] = [
    makeTarget({ targetId: 'cc', platformKey: 'claude_code', displayName: 'Claude Code' }),
    makeTarget({ targetId: 'cx', platformKey: 'codex', displayName: 'Codex' }),
    makeTarget({ targetId: 'vs', platformKey: 'vscode', displayName: 'VS Code', isDefaultInstance: true }),
    makeTarget({ targetId: 'cp', platformKey: 'copilot_cli', displayName: 'Copilot CLI', isDefaultInstance: true }),
    makeTarget({ targetId: 'gm', platformKey: 'gemini_cli', displayName: 'Gemini CLI', isDefaultInstance: true }),
  ];
  const skillsSnap: SkillsSnapshot = {
    targets: clientTargets,
    warnings: [],
    entries: [
      {
        skillId: 'code-review',
        name: 'code-review',
        description: 'Review local changes',
        isBuiltin: false,
        inLibrary: false,
        hasVariantConflict: false,
        canonicalSourceTargetId: 'cc',
        placements: clientTargets.map((t) => ({
          targetId: t.targetId,
          skillPath: `C:\\Users\\a\\.agents\\skills\\code-review`,
          isSharedLink: true,
          inheritedFrom: 'agents',
          disabled: false,
          fileCount: 1,
          contentHash: 'h1',
          matchesCanonical: true,
        })),
      },
      {
        skillId: 'skill-installer',
        name: 'skill-installer',
        description: 'Install Codex skills from a curated list or a GitHub repo path.',
        isBuiltin: false,
        inLibrary: false,
        hasVariantConflict: false,
        canonicalSourceTargetId: 'cx',
        placements: [
          {
            targetId: 'cx',
            skillPath: 'C:\\Users\\a\\.codex\\skills\\skill-installer',
            isSharedLink: false,
            disabled: false,
            fileCount: 1,
            contentHash: 'h2',
            matchesCanonical: true,
          },
        ],
      },
    ],
  };
  const mcpSnap: McpSnapshot = {
    targets: clientTargets,
    warnings: [],
    entries: [
      {
        serverId: 'github',
        isBuiltin: false,
        inLibrary: false,
        builtinAvailable: false,
        description: 'Read GitHub PRs and Issues',
        hasVariantConflict: false,
        canonicalSpec: {
          transport: 'http',
          command: null,
          args: [],
          url: 'https://api.githubcopilot.com/mcp',
          env: {},
          headers: {},
          cwd: null,
          bearerTokenEnvVar: null,
          disabled: false,
        },
        placements: [
          {
            targetId: 'vs',
            enabled: true,
            matchesCanonical: true,
            spec: {
              transport: 'http',
              command: null,
              args: [],
              url: 'https://api.githubcopilot.com/mcp',
              env: {},
              headers: {},
              cwd: null,
              bearerTokenEnvVar: null,
              disabled: false,
            },
          },
        ],
      },
    ],
  };

  const items = buildCapabilityItems({
    mcpRows: rowsFor(mcpSnap),
    skillRows: rowsFor(skillsSnap),
    mcpTargets: clientTargets,
    skillTargets: clientTargets,
    columns: [
      { key: 'claude_code', title: 'Claude Code' },
      { key: 'codex', title: 'Codex' },
      { key: 'vscode', title: 'VS Code' },
      { key: 'copilot_cli', title: 'Copilot CLI' },
      { key: 'gemini_cli', title: 'Gemini CLI' },
    ],
    selectedAgent: 'claude_manager',
    selectedAgentLabel: 'Claude',
    userMetaByUid: {},
  });

  // Reverse test 1: 查 PR must NOT include skill-installer
  const prHits = rankAndFilterCapabilities({
    items,
    kindFilter: 'all',
    originTab: 'user',
    categoryFilter: 'all',
    statusFilter: 'all',
    sortOrder: 'recommended',
    query: '查 PR',
    isScopedAgent: true,
  });
  assert.equal(prHits[0].rawName, 'github');
  assert.ok(!prHits.some((h) => h.rawName === 'skill-installer'));

  // Reverse test 2: 从 GitHub 安装技能 MUST find skill-installer first
  const installHits = rankAndFilterCapabilities({
    items,
    kindFilter: 'all',
    originTab: 'user',
    categoryFilter: 'all',
    statusFilter: 'all',
    sortOrder: 'recommended',
    query: '从 GitHub 安装技能',
    isScopedAgent: true,
  });
  assert.equal(installHits[0].rawName, 'skill-installer');

  // Client count consistency: VS Code & Copilot CLI counted separately -> 5 clients (not 4)
  const review = items.find((i) => i.rawName === 'code-review')!;
  assert.equal(review.coveredAgents.length, 4); // 4 platforms (github-copilot merges VS Code + Copilot CLI)
  assert.equal(review.coveredClients.length, 5); // 5 concrete clients matching drawer & modal
});

test('verifyWrittenReadback compares actual MCP spec content and skill contentHash, rejecting stale同名 configs', () => {
  const oldSpec = {
    transport: 'stdio' as const,
    command: 'npx',
    args: ['old-pkg'],
    url: null,
    env: {},
    headers: {},
    cwd: null,
    bearerTokenEnvVar: null,
    disabled: false,
  };
  const newSpec = {
    ...oldSpec,
    command: 'uvx',
    args: ['mcp-for-blender'],
  };
  const staleRow = rowsFor({
    targets,
    warnings: [],
    entries: [
      {
        serverId: 'blender',
        isBuiltin: false,
        inLibrary: false,
        builtinAvailable: false,
        description: '',
        hasVariantConflict: false,
        canonicalSpec: oldSpec,
        placements: [
          { targetId: 'cc', enabled: true, matchesCanonical: true, spec: oldSpec },
        ],
      },
    ],
  })[0];

  assert.equal(
    verifyWrittenReadback({
      kind: 'mcp',
      targetId: 'cc',
      intendedMcpSpec: newSpec,
      readbackRow: staleRow,
    }),
    false,
  );
  assert.equal(
    verifyWrittenReadback({
      kind: 'mcp',
      targetId: 'cc',
      intendedMcpSpec: oldSpec,
      readbackRow: staleRow,
    }),
    true,
  );

  const skillRow = rowsFor({
    targets,
    warnings: [],
    entries: [
      {
        skillId: 'code-review',
        name: 'code-review',
        description: '',
        isBuiltin: false,
        inLibrary: false,
        hasVariantConflict: false,
        canonicalSourceTargetId: 'cx',
        placements: [
          {
            targetId: 'cc',
            skillPath: 'C:\\Users\\a\\.claude\\skills\\code-review',
            isSharedLink: false,
            disabled: false,
            fileCount: 1,
            contentHash: 'hash-old',
            matchesCanonical: true,
          },
        ],
      },
    ],
  })[0];
  assert.equal(
    verifyWrittenReadback({
      kind: 'skills',
      targetId: 'cc',
      sourceSkillHash: 'hash-new',
      readbackRow: skillRow,
    }),
    false,
  );
  assert.equal(
    verifyWrittenReadback({
      kind: 'skills',
      targetId: 'cc',
      sourceSkillHash: 'hash-old',
      readbackRow: skillRow,
    }),
    true,
  );
});
