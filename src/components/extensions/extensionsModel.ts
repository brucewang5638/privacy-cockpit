import type {
  McpServerSpec,
  SyncMcpRequest,
  SyncSkillRequest,
} from '../../types/clientExtensions';
import { COCKPIT_LIBRARY_SOURCE } from '../../types/clientExtensions';
import {
  isActive,
  physicalGroups,
  platformAliases,
  unknownServer,
  type Kind,
  type Row,
  type SkillOrder,
  type Target,
} from '../client-extensions/matrix';
import {
  CATEGORY_LABEL_MAP,
  resolveCapabilityProfile,
  resolveIntentExpansion,
  type CapabilityCategoryId,
  type CapabilityUsageGuide,
} from './capabilityCatalog';
import type { CapabilityUserMeta } from '../../stores/useCapabilityMetaStore';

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

export interface RowClientChip {
  targetId: string;
  platformId: string;
  displayName: string;
  conflict: boolean;
}

export function getRowClientChips(
  row: Row,
  allTargets: Target[],
  columns: Array<{ key: string; title: string }> = [],
): RowClientChip[] {
  const byId = new Map(allTargets.map((t) => [t.targetId, t]));
  const clients: RowClientChip[] = [];

  for (const [targetId, placement] of row.sites.entries()) {
    const target = byId.get(targetId);
    if (!target || isSourceOnlyPlatform(target.platformKey)) continue;
    if (!isActive(placement)) continue;
    clients.push({
      targetId,
      platformId: resolveAgentPlatformId(target.platformKey),
      displayName: formatTargetLabel(target, columns),
      conflict: Boolean(placement.pendingUpdate || !placement.matchesCanonical),
    });
  }

  return clients.sort((a, b) => a.displayName.localeCompare(b.displayName));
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

export function formatTargetLabel(target: Target, columns: Array<{ key: string; title: string }>): string {
  if (target.isDefaultInstance) return target.displayName;
  const col = columns.find((c) => c.key === target.platformKey);
  if (!col || col.title.trim().toLowerCase() === target.displayName.trim().toLowerCase()) {
    return target.displayName;
  }
  return `${col.title} · ${target.displayName}`;
}

export function parentDirOf(filePath: string | null | undefined): string {
  if (!filePath) return '';
  const trimmed = filePath.trim();
  const idx = Math.max(trimmed.lastIndexOf('\\'), trimmed.lastIndexOf('/'));
  if (idx <= 0) return trimmed;
  return trimmed.slice(0, idx);
}

/* ==================== Unified Capability Model (首版 A & B) ==================== */

export type CapabilityKindFilter = 'all' | 'skills' | 'mcp';
export type CapabilityStatusFilter =
  | 'all'
  | 'installed'
  | 'available_elsewhere'
  | 'library_only'
  | 'attention'
  | 'diff';
export type CapabilitySortOrder = 'recommended' | 'platforms' | 'name';

export type CapabilityStatusKind =
  | 'installed'
  | 'installed_shared'
  | 'configured_unverified'
  | 'library_only'
  | 'available_elsewhere'
  | 'not_installed'
  | 'needs_auth'
  | 'missing_binary'
  | 'needs_reload'
  | 'config_error';

export type CapabilitySearchGroup = 'current' | 'other_tools' | 'library' | 'builtin';

export interface CapabilityStatusInfo {
  kind: CapabilityStatusKind;
  label: string;
  tone: 'safe' | 'info' | 'warn' | 'err' | 'muted';
  needsAttention: boolean;
  reason?: string;
  nextActionLabel?: string;
  evidenceNote: string;
}

export interface CapabilityItem {
  uid: string;
  kind: Kind;
  row: Row;
  origin: ExtensionOrigin;
  builtinSourceLabel: string;
  zhTitle: string | null;
  displayTitle: string;
  rawName: string;
  summary: string;
  categories: CapabilityCategoryId[];
  tags: string[];
  pinned: boolean;
  hasUserAnnotation: boolean;
  usageGuide: CapabilityUsageGuide;
  mcpPreview: McpEndpointPreview | null;
  status: CapabilityStatusInfo;
  hasMeaningfulDiff: boolean;
  isSharedInScope: boolean;
  isActiveInScope: boolean;
  coveredAgents: RowAgentChip[];
  coveredClients: RowClientChip[];
  availableSourceAgents: RowAgentChip[];
  searchGroup?: CapabilitySearchGroup;
  searchScore?: number;
}

export function sanitizeMcpSpecForCopy(spec: McpServerSpec): {
  spec: McpServerSpec;
  strippedKeys: string[];
} {
  const stripped = new Set<string>();
  const cleanEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries(spec.env ?? {})) {
    if (isSensitiveKeyName(k)) {
      stripped.add(k);
    } else {
      cleanEnv[k] = v;
    }
  }
  const cleanHeaders: Record<string, string> = {};
  for (const [k, v] of Object.entries(spec.headers ?? {})) {
    if (isSensitiveKeyName(k)) {
      stripped.add(k);
    } else {
      cleanHeaders[k] = v;
    }
  }
  return {
    spec: {
      ...spec,
      env: cleanEnv,
      headers: cleanHeaders,
      disabled: false,
    },
    strippedKeys: [...stripped].sort(),
  };
}

