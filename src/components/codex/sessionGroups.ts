import type { CodexSessionRecord } from '../../types/codex';
import type { InstanceProfile } from '../../types/instance';

export type SessionGroup = {
  cwd: string;
  /** 官方客户端项目名（可重命名），优先用作分组标题。 */
  projectName?: string | null;
  sessions: CodexSessionRecord[];
  latestUpdatedAt: number;
};

type InstanceSortField = 'createdAt' | 'lastLaunchedAt';
type InstanceSortDirection = 'asc' | 'desc';

export function sortInstancesForDisplay(
  instances: InstanceProfile[],
  field: InstanceSortField,
  direction: InstanceSortDirection,
): InstanceProfile[] {
  return [...instances].sort((left, right) => {
    if (left.isDefault && !right.isDefault) return -1;
    if (!left.isDefault && right.isDefault) return 1;
    const leftValue =
      field === 'createdAt'
        ? left.createdAt || 0
        : left.lastLaunchedAt || 0;
    const rightValue =
      field === 'createdAt'
        ? right.createdAt || 0
        : right.lastLaunchedAt || 0;
    return direction === 'asc'
      ? leftValue - rightValue
      : rightValue - leftValue;
  });
}

export function buildGroups(sessions: CodexSessionRecord[]): SessionGroup[] {
  // 客户端项目名可以重命名，也可能重名，分组键始终使用原始目录。
  const groups = new Map<string, CodexSessionRecord[]>();
  sessions.forEach((session) => {
    const bucket = groups.get(session.cwd) ?? [];
    bucket.push(session);
    groups.set(session.cwd, bucket);
  });

  return Array.from(groups.entries())
    .map(([cwd, groupSessions]) => {
      const projectName = groupSessions.find((session) => session.projectName?.trim())?.projectName ?? null;
      return {
        cwd,
        projectName,
        sessions: [...groupSessions].sort(
          (left, right) => (right.updatedAt ?? 0) - (left.updatedAt ?? 0) || left.title.localeCompare(right.title),
        ),
        latestUpdatedAt: Math.max(...groupSessions.map((item) => item.updatedAt ?? 0), 0),
      };
    })
    .sort(
      (left, right) =>
        right.latestUpdatedAt - left.latestUpdatedAt || left.cwd.localeCompare(right.cwd, 'zh-CN'),
    );
}

export function buildDefaultExpandedGroups(_groups: SessionGroup[]): string[] {
  return [];
}

export function resolveGroupLabel(cwd: string, projectName?: string | null): string {
  const trimmedProjectName = projectName?.trim();
  if (trimmedProjectName) return trimmedProjectName;
  const normalized = cwd.replace(/\\/g, '/').replace(/\/$/, '');
  const parts = normalized.split('/').filter(Boolean);
  return parts[parts.length - 1] || cwd;
}
