import { invoke } from '@tauri-apps/api/core';
import type { CapabilityStatus } from './privacyStatusModel';

export interface PrivacyFinding {
  id: string;
  label: string;
  value: string;
  status: 'safe' | 'warning' | 'risk' | string;
  detail: string;
}

export interface PrivacyDimension {
  key: 'egress_ip' | 'software_ids' | 'workspace_git' | 'os_hardware' | 'lan_ip' | 'mac_machine_guid' | string;
  title: string;
  status: 'safe' | 'warning' | 'risk' | string;
  score: number;
  summary: string;
  findings: PrivacyFinding[];
  recommendations: string[];
}

export interface LocalIdItem {
  id: string;
  agent: string;
  label: string;
  path: string;
  exists: boolean;
  maskedValue?: string | null;
  rotatable: boolean;
}

export interface TelemetrySwitchStatus {
  agent: string;
  path: string;
  exists: boolean;
  key: string;
  value: string;
  hardened: boolean;
}

export interface WorkspaceAudit {
  workspaceSelected?: boolean;
  workspacePath: string;
  osUsername: string;
  exposesUsernameInPath: boolean;
  gitRemoteUrls: string[];
  gitRemoteHasRisk: boolean;
  sensitiveFilesFound: string[];
  hasGitignore: boolean;
  hasCodexignore: boolean;
}

export interface EnvironmentSnapshot {
  os: string;
  arch: string;
  shell: string;
  doNotTrack: boolean;
  otelDisabled: boolean;
  disableTelemetry: boolean;
  sensitiveEnvKeyCount: number;
  antiprobeRulesInstalled: boolean;
  antiprobeRulesPath: string;
}

export interface PrivacyAuditReport {
  backendConnected: boolean;
  scannedAt: number;
  proxyEnabled: boolean;
  proxyUrlMasked: string;
  dimensions: PrivacyDimension[];
  localIds: LocalIdItem[];
  telemetrySwitches: TelemetrySwitchStatus[];
  workspace: WorkspaceAudit;
  environment: EnvironmentSnapshot;
  safetyBoundaryNote: string;
}

export interface GlobalProxyConfig {
  enabled: boolean;
  url: string;
  no_proxy: string;
  platforms?: string[] | null;
}

export interface EgressIpTestResult {
  ok: boolean;
  ip?: string | null;
  latencyMs: number;
  viaProxy: boolean;
  proxyUrlMasked: string;
  error?: string | null;
}

export interface HardeningResult {
  updatedFiles: string[];
  backupsCreated: string[];
  message: string;
}

export interface HardeningPreviewItem {
  agent: string;
  targetPath: string;
  exists: boolean;
  changes: string[];
  impactNote: string;
  reversible: boolean;
}

export interface HardeningPreviewResult {
  items: HardeningPreviewItem[];
}

export interface RollbackResult {
  restoredPath: string;
  backupUsed: string;
}

export interface PrivacyCapabilityItem {
  key: string;
  label: string;
  status: CapabilityStatus;
  detail: string;
}

export interface PlatformCapabilityProfile {
  platformId: string;
  displayName: string;
  configPath: string;
  socks5Supported: boolean;
  capabilities: PrivacyCapabilityItem[];
}

export interface DeployRulesResult {
  rulesPath: string;
  codexignorePath?: string | null;
  updatedFiles: string[];
}

export interface CleanWorkspaceResult {
  path: string;
  createdFiles: string[];
}

export function isTauriRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  if ((window as unknown as { __COCKPIT_BROWSER_PREVIEW__?: boolean }).__COCKPIT_BROWSER_PREVIEW__) {
    return false;
  }
  return '__TAURI_INTERNALS__' in window;
}

/**
 * Honest unconnected snapshot when running outside Tauri desktop runtime.
 * Never fabricates green status, fake scores, or fake local audit data.
 */
function buildDisconnectedReport(workspacePath?: string): PrivacyAuditReport {
  return {
    backendConnected: false,
    scannedAt: 0,
    proxyEnabled: false,
    proxyUrlMasked: '',
    dimensions: [],
    localIds: [],
    telemetrySwitches: [],
    workspace: {
      workspacePath: workspacePath?.trim() || '',
      osUsername: '',
      exposesUsernameInPath: false,
      gitRemoteUrls: [],
      gitRemoteHasRisk: false,
      sensitiveFilesFound: [],
      hasGitignore: false,
      hasCodexignore: false,
    },
    environment: {
      os: 'browser-preview',
      arch: 'unknown',
      shell: 'unknown',
      doNotTrack: false,
      otelDisabled: false,
      disableTelemetry: false,
      sensitiveEnvKeyCount: 0,
      antiprobeRulesInstalled: false,
      antiprobeRulesPath: '',
    },
    safetyBoundaryNote:
      '当前为纯浏览器预览，尚未连接 Tauri Rust 桌面后端；所有文件审计、配置修改、代理验证与回滚需在桌面端运行时执行。绝不篡改 MachineGuid 或网卡物理 MAC。',
  };
}

