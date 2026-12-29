import type { McpServerSpec } from '../../types/clientExtensions';
import {
  isActive,
  platformAliases,
  type Kind,
  type Row,
  type SkillOrder,
  type Target,
} from '../client-extensions/matrix';

const SOURCE_ONLY_PLATFORMS = new Set(['agents', 'codex_system', 'plugin_cache']);
const SENSITIVE_KEY_RE = /key|token|secret|pass|auth|cookie|credential|private/i;

export type ExtensionOrigin = 'user' | 'builtin';
export type ExtensionStatusFilter = 'all' | 'active' | 'inactive' | 'diff';
export type ExtensionTransportFilter = 'all' | 'local_cmd' | 'local_http' | 'remote_http';

export function resolveAgentPlatformId(platformKey: string): string {
  return platformAliases[platformKey] ?? platformKey;
}

export function isSourceOnlyPlatform(platformKey: string): boolean {
  return SOURCE_ONLY_PLATFORMS.has(platformKey);
}

export function isReadOnlyTarget(target: Target, kind: Kind): boolean {
  return (
    isSourceOnlyPlatform(target.platformKey) ||
    (kind === 'mcp' ? target.mcpReadOnly : target.skillsReadOnly)
  );
}

export function isSensitiveKeyName(key: string): boolean {
  return SENSITIVE_KEY_RE.test(key);
}

export function classifyExtensionOrigin(
  row: Row,
  allTargets: Target[],
  kind: Kind,
): ExtensionOrigin {
  const byId = new Map(allTargets.map((t) => [t.targetId, t]));
  for (const targetId of row.sites.keys()) {
    const target = byId.get(targetId);
    if (target && !isReadOnlyTarget(target, kind)) {
      return 'user';
    }
  }
  if (row.entry.inLibrary && !row.entry.isBuiltin) {
    return 'user';
  }
  return 'builtin';
}

export function getBuiltinSourceLabel(row: Row, allTargets: Target[]): string {
  if (row.entry.isBuiltin) return '工作台内置';
  const byId = new Map(allTargets.map((t) => [t.targetId, t]));
  const keys = new Set<string>();
  for (const targetId of row.sites.keys()) {
    const target = byId.get(targetId);
    if (target) keys.add(target.platformKey);
  }
  if (keys.has('codex_system')) return 'Codex 内置';
  if (keys.has('plugin_cache')) return '插件自带';
  if (keys.has('agents')) return '公共目录';
  return '系统只读';
}

export function filterTargetsForAgent(
  targets: Target[],
  agentScope: string,
  kind: Kind,
): Target[] {
  const supporting = targets.filter((t) =>
    kind === 'mcp' ? t.supportsMcp : t.supportsSkills,
  );
  if (!agentScope || agentScope === 'all') {
    return supporting.filter(
      (t) => !isSourceOnlyPlatform(t.platformKey) && (t.detected || Boolean(t.readError)),
    );
  }
  return supporting.filter(
    (t) =>
      !isSourceOnlyPlatform(t.platformKey) &&
      (t.platformKey === agentScope ||
        resolveAgentPlatformId(t.platformKey) === agentScope),
  );
}

function isLoopbackHost(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  return (
    h === 'localhost' ||
    h === '127.0.0.1' ||
    h === '::1' ||
    h === '0.0.0.0' ||
    h.endsWith('.local')
  );
}

function shortenCommand(command: string | null, args: string[]): string {
  const cmd = (command ?? '').trim();
  const base = cmd ? (cmd.split(/[\\/]/).pop() || cmd) : '';
  const shortArgs = (args ?? [])
    .filter((a) => Boolean(a && a.trim()))
    .slice(0, 2)
    .map((a) => (a.length > 36 ? a.split(/[\\/]/).pop() || a : a));
  const combined = [base, ...shortArgs].filter(Boolean).join(' ');
  return combined || '未指定命令';
}

