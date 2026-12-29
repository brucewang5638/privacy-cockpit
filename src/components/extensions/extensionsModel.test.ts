import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  classifyExtensionOrigin,
  cleanDisplayPath,
  computeExtensionsKpis,
  explainMcpVariantDiff,
  filterExtensionRows,
  filterTargetsForAgent,
  getBuiltinSourceLabel,
  getMcpEndpointPreview,
  getRowAgentChips,
  getRowOtherAgentChips,
  isSensitiveKeyName,
  parentDirOf,
  sortExtensionRows,
  splitRowsByScopedStatus,
} from './extensionsModel';
import { rowsFor, type Target } from '../client-extensions/matrix';
import type { McpSnapshot, SkillsSnapshot } from '../../types/clientExtensions';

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
  makeTarget({ targetId: 'cd', platformKey: 'claude_desktop', displayName: 'Claude Desktop' }),
  makeTarget({ targetId: 'cx', platformKey: 'codex', displayName: 'Codex', mcpFormat: 'toml' }),
  makeTarget({ targetId: 'ag', platformKey: 'agents', displayName: 'Shared Agents', mcpReadOnly: true, skillsReadOnly: true }),
  makeTarget({ targetId: 'pc', platformKey: 'plugin_cache', displayName: 'Plugin Cache', mcpReadOnly: true, skillsReadOnly: true }),
  makeTarget({ targetId: 'cs', platformKey: 'codex_system', displayName: 'Codex System', mcpReadOnly: true, skillsReadOnly: true }),
  makeTarget({ targetId: 'nd', platformKey: 'cursor', displayName: 'Cursor', detected: false }),
];