export async function scanPrivacyAudit(workspacePath?: string): Promise<PrivacyAuditReport> {
  if (!isTauriRuntime()) return buildDisconnectedReport(workspacePath);
  const raw = await invoke<Omit<PrivacyAuditReport, 'backendConnected'>>('privacy_scan_audit', {
    workspacePath: workspacePath?.trim() || null,
  });
  return { ...raw, backendConnected: true };
}

export async function getPrivacyCapabilities(): Promise<PlatformCapabilityProfile[]> {
  if (!isTauriRuntime()) {
    return [
      {
        platformId: 'codex',
        displayName: 'Codex',
        configPath: '~/.codex/config.toml',
        socks5Supported: true,
        capabilities: [
          { key: 'telemetry_optout', label: '官方遥测与 OTLP 开关', status: 'configured', detail: '支持写入 analytics.enabled 与 otel.exporter/metrics_exporter/trace_exporter="none"' },
          { key: 'prompt_hook', label: '发送前 UserPromptSubmit Hook', status: 'configured', detail: '已实现 ~/.codex/hooks.json 与 PowerShell 本地 DLP 阻止脚本（待客户端实测）' },
          { key: 'file_perm_policy', label: '敏感文件读取策略', status: 'partial', detail: '已提供 .codexignore 与覆盖校验；硬拒绝权限需客户端实测' },
          { key: 'runtime_net_observe', label: '进程级网络观测与失效保护', status: 'partial', detail: '已接入无驱动进程 TCP 外联观测、断网拦截自检与 DNS 路径核验（不拆包 TLS 内容）' },
        ],
      },
      {
        platformId: 'claude_manager',
        displayName: 'Claude Code',
        configPath: '~/.claude/settings.json',
        socks5Supported: false,
        capabilities: [
          { key: 'telemetry_optout', label: '官方遥测环境变量写入', status: 'configured', detail: '仅修改 ~/.claude/settings.json，不碰内部状态文件' },
          { key: 'socks5_proxy', label: 'SOCKS 代理支持', status: 'unsupported', detail: '官方不支持 SOCKS5，仅支持 HTTP/HTTPS 代理' },
          { key: 'prompt_hook', label: '发送前检查 Hook', status: 'configured', detail: '已实现 UserPromptSubmit Hook 阻止（不可改写原文，待客户端实测）' },
          { key: 'file_perm_policy', label: 'permissions.deny 敏感文件保护', status: 'configured', detail: '支持写入 Read(.env/.pem/.key) 拒绝规则并核验覆盖' },
          { key: 'runtime_net_observe', label: '进程级网络观测与失效保护', status: 'partial', detail: '已接入无驱动进程 TCP 外联观测、断网拦截自检与 DNS 路径核验（不拆包 TLS 内容）' },
        ],
      },
      {
        platformId: 'cursor',
        displayName: 'Cursor',
        configPath: '%APPDATA%\\Cursor\\User\\settings.json',
        socks5Supported: true,
        capabilities: [
          { key: 'telemetry_optout', label: '官方隐私模式写入', status: 'not_implemented', detail: '尚未实现；注意 Privacy Mode 不代表数据完全不离开本机' },
          { key: 'ignore_boundary', label: '.cursorignore 范围', status: 'partial', detail: '无法覆盖全部终端与 MCP 工具访问' },
        ],
      },
      {
        platformId: 'antigravity',
        displayName: 'Antigravity',
        configPath: '~/.antigravity/settings.json',
        socks5Supported: true,
        capabilities: [
          { key: 'telemetry_optout', label: '客户端遥测写入', status: 'not_implemented', detail: '真实配置适配尚未实现' },
        ],
      },
    ];
  }
  return invoke<PlatformCapabilityProfile[]>('privacy_get_capabilities');
}

export async function previewHardening(): Promise<HardeningPreviewResult> {
  if (!isTauriRuntime()) {
    return {
      items: [
        {
          agent: 'Codex',
          targetPath: '~/.codex/config.toml',
          exists: false,
          changes: [
            '[analytics] enabled = false',
            '[feedback] enabled = false',
            '[otel] log_user_prompt = false',
            '[otel] exporter = "none"',
          ],
          impactNote: '关闭可选遥测、反馈上报及显式 OTLP 指标导出（预览模式未连接后端，无法实际写入）。',
          reversible: true,
        },
        {
          agent: 'Claude Code',
          targetPath: '~/.claude/settings.json',
          exists: false,
          changes: [
            'env.DISABLE_TELEMETRY = "1"',
            'env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = "1"',
            'env.OTEL_SDK_DISABLED = "true"',
            'env.DO_NOT_TRACK = "1"',
          ],
          impactNote: '仅修改官方用户配置 ~/.claude/settings.json，不改动内部状态文件（预览模式未连接后端）。',
          reversible: true,
        },
      ],
    };
  }
  return invoke<HardeningPreviewResult>('privacy_preview_hardening');
}

