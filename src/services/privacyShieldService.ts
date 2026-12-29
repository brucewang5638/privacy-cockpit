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
          { key: 'telemetry_optout', label: '官方遥测与 OTLP 开关', status: 'configured', detail: 'Rust 后端已编写，待桌面端编译验证（含 otel.exporter="none"）' },
          { key: 'prompt_hook', label: '发送前 UserPromptSubmit Hook', status: 'not_implemented', detail: '官方支持 Hook，尚未实现后端接入' },
          { key: 'file_perm_policy', label: '敏感文件读取拒绝策略', status: 'not_implemented', detail: '当前仅支持 .codexignore 引导，硬拦截尚未实现' },
          { key: 'runtime_net_observe', label: '进程级网络观测与失效保护', status: 'not_implemented', detail: '尚未实现' },
        ],
      },
      {
        platformId: 'claude_manager',
        displayName: 'Claude Code',
        configPath: '~/.claude/settings.json',
        socks5Supported: false,
        capabilities: [
          { key: 'telemetry_optout', label: '官方遥测环境变量写入', status: 'configured', detail: 'Rust 后端已编写（仅写 ~/.claude/settings.json）' },
          { key: 'socks5_proxy', label: 'SOCKS 代理支持', status: 'unsupported', detail: '官方不支持 SOCKS5，仅支持 HTTP/HTTPS 代理' },
          { key: 'prompt_hook', label: '发送前检查 Hook', status: 'not_implemented', detail: '官方支持阻止（不可改写原文），尚未实现' },
          { key: 'runtime_net_observe', label: '进程级网络观测与失效保护', status: 'not_implemented', detail: '尚未实现' },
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
  codexHookRegistered: boolean;
  definitionChanged: boolean;
  codexTrustStatus: 'missing' | 'requires_user_review' | 'registered_unverified' | string;
  detail: string;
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

export async function installPromptHooks(mode: 'standard' | 'enhanced' = 'standard'): Promise<HookInstallResult> {
  if (!isTauriRuntime()) {
    throw new Error('当前为浏览器预览模式，请在桌面端安装官方 Hook。');
  }
  return invoke<HookInstallResult>('privacy_install_prompt_hooks', { mode });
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

export async function checkRunningClientProcesses(): Promise<RunningClientWarning[]> {
  if (!isTauriRuntime()) return [];
  return invoke<RunningClientWarning[]>('privacy_check_running_processes');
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