export function hasMeaningfulMcpDiff(row: Row): boolean {
  if (!row.differs || !('serverId' in row.entry)) return row.differs;
  const canonical = row.entry.canonicalSpec;
  for (const placement of row.sites.values()) {
    if (!('spec' in placement)) continue;
    if (placement.matchesCanonical && !placement.pendingUpdate) continue;
    const diff = explainMcpVariantDiff(canonical, placement.spec);
    if (!diff.trivialPathOnly) return true;
  }
  return false;
}

function mcpLikelyNeedsAuth(spec: McpServerSpec, preview: McpEndpointPreview | null): boolean {
  if (!preview || preview.kind !== 'remote_http') return false;
  const hasAuthHeader = Object.keys(spec.headers ?? {}).some((k) =>
    isSensitiveKeyName(k),
  );
  if (hasAuthHeader) return false;
  if (spec.bearerTokenEnvVar?.trim()) return true;
  const host = preview.origin?.toLowerCase() ?? '';
  return host.includes('github') || host.includes('gitlab') || host.includes('linear');
}

function computeStatusInfo(params: {
  kind: Kind;
  row: Row;
  mcpPreview: McpEndpointPreview | null;
  scopedTargets: Target[];
  isScopedAgent: boolean;
  coveredAgents: RowAgentChip[];
  reloadFailedTargetIds: Set<string>;
  selectedAgentLabel: string;
}): CapabilityStatusInfo {
  const {
    kind,
    row,
    mcpPreview,
    scopedTargets,
    isScopedAgent,
    coveredAgents,
    reloadFailedTargetIds,
    selectedAgentLabel,
  } = params;
  const isMcp = kind === 'mcp';
  const relevantTargets = isScopedAgent ? scopedTargets : [];
  const activeHere = isScopedAgent
    ? isRowActiveInTargets(row, scopedTargets)
    : row.activeCount > 0;

  // 1. Real blocker: read error or unknown/unparseable server spec
  const errorTarget = (isScopedAgent ? relevantTargets : []).find(
    (t) => t.readError || unknownServer(row.sites.get(t.targetId)),
  );
  if (errorTarget) {
    return {
      kind: 'config_error',
      label: '配置异常',
      tone: 'err',
      needsAttention: true,
      reason: errorTarget.readError || '配置格式无法解析，缺少必要命令或地址',
      nextActionLabel: '去处理',
      evidenceNote: `由本机扫描检测（目标：${errorTarget.displayName}）`,
    };
  }

  // 2. Real blocker: builtin CLI missing when already in library or configured
  if (
    isMcp &&
    'serverId' in row.entry &&
    row.entry.isBuiltin &&
    !row.entry.builtinAvailable &&
    activeHere
  ) {
    return {
      kind: 'missing_binary',
      label: '缺少本机程序',
      tone: 'warn',
      needsAttention: true,
      reason: '未检测到对应的本机命令行程序，无法启动该服务',
      nextActionLabel: '查看安装步骤',
      evidenceNote: '由松松本机环境检查发现，尚未探测目标工具加载结果',
    };
  }

  // 3. Real blocker: reload explicitly failed on an active target
  const reloadFailedTarget = (isScopedAgent ? relevantTargets : []).find(
    (t) => reloadFailedTargetIds.has(t.targetId) && isActive(row.sites.get(t.targetId)),
  );
  if (reloadFailedTarget) {
    return {
      kind: 'needs_reload',
      label: '需要重载',
      tone: 'warn',
      needsAttention: true,
      reason: '配置已写入，但自动通知客户端刷新失败，需要手动重启或重载',
      nextActionLabel: '查看重载方法',
      evidenceNote: `自动刷新结果：${reloadFailedTarget.displayName} 未确认刷新`,
    };
  }

  // 4. Shared skill check in current scope
  const isSharedHere =
    !isMcp &&
    isScopedAgent &&
    scopedTargets.some((t) => {
      const p = row.sites.get(t.targetId);
      return Boolean(p && 'skillPath' in p && (p.isSharedLink || p.inheritedFrom));
    });

  if (activeHere) {
    if (isMcp && 'serverId' in row.entry) {
      if (mcpLikelyNeedsAuth(row.entry.canonicalSpec, mcpPreview)) {
        return {
          kind: 'needs_auth',
          label: '已配置 · 需确认授权',
          tone: 'info',
          needsAttention: false,
          reason: '该联网服务可能需要令牌或登录授权后才能读取数据',
          nextActionLabel: isScopedAgent ? '看用法' : '添加到其他工具',
          evidenceNote: '已读取本机配置文件；目标 AI 是否已授权并加载需在客户端内确认',
        };
      }
      return {
        kind: 'configured_unverified',
        label: '已配置 · 未验证',
        tone: 'info',
        needsAttention: false,
        nextActionLabel: isScopedAgent ? '看用法' : '添加到其他工具',
        evidenceNote: '已读取本机配置文件；尚未探测服务连接或目标 AI 加载结果',
      };
    }

    if (isSharedHere) {
      return {
        kind: 'installed_shared',
        label: '已安装 · 共享',
        tone: 'safe',
        needsAttention: false,
        nextActionLabel: isScopedAgent ? '看用法' : '添加到其他工具',
        evidenceNote: '已通过共享目录找到技能文件；是否在实际对话中使用需在目标 AI 内确认',
      };
    }

    return {
      kind: 'installed',
      label: '已安装',
      tone: 'safe',
      needsAttention: false,
      nextActionLabel: isScopedAgent ? '看用法' : '添加到其他工具',
      evidenceNote: '已在本机目录找到技能文件；是否实际采用需在目标 AI 内确认',
    };
  }

  // 5. Missing in scoped agent, but available on other tools
  if (isScopedAgent && coveredAgents.length > 0) {
    return {
      kind: 'available_elsewhere',
      label: `可从 ${coveredAgents[0].displayName} 添加`,
      tone: 'info',
      needsAttention: false,
      nextActionLabel: `添加到 ${selectedAgentLabel}`,
      evidenceNote: `当前工具尚未配置；可从 ${coveredAgents.map((c) => c.displayName).join('、')} 复用`,
    };
  }

  // 6. Only in local library
  if (row.entry.inLibrary) {
    return {
      kind: 'library_only',
      label: '已收录 · 尚未添加到 AI',
      tone: 'muted',
      needsAttention: false,
      nextActionLabel: isScopedAgent ? `添加到 ${selectedAgentLabel}` : '选择工具',
      evidenceNote: '仅保存在本机库中，尚未添加到任何 AI 工具',
    };
  }

  return {
    kind: 'not_installed',
    label: isMcp ? '未配置' : '未安装',
    tone: 'muted',
    needsAttention: false,
    nextActionLabel: isScopedAgent ? `添加到 ${selectedAgentLabel}` : '选择工具',
    evidenceNote: '当前未在目标工具上检测到该条目',
  };
}