export interface McpEndpointPreview {
  kind: 'local_cmd' | 'local_http' | 'remote_http';
  badge: '本机程序' | '本机服务' | '联网服务';
  summary: string;
  fullSummary: string;
  origin: string | null;
  secretKeyCount: number;
}

export function getMcpEndpointPreview(spec: McpServerSpec): McpEndpointPreview {
  const sensitiveKeys = new Set<string>();
  for (const k of Object.keys(spec.env ?? {})) {
    if (isSensitiveKeyName(k)) sensitiveKeys.add(k);
  }
  for (const k of Object.keys(spec.headers ?? {})) {
    if (isSensitiveKeyName(k)) sensitiveKeys.add(k);
  }
  if (spec.bearerTokenEnvVar?.trim()) {
    sensitiveKeys.add(spec.bearerTokenEnvVar.trim());
  }
  const secretKeyCount = sensitiveKeys.size;

  if (spec.transport === 'stdio') {
    const fullSummary = [spec.command, ...(spec.args ?? [])]
      .filter((s): s is string => Boolean(s && s.trim()))
      .join(' ');
    return {
      kind: 'local_cmd',
      badge: '本机程序',
      summary: shortenCommand(spec.command, spec.args ?? []),
      fullSummary: fullSummary || '未指定命令',
      origin: null,
      secretKeyCount,
    };
  }

  let origin: string | null = null;
  let hostLabel = '';
  let loopback = false;
  if (spec.url?.trim()) {
    try {
      const parsed = new URL(spec.url);
      origin = parsed.origin;
      loopback = isLoopbackHost(parsed.hostname);
      hostLabel = loopback ? `本机端口 ${parsed.host}` : parsed.hostname;
    } catch {
      origin = null;
      hostLabel = '';
    }
  }

  if (loopback) {
    return {
      kind: 'local_http',
      badge: '本机服务',
      summary: hostLabel || '本机端口服务',
      fullSummary: origin ?? spec.url?.trim() ?? '本机服务',
      origin,
      secretKeyCount,
    };
  }

  return {
    kind: 'remote_http',
    badge: '联网服务',
    summary: hostLabel || '联网服务',
    fullSummary: origin ?? '联网服务',
    origin,
    secretKeyCount,
  };
}

export function getTargetSpecSummary(row: Row, targetId: string): string | null {
  const placement = row.sites.get(targetId);
  if (!placement || !('spec' in placement)) return null;
  return getMcpEndpointPreview(placement.spec).fullSummary;
}

export interface RowAgentChip {
  platformId: string;
  displayName: string;
  active: boolean;
  conflict: boolean;
  targetIds: string[];
}

export function cleanDisplayPath(raw: string | null | undefined): string {
  if (!raw) return '';
  let s = raw.trim();
  if (s.startsWith('\\\\?\\UNC\\')) {
    s = `\\\\${s.slice('\\\\?\\UNC\\'.length)}`;
  } else if (s.startsWith('\\\\?\\')) {
    s = s.slice('\\\\?\\'.length);
  }
  const hasUncPrefix = s.startsWith('\\\\');
  s = s.replace(/\\{2,}/g, '\\').replace(/\/{2,}/g, '/');
  if (hasUncPrefix && !s.startsWith('\\\\')) {
    s = `\\${s}`;
  }
  return s;
}

function normalizeCommandBase(cmd: string | null | undefined): string {
  const trimmed = (cmd ?? '').trim();
  if (!trimmed) return '';
  const base = trimmed.split(/[\\/]/).pop() || trimmed;
  return base.toLowerCase().replace(/\.(exe|cmd|bat)$/i, '');
}

function normalizeRecord(rec: Record<string, string> | undefined): string {
  const entries = Object.entries(rec ?? {}).sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify(entries);
}

export interface McpVariantDiffExplanation {
  trivialPathOnly: boolean;
  summary: string;
}

