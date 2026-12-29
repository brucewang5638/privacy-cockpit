import { useCallback, useEffect, useState } from 'react';
import type { PlatformId } from '../types/platform';
import { getMcpSnapshot, getSkillsSnapshot } from './clientExtensionsService';
import { platformAliases } from '../components/client-extensions/matrix';
import { isTauriRuntime } from './privacyShieldService';

export const CLIENT_EXTENSIONS_UPDATED_EVENT = 'cockpit:client-extensions-updated';

const SOURCE_ONLY_PLATFORMS = new Set(['agents', 'codex_system', 'plugin_cache']);

export interface ExtensionItemStatus {
  id: string;
  name: string;
  kind: 'mcp' | 'skills';
  installed: boolean;
}

export interface AgentExtensionCoverage {
  platformId: PlatformId;
  mcpInstalled: number;
  mcpTotal: number;
  skillsInstalled: number;
  skillsTotal: number;
  items: ExtensionItemStatus[];
}

export interface CoverageSnapshot {
  loading: boolean;
  error: string | null;
  byAgent: Partial<Record<PlatformId, AgentExtensionCoverage>>;
  totalItems: number;
  mcpTotal: number;
  skillsTotal: number;
  builtinMcpCount: number;
  builtinSkillsCount: number;
}

const EMPTY_SNAPSHOT: CoverageSnapshot = {
  loading: false,
  error: null,
  byAgent: {},
  totalItems: 0,
  mcpTotal: 0,
  skillsTotal: 0,
  builtinMcpCount: 0,
  builtinSkillsCount: 0,
};

function normalizePlatform(key: string): PlatformId | null {
  if (key in platformAliases) return platformAliases[key];
  return key as PlatformId;
}

export function emitClientExtensionsUpdated(kind: 'mcp' | 'skills'): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(CLIENT_EXTENSIONS_UPDATED_EVENT, { detail: { kind } }));
}

export function useExtensionCoverage(): CoverageSnapshot & { reload: () => void } {
  const [snapshot, setSnapshot] = useState<CoverageSnapshot>(() => ({
    ...EMPTY_SNAPSHOT,
    loading: isTauriRuntime(),
  }));

  const load = useCallback(async () => {
    if (!isTauriRuntime()) {
      setSnapshot(EMPTY_SNAPSHOT);
      return;
    }
    setSnapshot((prev) => ({ ...prev, loading: true, error: null }));
    try {
      const [mcpSnap, skillsSnap] = await Promise.all([
        getMcpSnapshot(),
        getSkillsSnapshot(),
      ]);

      const byAgent: Partial<Record<PlatformId, AgentExtensionCoverage>> = {};
      const ensure = (pid: PlatformId): AgentExtensionCoverage => {
        if (!byAgent[pid]) {
          byAgent[pid] = {
            platformId: pid,
            mcpInstalled: 0,
            mcpTotal: 0,
            skillsInstalled: 0,
            skillsTotal: 0,
            items: [],
          };
        }
        return byAgent[pid]!;
      };

      // Only count real user-writable client targets (exclude plugin_cache / codex_system / read-only).
      const mcpTargets = (mcpSnap?.targets ?? []).filter(
        (t) =>
          t.supportsMcp &&
          !t.mcpReadOnly &&
          !SOURCE_ONLY_PLATFORMS.has(t.platformKey) &&
          (t.detected || Boolean(t.readError)),
      );
      const mcpTargetIdSet = new Set(mcpTargets.map((t) => t.targetId));
      const mcpEntries = mcpSnap?.entries ?? [];
      const userMcpEntries = mcpEntries.filter(
        (e) =>
          e.placements.some((p) => mcpTargetIdSet.has(p.targetId)) ||
          Boolean(e.inLibrary && !e.isBuiltin),
      );

      mcpTargets.forEach((target) => {
        const pid = normalizePlatform(target.platformKey);
        if (!pid) return;
        const cov = ensure(pid);
        userMcpEntries.forEach((entry) => {
          const id = entry.serverId;
          if (!id || cov.items.some((i) => i.kind === 'mcp' && i.id === id)) return;
          const installed = entry.placements.some(
            (p) => p.targetId === target.targetId && p.enabled,
          );
          cov.items.push({ id, name: id, kind: 'mcp', installed });
          cov.mcpTotal += 1;
          if (installed) cov.mcpInstalled += 1;
        });
      });

      const skillTargets = (skillsSnap?.targets ?? []).filter(
        (t) =>
          t.supportsSkills &&
          !t.skillsReadOnly &&
          !SOURCE_ONLY_PLATFORMS.has(t.platformKey) &&
          (t.detected || Boolean(t.readError)),
      );
      const skillTargetIdSet = new Set(skillTargets.map((t) => t.targetId));
      const skillEntries = skillsSnap?.entries ?? [];
      const userSkillEntries = skillEntries.filter(
        (e) =>
          e.placements.some((p) => skillTargetIdSet.has(p.targetId)) ||
          Boolean(e.inLibrary && !e.isBuiltin),
      );

      skillTargets.forEach((target) => {
        const pid = normalizePlatform(target.platformKey);
        if (!pid) return;
        const cov = ensure(pid);
        userSkillEntries.forEach((entry) => {
          const id = entry.skillId;
          const name = entry.name || id;
          if (!id || cov.items.some((i) => i.kind === 'skills' && i.id === id)) return;
          const installed = entry.placements.some(
            (p) => p.targetId === target.targetId && !p.disabled,
          );
          cov.items.push({ id, name, kind: 'skills', installed });
          cov.skillsTotal += 1;
          if (installed) cov.skillsInstalled += 1;
        });
      });

      setSnapshot({
        loading: false,
        error: null,
        byAgent,
        totalItems: userMcpEntries.length + userSkillEntries.length,
        mcpTotal: userMcpEntries.length,
        skillsTotal: userSkillEntries.length,
        builtinMcpCount: Math.max(0, mcpEntries.length - userMcpEntries.length),
        builtinSkillsCount: Math.max(0, skillEntries.length - userSkillEntries.length),
      });
    } catch (err) {
      setSnapshot({
        ...EMPTY_SNAPSHOT,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }, []);

  useEffect(() => {
    void load();
    if (typeof window === 'undefined') return;
    const onUpdated = () => {
      void load();
    };
    window.addEventListener(CLIENT_EXTENSIONS_UPDATED_EVENT, onUpdated);
    return () => {
      window.removeEventListener(CLIENT_EXTENSIONS_UPDATED_EVENT, onUpdated);
    };
  }, [load]);

  return { ...snapshot, reload: () => void load() };
}
