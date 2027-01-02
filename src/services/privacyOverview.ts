import type { PlatformId } from '../types/platform';
import type { UnifiedVaultAccount } from './vault/vaultTypes';
import { auditAccountEgressConsistency, makeAccountPrivacyKey, type AccountPrivacyProfile } from '../stores/privacy/useAccountPrivacyStore';
import {
  buildUnifiedProtectionDimensions,
  evaluatePrivacyOverview,
  isSocksProxyUrl,
  platformSupportsSocks5,
  type DualSelfTestEvaluation,
  type EvaluatePrivacyOverviewInput,
  type PrivacyOverviewConclusion,
  type ProtectionDimensionSnapshot,
} from './privacyStatusModel';
import type {
  FileProtectionVerifyReport, HookHealthReport, McpAuditReport, PrivacyAuditReport,
  PrivacyOperationRecord, ProcessEgressObserveReport,
} from './privacyShieldService';

export type PrivacyScope = PlatformId | 'all';
export interface PrivacyEvidence {
  report: PrivacyAuditReport | null;
  hookHealth: HookHealthReport | null;
  fileVerify: FileProtectionVerifyReport | null;
  mcpAudit: McpAuditReport | null;
  operations: PrivacyOperationRecord[];
  lastObserve: ProcessEgressObserveReport | null;
  hookTestEval: DualSelfTestEvaluation | null;
  checkFailed: boolean;
  checking: boolean;
}

export interface PrivacySummary {
  scope: PrivacyScope;
  workspace: string;
  scannedAt: number;
  conclusion: PrivacyOverviewConclusion;
  dimensions?: ProtectionDimensionSnapshot[];
}

type Account = Pick<UnifiedVaultAccount, 'platformId' | 'id' | 'label'>;