export function explainMcpVariantDiff(
  canonical: McpServerSpec,
  target: McpServerSpec,
): McpVariantDiffExplanation {
  if (canonical.transport !== target.transport) {
    return { trivialPathOnly: false, summary: '连接方式不同' };
  }
  if ((canonical.url ?? '').trim() !== (target.url ?? '').trim()) {
    return { trivialPathOnly: false, summary: '服务地址不同' };
  }
  if (JSON.stringify(canonical.args ?? []) !== JSON.stringify(target.args ?? [])) {
    return { trivialPathOnly: false, summary: '启动参数不同' };
  }
  if (
    normalizeRecord(canonical.env) !== normalizeRecord(target.env) ||
    normalizeRecord(canonical.headers) !== normalizeRecord(target.headers) ||
    (canonical.bearerTokenEnvVar ?? '').trim() !== (target.bearerTokenEnvVar ?? '').trim()
  ) {
    return { trivialPathOnly: false, summary: '环境变量或请求头不同' };
  }
  if ((canonical.cwd ?? '').trim() !== (target.cwd ?? '').trim()) {
    return { trivialPathOnly: false, summary: '工作目录不同' };
  }
  if ((canonical.command ?? '').trim() !== (target.command ?? '').trim()) {
    const aBase = normalizeCommandBase(canonical.command);
    const bBase = normalizeCommandBase(target.command);
    if (aBase && aBase === bBase) {
      return {
        trivialPathOnly: true,
        summary: '仅命令路径写法不同（同一程序）',
      };
    }
    return { trivialPathOnly: false, summary: '启动命令不同' };
  }
  return { trivialPathOnly: false, summary: '配置项略有差异' };
}

export function getRowAgentChips(row: Row, allTargets: Target[]): RowAgentChip[] {
  const byId = new Map(allTargets.map((t) => [t.targetId, t]));
  const grouped = new Map<string, RowAgentChip>();

  for (const [targetId, placement] of row.sites.entries()) {
    const target = byId.get(targetId);
    if (!target || isSourceOnlyPlatform(target.platformKey)) continue;
    if (!isActive(placement)) continue;

    const platformId = resolveAgentPlatformId(target.platformKey);
    const existing = grouped.get(platformId);
    const conflict = Boolean(placement.pendingUpdate || !placement.matchesCanonical);
    if (existing) {
      existing.conflict = existing.conflict || conflict;
      if (!existing.targetIds.includes(targetId)) existing.targetIds.push(targetId);
    } else {
      grouped.set(platformId, {
        platformId,
        displayName: target.displayName,
        active: true,
        conflict,
        targetIds: [targetId],
      });
    }
  }

  return [...grouped.values()].sort((a, b) =>
    a.displayName.localeCompare(b.displayName),
  );
}

export function getRowOtherAgentChips(
  row: Row,
  allTargets: Target[],
  excludeAgentScope?: string,
): RowAgentChip[] {
  const chips = getRowAgentChips(row, allTargets);
  if (!excludeAgentScope || excludeAgentScope === 'all') return chips;
  const normalizedExclude = resolveAgentPlatformId(excludeAgentScope);
  return chips.filter((c) => c.platformId !== normalizedExclude);
}

export function splitRowsByScopedStatus(
  rows: Row[],
  scopedTargets: Target[],
): { activeInScope: Row[]; inactiveInScope: Row[] } {
  const activeInScope: Row[] = [];
  const inactiveInScope: Row[] = [];
  for (const row of rows) {
    if (isRowActiveInTargets(row, scopedTargets)) {
      activeInScope.push(row);
    } else {
      inactiveInScope.push(row);
    }
  }
  return { activeInScope, inactiveInScope };
}

export function isRowActiveInTargets(row: Row, targets: Target[]): boolean {
  return targets.some((t) => isActive(row.sites.get(t.targetId)));
}

export interface ExtensionsKpiSummary {
  total: number;
  activeCount: number;
  remoteCount: number;
  builtinCount: number;
  diffCount: number;
  detectedTargetCount: number;
  writableTargetCount: number;
}