export async function rollbackPrivacyBackup(backupPath: string, targetPath: string): Promise<RollbackResult> {
  if (!isTauriRuntime()) {
    throw new Error('当前为浏览器预览模式，无法执行本机文件回滚。');
  }
  return invoke<RollbackResult>('privacy_rollback_backup', { backupPath, targetPath });
}

export async function getGlobalProxyConfig(): Promise<GlobalProxyConfig> {
  if (!isTauriRuntime()) return { enabled: false, url: '', no_proxy: 'localhost,127.0.0.1' };
  return invoke<GlobalProxyConfig>('get_global_proxy_config');
}

export async function saveGlobalProxyConfig(cfg: GlobalProxyConfig): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke('save_global_proxy_config', {
    enabled: cfg.enabled,
    url: cfg.url.trim(),
    noProxy: cfg.no_proxy.trim(),
    platforms: cfg.platforms ?? null,
  });
}

export async function testEgressIp(useProxy: boolean, proxyUrl?: string): Promise<EgressIpTestResult> {
  if (!isTauriRuntime()) {
    return {
      ok: false,
      ip: null,
      latencyMs: 0,
      viaProxy: useProxy,
      proxyUrlMasked: proxyUrl || '',
      error: '当前为纯浏览器预览模式，请在 Tauri 桌面应用中执行真实出口 IP 检测。',
    };
  }
  return invoke<EgressIpTestResult>('privacy_test_egress_ip', {
    useProxy,
    proxyUrl: proxyUrl?.trim() || null,
  });
}

export async function applyTelemetryHardening(): Promise<HardeningResult> {
  if (!isTauriRuntime()) {
    return {
      updatedFiles: [],
      backupsCreated: [],
      message: '未连接桌面后端，未修改任何本机文件。',
    };
  }
  return invoke<HardeningResult>('privacy_apply_telemetry_hardening');
}

export async function deployAntiprobeRules(workspacePath?: string): Promise<DeployRulesResult> {
  if (!isTauriRuntime()) {
    return { rulesPath: '', codexignorePath: null, updatedFiles: [] };
  }
  return invoke<DeployRulesResult>('privacy_deploy_antiprobe_rules', {
    workspacePath: workspacePath?.trim() || null,
  });
}

export async function createCleanWorkspace(
  projectName: string,
  baseDir?: string,
): Promise<CleanWorkspaceResult> {
  if (!isTauriRuntime()) {
    throw new Error('当前为浏览器预览模式，请在桌面端创建本地工作区。');
  }
  return invoke<CleanWorkspaceResult>('privacy_create_clean_workspace', {
    projectName,
    baseDir: baseDir?.trim() || null,
  });
}

export interface PrivacyConsentConfig {
  basicUsageStatsEnabled: boolean;
  localSemanticEnabled: boolean;
  pausedSinceTs?: number | null;
  resumedAtTs?: number | null;
  updatedAt: number;
  consentState?: 'uninitialized' | 'configured' | 'corrupt' | 'read_error' | 'session_paused' | string;
}

export interface HookInstallResult {
  hookScriptPath: string;
  hookScriptSha256: string;
  mode: 'standard' | 'enhanced' | string;
  updatedConfigs: string[];
  backupsCreated: string[];
}

export interface HookHealthReport {
  scriptInstalled: boolean;
  currentScriptSha256?: string | null;
  claudeHookRegistered: boolean;
  claudeFailClosed: boolean;
  claudeOtherHooksCount?: number;
  claudeParseError?: boolean;
  claudeClientVerifiedAt?: number | null;
  claudeVerificationStale?: boolean;
  codexHookRegistered: boolean;
  codexOtherHooksCount?: number;
  codexParseError?: boolean;
  codexClientVerifiedAt?: number | null;
  codexVerificationStale?: boolean;
  definitionChanged: boolean;
  codexTrustStatus: 'missing' | 'requires_user_review' | 'registered_unverified' | 'client_verified' | string;
  detail: string;
}

export interface ClientHookVerificationRecord {
  client: string;
  verifiedAt: number;
  scriptSha256: string;
  policyUpdatedAt: number;
  note: string;
}