export function buildCapabilityItems(params: {
  mcpRows: Row[];
  skillRows: Row[];
  mcpTargets: Target[];
  skillTargets: Target[];
  columns?: Array<{ key: string; title: string }>;
  selectedAgent: string;
  selectedAgentLabel: string;
  userMetaByUid: Record<string, CapabilityUserMeta>;
  reloadFailedTargetIds?: Set<string>;
}): CapabilityItem[] {
  const {
    mcpRows,
    skillRows,
    mcpTargets,
    skillTargets,
    columns = [],
    selectedAgent,
    selectedAgentLabel,
    userMetaByUid,
    reloadFailedTargetIds = new Set<string>(),
  } = params;
  const isScopedAgent = Boolean(selectedAgent && selectedAgent !== 'all');
  const scopedMcpTargets = filterTargetsForAgent(mcpTargets, selectedAgent, 'mcp');
  const scopedSkillTargets = filterTargetsForAgent(skillTargets, selectedAgent, 'skills');

  const out: CapabilityItem[] = [];

  const appendRows = (kind: Kind, rows: Row[], allTargets: Target[], scopedTargets: Target[]) => {
    for (const row of rows) {
      const uid = `${kind}:${row.id}`;
      const origin = classifyExtensionOrigin(row, allTargets, kind);
      const mcpEntry = 'serverId' in row.entry ? row.entry : null;
      const mcpPreview = mcpEntry ? getMcpEndpointPreview(mcpEntry.canonicalSpec) : null;
      const resolved = resolveCapabilityProfile(
        kind,
        row.id,
        row.title,
        row.entry.description,
        mcpPreview?.badge,
      );
      const meta = userMetaByUid[uid];
      const hasUserAnnotation = Boolean(
        meta?.customName?.trim() ||
          meta?.customSummary?.trim() ||
          (meta?.customCategories && meta.customCategories.length > 0) ||
          (meta?.customTags && meta.customTags.length > 0) ||
          meta?.customPrompt?.trim(),
      );
      const zhTitle = meta?.customName?.trim() || resolved.zhTitle;
      const displayTitle = zhTitle || row.title;
      const summary = meta?.customSummary?.trim() || resolved.summary;
      const categories =
        meta?.customCategories && meta.customCategories.length > 0
          ? meta.customCategories
          : resolved.categories;
      const tags = [
        ...new Set([...resolved.tags, ...(meta?.customTags ?? [])].filter(Boolean)),
      ];
      const usageGuide: CapabilityUsageGuide = meta?.customPrompt?.trim()
        ? {
            ...resolved.usageGuide,
            samplePrompt: meta.customPrompt.trim(),
            isGenericPrompt: false,
          }
        : resolved.usageGuide;

      const coveredAgents = getRowAgentChips(row, allTargets);
      const coveredClients = getRowClientChips(row, allTargets, columns);
      const excluded = isScopedAgent ? resolveAgentPlatformId(selectedAgent) : '';
      const availableSourceAgents = coveredAgents.filter((c) => c.platformId !== excluded);
      const isActiveInScope = isScopedAgent
        ? isRowActiveInTargets(row, scopedTargets)
        : row.activeCount > 0;
      const isSharedInScope =
        kind === 'skills' &&
        (isScopedAgent ? scopedTargets : allTargets).some((t) => {
          const p = row.sites.get(t.targetId);
          return Boolean(p && 'skillPath' in p && (p.isSharedLink || p.inheritedFrom));
        });

      const status = computeStatusInfo({
        kind,
        row,
        mcpPreview,
        scopedTargets,
        isScopedAgent,
        coveredAgents,
        reloadFailedTargetIds,
        selectedAgentLabel,
      });

      out.push({
        uid,
        kind,
        row,
        origin,
        builtinSourceLabel: origin === 'builtin' ? getBuiltinSourceLabel(row, allTargets) : '',
        zhTitle,
        displayTitle,
        rawName: row.title,
        summary,
        categories,
        tags,
        pinned: Boolean(meta?.pinned),
        hasUserAnnotation,
        usageGuide,
        mcpPreview,
        status,
        hasMeaningfulDiff: kind === 'mcp' ? hasMeaningfulMcpDiff(row) : row.differs,
        isSharedInScope,
        isActiveInScope,
        coveredAgents,
        coveredClients,
        availableSourceAgents,
      });
    }
  };

  appendRows('skills', skillRows, skillTargets, scopedSkillTargets);
  appendRows('mcp', mcpRows, mcpTargets, scopedMcpTargets);
  return out;
}

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesToken(haystack: string, token: string): boolean {
  const h = haystack.toLowerCase();
  const t = token.toLowerCase().trim();
  if (!t) return false;
  const isAscii = /^[a-z0-9_.\s-]+$/.test(t);
  if (isAscii && (t.length <= 4 || t.includes(' '))) {
    const re = new RegExp(`(^|[^a-z0-9])${escapeRegex(t)}([^a-z0-9]|$)`, 'i');
    return re.test(h);
  }
  return h.includes(t);
}

