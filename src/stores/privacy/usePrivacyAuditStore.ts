import { create } from 'zustand';
import type { CapabilityStatus } from '../../services/privacyStatusModel';

export interface PrivacyAuditEvent {
  id: string;
  timestamp: number;
  module: 'overview' | 'dlp' | 'file' | 'network' | 'telemetry' | 'env' | 'self' | 'mcp' | 'fingerprint';
  action: string;
  resultStatus: CapabilityStatus;
  /** Strictly redacted summary — NEVER stores raw secrets or pasted text. */
  summary: string;
  backupPath?: string;
  targetPath?: string;
  reverted?: boolean;
}

const STORAGE_KEY = 'songsong.privacy_audit_events.v1';

function loadEvents(): PrivacyAuditEvent[] {
  try {
    if (typeof window === 'undefined') return [];
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as PrivacyAuditEvent[]).slice(0, 200) : [];
  } catch {
    return [];
  }
}

function saveEvents(events: PrivacyAuditEvent[]): void {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(events.slice(0, 200)));
    }
  } catch {}
}

interface PrivacyAuditState {
  events: PrivacyAuditEvent[];
  addEvent: (event: Omit<PrivacyAuditEvent, 'id' | 'timestamp'>) => void;
  markReverted: (id: string) => void;
  clearEvents: () => void;
}

export const usePrivacyAuditStore = create<PrivacyAuditState>((set, get) => ({
  events: loadEvents(),
  addEvent: (entry) => {
    const ev: PrivacyAuditEvent = {
      ...entry,
      id: `ev-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
      timestamp: Date.now(),
    };
    const next = [ev, ...get().events].slice(0, 200);
    saveEvents(next);
    set({ events: next });
  },
  markReverted: (id) => {
    const next = get().events.map((e) => (e.id === id ? { ...e, reverted: true } : e));
    saveEvents(next);
    set({ events: next });
  },
  clearEvents: () => {
    saveEvents([]);
    set({ events: [] });
  },
}));
