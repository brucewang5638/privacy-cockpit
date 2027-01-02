// 目标机可以重建内部 ID。账号、组织或供应商身份不同，不能把后续配置写给这个目标。
export function identityMatches(source: Record<string, unknown>, actual: Record<string, unknown>) {
  return ['email', 'user_id', 'account_id', 'organization_id', 'team_id', 'auth_mode'].every(key => {
    const value = source[key];
    if (value == null || value === '') return true;
    if (key === 'email' && typeof value === 'string' && typeof actual[key] === 'string') {
      return value.trim().toLowerCase() === actual[key].trim().toLowerCase();
    }
    return value === actual[key];
  });
}

type Row = Record<string, unknown>;
const isRow = (value: unknown): value is Row => !!value && typeof value === 'object' && !Array.isArray(value);

// 只向恢复流程传递本次成功导入的 ID 对。不能按数组下标或仅凭同名邮箱猜测归属。
export function restoredAccountIds(raw: unknown, imported: unknown[]) {
  const source = Array.isArray(raw) ? raw : isRow(raw) && Array.isArray(raw.accounts) ? raw.accounts : [];
  const rows = imported.filter(isRow);
  const byId = new Map(rows.map(row => [row.id, row]));
  const proposed = new Map<string, string>();
  const used = new Set<string>();
  const collisions = new Set<string>();
  for (const row of source) {
    if (!isRow(row) || typeof row.id !== 'string' || !row.id) continue;
    const sameId = byId.get(row.id);
    const matches = (candidate: Row) => identityMatches(row, candidate) &&
      ['api_key', 'openai_api_key'].every(key => !row[key] || row[key] === candidate[key]);
    const strongHint = row.account_id || row.user_id || row.api_key || row.openai_api_key ||
      (row.email && (row.organization_id || row.team_id));
    const candidates = sameId ? [sameId].filter(matches) : strongHint ? rows.filter(matches) : [];
    if (candidates.length !== 1) continue;
    const id = candidates[0].id;
    if (typeof id !== 'string' || !id) continue;
    if (used.has(id)) collisions.add(id);
    used.add(id);
    proposed.set(row.id, id);
  }
  return new Map([...proposed].filter(([, id]) => !collisions.has(id)));
}

// 没有导入账号时按本机原 ID 找回。空映射表示本轮没有可确认的目标，不能回退到旧账号。
export function resolveClaudeGroupMember(
  sourceId: string | undefined,
  local: ReadonlyMap<string, unknown>,
  imported?: ReadonlyMap<string, string>,
): string | null {
  if (!sourceId) return null;
  const id = imported ? imported.get(sourceId) : sourceId;
  return id && local.has(id) ? id : null;
}
