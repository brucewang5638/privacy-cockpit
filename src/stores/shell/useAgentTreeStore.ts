import { create } from 'zustand';
import type { PlatformId } from '../../types/platform';

export const DEFAULT_PRIMARY_AGENTS: readonly PlatformId[] = [
  'claude_manager',
  'codex',
  'antigravity',
];

const PRIMARY_STORAGE_KEY = 'songsong.primary_agents.v1';

function loadPrimaryAgents(): PlatformId[] {
  try {
    if (typeof window === 'undefined') return [...DEFAULT_PRIMARY_AGENTS];
    const raw = window.localStorage.getItem(PRIMARY_STORAGE_KEY);
    if (raw === null) return [...DEFAULT_PRIMARY_AGENTS];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.every((item) => typeof item === 'string')) {
      return Array.from(new Set(parsed as PlatformId[]));
    }
  } catch {
    // Fallback to defaults on storage errors.
  }
  return [...DEFAULT_PRIMARY_AGENTS];
}

function savePrimaryAgents(list: PlatformId[]): void {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(PRIMARY_STORAGE_KEY, JSON.stringify(list));
    }
  } catch {
    // Ignore storage quota/privacy errors.
  }
}

interface AgentTreeState {
  selectedAgent: PlatformId | 'all';
  selectedAccountId: string | null;
  primaryAgents: PlatformId[];
  setSelectedAgent: (agent: PlatformId | 'all') => void;
  selectAccount: (agent: PlatformId, accountId: string | null) => void;
  promoteToPrimary: (id: PlatformId, beforeId?: PlatformId) => void;
  demoteFromPrimary: (id: PlatformId) => void;
  resetPrimaryAgents: () => void;
}

export const useAgentTreeStore = create<AgentTreeState>((set) => ({
  selectedAgent: 'all',
  selectedAccountId: null,
  primaryAgents: loadPrimaryAgents(),
  setSelectedAgent: (agent) =>
    set({
      selectedAgent: agent,
      selectedAccountId: null,
    }),
  selectAccount: (agent, accountId) =>
    set({
      selectedAgent: agent,
      selectedAccountId: accountId,
    }),
  promoteToPrimary: (id, beforeId) =>
    set((state) => {
      const rest = state.primaryAgents.filter((item) => item !== id);
      if (beforeId && beforeId !== id) {
        const idx = rest.indexOf(beforeId);
        if (idx >= 0) {
          rest.splice(idx, 0, id);
          savePrimaryAgents(rest);
          return { primaryAgents: rest };
        }
      }
      const next = [...rest, id];
      savePrimaryAgents(next);
      return { primaryAgents: next };
    }),
  demoteFromPrimary: (id) =>
    set((state) => {
      const next = state.primaryAgents.filter((item) => item !== id);
      savePrimaryAgents(next);
      return { primaryAgents: next };
    }),
  resetPrimaryAgents: () => {
    const next = [...DEFAULT_PRIMARY_AGENTS];
    savePrimaryAgents(next);
    set({ primaryAgents: next });
  },
}));