export function scoreCapabilitySearch(item: CapabilityItem, rawQuery: string): number {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return 0;

  const rawName = item.rawName.toLowerCase();
  const displayTitle = item.displayTitle.toLowerCase();
  const zhTitle = (item.zhTitle ?? '').toLowerCase();
  const summary = item.summary.toLowerCase();
  const desc = (item.row.entry.description ?? '').toLowerCase();
  const tagText = item.tags.join(' | ').toLowerCase();
  const catText = item.categories.map((c) => CATEGORY_LABEL_MAP[c] ?? '').join(' | ').toLowerCase();
  const extraSearch = item.row.search.toLowerCase();
  const combinedHaystack = `${rawName} ${displayTitle} ${zhTitle} ${summary} ${desc} ${tagText}`;
  const expansion = resolveIntentExpansion(q);

  // 1. Exact title / raw name / exact curated tag match
  if (rawName === q || displayTitle === q || zhTitle === q) return 120;
  if (item.tags.some((t) => t.toLowerCase() === q || t.toLowerCase().replace(/\s+/g, '') === q.replace(/\s+/g, ''))) {
    return 120;
  }

  // 2. Direct word-bounded match on title / raw name
  if (matchesToken(rawName, q) || matchesToken(displayTitle, q) || matchesToken(zhTitle, q)) {
    return 85;
  }

  // 3. Direct match on tags / categories
  if (matchesToken(tagText, q) || matchesToken(catText, q)) return 75;

  // 4. Composite multi-concept query (e.g. `从 GitHub 安装技能` matches ASCII `github` + intent `install`)
  const asciiParts = (q.match(/[a-z][a-z0-9_.-]{2,}/g) ?? []).filter((w) => w !== 'the');
  if (asciiParts.length > 0 && expansion.tokens.length > 0) {
    const matchesAscii = asciiParts.every((part) => matchesToken(combinedHaystack, part));
    const matchesTitleIntent = expansion.titleTokens.some(
      (term) => rawName === term || matchesToken(rawName, term) || matchesToken(displayTitle, term),
    );
    const matchesBodyIntent = expansion.tokens.some((term) => matchesToken(combinedHaystack, term));
    if (matchesAscii && matchesTitleIntent) return 115;
    if (matchesAscii && matchesBodyIntent) return 72;
  }

  // 5. Title-only intent tokens (prevents description-only false hits like `skill-installer` on `查 PR`)
  for (const term of expansion.titleTokens) {
    if (rawName === term || displayTitle === term || zhTitle === term) return 110;
    if (matchesToken(rawName, term) || matchesToken(displayTitle, term) || matchesToken(zhTitle, term)) {
      return 80;
    }
    if (matchesToken(tagText, term)) return 75;
  }

  // 6. General intent tokens matched on titles / tags
  if (expansion.tokens.length > 0) {
    for (const term of expansion.tokens) {
      if (rawName === term || displayTitle === term || zhTitle === term) return 110;
      if (matchesToken(rawName, term) || matchesToken(displayTitle, term) || matchesToken(zhTitle, term)) {
        return 80;
      }
      if (matchesToken(tagText, term)) return 75;
    }
    if (expansion.relatedIds.includes(rawName)) {
      return 65;
    }
  }

  // 7. Direct match on summary / description / command
  if (matchesToken(summary, q) || matchesToken(desc, q) || matchesToken(extraSearch, q)) {
    return 35;
  }

  // 8. High-precision synonym match on summary / description (word-bounded!)
  if (expansion.tokens.length > 0) {
    for (const term of expansion.tokens) {
      if (matchesToken(summary, term) || matchesToken(desc, term)) return 25;
    }
  }

  return 0;
}