// 先跨账号检查共用出口，再只保留当前范围内受影响的账号。
export function buildOverviewInput(
  { report, hookHealth, fileVerify, mcpAudit, operations, lastObserve, hookTestEval }: PrivacyEvidence,
  scope: PrivacyScope,
  accounts: Account[],
  profiles: Record<string, AccountPrivacyProfile>,
): EvaluatePrivacyOverviewInput {
  const keys = accounts.map((a) => ({ key: makeAccountPrivacyKey(a.platformId, a.id), label: a.label }));
  const audit = auditAccountEgressConsistency(profiles, keys);
  const inScope = (id: PlatformId) => scope === 'all' || scope === id;
  const conflictCount = [...audit.policyConflicts.keys()].filter((key) => inScope(profiles[key].platformId)).length;
  const unsupportedSocksCount = Object.values(profiles).filter((p) =>
    inScope(p.platformId) && p.useCustomProxy && p.proxyUrl.trim() &&
    !platformSupportsSocks5(p.platformId) && isSocksProxyUrl(p.proxyUrl),
  ).length;
  const latest = operations.find((op) => op.kind === 'restore' && op.status === 'partial_restored'
    && (scope === 'all' || op.scope === scope || op.scope === 'all'));
  const source = operations.find((op) => op.opId === latest?.sourceOpId);
  const latestPartialRestore = latest?.sourceOpId && (!source || source.items.some(
    (item) => item.restoreStatus === 'conflict_preserved',
  )) ? latest : null;

  const needle = scope === 'claude_manager' ? 'claude' : scope.toLowerCase();
  const scopedObservedConnections = scope === 'all' ? lastObserve?.totalConnections ?? 0 :
    lastObserve?.connections.filter((c) =>
      c.client.toLowerCase().includes(needle) || c.processName.toLowerCase().includes(needle),
    ).length ?? 0;
  const isCodex = scope === 'codex';
  const isClaude = scope === 'claude_manager';
  const hookSupported = scope === 'all' || isCodex || isClaude;

  const hookInstalled = isCodex
    ? Boolean(hookHealth?.scriptInstalled && hookHealth.codexHookRegistered)
    : isClaude
      ? Boolean(hookHealth?.scriptInstalled && hookHealth.claudeHookRegistered)
      : Boolean(
          hookHealth?.scriptInstalled &&
            (hookHealth.claudeHookRegistered || hookHealth.codexHookRegistered),
        );
  const hookOtherCount = isCodex
    ? (hookHealth?.codexOtherHooksCount ?? 0)
    : isClaude
      ? (hookHealth?.claudeOtherHooksCount ?? 0)
      : (hookHealth?.codexOtherHooksCount ?? 0) + (hookHealth?.claudeOtherHooksCount ?? 0);
  const hookParseError = isCodex
    ? Boolean(hookHealth?.codexParseError)
    : isClaude
      ? Boolean(hookHealth?.claudeParseError)
      : Boolean(hookHealth?.codexParseError || hookHealth?.claudeParseError);
  const hookClientVerified = isCodex
    ? Boolean(hookHealth?.codexClientVerifiedAt && !hookHealth.codexVerificationStale)
    : isClaude
      ? Boolean(hookHealth?.claudeClientVerifiedAt && !hookHealth.claudeVerificationStale)
      : Boolean(
          (!hookHealth?.codexHookRegistered || (hookHealth.codexClientVerifiedAt && !hookHealth.codexVerificationStale)) &&
            (!hookHealth?.claudeHookRegistered || (hookHealth.claudeClientVerifiedAt && !hookHealth.claudeVerificationStale)) &&
            (hookHealth?.codexClientVerifiedAt || hookHealth?.claudeClientVerifiedAt),
        );
  const hookVerificationStale = isCodex
    ? Boolean(hookHealth?.codexVerificationStale)
    : isClaude
      ? Boolean(hookHealth?.claudeVerificationStale)
      : Boolean(hookHealth?.codexVerificationStale || hookHealth?.claudeVerificationStale);

  const visibleTelemetry = (report?.telemetrySwitches ?? []).filter((sw) => {
    if (isCodex) return sw.agent === 'Codex';
    if (isClaude) return sw.agent === 'Claude Code';
    if (scope !== 'all') return false;
    return true;
  });

  const exposedFilesCount =
    fileVerify?.files.filter((f) => f.protectionLevel === 'exposed').length ?? 0;

  return {
    backendConnected: Boolean(report?.backendConnected),
    scanned: Boolean(report?.backendConnected && report.scannedAt > 0),
    selectedAgent: scope,
    hookInstalled,
    hookOtherCount,
    hookParseError: hookParseError || (hookSupported && !hookHealth),
    hookSelfTestPassed: Boolean(hookTestEval?.passed),
    hookSelfTestStatus: hookTestEval?.status,
    hookClientVerified,
    hookVerificationStale,
    hookSupported,
    workspaceSelected: Boolean(report?.workspace.workspaceSelected),
    exposedFilesCount,
    fileUnreadableEntries: fileVerify?.unreadableEntries ?? 0,
    fileCheckFailed: Boolean(report?.workspace.workspaceSelected && !fileVerify),
    fileTruncated: Boolean(fileVerify?.truncated),
    fileDepthLimited: Boolean(fileVerify?.depthLimited),
    claudeDenyConfigured: Boolean(fileVerify?.claudeDenyConfigured),
    codexIgnorePresent: Boolean(fileVerify?.codexIgnorePresent),
    telemetryTotal: visibleTelemetry.length,
    telemetryHardened: visibleTelemetry.filter((s) => s.hardened).length,
    mcpScanned: Boolean(mcpAudit),
    mcpConfigCount: mcpAudit?.scannedConfigs.length ?? 0,
    mcpUnreadableCount: mcpAudit?.unreadableConfigs?.length || (mcpAudit?.incomplete ? 1 : 0),
    mcpHighRiskCount: mcpAudit?.highRiskCount ?? 0,
    mcpMediumRiskCount: mcpAudit?.mediumRiskCount ?? 0,
    networkObserved: Boolean(lastObserve),
    proxyConfigured: Boolean(report?.proxyEnabled) || Object.values(profiles).some((p) =>
      inScope(p.platformId) && p.useCustomProxy && Boolean(p.proxyUrl.trim())),
    networkObservedConnections: scopedObservedConnections,
    networkPolicyConflictCount: conflictCount,
    networkUnsupportedSocksCount: unsupportedSocksCount,
    hasPartialRestoreConflict: Boolean(latestPartialRestore),
    conflictSummary: latestPartialRestore?.summary,
  };
}

export function privacySummary(evidence: PrivacyEvidence, input: EvaluatePrivacyOverviewInput): PrivacySummary {
  const conclusion = evaluatePrivacyOverview(input);
  // 检查进行中或失败时，不能沿用上一次的绿色结论和检查时间。
  if (evidence.checking || evidence.checkFailed) {
    Object.assign(conclusion, {
      pillLabel: evidence.checking ? '检查中' : '检查失败',
      pillTone: evidence.checking ? 'muted' : 'warning',
      headline: evidence.checking ? '正在检查当前范围…' : '本次未能完成检查，请重试。',
      detail: '尚未确认当前的保护状态。',
      primaryAction: 'rescan', primaryLabel: '重新检查',
    });
  }
  const scannedAt = evidence.checking || evidence.checkFailed ? 0 : evidence.report?.scannedAt ?? 0;
  const dimensions = buildUnifiedProtectionDimensions(input, {
    checkedAt: scannedAt || null,
  });
  return {
    scope: input.selectedAgent,
    workspace: input.workspaceSelected ? evidence.report?.workspace.workspacePath ?? '' : '',
    scannedAt,
    conclusion,
    dimensions,
  };
}