export interface PlannedTargetChange {
  targetId: string;
  client: string;
  scopeNote: string;
  title: string;
  filePath: string;
  actionKind: 'create' | 'merge_update' | 'no_change' | 'blocked' | string;
  existedBefore: boolean;
  beforeSha256?: string | null;
  summary: string;
  diffPreview: string[];
  preservedItems: string[];
  postVerifyHint: string;
  blockedReason?: string | null;
  selectedDefault: boolean;
}

export interface PrivacyChangePlan {
  planId: string;
  createdAt: number;
  scope: string;
  accountId?: string | null;
  workspacePath?: string | null;
  hookMode: string;
  requestedActions: string[];
  headline: string;
  scopeWarning: string;
  unchangedNote: string;
  targets: PlannedTargetChange[];
}

export interface OperationTargetRecord {
  targetId: string;
  client: string;
  title: string;
  filePath: string;
  existedBefore: boolean;
  beforeSha256?: string | null;
  afterSha256?: string | null;
  backupPath?: string | null;
  backupSha256?: string | null;
  backupExpiresAt?: number | null;
  applyStatus: 'applied' | 'skipped' | 'failed' | string;
  error?: string | null;
  restoreStatus?: 'restored' | 'removed_created' | 'conflict_preserved' | 'backup_missing' | 'failed' | string | null;
  restoredAt?: number | null;
  conflictDiff?: string | null;
}

export interface PrivacyOperationRecord {
  opId: string;
  timestamp: number;
  kind: 'apply' | 'restore' | 'readonly_check' | string;
  scope: string;
  title: string;
  summary: string;
  status: 'applied' | 'partial_applied' | 'restored' | 'partial_restored' | 'failed' | 'readonly' | string;
  sourceOpId?: string | null;
  items: OperationTargetRecord[];
}

export interface BackupRetentionSummary {
  retentionDays: number;
  backupCount: number;
  totalBytes: number;
  expiredCount: number;
}

export interface BackupCleanupResult {
  removedCount: number;
  failedCount: number;
  failedPaths: string[];
}

export interface HookSelfTestResult {
  blocked: boolean;
  timedOut: boolean;
  exitCode?: number | null;
  message: string;
}

export interface FileDenyApplyResult {
  updatedFiles: string[];
  backupsCreated: string[];
  rulesApplied: string[];
}

export interface SensitiveFileCoverageItem {
  relativePath: string;
  protectionLevel: 'official_deny' | 'soft_ignore_only' | 'exposed' | string;
  detail: string;
}

export interface FileProtectionVerifyReport {
  workspacePath: string;
  claudeDenyConfigured: boolean;
  codexIgnorePresent: boolean;
  scannedDirCount?: number;
  unreadableEntries?: number;
  truncated?: boolean;
  depthLimited?: boolean;
  toolScopeNote: string;
  files: SensitiveFileCoverageItem[];
}

export interface RunningClientWarning {
  client: string;
  processName: string;
  pid: number;
  envReuseRisk: boolean;
  recommendation: string;
}

export async function fetchConsentFromBackend(): Promise<PrivacyConsentConfig | null> {
  if (!isTauriRuntime()) return null;
  return invoke<PrivacyConsentConfig>('privacy_get_consent');
}

export async function syncConsentToBackend(
  basicUsageStatsEnabled: boolean,
  localSemanticEnabled: boolean,
): Promise<PrivacyConsentConfig | null> {
  if (!isTauriRuntime()) return null;
  return invoke<PrivacyConsentConfig>('privacy_set_consent', {
    basicUsageStatsEnabled,
    localSemanticEnabled,
  });
}

export async function installPromptHooks(
  mode: 'standard' | 'enhanced' = 'standard',
  targetPlatform?: string,
): Promise<HookInstallResult> {
  if (!isTauriRuntime()) {
    throw new Error('当前为浏览器预览模式，请在桌面端安装官方 Hook。');
  }
  return invoke<HookInstallResult>('privacy_install_prompt_hooks', {
    mode,
    targetPlatform: targetPlatform ?? null,
  });
}

export async function uninstallPromptHook(targetPlatform: string): Promise<boolean> {
  if (!isTauriRuntime()) {
    throw new Error('当前为浏览器预览模式，请在桌面端卸载 Hook。');
  }
  return invoke<boolean>('privacy_uninstall_prompt_hook', { targetPlatform });
}

export async function recordClientHookVerification(
  client: string,
  note?: string,
): Promise<ClientHookVerificationRecord> {
  if (!isTauriRuntime()) {
    throw new Error('当前为浏览器预览模式，请在桌面端记录验证结果。');
  }
  return invoke<ClientHookVerificationRecord>('privacy_record_client_hook_verification', {
    client,
    note: note ?? null,
  });
}