export function rankAndFilterCapabilities(params: {
  items: CapabilityItem[];
  kindFilter: CapabilityKindFilter;
  originTab: ExtensionOrigin;
  categoryFilter: CapabilityCategoryId | 'all';
  statusFilter: CapabilityStatusFilter;
  sortOrder: CapabilitySortOrder;
  query: string;
  isScopedAgent: boolean;
}): CapabilityItem[] {
  const {
    items,
    kindFilter,
    originTab,
    categoryFilter,
    statusFilter,
    sortOrder,
    query,
    isScopedAgent,
  } = params;
  const hasQuery = query.trim().length > 0;
  const results: CapabilityItem[] = [];

  for (const item of items) {
    if (kindFilter !== 'all' && item.kind !== kindFilter) continue;

    // When searching with a query in scoped mode, automatically search across
    // current tool, other tools, local library, and builtin so Scene A works.
    if (!hasQuery && originTab === 'user' && item.origin !== 'user') continue;
    if (!hasQuery && originTab === 'builtin' && item.origin !== 'builtin') continue;
    if (hasQuery && originTab === 'builtin' && item.origin !== 'builtin') continue;

    if (categoryFilter !== 'all' && !item.categories.includes(categoryFilter)) continue;

    if (statusFilter === 'installed' && !item.isActiveInScope) continue;
    if (
      statusFilter === 'available_elsewhere' &&
      !(isScopedAgent && !item.isActiveInScope && item.availableSourceAgents.length > 0)
    ) {
      continue;
    }
    if (
      statusFilter === 'library_only' &&
      !(item.row.entry.inLibrary && item.row.activeCount === 0)
    ) {
      continue;
    }
    if (statusFilter === 'attention' && !item.status.needsAttention) continue;
    if (statusFilter === 'diff' && !item.hasMeaningfulDiff) continue;

    // Default single-agent view (no query, no status override, origin=user):
    // show items installed or with actionable error in this tool.
    if (
      isScopedAgent &&
      !hasQuery &&
      originTab === 'user' &&
      statusFilter === 'all' &&
      !item.isActiveInScope &&
      !item.status.needsAttention
    ) {
      continue;
    }

    let searchScore = 0;
    if (hasQuery) {
      searchScore = scoreCapabilitySearch(item, query);
      if (searchScore <= 0) continue;
    }

    let searchGroup: CapabilitySearchGroup | undefined;
    if (isScopedAgent) {
      if (item.origin === 'builtin') searchGroup = 'builtin';
      else if (item.isActiveInScope || item.status.needsAttention) searchGroup = 'current';
      else if (item.availableSourceAgents.length > 0) searchGroup = 'other_tools';
      else searchGroup = 'library';
    }

    results.push({ ...item, searchScore, searchGroup });
  }

  results.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    if (hasQuery && (a.searchScore ?? 0) !== (b.searchScore ?? 0)) {
      return (b.searchScore ?? 0) - (a.searchScore ?? 0);
    }
    if (isScopedAgent && a.isActiveInScope !== b.isActiveInScope) {
      return a.isActiveInScope ? -1 : 1;
    }
    if (sortOrder === 'platforms') {
      if (a.row.platformCount !== b.row.platformCount) {
        return b.row.platformCount - a.row.platformCount;
      }
      return a.displayTitle.localeCompare(b.displayTitle, 'zh-CN');
    }
    if (sortOrder === 'name') {
      return a.displayTitle.localeCompare(b.displayTitle, 'zh-CN');
    }
    // recommended
    if (a.status.needsAttention !== b.status.needsAttention) {
      return a.status.needsAttention ? -1 : 1;
    }
    if (a.row.platformCount !== b.row.platformCount) {
      return b.row.platformCount - a.row.platformCount;
    }
    if (a.isActiveInScope !== b.isActiveInScope) {
      return a.isActiveInScope ? -1 : 1;
    }
    return a.displayTitle.localeCompare(b.displayTitle, 'zh-CN');
  });

  return results;
}

