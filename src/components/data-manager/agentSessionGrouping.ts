import type { AgentSessionItem, UnifiedSessionRecord } from '../../services/dataManagerService';
import { formatConversationId, resolveGroupLabel } from '../../utils/sessionHelpers';

export const UNASSIGNED_PROJECT_KEY = '__unassigned__';
export const UNASSIGNED_PROJECT_LABEL = '未归属项目';

export type AgentSessionKindFilter = 'all' | 'conversation' | 'subagent';
export type AgentSessionSortMode = 'recent' | 'size';

export interface AgentSessionGroup {
  cwd: string;
  projectName: string;
  sessions: AgentSessionItem[];
  latestUpdatedAt: number;
  totalBytes: number;
}

export function isNativeSessionManagerAgent(agentId: string): boolean {
  return (
    agentId === 'codex' ||
    agentId === 'codebuddy' ||
    agentId === 'codebuddy_cn' ||
    agentId === 'workbuddy'
  );
}

export function formatShortSessionId(id: string): string {
  return formatConversationId(id);
}

export interface UnifiedSessionProjectGroup {
  cwd: string;
  projectName: string;
  sessions: UnifiedSessionRecord[];
  latestUpdatedAt: number;
  totalBytes: number;
}

export function groupUnifiedSessionsByProject(
  sessions: UnifiedSessionRecord[],
  query: string = '',
): UnifiedSessionProjectGroup[] {
  const q = query.trim().toLowerCase();
  const buckets = new Map<
    string,
    { cwd: string; projectName: string; sessions: UnifiedSessionRecord[]; latestUpdatedAt: number; totalBytes: number }
  >();
  for (const s of sessions) {
    if (
      q &&
      !s.title.toLowerCase().includes(q) &&
      !(s.projectName ?? '').toLowerCase().includes(q) &&
      !(s.projectPath ?? '').toLowerCase().includes(q) &&
      !s.id.toLowerCase().includes(q)
    ) {
      continue;
    }
    const rawWs = s.projectPath?.trim() ?? '';
    const explicitName = s.projectName?.trim() ?? '';
    const cwd = rawWs || (explicitName || UNASSIGNED_PROJECT_KEY);
    const projectName = rawWs
      ? explicitName || resolveGroupLabel(rawWs) || UNASSIGNED_PROJECT_LABEL
      : explicitName || UNASSIGNED_PROJECT_LABEL;
    const key = cwd === UNASSIGNED_PROJECT_KEY ? UNASSIGNED_PROJECT_KEY : normalizeWorkspaceKey(cwd);
    const ts = s.updatedAtMs ?? 0;
    const existing = buckets.get(key);
    if (existing) {
      existing.sessions.push(s);
      if (ts > existing.latestUpdatedAt) existing.latestUpdatedAt = ts;
      existing.totalBytes += s.sizeBytes;
    } else {
      buckets.set(key, {
        cwd,
        projectName,
        sessions: [s],
        latestUpdatedAt: ts,
        totalBytes: s.sizeBytes,
      });
    }
  }
  return Array.from(buckets.values()).sort((a, b) => b.latestUpdatedAt - a.latestUpdatedAt);
}

function normalizeWorkspaceKey(rawPath: string): string {
  return rawPath.replace(/\\/g, '/').replace(/\/+$/, '').trim().toLowerCase();
}

export function resolveAgentSessionProject(session: AgentSessionItem): {
  cwd: string;
  projectName: string;
} {
  const rawWs = session.workspacePath?.trim() ?? '';
  const explicitName = session.projectName?.trim() ?? '';

  if (rawWs) {
    return {
      cwd: rawWs,
      projectName: explicitName || resolveGroupLabel(rawWs) || UNASSIGNED_PROJECT_LABEL,
    };
  }
  if (explicitName) {
    return {
      cwd: explicitName,
      projectName: explicitName,
    };
  }
  return {
    cwd: UNASSIGNED_PROJECT_KEY,
    projectName: UNASSIGNED_PROJECT_LABEL,
  };
}

export function filterAndGroupAgentSessions(
  sessions: AgentSessionItem[],
  opts: {
    query: string;
    kind: AgentSessionKindFilter;
    sort: AgentSessionSortMode;
  },
): AgentSessionGroup[] {
  const q = opts.query.trim().toLowerCase();
  const filtered = sessions.filter((s) => {
    const kind = s.sessionKind ?? 'conversation';
    if (opts.kind === 'conversation' && kind === 'subagent') {
      return false;
    }
    if (opts.kind === 'subagent' && kind !== 'subagent') {
      return false;
    }
    if (!q) return true;
    return (
      s.title.toLowerCase().includes(q) ||
      (s.projectName ?? '').toLowerCase().includes(q) ||
      (s.workspacePath ?? '').toLowerCase().includes(q) ||
      s.sessionId.toLowerCase().includes(q)
    );
  });

  const buckets = new Map<
    string,
    { cwd: string; projectName: string; sessions: AgentSessionItem[] }
  >();

  for (const session of filtered) {
    const { cwd, projectName } = resolveAgentSessionProject(session);
    const key =
      cwd === UNASSIGNED_PROJECT_KEY
        ? UNASSIGNED_PROJECT_KEY
        : normalizeWorkspaceKey(cwd);
    const existing = buckets.get(key);
    if (existing) {
      existing.sessions.push(session);
      if (existing.projectName === UNASSIGNED_PROJECT_LABEL && projectName !== UNASSIGNED_PROJECT_LABEL) {
        existing.projectName = projectName;
      }
    } else {
      buckets.set(key, { cwd, projectName, sessions: [session] });
    }
  }

  const groups: AgentSessionGroup[] = Array.from(buckets.values()).map((bucket) => {
    const sortedSessions = [...bucket.sessions].sort((a, b) => {
      if (opts.sort === 'size') {
        return b.sizeBytes - a.sizeBytes || (b.updatedAtMs ?? 0) - (a.updatedAtMs ?? 0);
      }
      return (b.updatedAtMs ?? 0) - (a.updatedAtMs ?? 0) || a.title.localeCompare(b.title);
    });
    const latestUpdatedAt = Math.max(...sortedSessions.map((s) => s.updatedAtMs ?? 0), 0);
    const totalBytes = sortedSessions.reduce((sum, s) => sum + s.sizeBytes, 0);
    return {
      cwd: bucket.cwd,
      projectName: bucket.projectName,
      sessions: sortedSessions,
      latestUpdatedAt,
      totalBytes,
    };
  });

  groups.sort((a, b) => {
    if (a.cwd === UNASSIGNED_PROJECT_KEY && b.cwd !== UNASSIGNED_PROJECT_KEY) return 1;
    if (b.cwd === UNASSIGNED_PROJECT_KEY && a.cwd !== UNASSIGNED_PROJECT_KEY) return -1;
    if (opts.sort === 'size') {
      return b.totalBytes - a.totalBytes || b.latestUpdatedAt - a.latestUpdatedAt;
    }
    return b.latestUpdatedAt - a.latestUpdatedAt || a.projectName.localeCompare(b.projectName, 'zh-CN');
  });

  return groups;
}
