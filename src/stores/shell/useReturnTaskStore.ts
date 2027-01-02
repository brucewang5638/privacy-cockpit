import { create } from 'zustand';
import type { Page } from '../../types/navigation';

export interface ReturnTask {
  targetPage: Page;
  label: string;
  contextHint?: string;
}

interface ReturnTaskState {
  returnTask: ReturnTask | null;
  setReturnTask: (task: ReturnTask | null) => void;
  clearReturnTask: () => void;
}

/**
 * In-memory cross-module return context (Principle 08: help users return to their previous task).
 * Never persists prompts, secrets, or sensitive paths.
 */
export const useReturnTaskStore = create<ReturnTaskState>((set) => ({
  returnTask: null,
  setReturnTask: (returnTask) => set({ returnTask }),
  clearReturnTask: () => set({ returnTask: null }),
}));
