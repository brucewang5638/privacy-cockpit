import type { McpServerSpec } from '../../types/clientExtensions';
import type { Kind, Row } from '../client-extensions/matrix';
import { sanitizeMcpSpecForCopy } from './extensionsModel';

const SNAPSHOTS_STORAGE_KEY = 'songsong.capability_snapshots.v1';
const MAX_SNAPSHOTS = 10;

export interface SnapshotItemBefore {
  kind: Kind;
  entryId: string;
  targetId: string;
  targetLabel: string;
  existedBefore: boolean;
  hadEnabledBefore?: boolean;
  sanitizedSpecBefore?: McpServerSpec;
  contentHashBefore?: string;
  /** Fingerprint observed right after write (used to detect later edits). */
  postWriteFingerprint?: string;
}

export interface CapabilitySnapshot {
  id: string;
  createdAt: string;
  label: string;
  items: SnapshotItemBefore[];
}

export interface PostSnapshotModification {
  entryId: string;
  targetId: string;
  targetLabel: string;
  reason: string;
}

export function fingerprintMcpSpec(spec: McpServerSpec, enabled: boolean): string {
  const { spec: clean } = sanitizeMcpSpecForCopy(spec);
  return JSON.stringify({
    enabled,
    transport: clean.transport,
    command: clean.command ?? '',
    args: clean.args ?? [],
    url: clean.url ?? '',
    cwd: clean.cwd ?? '',
    bearerTokenEnvVar: clean.bearerTokenEnvVar ?? '',
    envKeys: Object.keys(clean.env ?? {}).sort(),
    headerKeys: Object.keys(clean.headers ?? {}).sort(),
  });
}

export function loadSnapshots(): CapabilitySnapshot[] {
  try {
    const raw = localStorage.getItem(SNAPSHOTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter(
        (s): s is CapabilitySnapshot =>
          Boolean(s && typeof s.id === 'string' && Array.isArray(s.items)),
      );
    }
  } catch {
    // Corrupted snapshot store should not block transfers.
  }
  return [];
}

export function saveSnapshot(snapshot: CapabilitySnapshot): CapabilitySnapshot[] {
  const existing = loadSnapshots().filter((s) => s.id !== snapshot.id);
  const next = [snapshot, ...existing].slice(0, MAX_SNAPSHOTS);
  try {
    localStorage.setItem(SNAPSHOTS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota issues.
  }
  return next;
}

export function detectPostSnapshotModifications(
  snapshot: CapabilitySnapshot,
  currentMcpRows: Row[],
  currentSkillRows: Row[],
): PostSnapshotModification[] {
  const mcpById = new Map(currentMcpRows.map((r) => [r.id, r]));
  const skillById = new Map(currentSkillRows.map((r) => [r.id, r]));
  const modified: PostSnapshotModification[] = [];

  for (const item of snapshot.items) {
    if (!item.postWriteFingerprint) continue;
    if (item.kind === 'mcp') {
      const row = mcpById.get(item.entryId);
      const placement = row?.sites.get(item.targetId);
      const currentFp =
        placement && 'spec' in placement
          ? fingerprintMcpSpec(placement.spec, placement.enabled)
          : 'absent';
      if (currentFp !== item.postWriteFingerprint) {
        modified.push({
          entryId: item.entryId,
          targetId: item.targetId,
          targetLabel: item.targetLabel,
          reason:
            currentFp === 'absent'
              ? '该配置在变更后已被移除'
              : '该配置在变更后又被修改过',
        });
      }
    } else {
      const row = skillById.get(item.entryId);
      const placement = row?.sites.get(item.targetId);
      const currentFp =
        placement && 'contentHash' in placement ? placement.contentHash : 'absent';
      if (currentFp !== item.postWriteFingerprint) {
        modified.push({
          entryId: item.entryId,
          targetId: item.targetId,
          targetLabel: item.targetLabel,
          reason:
            currentFp === 'absent'
              ? '该技能在变更后已被移除'
              : '该技能内容在变更后已发生变化',
        });
      }
    }
  }

  return modified;
}

/**
 * Content-level read-back verification.
 * Returns true ONLY when the target entry exists AND its actual configuration/hash
 * matches what was just written — preventing stale pre-existing configs with the
 * same name from being falsely reported as "回读确认".
 */
export function verifyWrittenReadback(params: {
  kind: Kind;
  targetId: string;
  intendedMcpSpec?: McpServerSpec;
  sourceSkillHash?: string;
  readbackRow?: Row;
}): boolean {
  const { kind, targetId, intendedMcpSpec, sourceSkillHash, readbackRow } = params;
  const placement = readbackRow?.sites.get(targetId);
  if (!placement) return false;

  if (kind === 'mcp') {
    if (!('spec' in placement) || !intendedMcpSpec) return false;
    if (!placement.enabled) return false;
    return (
      fingerprintMcpSpec(placement.spec, true) ===
      fingerprintMcpSpec(intendedMcpSpec, true)
    );
  }

  if (!('contentHash' in placement)) return false;
  if (sourceSkillHash) {
    return placement.contentHash === sourceSkillHash;
  }
  return Boolean(placement.contentHash);
}