export function computeExtensionsKpis(params: {
  kind: Kind;
  userRows: Row[];
  builtinRows: Row[];
  allTargets: Target[];
  scopedTargets: Target[];
  isScopedAgent: boolean;
}): ExtensionsKpiSummary {
  const { kind, userRows, builtinRows, allTargets, scopedTargets, isScopedAgent } =
    params;
  const activeTargets = isScopedAgent
    ? scopedTargets
    : filterTargetsForAgent(allTargets, 'all', kind);

  const activeCount = userRows.reduce((acc, row) => {
    const on = isScopedAgent
      ? isRowActiveInTargets(row, scopedTargets)
      : row.activeCount > 0;
    return acc + Number(on);
  }, 0);

  const diffCount = userRows.reduce((acc, row) => acc + Number(row.differs), 0);

  const remoteCount =
    kind === 'mcp'
      ? userRows.reduce((acc, row) => {
          if ('serverId' in row.entry) {
            return (
              acc +
              Number(
                getMcpEndpointPreview(row.entry.canonicalSpec).kind === 'remote_http',
              )
            );
          }
          return acc;
        }, 0)
      : 0;

  const detectedTargetCount = activeTargets.filter(
    (t) => t.detected || Boolean(t.readError),
  ).length;
  const writableTargetCount = activeTargets.filter(
    (t) =>
      (t.detected || Boolean(t.readError)) &&
      !(kind === 'mcp' ? t.mcpReadOnly : t.skillsReadOnly),
  ).length;

  return {
    total: userRows.length,
    activeCount,
    remoteCount,
    builtinCount: builtinRows.length,
    diffCount,
    detectedTargetCount,
    writableTargetCount,
  };
}

export function sortExtensionRows(
  rows: Row[],
  kind: Kind,
  order: SkillOrder,
): Row[] {
  const list = [...rows];
  list.sort((a, b) => {
    if (kind === 'mcp') {
      if (a.platformCount !== b.platformCount) return b.platformCount - a.platformCount;
      const aOn = Number(a.activeCount > 0);
      const bOn = Number(b.activeCount > 0);
      if (aOn !== bOn) return bOn - aOn;
      return a.title.localeCompare(b.title);
    }
    if (order === 'platforms') {
      if (a.platformCount !== b.platformCount) return b.platformCount - a.platformCount;
      const aOn = Number(a.activeCount > 0);
      const bOn = Number(b.activeCount > 0);
      if (aOn !== bOn) return bOn - aOn;
      return a.title.localeCompare(b.title);
    }
    if (order === 'installed') {
      const aOn = Number(a.activeCount > 0);
      const bOn = Number(b.activeCount > 0);
      if (aOn !== bOn) return bOn - aOn;
      return a.title.localeCompare(b.title);
    }
    return a.title.localeCompare(b.title);
  });
  return list;
}

export function filterExtensionRows(params: {
  rows: Row[];
  query: string;
  statusFilter: ExtensionStatusFilter;
  transportFilter: ExtensionTransportFilter;
  scopedTargets: Target[] | null;
}): Row[] {
  const { rows, query, statusFilter, transportFilter, scopedTargets } = params;
  const needle = query.trim().toLowerCase();

  return rows.filter((row) => {
    if (needle && !row.search.includes(needle)) return false;

    if (transportFilter !== 'all' && 'serverId' in row.entry) {
      const kind = getMcpEndpointPreview(row.entry.canonicalSpec).kind;
      if (kind !== transportFilter) return false;
    }

    if (statusFilter === 'diff') return row.differs;
    if (statusFilter === 'all') return true;

    const active = scopedTargets
      ? isRowActiveInTargets(row, scopedTargets)
      : row.activeCount > 0;
    return statusFilter === 'active' ? active : !active;
  });
}

export function parentDirOf(filePath: string | null | undefined): string {
  if (!filePath) return '';
  const trimmed = filePath.trim();
  const idx = Math.max(trimmed.lastIndexOf('\\'), trimmed.lastIndexOf('/'));
  if (idx <= 0) return trimmed;
  return trimmed.slice(0, idx);
}
