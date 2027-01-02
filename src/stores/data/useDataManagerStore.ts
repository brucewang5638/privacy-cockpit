import { create } from 'zustand';
import {
  SELF_APP_AGENT_ID,
  getCachedAgentDataOverview,
  listDataAuditLogs,
  listLocalBackups,
  listAgentSessions,
  scanAgentDataOverview,
  scanSingleAgentData,
  subscribeAgentScanProgress,
  type AgentDataOverview,
  type AgentSessionListResponse,
  type AgentStorageEntry,
  type DataManagerAuditEntry,
  type LocalBackupSnapshot,
  type ScanProgressEvent,
} from '../../services/dataManagerService';

export function sanitizeAgentOverview(overview: AgentDataOverview): AgentDataOverview {
  const agents = overview.agents.filter((a) => a.agentId !== SELF_APP_AGENT_ID);
  const largeItems = (overview.largeItems ?? []).filter(
    (item) => item.agentId !== SELF_APP_AGENT_ID,
  );
  const totalBytes = agents.reduce((s, a) => s + a.sizes.total, 0);
  const safeCleanableBytes = agents.reduce((s, a) => s + a.sizes.safeCleanable, 0);
  const sessionsBytes = agents.reduce((s, a) => s + a.sizes.sessions, 0);
  const coreBytes = agents.reduce((s, a) => s + a.sizes.core, 0);
  return {
    ...overview,
    agents,
    largeItems,
    totalBytes,
    safeCleanableBytes,
    sessionsBytes,
    coreBytes,
  };
}

export function mergePartialEntry(
  prev: AgentDataOverview | null,
  entry: AgentStorageEntry,
): AgentDataOverview {
  if (entry.agentId === SELF_APP_AGENT_ID) {
    return (
      prev ?? {
        scannedAtMs: Date.now(),
        totalBytes: 0,
        safeCleanableBytes: 0,
        sessionsBytes: 0,
        coreBytes: 0,
        agents: [],
        largeItems: [],
      }
    );
  }
  const existing = prev
    ? prev.agents.filter((a) => a.agentId !== entry.agentId && a.agentId !== SELF_APP_AGENT_ID)
    : [];
  const agents = [...existing, entry].sort((a, b) => b.sizes.total - a.sizes.total);
  const totalBytes = agents.reduce((s, a) => s + a.sizes.total, 0);
  const safeCleanableBytes = agents.reduce((s, a) => s + a.sizes.safeCleanable, 0);
  const sessionsBytes = agents.reduce((s, a) => s + a.sizes.sessions, 0);
  const coreBytes = agents.reduce((s, a) => s + a.sizes.core, 0);
  return {
    scannedAtMs: prev?.scannedAtMs ?? Date.now(),
    totalBytes,
    safeCleanableBytes,
    sessionsBytes,
    coreBytes,
    agents,
    largeItems: prev?.largeItems ?? [],
  };
}

interface DataManagerState {
  overview: AgentDataOverview | null;
  hydrated: boolean;
  scanning: boolean;
  scanError: string | null;
  scanProgress: ScanProgressEvent | null;
  sessionsByAgent: Record<string, AgentSessionListResponse>;
  sessionsLoading: Record<string, boolean>;
  sessionsError: Record<string, string | null>;
  backups: LocalBackupSnapshot[];
  backupsLoading: boolean;
  auditLogs: DataManagerAuditEntry[];
  auditLoading: boolean;

  hydrateCacheOrScan: () => Promise<void>;
  runFullScan: () => Promise<AgentDataOverview | null>;
  refreshSingleAgent: (agentId: string) => Promise<AgentDataOverview | null>;
  loadSessions: (agentId: string, force?: boolean) => Promise<void>;
  loadBackups: () => Promise<void>;
  loadAuditLogs: () => Promise<void>;
  setOverview: (overview: AgentDataOverview | null) => void;
  applyScanProgress: (evt: ScanProgressEvent) => void;
}

