import { useMemo } from 'react';
import { create } from 'zustand';
import type { UnifiedVaultAccount } from '../services/vault/vaultTypes';
import { buildOverviewInput, privacySummary, type PrivacyEvidence } from '../services/privacyOverview';
import {
  auditMcpPermissions, inspectHookHealth, listPrivacyOperations, scanPrivacyAudit,
  verifyFileProtection, type HookSelfTestResult,
} from '../services/privacyShieldService';
import { useAccountPrivacyStore } from './useAccountPrivacyStore';
import { useAgentTreeStore } from './useAgentTreeStore';

interface PrivacyOverviewState extends PrivacyEvidence {
  activeWorkspace: string;
  hookTestResult: HookSelfTestResult | null;
  refresh: (workspace?: string) => Promise<void>;
  setHookTestResult: (hookTestResult: HookSelfTestResult | null) => void;
  setHookTestEval: (hookTestEval: PrivacyEvidence['hookTestEval']) => void;
  setLastObserve: (lastObserve: PrivacyEvidence['lastObserve']) => void;
}

const empty = { report: null, hookHealth: null, fileVerify: null, mcpAudit: null, operations: [] };

// 仅保存在内存中。工作台、顶栏与防护页共用同一批检查结果，慢请求不能覆盖新项目。
export function createPrivacyOverviewStore(readAudit = scanPrivacyAudit) {
  let sequence = 0;
  return create<PrivacyOverviewState>((set, get) => ({
    ...empty, checking: false, checkFailed: false, activeWorkspace: '',
    hookTestResult: null, hookTestEval: null, lastObserve: null,
    setHookTestResult: (hookTestResult) => set({ hookTestResult }),
    setHookTestEval: (hookTestEval) => set({ hookTestEval }),
    setLastObserve: (lastObserve) => set({ lastObserve }),
    refresh: async (workspace = get().activeWorkspace) => {
      const id = ++sequence;
      const ws = workspace.trim();
      set({ checking: true, checkFailed: false, activeWorkspace: ws, ...(ws !== get().activeWorkspace ? empty : {}) });
      try {
        const [report, hookHealth, operations] = await Promise.all([
          readAudit(ws || undefined),
          inspectHookHealth().catch(() => null),
          listPrivacyOperations(),
          useAccountPrivacyStore.getState().hydrateFromBackend(),
        ]);
        if (id !== sequence) return;
        const valid = report.workspace.workspaceSelected ? report.workspace.workspacePath : undefined;
        const [fileVerify, mcpAudit] = await Promise.all([
          report.backendConnected && valid ? verifyFileProtection(valid).catch(() => null) : null,
          report.backendConnected ? auditMcpPermissions(valid).catch(() => null) : null,
        ]);
        if (id !== sequence) return;
        const changed = !hookHealth || hookHealth.currentScriptSha256 !== get().hookHealth?.currentScriptSha256;
        set({
          report, hookHealth, operations, fileVerify, mcpAudit, checking: false,
          ...(changed ? { hookTestEval: null, hookTestResult: null } : {}),
        });
      } catch (error) {
        if (id !== sequence) return;
        set({ ...empty, checking: false, checkFailed: true, hookTestEval: null, hookTestResult: null });
        throw error;
      }
    },
  }));
}

export const usePrivacyOverviewStore = createPrivacyOverviewStore();

export function usePrivacyOverview(accounts: UnifiedVaultAccount[]) {
  const state = usePrivacyOverviewStore();
  const scope = useAgentTreeStore((s) => s.selectedAgent);
  const profiles = useAccountPrivacyStore((s) => s.profiles);
  return useMemo(() => {
    const overviewInput = buildOverviewInput(state, scope, accounts, profiles);
    return { ...state, overviewInput, privacy: privacySummary(state, overviewInput) };
  }, [state, scope, accounts, profiles]);
}
