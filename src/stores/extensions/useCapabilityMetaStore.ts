import { create } from 'zustand';
import type { CapabilityCategoryId } from '../../components/extensions/capabilityCatalog';

const STORAGE_KEY = 'songsong.capability_meta.v1';

export interface CapabilityUserMeta {
  customName?: string;
  customSummary?: string;
  customCategories?: CapabilityCategoryId[];
  customTags?: string[];
  customPrompt?: string;
  pinned?: boolean;
  updatedAt?: string;
}

function readStorage(): Record<string, CapabilityUserMeta> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, CapabilityUserMeta>;
    }
  } catch {
    // Ignore corrupted local preference without breaking the page.
  }
  return {};
}

function writeStorage(map: Record<string, CapabilityUserMeta>): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore quota or storage restriction failures.
  }
}

function isEmptyMeta(meta: CapabilityUserMeta): boolean {
  return (
    !meta.customName?.trim() &&
    !meta.customSummary?.trim() &&
    (!meta.customCategories || meta.customCategories.length === 0) &&
    (!meta.customTags || meta.customTags.length === 0) &&
    !meta.customPrompt?.trim() &&
    !meta.pinned
  );
}

interface CapabilityMetaState {
  metaByUid: Record<string, CapabilityUserMeta>;
  setAnnotation: (uid: string, patch: Omit<CapabilityUserMeta, 'updatedAt'>) => void;
  clearAnnotation: (uid: string) => void;
  togglePin: (uid: string) => void;
  getMeta: (uid: string) => CapabilityUserMeta | undefined;
}

export const useCapabilityMetaStore = create<CapabilityMetaState>((set, get) => ({
  metaByUid: readStorage(),

  setAnnotation: (uid, patch) => {
    set((state) => {
      const nextEntry: CapabilityUserMeta = {
        ...state.metaByUid[uid],
        ...patch,
        updatedAt: new Date().toISOString(),
      };
      const next = { ...state.metaByUid };
      if (isEmptyMeta(nextEntry)) {
        delete next[uid];
      } else {
        next[uid] = nextEntry;
      }
      writeStorage(next);
      return { metaByUid: next };
    });
  },

  clearAnnotation: (uid) => {
    set((state) => {
      const existing = state.metaByUid[uid];
      if (!existing) return state;
      const next = { ...state.metaByUid };
      if (existing.pinned) {
        next[uid] = { pinned: true, updatedAt: new Date().toISOString() };
      } else {
        delete next[uid];
      }
      writeStorage(next);
      return { metaByUid: next };
    });
  },

  togglePin: (uid) => {
    set((state) => {
      const existing = state.metaByUid[uid] ?? {};
      const nextEntry: CapabilityUserMeta = {
        ...existing,
        pinned: !existing.pinned,
        updatedAt: new Date().toISOString(),
      };
      const next = { ...state.metaByUid };
      if (isEmptyMeta(nextEntry)) {
        delete next[uid];
      } else {
        next[uid] = nextEntry;
      }
      writeStorage(next);
      return { metaByUid: next };
    });
  },

  getMeta: (uid) => get().metaByUid[uid],
}));