const mcpSnapshot: McpSnapshot = {
  targets,
  warnings: [],
  entries: [
    {
      serverId: 'cockpit-tools',
      isBuiltin: true,
      inLibrary: true,
      builtinAvailable: true,
      description: 'Builtin tool',
      hasVariantConflict: false,
      canonicalSpec: {
        transport: 'stdio',
        command: 'C:\\Users\\bruce\\AppData\\Local\\Cockpit Tools\\bin\\cockpit-cli.exe',
        args: ['mcp'],
        url: null,
        env: { COCKPIT_TOKEN: 'hidden' },
        headers: {},
        cwd: null,
        bearerTokenEnvVar: null,
        disabled: false,
      },
      placements: [],
    },
    {
      serverId: 'idea',
      isBuiltin: false,
      inLibrary: false,
      builtinAvailable: false,
      description: 'Local IDEA MCP',
      hasVariantConflict: false,
      canonicalSpec: {
        transport: 'http',
        command: null,
        args: [],
        url: 'http://127.0.0.1:64342',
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
            transport: 'http',
            command: null,
            args: [],
            url: 'http://127.0.0.1:64342',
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
      serverId: 'github',
      isBuiltin: false,
      inLibrary: true,
      builtinAvailable: false,
      description: 'GitHub remote MCP',
      hasVariantConflict: false,
      canonicalSpec: {
        transport: 'http',
        command: null,
        args: [],
        url: 'https://api.githubcopilot.com/mcp?token=hidden',
        env: {},
        headers: { Authorization: 'Bearer secret' },
        cwd: null,
        bearerTokenEnvVar: 'GITHUB_TOKEN',
        disabled: false,
      },
      placements: [
        {
          targetId: 'cc',
          enabled: true,
          matchesCanonical: true,
          spec: {
            transport: 'http',
            command: null,
            args: [],
            url: 'https://api.githubcopilot.com/mcp?token=hidden',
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
      serverId: 'node_repl',
      isBuiltin: false,
      inLibrary: false,
      builtinAvailable: false,
      description: 'Local REPL',
      hasVariantConflict: true,
      canonicalSpec: {
        transport: 'stdio',
        command: 'C:\\Users\\bruce\\AppData\\Local\\OpenAI\\Codex\\bin\\node_repl.exe',
        args: [],
        url: null,
        env: { PATH: '/bin', TEMP: '/tmp', HOME: '/home/u' },
        headers: {},
        cwd: null,
        bearerTokenEnvVar: null,
        disabled: false,
      },
      placements: [
        {
          targetId: 'cx',
          enabled: true,
          matchesCanonical: false,
          pendingUpdate: true,
          spec: {
            transport: 'stdio',
            command: 'C:\\Users\\bruce\\AppData\\Local\\OpenAI\\Codex\\bin\\node_repl.exe',
            args: [],
            url: null,
            env: { PATH: '/bin', TEMP: '/tmp', HOME: '/home/u' },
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

test('filterTargetsForAgent excludes source-only and undetected in global mode and maps aliases when scoped', () => {
  const globalTargets = filterTargetsForAgent(targets, 'all', 'mcp');
  assert.deepEqual(globalTargets.map((t) => t.targetId), ['cc', 'cd', 'cx']);

  const claudeTargets = filterTargetsForAgent(targets, 'claude_manager', 'mcp');
  assert.deepEqual(claudeTargets.map((t) => t.targetId), ['cc', 'cd']);

  const codexSkillTargets = filterTargetsForAgent(targets, 'codex', 'skills');
  assert.deepEqual(codexSkillTargets.map((t) => t.targetId), ['cx']);
});

test('getMcpEndpointPreview distinguishes local_cmd, local_http (127.0.0.1/localhost), and remote_http', () => {
  const rows = rowsFor(mcpSnapshot);

  const idea = rows.find((r) => r.id === 'idea')!;
  const ideaPreview = getMcpEndpointPreview((idea.entry as McpSnapshot['entries'][number]).canonicalSpec);
  assert.equal(ideaPreview.kind, 'local_http');
  assert.equal(ideaPreview.badge, '本机服务');
  assert.equal(ideaPreview.summary, '本机端口 127.0.0.1:64342');

  const github = rows.find((r) => r.id === 'github')!;
  const ghPreview = getMcpEndpointPreview((github.entry as McpSnapshot['entries'][number]).canonicalSpec);
  assert.equal(ghPreview.kind, 'remote_http');
  assert.equal(ghPreview.badge, '联网服务');
  assert.equal(ghPreview.summary, 'api.githubcopilot.com');
  assert.equal(ghPreview.secretKeyCount, 2);

  const repl = rows.find((r) => r.id === 'node_repl')!;
  const replPreview = getMcpEndpointPreview((repl.entry as McpSnapshot['entries'][number]).canonicalSpec);
  assert.equal(replPreview.kind, 'local_cmd');
  assert.equal(replPreview.badge, '本机程序');
  assert.equal(replPreview.summary, 'node_repl.exe');
  assert.equal(replPreview.secretKeyCount, 0); // PATH, TEMP, HOME are NOT secrets!
  assert.equal(isSensitiveKeyName('PATH'), false);
  assert.equal(isSensitiveKeyName('OPENAI_API_KEY'), true);
});

test('classifyExtensionOrigin separates user items from builtin/plugin_cache/codex_system items', () => {
  const mcpRows = rowsFor(mcpSnapshot);
  assert.equal(classifyExtensionOrigin(mcpRows.find((r) => r.id === 'cockpit-tools')!, targets, 'mcp'), 'builtin');
  assert.equal(classifyExtensionOrigin(mcpRows.find((r) => r.id === 'github')!, targets, 'mcp'), 'user');
  assert.equal(getBuiltinSourceLabel(mcpRows.find((r) => r.id === 'cockpit-tools')!, targets), '工作台内置');

  const skillsSnap: SkillsSnapshot = {
    targets,
    warnings: [],
    entries: [
      {
        skillId: 'plugin-skill',
        name: 'plugin-skill',
        description: '',
        isBuiltin: false,
        inLibrary: false,
        hasVariantConflict: false,
        canonicalSourceTargetId: 'pc',
        placements: [
          {
            targetId: 'pc',
            skillPath: '/cache/plugin-skill',
            isSharedLink: false,
            disabled: false,
            fileCount: 2,
            contentHash: 'abc',
            matchesCanonical: true,
          },
        ],
      },
      {
        skillId: 'sys-skill',
        name: 'sys-skill',
        description: '',
        isBuiltin: false,
        inLibrary: false,
        hasVariantConflict: false,
        canonicalSourceTargetId: 'cs',
        placements: [
          {
            targetId: 'cs',
            skillPath: '/sys/sys-skill',
            isSharedLink: false,
            disabled: false,
            fileCount: 1,
            contentHash: 'def',
            matchesCanonical: true,
          },
        ],
      },
      {
        skillId: 'my-skill',
        name: 'my-skill',
        description: '',
        isBuiltin: false,
        inLibrary: false,
        hasVariantConflict: false,
        canonicalSourceTargetId: 'cc',
        placements: [
          {
            targetId: 'cc',
            skillPath: '/user/my-skill',
            isSharedLink: false,
            disabled: false,
            fileCount: 1,
            contentHash: 'ghi',
            matchesCanonical: true,
          },
        ],
      },
    ],
  };

  const skillRows = rowsFor(skillsSnap);
  assert.equal(classifyExtensionOrigin(skillRows.find((r) => r.id === 'plugin-skill')!, targets, 'skills'), 'builtin');
  assert.equal(getBuiltinSourceLabel(skillRows.find((r) => r.id === 'plugin-skill')!, targets), '插件自带');
  assert.equal(classifyExtensionOrigin(skillRows.find((r) => r.id === 'sys-skill')!, targets, 'skills'), 'builtin');
  assert.equal(getBuiltinSourceLabel(skillRows.find((r) => r.id === 'sys-skill')!, targets), 'Codex 内置');
  assert.equal(classifyExtensionOrigin(skillRows.find((r) => r.id === 'my-skill')!, targets, 'skills'), 'user');
});

test('computeExtensionsKpis counts only real external remote_http services and user rows', () => {
  const rows = rowsFor(mcpSnapshot);
  const userRows = rows.filter((r) => classifyExtensionOrigin(r, targets, 'mcp') === 'user');
  const builtinRows = rows.filter((r) => classifyExtensionOrigin(r, targets, 'mcp') === 'builtin');

  const kpis = computeExtensionsKpis({
    kind: 'mcp',
    userRows,
    builtinRows,
    allTargets: targets,
    scopedTargets: filterTargetsForAgent(targets, 'all', 'mcp'),
    isScopedAgent: false,
  });
  assert.equal(kpis.total, 3); // idea, github, node_repl (excludes unused cockpit-tools)
  assert.equal(kpis.builtinCount, 1);
  assert.equal(kpis.remoteCount, 1); // ONLY github — NOT 127.0.0.1 idea!
  assert.equal(kpis.diffCount, 1);

  assert.deepEqual(
    filterExtensionRows({
      rows: userRows,
      query: '',
      statusFilter: 'all',
      transportFilter: 'local_http',
      scopedTargets: null,
    }).map((r) => r.id),
    ['idea'],
  );
  assert.deepEqual(
    filterExtensionRows({
      rows: userRows,
      query: '',
      statusFilter: 'all',
      transportFilter: 'remote_http',
      scopedTargets: null,
    }).map((r) => r.id),
    ['github'],
  );

  const sorted = sortExtensionRows(userRows, 'mcp', 'name');
  assert.equal(sorted.length, 3);
  assert.equal(getRowAgentChips(rows.find((r) => r.id === 'github')!, targets).length, 1);
});

test('ExtensionsHubPage stays native, uses plain Chinese labels, and has origin separation', () => {
  const src = readFileSync(new URL('../../pages/ExtensionsHubPage.tsx', import.meta.url), 'utf8');
  assert.ok(!src.includes('ClientExtensionsPage'));
  assert.ok(!src.includes('cx-matrix'));
  assert.ok(!src.includes('dt-kpi-strip')); // Removed fixed 4-cell KPI strip
  assert.ok(!src.includes('公共库')); // Renamed to 本机库
  assert.ok(src.includes('工具自带'));
  assert.ok(src.includes('我的'));
  assert.ok(src.includes('从其他工具添加'));
  assert.ok(src.includes('看用法'));
  assert.ok(src.includes('ex-checkbox'));
  assert.ok(!src.includes('分配给 AI'));
  assert.ok(!src.includes('多工具共用'));
  assert.ok(!src.includes('也用于：'));
  assert.ok(!src.includes('ex-other-agents'));
  assert.ok(!src.includes('ui/Switch'));
  const drawerSrc = readFileSync(
    new URL('./ExtensionDetailDrawer.tsx', import.meta.url),
    'utf8',
  );
  assert.ok(!drawerSrc.includes('ui/Switch'));
  assert.ok(!drawerSrc.includes('公共库'));
  assert.ok(drawerSrc.includes('本机库'));
  assert.ok(!src.includes('KeyRound')); // Removed confusing 🔑N badges from list rows
  assert.equal(parentDirOf('C:\\Users\\a\\.claude\\settings.json'), 'C:\\Users\\a\\.claude');
});

test('cleanDisplayPath strips Windows verbatim prefixes and normalizes duplicate slashes', () => {
  assert.equal(
    cleanDisplayPath('\\\\?\\C:\\Users\\bruce\\.agents\\skills\\claude-handoff'),
    'C:\\Users\\bruce\\.agents\\skills\\claude-handoff',
  );
  assert.equal(
    cleanDisplayPath('\\\\?\\UNC\\server\\share\\skills'),
    '\\\\server\\share\\skills',
  );
  assert.equal(
    cleanDisplayPath('C:\\Users\\bruce//.gemini//config/skills'),
    'C:\\Users\\bruce/.gemini/config/skills',
  );
  assert.equal(cleanDisplayPath(null), '');
});

test('explainMcpVariantDiff identifies path-only differences vs real config changes', () => {
  const base = {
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
  const pathDiff = explainMcpVariantDiff(base, {
    ...base,
    command: 'C:\\Users\\bruce\\.local\\bin\\uvx.EXE',
  });
  assert.equal(pathDiff.trivialPathOnly, true);
  assert.equal(pathDiff.summary, '仅命令路径写法不同（同一程序）');

  const cmdDiff = explainMcpVariantDiff(base, { ...base, command: 'npx' });
  assert.equal(cmdDiff.trivialPathOnly, false);
  assert.equal(cmdDiff.summary, '启动命令不同');

  const argsDiff = explainMcpVariantDiff(base, { ...base, args: ['other-pkg'] });
  assert.equal(argsDiff.trivialPathOnly, false);
  assert.equal(argsDiff.summary, '启动参数不同');

  const urlDiff = explainMcpVariantDiff(
    { ...base, transport: 'http', command: null, args: [], url: 'http://127.0.0.1:3000' },
    { ...base, transport: 'http', command: null, args: [], url: 'http://127.0.0.1:4000' },
  );
  assert.equal(urlDiff.trivialPathOnly, false);
  assert.equal(urlDiff.summary, '服务地址不同');

  const envDiff = explainMcpVariantDiff(base, { ...base, env: { FOO: 'bar' } });
  assert.equal(envDiff.trivialPathOnly, false);
  assert.equal(envDiff.summary, '环境变量或请求头不同');
});

test('splitRowsByScopedStatus and getRowOtherAgentChips separate active items and exclude current agent', () => {
  const rows = rowsFor(mcpSnapshot);
  const cxTargets = filterTargetsForAgent(targets, 'codex', 'mcp');
  const { activeInScope, inactiveInScope } = splitRowsByScopedStatus(rows, cxTargets);

  assert.deepEqual(activeInScope.map((r) => r.id), ['node_repl']);
  assert.ok(inactiveInScope.some((r) => r.id === 'github'));
  assert.ok(inactiveInScope.some((r) => r.id === 'idea'));

  const github = rows.find((r) => r.id === 'github')!;
  const othersFromCodex = getRowOtherAgentChips(github, targets, 'codex');
  assert.deepEqual(othersFromCodex.map((c) => c.platformId), ['claude_manager']);

  const othersFromClaude = getRowOtherAgentChips(github, targets, 'claude_manager');
  assert.equal(othersFromClaude.length, 0);
});