let activeScanPromise: Promise<AgentDataOverview | null> | null = null;
let scanCounter = 0;

export const useDataManagerStore = create<DataManagerState>((set, get) => ({
  overview: null,
  hydrated: false,
  scanning: false,
  scanError: null,
  scanProgress: null,
  sessionsByAgent: {},
  sessionsLoading: {},
  sessionsError: {},
  backups: [],
  backupsLoading: false,
  auditLogs: [],
  auditLoading: false,

  setOverview: (overview) => set({ overview }),

  applyScanProgress: (evt) => {
    set((state) => ({
      scanProgress: evt,
      overview: evt.partialEntry ? mergePartialEntry(state.overview, evt.partialEntry) : state.overview,
    }));
  },

  hydrateCacheOrScan: async () => {
    const state = get();
    if (state.overview && state.hydrated) return;
    if (state.scanning) return;
    try {
      const cached = await getCachedAgentDataOverview();
      if (cached) {
        set({ overview: sanitizeAgentOverview(cached), hydrated: true, scanError: null });
        return;
      }
    } catch {
      // Cache read failure falls through cleanly to a live scan.
    }
    set({ hydrated: true });
    await get().runFullScan();
  },

  runFullScan: async () => {
    if (activeScanPromise) return activeScanPromise;
    const scanId = `scan-${Date.now()}-${++scanCounter}`;
    set({
      scanning: true,
      scanError: null,
      scanProgress: {
        scanId,
        completedAgents: 0,
        totalAgents: 0,
        currentAgentId: '',
        currentAgentName: '正在启动扫描…',
        percent: 0,
        partialEntry: null,
      },
    });

    const task = (async () => {
      let unlisten: (() => void) | null = null;
      try {
        unlisten = await subscribeAgentScanProgress((evt) => {
          if (evt.scanId === scanId) {
            get().applyScanProgress(evt);
          }
        });
        const data = await scanAgentDataOverview(scanId);
        if (data) {
          set({ overview: sanitizeAgentOverview(data), hydrated: true, scanError: null });
        }
        return data;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        set({ scanError: msg });
        return null;
      } finally {
        unlisten?.();
        set({ scanning: false, scanProgress: null });
        activeScanPromise = null;
      }
    })();

    activeScanPromise = task;
    return task;
  },

  refreshSingleAgent: async (agentId) => {
    set({ scanning: true, scanError: null });
    try {
      const data = await scanSingleAgentData(agentId);
      if (data) {
        set({ overview: sanitizeAgentOverview(data), hydrated: true });
      }
      return data;
    } catch (err) {
      set({ scanError: err instanceof Error ? err.message : String(err) });
      return null;
    } finally {
      set({ scanning: false });
    }
  },

  loadSessions: async (agentId, force = false) => {
    if (!force && get().sessionsByAgent[agentId]) return;
    if (get().sessionsLoading[agentId]) return;
    set((s) => ({
      sessionsLoading: { ...s.sessionsLoading, [agentId]: true },
      sessionsError: { ...s.sessionsError, [agentId]: null },
    }));
    try {
      const resp = await listAgentSessions(agentId);
      if (resp) {
        set((s) => ({
          sessionsByAgent: { ...s.sessionsByAgent, [agentId]: resp },
        }));
      }
    } catch (err) {
      set((s) => ({
        sessionsError: {
          ...s.sessionsError,
          [agentId]: err instanceof Error ? err.message : String(err),
        },
      }));
    } finally {
      set((s) => ({
        sessionsLoading: { ...s.sessionsLoading, [agentId]: false },
      }));
    }
  },

  loadBackups: async () => {
    set({ backupsLoading: true });
    try {
      const list = await listLocalBackups();
      set({ backups: list });
    } finally {
      set({ backupsLoading: false });
    }
  },

  loadAuditLogs: async () => {
    set({ auditLoading: true });
    try {
      const logs = await listDataAuditLogs(50);
      set({ auditLogs: logs });
    } finally {
      set({ auditLoading: false });
    }
  },
}));
