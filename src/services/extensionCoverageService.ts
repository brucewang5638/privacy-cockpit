import { useCallback, useEffect, useState } from 'react';
import type { PlatformId } from '../types/platform';
import { getMcpSnapshot, getSkillsSnapshot } from './clientExtensionsService';
import { platformAliases } from '../components/client-extensions/matrix';
import { isTauriRuntime } from './privacyShieldService';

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
  isPreview: boolean;
  byAgent: Partial<Record<PlatformId, AgentExtensionCoverage>>;
  totalItems: number;
}

const PREVIEW_CATALOG: Array<{ id: string; name: string; kind: 'mcp' | 'skills' }> = [
  { id: 'filesystem', name: 'filesystem (文件读写)', kind: 'mcp' },
  { id: 'github', name: 'github (仓库检索)', kind: 'mcp' },
  { id: 'privacy-guard', name: 'privacy-guard (隐私规则)', kind: 'skills' },
  { id: 'code-review', name: 'code-review (代码审查)', kind: 'skills' },
];

const PREVIEW_INSTALLED_MAP: Partial<Record<PlatformId, string[]>> = {
  codex: ['filesystem', 'github', 'privacy-guard'],
  claude_manager: ['filesystem', 'github', 'privacy-guard', 'code-review'],
  antigravity: ['filesystem', 'privacy-guard', 'code-review'],
  cursor: ['filesystem', 'code-review'],
  'github-copilot': ['github'],
  windsurf: ['filesystem', 'privacy-guard'],
  trae: [],
};

function buildPreviewCoverage(): CoverageSnapshot {
  const byAgent: Partial<Record<PlatformId, AgentExtensionCoverage>> = {};
  (Object.keys(PREVIEW_INSTALLED_MAP) as PlatformId[]).forEach((pid) => {
    const installedSet = new Set(PREVIEW_INSTALLED_MAP[pid] ?? []);
    const items = PREVIEW_CATALOG.map((c) => ({
      ...c,
      installed: installedSet.has(c.id),
    }));
    const mcps = items.filter((i) => i.kind === 'mcp');
    const skills = items.filter((i) => i.kind === 'skills');
    byAgent[pid] = {
      platformId: pid,
      mcpInstalled: mcps.filter((i) => i.installed).length,
      mcpTotal: mcps.length,
      skillsInstalled: skills.filter((i) => i.installed).length,
      skillsTotal: skills.length,
      items,
    };
  });
  return {
    isPreview: true,
    byAgent,
    totalItems: PREVIEW_CATALOG.length,
  };
}

function normalizePlatform(key: string): PlatformId | null {
  if (key in platformAliases) return platformAliases[key];
  return key as PlatformId;
}

export function useExtensionCoverage(): CoverageSnapshot & { reload: () => void } {
  const [snapshot, setSnapshot] = useState<CoverageSnapshot>(() => buildPreviewCoverage());

  const load = useCallback(async () => {
    if (!isTauriRuntime()) {
      setSnapshot(buildPreviewCoverage());
      return;
    }
    try {
      const [mcpSnap, skillsSnap] = await Promise.all([
        getMcpSnapshot(),
        getSkillsSnapshot(),
      ]);
      const hasTargets =
        (mcpSnap?.targets?.length ?? 0) > 0 || (skillsSnap?.targets?.length ?? 0) > 0;
      const hasEntries =
        (mcpSnap?.entries?.length ?? 0) > 0 || (skillsSnap?.entries?.length ?? 0) > 0;
      if (!hasTargets || !hasEntries) {
        setSnapshot(buildPreviewCoverage());
        return;
      }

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

      const mcpEntries = mcpSnap.entries ?? [];
      mcpSnap.targets.forEach((target) => {
        const pid = normalizePlatform(target.platformKey);
        if (!pid) return;
        const cov = ensure(pid);
        mcpEntries.forEach((entry) => {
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

      const skillEntries = skillsSnap.entries ?? [];
      skillsSnap.targets.forEach((target) => {
        const pid = normalizePlatform(target.platformKey);
        if (!pid) return;
        const cov = ensure(pid);
        skillEntries.forEach((entry) => {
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
        isPreview: false,
        byAgent,
        totalItems: mcpEntries.length + skillEntries.length,
      });
    } catch {
      setSnapshot(buildPreviewCoverage());
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return { ...snapshot, reload: () => void load() };
}