export async function buildChangePlan(params: {
  scope: string;
  actions: string[];
  workspacePath?: string;
  mode?: 'standard' | 'enhanced';
  accountId?: string | null;
}): Promise<PrivacyChangePlan> {
  if (!isTauriRuntime()) {
    throw new Error('当前为浏览器预览模式，请在桌面端生成改动预览计划。');
  }
  return invoke<PrivacyChangePlan>('privacy_build_change_plan', {
    scope: params.scope,
    actions: params.actions,
    workspacePath: params.workspacePath?.trim() || null,
    mode: params.mode ?? 'standard',
    accountId: params.accountId ?? null,
  });
}

export async function applyChangePlan(params: {
  planId: string;
  expectedScope: string;
  selectedTargetIds: string[];
  retentionDays?: number;
  expectedAccountId?: string | null;
  expectedWorkspacePath?: string | null;
}): Promise<PrivacyOperationRecord> {
  if (!isTauriRuntime()) {
    throw new Error('当前为浏览器预览模式，请在桌面端应用配置改动。');
  }
  return invoke<PrivacyOperationRecord>('privacy_apply_change_plan', {
    planId: params.planId,
    expectedScope: params.expectedScope,
    selectedTargetIds: params.selectedTargetIds,
    retentionDays: params.retentionDays ?? 30,
    expectedAccountId: params.expectedAccountId ?? null,
    expectedWorkspacePath: params.expectedWorkspacePath ?? null,
  });
}

export async function listPrivacyOperations(): Promise<PrivacyOperationRecord[]> {
  if (!isTauriRuntime()) return [];
  return invoke<PrivacyOperationRecord[]>('privacy_list_operations');
}

export async function restorePrivacyOperation(params: {
  opId: string;
  targetIds?: string[];
  forceOverwrite?: boolean;
}): Promise<PrivacyOperationRecord> {
  if (!isTauriRuntime()) {
    throw new Error('当前为浏览器预览模式，请在桌面端执行恢复操作。');
  }
  return invoke<PrivacyOperationRecord>('privacy_restore_operation', {
    opId: params.opId,
    targetIds: params.targetIds ?? null,
    forceOverwrite: params.forceOverwrite ?? false,
  });
}

export async function getBackupSummary(retentionDays = 30): Promise<BackupRetentionSummary> {
  if (!isTauriRuntime()) {
    return { retentionDays, backupCount: 0, totalBytes: 0, expiredCount: 0 };
  }
  return invoke<BackupRetentionSummary>('privacy_get_backup_summary', { retentionDays });
}

export async function cleanupBackups(expiredOnly = true): Promise<BackupCleanupResult> {
  if (!isTauriRuntime()) return { removedCount: 0, failedCount: 0, failedPaths: [] };
  return invoke<BackupCleanupResult>('privacy_cleanup_backups', { expiredOnly });
}

export async function inspectHookHealth(baselineScriptSha256?: string): Promise<HookHealthReport | null> {
  if (!isTauriRuntime()) return null;
  return invoke<HookHealthReport>('privacy_inspect_hook_health', {
    baselineScriptSha256: baselineScriptSha256 ?? null,
  });
}

export async function testPromptHook(
  samplePrompt: string,
  mode: 'standard' | 'enhanced' = 'standard',
): Promise<HookSelfTestResult> {
  if (!isTauriRuntime()) {
    throw new Error('当前为浏览器预览模式，请在桌面端运行 Hook 子进程测试。');
  }
  return invoke<HookSelfTestResult>('privacy_test_prompt_hook', { samplePrompt, mode });
}

export async function applyFileDenyRules(): Promise<FileDenyApplyResult> {
  if (!isTauriRuntime()) {
    throw new Error('当前为浏览器预览模式，请在桌面端写入官方拒绝策略。');
  }
  return invoke<FileDenyApplyResult>('privacy_apply_file_deny_rules');
}

export async function verifyFileProtection(
  workspacePath: string,
): Promise<FileProtectionVerifyReport | null> {
  const trimmed = workspacePath.trim();
  if (!isTauriRuntime() || !trimmed) return null;
  return invoke<FileProtectionVerifyReport>('privacy_verify_file_protection', {
    workspacePath: trimmed,
  });
}

export async function checkRunningClientProcesses(): Promise<RunningClientWarning[]> {
  if (!isTauriRuntime()) return [];
  return invoke<RunningClientWarning[]>('privacy_check_running_processes');
}

export interface DlpAllowlistEntry {
  fingerprint: string;
  categoryId: string;
  label: string;
  addedAt: number;
  expiresAt?: number | null;
  scope?: string;
}

export interface DlpPolicyConfig {
  version: number;
  categoryActions: Record<string, 'block' | 'warn' | 'off' | 'confirm' | 'redact' | 'info'>;
  allowlist: DlpAllowlistEntry[];
  updatedAt: number;
  migratedFromRedact?: boolean;
}