/* ==================== Cross-Tool Transfer Plan Engine (首版 B) ==================== */

export type TransferDisposition =
  | 'will_add'
  | 'will_replace'
  | 'skip_existing'
  | 'skip_shared'
  | 'keep_target_diff'
  | 'unsupported';

export interface TransferPreviewEntry {
  uid: string;
  kind: Kind;
  entryId: string;
  title: string;
  targetId: string;
  targetLabel: string;
  sourceId: string;
  disposition: TransferDisposition;
  reason: string;
  diffSummary?: string;
  strippedSecretKeys: string[];
  needsAuthHint?: string;
  sharedImpactNames: string[];
  canOptInReplace: boolean;
}

export interface CapabilityTransferPlan {
  entries: TransferPreviewEntry[];
  mcpRequests: SyncMcpRequest[];
  skillRequests: SyncSkillRequest[];
  actionableCount: number;
  addCount: number;
  replaceCount: number;
  skipCount: number;
  keepDiffCount: number;
  unsupportedCount: number;
  strippedSecretSummary: string[];
}

export function buildCapabilityTransferPlan(params: {
  items: CapabilityItem[];
  destinationTargets: Target[];
  sourceByUid: Map<string, string>;
  replaceUids: Set<string>;
  allMcpTargets: Target[];
  allSkillTargets: Target[];
  targetLabelFn?: (t: Target) => string;
}): CapabilityTransferPlan {
  const {
    items,
    destinationTargets,
    sourceByUid,
    replaceUids,
    allMcpTargets,
    allSkillTargets,
    targetLabelFn = (t) => t.displayName,
  } = params;

  const entries: TransferPreviewEntry[] = [];
  const mcpRequests: SyncMcpRequest[] = [];
  const skillRequests: SyncSkillRequest[] = [];
  const allStripped = new Set<string>();

  for (const item of items) {
    const isMcp = item.kind === 'mcp';
    const row = item.row;
    const allTargetsForKind = isMcp ? allMcpTargets : allSkillTargets;
    const optInReplace = replaceUids.has(item.uid);

    const fallbackSource = row.entry.inLibrary || row.entry.isBuiltin
      ? COCKPIT_LIBRARY_SOURCE
      : 'skillId' in row.entry
        ? row.entry.canonicalSourceTargetId ?? row.entry.placements[0]?.targetId ?? ''
        : row.entry.placements[0]?.targetId ?? '';
    const sourceId = sourceByUid.get(item.uid) || fallbackSource;

    const addTargetIds: string[] = [];
    const replaceTargetIds: string[] = [];
    let resolvedCleanSpec: McpServerSpec | null = null;
    let strippedKeys: string[] = [];

    if (isMcp && 'serverId' in row.entry) {
      const rawSpec =
        sourceId === COCKPIT_LIBRARY_SOURCE
          ? row.entry.canonicalSpec
          : (() => {
              const p = row.sites.get(sourceId);
              return p && 'spec' in p ? p.spec : row.entry.canonicalSpec;
            })();
      const sanitized = sanitizeMcpSpecForCopy(rawSpec);
      resolvedCleanSpec = sanitized.spec;
      strippedKeys = sanitized.strippedKeys;
      for (const k of strippedKeys) allStripped.add(k);
    }

    // Deduplicate physical destination groups for shared skill directories
    const seenPhysical = new Set<string>();
    const specForDestination = (spec: McpServerSpec, dest: Target): McpServerSpec =>
      dest.mcpFormat === 'json' && spec.bearerTokenEnvVar
        ? { ...spec, bearerTokenEnvVar: null }
        : spec;
    const mcpById = new Map(destinationTargets.map((d) => [d.targetId, d]));

    for (const dest of destinationTargets) {
      const label = targetLabelFn(dest);
      const supported = isMcp ? dest.supportsMcp : dest.supportsSkills;
      const readOnly = isMcp ? dest.mcpReadOnly : dest.skillsReadOnly;

      if (!supported || readOnly || isSourceOnlyPlatform(dest.platformKey)) {
        entries.push({
          uid: item.uid,
          kind: item.kind,
          entryId: row.id,
          title: item.displayTitle,
          targetId: dest.targetId,
          targetLabel: label,
          sourceId,
          disposition: 'unsupported',
          reason: !supported
            ? `该工具不支持此${isMcp ? '服务' : '技能'}`
            : '目标目录为只读，无法写入',
          strippedSecretKeys: [],
          sharedImpactNames: [],
          canOptInReplace: false,
        });
        continue;
      }

      if (dest.readError) {
        entries.push({
          uid: item.uid,
          kind: item.kind,
          entryId: row.id,
          title: item.displayTitle,
          targetId: dest.targetId,
          targetLabel: label,
          sourceId,
          disposition: 'unsupported',
          reason: '目标配置文件解析失败，请先修复',
          strippedSecretKeys: [],
          sharedImpactNames: [],
          canOptInReplace: false,
        });
        continue;
      }

      if (isMcp && 'serverId' in row.entry && row.entry.isBuiltin && !row.entry.builtinAvailable && !row.sites.has(dest.targetId)) {
        entries.push({
          uid: item.uid,
          kind: item.kind,
          entryId: row.id,
          title: item.displayTitle,
          targetId: dest.targetId,
          targetLabel: label,
          sourceId,
          disposition: 'unsupported',
          reason: '本机缺少内置命令行程序',
          strippedSecretKeys: [],
          sharedImpactNames: [],
          canOptInReplace: false,
        });
        continue;
      }

      const existing = row.sites.get(dest.targetId);
      const sharedImpactNames =
        !isMcp && dest.sharedSkillsTargetIds.length > 1
          ? allTargetsForKind
              .filter((t) => dest.sharedSkillsTargetIds.includes(t.targetId))
              .map((t) => targetLabelFn(t))
          : [];

      // Skill already present (possibly via shared folder)
      if (!isMcp && existing) {
        const isShared =
          'skillPath' in existing && (existing.isSharedLink || Boolean(existing.inheritedFrom));
        entries.push({
          uid: item.uid,
          kind: item.kind,
          entryId: row.id,
          title: item.displayTitle,
          targetId: dest.targetId,
          targetLabel: label,
          sourceId,
          disposition: isShared ? 'skip_shared' : 'skip_existing',
          reason: isShared ? '已有共享来源，自动跳过' : '目标工具已安装，自动跳过',
          strippedSecretKeys: [],
          sharedImpactNames,
          canOptInReplace: false,
        });
        continue;
      }

      // MCP already configured on destination
      if (isMcp && existing && 'spec' in existing && resolvedCleanSpec) {
        const diff = explainMcpVariantDiff(resolvedCleanSpec, existing.spec);
        const sameConfig =
          existing.matchesCanonical &&
          sourceId === COCKPIT_LIBRARY_SOURCE &&
          !existing.pendingUpdate;
        const identical =
          sameConfig ||
          JSON.stringify(sanitizeMcpSpecForCopy(existing.spec).spec) ===
            JSON.stringify(resolvedCleanSpec);

        if (identical || diff.trivialPathOnly) {
          entries.push({
            uid: item.uid,
            kind: item.kind,
            entryId: row.id,
            title: item.displayTitle,
            targetId: dest.targetId,
            targetLabel: label,
            sourceId,
            disposition: 'skip_existing',
            reason: existing.enabled
              ? '目标工具已配置，自动跳过'
              : '目标工具已主动停用，尊重原设置并跳过',
            strippedSecretKeys: [],
            sharedImpactNames: [],
            canOptInReplace: false,
          });
          continue;
        }

        if (!optInReplace) {
          entries.push({
            uid: item.uid,
            kind: item.kind,
            entryId: row.id,
            title: item.displayTitle,
            targetId: dest.targetId,
            targetLabel: label,
            sourceId,
            disposition: 'keep_target_diff',
            reason: '目标已有不同配置，默认保留目标设置',
            diffSummary: diff.summary,
            strippedSecretKeys: strippedKeys,
            sharedImpactNames: [],
            canOptInReplace: true,
          });
          continue;
        }

        replaceTargetIds.push(dest.targetId);
        entries.push({
          uid: item.uid,
          kind: item.kind,
          entryId: row.id,
          title: item.displayTitle,
          targetId: dest.targetId,
          targetLabel: label,
          sourceId,
          disposition: 'will_replace',
          reason: `将用来源配置替换（${diff.summary}）`,
          diffSummary: diff.summary,
          strippedSecretKeys: strippedKeys,
          needsAuthHint: mcpLikelyNeedsAuth(resolvedCleanSpec, item.mcpPreview)
            ? `添加后请在 ${label} 内完成授权`
            : undefined,
          sharedImpactNames: [],
          canOptInReplace: true,
        });
        continue;
      }

      // Fresh add
      if (!isMcp) {
        const physKey = physicalGroups([dest], 'skills')[0]?.[0]?.sharedSkillsGroupKey ?? dest.targetId;
        if (seenPhysical.has(physKey)) {
          entries.push({
            uid: item.uid,
            kind: item.kind,
            entryId: row.id,
            title: item.displayTitle,
            targetId: dest.targetId,
            targetLabel: label,
            sourceId,
            disposition: 'skip_shared',
            reason: '与本次已选工具共用同一目录，自动合并',
            strippedSecretKeys: [],
            sharedImpactNames,
            canOptInReplace: false,
          });
          continue;
        }
        seenPhysical.add(physKey);
      }

      addTargetIds.push(dest.targetId);
      const authHint =
        isMcp && resolvedCleanSpec && (strippedKeys.length > 0 || mcpLikelyNeedsAuth(resolvedCleanSpec, item.mcpPreview))
          ? strippedKeys.length > 0
            ? `已自动剥离密钥（${strippedKeys.join('、')}），添加后请在 ${label} 内重新配置授权`
            : `联网服务需要另行授权，添加后请在 ${label} 内确认`
          : undefined;

      entries.push({
        uid: item.uid,
        kind: item.kind,
        entryId: row.id,
        title: item.displayTitle,
        targetId: dest.targetId,
        targetLabel: label,
        sourceId,
        disposition: 'will_add',
        reason: isMcp ? '尚未配置，将新增连接' : '尚未安装，将新增技能',
        strippedSecretKeys: strippedKeys,
        needsAuthHint: authHint,
        sharedImpactNames,
        canOptInReplace: false,
      });
    }

    if (isMcp && resolvedCleanSpec) {
      const pushByFormat = (targetIds: string[], enableOnly: boolean) => {
        const jsonIds: string[] = [];
        const otherIds: string[] = [];
        for (const tid of targetIds) {
          const dest = mcpById.get(tid);
          if (dest && dest.mcpFormat === 'json' && resolvedCleanSpec.bearerTokenEnvVar) {
            jsonIds.push(tid);
          } else {
            otherIds.push(tid);
          }
        }
        const fromLibrary = sourceId === COCKPIT_LIBRARY_SOURCE && !row.entry.isBuiltin;
        if (jsonIds.length > 0) {
          const firstJson = mcpById.get(jsonIds[0])!;
          mcpRequests.push({
            serverId: row.id,
            spec: specForDestination(resolvedCleanSpec, firstJson),
            fromLibrary,
            targetIds: jsonIds,
            enableOnly,
          });
        }
        if (otherIds.length > 0) {
          mcpRequests.push({
            serverId: row.id,
            spec: resolvedCleanSpec,
            fromLibrary,
            targetIds: otherIds,
            enableOnly,
          });
        }
      };
      if (addTargetIds.length > 0) {
        pushByFormat(addTargetIds, true);
      }
      if (replaceTargetIds.length > 0) {
        pushByFormat(replaceTargetIds, false);
      }
    } else if (!isMcp && addTargetIds.length > 0) {
      skillRequests.push({
        skillId: row.id,
        sourceTargetId:
          row.entry.isBuiltin && sourceId === COCKPIT_LIBRARY_SOURCE
            ? null
            : sourceId || null,
        targetIds: addTargetIds,
        installOnly: true,
      });
    }
  }

  let addCount = 0;
  let replaceCount = 0;
  let skipCount = 0;
  let keepDiffCount = 0;
  let unsupportedCount = 0;
  for (const e of entries) {
    if (e.disposition === 'will_add') addCount++;
    else if (e.disposition === 'will_replace') replaceCount++;
    else if (e.disposition === 'skip_existing' || e.disposition === 'skip_shared') skipCount++;
    else if (e.disposition === 'keep_target_diff') keepDiffCount++;
    else if (e.disposition === 'unsupported') unsupportedCount++;
  }

  return {
    entries,
    mcpRequests,
    skillRequests,
    actionableCount: addCount + replaceCount,
    addCount,
    replaceCount,
    skipCount,
    keepDiffCount,
    unsupportedCount,
    strippedSecretSummary: [...allStripped].sort(),
  };
}
