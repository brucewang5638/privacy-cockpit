import { useMemo } from 'react';
import { create } from 'zustand';
import type { UnifiedVaultAccount } from '../../services/vault/vaultTypes';
import { buildOverviewInput, privacySummary, type PrivacyEvidence } from '../../services/privacyOverview';
import {
  auditMcpPermissions, inspectHookHealth, listPrivacyOperations, scanPrivacyAudit,
  verifyFileProtection, type HookSelfTestResult, type PrivacyAuditReport,
} from '../../services/privacyShieldService';
import { useAccountPrivacyStore } from './useAccountPrivacyStore';
import { useAgentTreeStore } from '../shell/useAgentTreeStore';

interface PrivacyOverviewState extends PrivacyEvidence {
  activeWorkspace: string;
  hookTestResult: HookSelfTestResult | null;
  refresh: (workspace?: string, reusePending?: boolean) => Promise<PrivacyAuditReport | null>;
  setHookTestResult: (hookTestResult: HookSelfTestResult | null) => void;
  setHookTestEval: (hookTestEval: PrivacyEvidence['hookTestEval']) => void;
  setLastObserve: (lastObserve: PrivacyEvidence['lastObserve']) => void;
}

const empty = { report: null, hookHealth: null, fileVerify: null, mcpAudit: null, operations: [] };

// 仅保存在内存中。工作台、顶栏与防护页共用同一批检查结果，慢请求不能覆盖新项目。
export function createPrivacyOverviewStore(readAudit = scanPrivacyAudit) {
  let sequence = 0;
  return create<PrivacyOverviewState>((set, get) => {
    let pending: { workspace: string; result: Promise<PrivacyAuditReport | null> } | undefined;
    const scan = async (ws: string) => {
      const id = ++sequence;
      set({ checking: true, checkFailed: false, activeWorkspace: ws, ...(ws !== get().activeWorkspace ? empty : {}) });
      try {
        const [report, hookHealth, operations] = await Promise.all([
          readAudit(ws || undefined),
          inspectHookHealth().catch(() => null),
          listPrivacyOperations(),
          useAccountPrivacyStore.getState().hydrateFromBackend(),
        ]);
        if (id !== sequence) return null;
        // 后端拒绝主目录或失效目录时，不能把全局扫描当作项目检查，也不能沿用该路径生成计划。
        if (ws && report.backendConnected && (!report.workspace.workspaceSelected || !report.workspace.workspacePath)) {
          set({ activeWorkspace: '' });
          throw new Error('未检查此目录。请选择可访问的项目文件夹，避开用户主目录。');
        }
        const valid = report.workspace.workspaceSelected ? report.workspace.workspacePath : undefined;
        const [fileVerify, mcpAudit] = await Promise.all([
          report.backendConnected && valid ? verifyFileProtection(valid).catch(() => null) : null,
          report.backendConnected ? auditMcpPermissions(valid).catch(() => null) : null,
        ]);
        if (id !== sequence) return null;
        const changed = !hookHealth || hookHealth.currentScriptSha256 !== get().hookHealth?.currentScriptSha256;
        set({
          report, hookHealth, operations, fileVerify, mcpAudit, checking: false,
          ...(changed ? { hookTestEval: null, hookTestResult: null } : {}),
        });
        return report;
      } catch (error) {
        if (id !== sequence) return null;
        set({ ...empty, checking: false, checkFailed: true, hookTestEval: null, hookTestResult: null });
        throw error;
      }
    };
    return {
      ...empty, checking: false, checkFailed: false, activeWorkspace: '',
      hookTestResult: null, hookTestEval: null, lastObserve: null,
      setHookTestResult: (hookTestResult) => set({ hookTestResult }),
      setHookTestEval: (hookTestEval) => set({ hookTestEval }),
      setLastObserve: (lastObserve) => set({ lastObserve }),
      refresh: (workspace = get().activeWorkspace, reusePending = false) => {
        const ws = workspace.trim();
        // 仅合并挂载期间同目录的在途检查；手动刷新、配置变更后复查都要重读。
        if (reusePending && pending?.workspace === ws) return pending.result;
        const result = scan(ws).finally(() => {
          if (pending?.result === result) pending = undefined;
        });
        pending = { workspace: ws, result };
        return result;
      },
    };
  });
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