export interface HostProxyConflictReport {
  backendConnected?: boolean;
  clashProcesses: string[];
  tunAdapters: string[];
  tunActive: boolean;
  fakeIpDetected: boolean;
  systemProxyEnabled: boolean;
  systemProxyServer?: string | null;
  physicalInterfaces: string[];
  recommendedPhysicalInterface?: string | null;
  riskLevel: 'disconnected' | 'none' | 'info' | 'tun_conflict' | string;
  summary: string;
  bypassClashRules: string;
  managedEnginePathHint: string;
}

export interface TunBypassConfig {
  enabled: boolean;
  interfaceName?: string | null;
  updatedAt: number;
}

export interface LocalClashProfileCandidate {
  client: string;
  name: string;
  path: string;
}

const DEFAULT_PREVIEW_DLP_POLICY: DlpPolicyConfig = {
  version: 2,
  categoryActions: {
    private_key: 'block',
    api_key_jwt: 'block',
    db_connection: 'block',
    env_secret: 'block',
    git_auth_url: 'block',
    personal_pii: 'warn',
    internal_net: 'warn',
    local_path_user: 'warn',
  },
  allowlist: [],
  updatedAt: 0,
  migratedFromRedact: false,
};

export async function getDlpPolicy(): Promise<DlpPolicyConfig> {
  if (!isTauriRuntime()) return { ...DEFAULT_PREVIEW_DLP_POLICY };
  return invoke<DlpPolicyConfig>('privacy_get_dlp_policy');
}

export async function saveDlpPolicy(policy: DlpPolicyConfig): Promise<DlpPolicyConfig> {
  if (!isTauriRuntime()) return policy;
  return invoke<DlpPolicyConfig>('privacy_save_dlp_policy', { policy });
}

export async function addDlpAllowlist(
  categoryId: string,
  sampleSnippet: string,
  note?: string,
  ttlDays?: number | null,
): Promise<DlpPolicyConfig> {
  if (!isTauriRuntime()) {
    throw new Error('当前为浏览器预览模式，请在桌面端写入防泄密白名单。');
  }
  return invoke<DlpPolicyConfig>('privacy_add_dlp_allowlist', {
    categoryId,
    sampleSnippet,
    note: note?.trim() || null,
    ttlDays: ttlDays ?? null,
  });
}

export async function removeDlpAllowlist(fingerprint: string): Promise<DlpPolicyConfig> {
  if (!isTauriRuntime()) {
    throw new Error('当前为浏览器预览模式，请在桌面端管理防泄密白名单。');
  }
  return invoke<DlpPolicyConfig>('privacy_remove_dlp_allowlist', { fingerprint });
}

export async function clearDlpAllowlist(): Promise<DlpPolicyConfig> {
  if (!isTauriRuntime()) {
    throw new Error('当前为浏览器预览模式，请在桌面端管理防泄密白名单。');
  }
  return invoke<DlpPolicyConfig>('privacy_clear_dlp_allowlist');
}

export async function inspectHostProxyEnv(): Promise<HostProxyConflictReport> {
  if (!isTauriRuntime()) {
    return {
      backendConnected: false,
      clashProcesses: [],
      tunAdapters: [],
      tunActive: false,
      fakeIpDetected: false,
      systemProxyEnabled: false,
      systemProxyServer: null,
      physicalInterfaces: [],
      recommendedPhysicalInterface: null,
      riskLevel: 'disconnected',
      summary: '未连接桌面端，无法读取本机网络状态。',
      bypassClashRules: [
        '# 粘贴到宿主机 Clash / Mihomo 覆写规则（rules）最顶部：',
        '# 仅放行松松内置的 Mihomo 进程，不影响你日常走宿主机 TUN',
        'rules:',
        '  - PROCESS-PATH-REGEX,.*proxy-engine.*mihomo(\\.exe)?$,DIRECT',
      ].join('\n'),
      managedEnginePathHint: 'proxy-engine/mihomo',
    };
  }
  const raw = await invoke<Omit<HostProxyConflictReport, 'backendConnected'>>('privacy_inspect_host_proxy_env');
  return { ...raw, backendConnected: true };
}

export async function getTunBypassConfig(): Promise<TunBypassConfig> {
  if (!isTauriRuntime()) {
    return { enabled: false, interfaceName: null, updatedAt: 0 };
  }
  return invoke<TunBypassConfig>('privacy_get_tun_bypass_config');
}

export async function saveTunBypassConfig(
  enabled: boolean,
  interfaceName: string | null,
): Promise<TunBypassConfig> {
  if (!isTauriRuntime()) {
    return { enabled, interfaceName, updatedAt: Math.floor(Date.now() / 1000) };
  }
  return invoke<TunBypassConfig>('privacy_save_tun_bypass_config', {
    enabled,
    interfaceName: interfaceName?.trim() || null,
  });
}

export async function discoverLocalClashProfiles(): Promise<LocalClashProfileCandidate[]> {
  if (!isTauriRuntime()) return [];
  return invoke<LocalClashProfileCandidate[]>('privacy_discover_local_clash_profiles');
}

export async function readLocalClashProfile(path: string): Promise<string> {
  if (!isTauriRuntime()) {
    throw new Error('当前为浏览器预览模式，请在桌面端读取本机 Clash 配置。');
  }
  return invoke<string>('privacy_read_local_clash_profile', { path });
}

export interface AccountEgressPolicyRecord {
  accountKey: string;
  platformId: string;
  accountId: string;
  accountLabel: string;
  networkPolicy: 'standard' | 'dedicated_egress' | string;
  useCustomProxy: boolean;
  proxyUrlMasked: string;
  proxyHostUrl: string;
  hasCredentials: boolean;
  secretVaultKey?: string | null;
  lastTestedIp?: string | null;
  lastTestedAt?: number | null;
  updatedAt: number;
}

export interface SaveAccountEgressPolicyInput {
  platformId: string;
  accountId: string;
  accountLabel: string;
  networkPolicy: 'standard' | 'dedicated_egress';
  useCustomProxy: boolean;
  proxyUrl: string;
  lastTestedIp?: string | null;
  lastTestedAt?: number | null;
}

export async function listAccountEgressPolicies(): Promise<AccountEgressPolicyRecord[]> {
  if (!isTauriRuntime()) return [];
  return invoke<AccountEgressPolicyRecord[]>('privacy_list_account_egress_policies');
}

export async function saveAccountEgressPolicy(
  input: SaveAccountEgressPolicyInput,
): Promise<AccountEgressPolicyRecord> {
  if (!isTauriRuntime()) {
    throw new Error('当前为浏览器预览模式，无法持久化账号出口策略到桌面保险库。');
  }
  return invoke<AccountEgressPolicyRecord>('privacy_save_account_egress_policy', { input });
}

export async function deleteAccountEgressPolicy(
  platformId: string,
  accountId: string,
): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  return invoke<boolean>('privacy_delete_account_egress_policy', {
    platformId,
    accountId,
  });
}

export async function exportTelemetryBlocklist(format: 'hosts' | 'clash' | 'domains'): Promise<string> {
  if (!isTauriRuntime()) {
    const domains = [
      'o33249.ingest.us.sentry.io',
      'ab.chatgpt.com',
      'browser-intake-datadoghq.com',
      'statsigapi.net',
      'events.statsigapi.net',
    ];
    if (format === 'hosts') {
      return ['# AI Agent pure-telemetry blocklist (static template)', ...domains.map((d) => `0.0.0.0 ${d}`)].join('\n');
    }
    if (format === 'clash') {
      return ['rules:', ...domains.map((d) => `  - DOMAIN-SUFFIX,${d},REJECT`)].join('\n');
    }
    return domains.join('\n');
  }
  return invoke<string>('privacy_export_telemetry_blocklist', { format });
}

export type LocalConfigStatus =
  | 'matched'
  | 'mismatched'
  | 'missing'
  | 'unreadable'
  | 'invalid'
  | 'unsupported'
  | 'not_checked';

export type FingerprintApplyOutcome =
  | 'written'
  | 'already_matched'
  | 'skipped'
  | 'blocked'
  | 'failed'
  | 'conflict';

export interface FingerprintProfileView {
  accountKey: string;
  platformId: string;
  accountId: string;
  accountLabel: string;
  mode: 'simulated' | 'follow_local' | string;
  installationIdMasked: string;
  machineIdMasked: string;
  devDeviceIdMasked: string;
  sqmIdMasked: string;
  appliedTargets: string[];
  localConfigStatus?: LocalConfigStatus;
  matchesLocalConfig?: boolean;
  createdAt: number;
  updatedAt: number;
  lastAppliedAt?: number | null;
}

export interface ApplyFingerprintResult {
  accountKey: string;
  outcome?: FingerprintApplyOutcome;
  localConfigStatus?: LocalConfigStatus;
  updatedFiles: string[];
  backupsCreated: string[];
  skippedTargets: string[];
  message: string;
}

export interface ExportSandboxResult {
  wsbPath: string;
  mappedWorkspace?: string | null;
  message: string;
}

export interface McpRiskFlag {
  code: string;
  severity: 'high' | 'medium' | string;
  label: string;
  detail: string;
}

export interface McpServerAuditItem {
  client: string;
  configPath: string;
  serverName: string;
  transport: 'stdio' | 'remote_http' | string;
  commandSummary: string;
  envKeyCount: number;
  flaggedEnvKeys: string[];
  riskLevel: 'high' | 'medium' | 'low' | string;
  risks: McpRiskFlag[];
}

export interface McpUnreadableConfig {
  client: string;
  path: string;
  reason: string;
}

export interface McpAuditReport {
  scannedAt: number;
  scannedConfigs: string[];
  unreadableConfigs?: McpUnreadableConfig[];
  incomplete?: boolean;
  totalServers: number;
  highRiskCount: number;
  mediumRiskCount: number;
  servers: McpServerAuditItem[];
  summary: string;
}

export interface KillSwitchCheckItem {
  id: string;
  label: string;
  passed: boolean;
  severity: 'ok' | 'warning' | 'risk' | string;
  detail: string;
}

export interface KillSwitchVerifyReport {
  ok: boolean;
  checkedAt: number;
  verdict: 'verified_fail_closed' | 'config_warning' | 'probe_failed' | string;
  summary: string;
  checks: KillSwitchCheckItem[];
}

export interface DnsPathVerifyReport {
  checkedAt: number;
  verdict: 'doh_ready_bypass_tun' | 'host_tun_fake_ip' | 'system_dns_only' | 'dns_unreachable' | string;
  summary: string;
  tunActive: boolean;
  tunBypassDohEnabled: boolean;
  systemDnsResult: 'fake_ip' | 'public_ip' | 'failed' | string;
  systemDnsSampleIp?: string | null;
  dohReachable: boolean;
  dohProvider?: string | null;
  dohLatencyMs?: number | null;
  detail: string;
}

export interface ObservedClientConnection {
  client: string;
  processName: string;
  pid: number;
  remoteAddr: string;
  remotePort: number;
  state: string;
  classification: 'via_local_proxy' | 'direct_remote' | 'local_ipc' | string;
  note: string;
}

export interface ProcessEgressObserveReport {
  observedAt: number;
  driverlessMethod: string;
  tunActive: boolean;
  watchedProcessCount: number;
  totalConnections: number;
  viaProxyCount: number;
  directRemoteCount: number;
  localIpcCount: number;
  connections: ObservedClientConnection[];
  telemetryDomainHits: string[];
  summary: string;
}

export async function listAccountFingerprints(): Promise<FingerprintProfileView[]> {
  if (!isTauriRuntime()) return [];
  return invoke<FingerprintProfileView[]>('privacy_list_account_fingerprints');
}

export async function generateAccountFingerprint(
  platformId: string,
  accountId: string,
  accountLabel: string,
): Promise<FingerprintProfileView> {
  if (!isTauriRuntime()) {
    throw new Error('当前为浏览器预览模式，请在桌面端生成模拟设备指纹。');
  }
  return invoke<FingerprintProfileView>('privacy_generate_account_fingerprint', {
    platformId,
    accountId,
    accountLabel,
  });
}

export async function applyAccountFingerprint(
  platformId: string,
  accountId: string,
  targets?: string[],
): Promise<ApplyFingerprintResult> {
  if (!isTauriRuntime()) {
    throw new Error('当前为浏览器预览模式，请在桌面端应用模拟设备指纹。');
  }
  return invoke<ApplyFingerprintResult>('privacy_apply_account_fingerprint', {
    platformId,
    accountId,
    targets: targets ?? null,
  });
}

export async function exportWindowsSandboxWsb(workspacePath?: string): Promise<ExportSandboxResult> {
  if (!isTauriRuntime()) {
    throw new Error('当前为浏览器预览模式，请在桌面端导出 Windows Sandbox 配置。');
  }
  return invoke<ExportSandboxResult>('privacy_export_windows_sandbox_wsb', {
    workspacePath: workspacePath?.trim() || null,
  });
}

export async function auditMcpPermissions(workspacePath?: string): Promise<McpAuditReport | null> {
  if (!isTauriRuntime()) return null;
  return invoke<McpAuditReport>('privacy_audit_mcp_permissions', {
    workspacePath: workspacePath?.trim() || null,
  });
}

export async function verifyKillSwitch(): Promise<KillSwitchVerifyReport> {
  if (!isTauriRuntime()) {
    throw new Error('当前为浏览器预览模式，请在桌面端执行断网拦截实测。');
  }
  return invoke<KillSwitchVerifyReport>('privacy_verify_kill_switch');
}

export async function verifyDnsPath(): Promise<DnsPathVerifyReport> {
  if (!isTauriRuntime()) {
    throw new Error('当前为浏览器预览模式，请在桌面端核验 DNS 路径。');
  }
  return invoke<DnsPathVerifyReport>('privacy_verify_dns_path');
}

export async function observeClientConnections(): Promise<ProcessEgressObserveReport> {
  if (!isTauriRuntime()) {
    throw new Error('当前为浏览器预览模式，请在桌面端扫描 AI 进程外联。');
  }
  return invoke<ProcessEgressObserveReport>('privacy_observe_client_connections');
}
