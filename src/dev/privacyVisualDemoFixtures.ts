/**
 * Strictly isolated visual-review fixture module.
 * ONLY loaded dynamically when URL contains `?privacyVisualDemo=1`.
 * Never imported by production flows or live detection paths.
 */
import type {
  BackupRetentionSummary,
  DlpPolicyConfig,
  FileProtectionVerifyReport,
  FingerprintProfileView,
  HookHealthReport,
  HookSelfTestResult,
  McpAuditReport,
  PrivacyAuditReport,
  PrivacyChangePlan,
  PrivacyOperationRecord,
  ProcessEgressObserveReport,
} from '../services/privacyShieldService';
import type { PlatformId } from '../types/platform';

export interface VisualDemoAccount {
  platformId: PlatformId;
  accountId: string;
  label: string;
  egressLabel: string;
}

export const VISUAL_DEMO_BANNER_TEXT =
  '演示数据 · 仅用于视觉评审，非本机真实检测结果';

export function isPrivacyVisualDemoEnabled(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return new URLSearchParams(window.location.search).get('privacyVisualDemo') === '1';
  } catch {
    return false;
  }
}

export interface PrivacyVisualDemoBundle {
  report: PrivacyAuditReport;
  hookHealth: HookHealthReport;
  fileVerify: FileProtectionVerifyReport;
  mcpAudit: McpAuditReport;
  operations: PrivacyOperationRecord[];
  backupSummary: BackupRetentionSummary;
  observeReport: ProcessEgressObserveReport;
  hookTestResult: HookSelfTestResult;
  dlpPolicy: DlpPolicyConfig;
  changePlan: PrivacyChangePlan;
  demoAccounts: VisualDemoAccount[];
  demoFingerprints: FingerprintProfileView[];
}

export function buildPrivacyVisualDemoBundle(): PrivacyVisualDemoBundle {
  const now = Math.floor(Date.now() / 1000);
  return {
    report: {
      backendConnected: true,
      scannedAt: now - 45,
      proxyEnabled: false,
      proxyUrlMasked: '',
      dimensions: [
        {
          key: 'software_ids',
          title: '客户端上报开关',
          status: 'warning',
          score: 0,
          summary: '演示：Codex 仍有 2 项可选上报开关未关闭。',
          findings: [],
          recommendations: [],
        },
      ],
      localIds: [
        {
          id: 'demo-vscode-id',
          agent: 'VS Code / Cursor',
          label: 'installationId（只读核查）',
          path: '%APPDATA%\\Code\\User\\globalStorage\\storage.json',
          exists: true,
          maskedValue: 'demo-9f2a****c41e',
          rotatable: false,
        },
      ],
      telemetrySwitches: [
        {
          agent: 'Codex',
          path: '~/.codex/config.toml',
          exists: true,
          key: 'analytics.enabled',
          value: 'false',
          hardened: true,
        },
        {
          agent: 'Codex',
          path: '~/.codex/config.toml',
          exists: true,
          key: 'feedback.enabled',
          value: 'false',
          hardened: true,
        },
        {
          agent: 'Codex',
          path: '~/.codex/config.toml',
          exists: true,
          key: 'otel.log_user_prompt',
          value: 'false',
          hardened: true,
        },
        {
          agent: 'Codex',
          path: '~/.codex/config.toml',
          exists: true,
          key: 'otel.exporter',
          value: 'unset',
          hardened: false,
        },
        {
          agent: 'Claude Code',
          path: '~/.claude/settings.json',
          exists: true,
          key: 'env.DISABLE_TELEMETRY',
          value: '1',
          hardened: true,
        },
        {
          agent: 'Claude Code',
          path: '~/.claude/settings.json',
          exists: true,
          key: 'env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC',
          value: '1',
          hardened: true,
        },
      ],
      workspace: {
        workspaceSelected: true,
        workspacePath: 'C:\\work\\demo-project',
        osUsername: 'demo-user',
        exposesUsernameInPath: false,
        gitRemoteUrls: [],
        gitRemoteHasRisk: false,
        sensitiveFilesFound: ['.env.local', 'certs/dev.key'],
        hasGitignore: true,
        hasCodexignore: true,
      },
      environment: {
        os: 'windows',
        arch: 'x86_64',
        shell: 'pwsh',
        doNotTrack: true,
        otelDisabled: false,
        disableTelemetry: true,
        sensitiveEnvKeyCount: 0,
        antiprobeRulesInstalled: true,
        antiprobeRulesPath: '~/.codex/privacy-guard.md',
      },
      safetyBoundaryNote: VISUAL_DEMO_BANNER_TEXT,
    },
    hookHealth: {
      scriptInstalled: true,
      currentScriptSha256: 'a1b2c3d4e5f600001111222233334444555566667777888899990000aaaabbbb',
      claudeHookRegistered: true,
      claudeFailClosed: false,
      claudeOtherHooksCount: 1,
      claudeParseError: false,
      claudeClientVerifiedAt: now - 3600,
      claudeVerificationStale: false,
      codexHookRegistered: true,
      codexOtherHooksCount: 2,
      codexParseError: false,
      codexClientVerifiedAt: null,
      codexVerificationStale: false,
      definitionChanged: false,
      codexTrustStatus: 'requires_user_review',
      detail: '演示：Codex 已登记脚本（保留 2 条用户检查），等待在客户端执行 /hooks 审查确认。',
    },
    fileVerify: {
      workspacePath: 'C:\\work\\demo-project',
      claudeDenyConfigured: true,
      codexIgnorePresent: true,
      scannedDirCount: 18,
      unreadableEntries: 0,
      truncated: false,
      depthLimited: false,
      toolScopeNote: 'Read 拒绝规则仅覆盖 Claude 内置 Read；.codexignore 仅为软提示。',
      files: [
        {
          relativePath: '.env.local',
          protectionLevel: 'soft_ignore_only',
          detail: '已在 .codexignore 列出，但仅作软提示。',
        },
        {
          relativePath: 'certs/dev.key',
          protectionLevel: 'official_deny',
          detail: '已匹配 Claude permissions.deny 规则。',
        },
        {
          relativePath: 'config/secrets.json',
          protectionLevel: 'exposed',
          detail: '未匹配读取拒绝规则。',
        },
      ],
    },
    mcpAudit: {
      scannedAt: now - 40,
      scannedConfigs: ['~/.codex/config.toml', '~/.claude/settings.json'],
      unreadableConfigs: [
        {
          client: 'Cursor',
          path: '%APPDATA%\\Cursor\\User\\mcp.json',
          reason: '演示：无权限读取',
        },
      ],
      incomplete: true,
      totalServers: 2,
      highRiskCount: 1,
      mediumRiskCount: 1,
      servers: [
        {
          client: 'Codex',
          configPath: '~/.codex/config.toml',
          serverName: 'demo-shell-helper',
          transport: 'stdio',
          commandSummary: 'npx @demo/shell-mcp --root C:\\work',
          envKeyCount: 2,
          flaggedEnvKeys: ['DEMO_API_TOKEN'],
          riskLevel: 'high',
          risks: [
            {
              code: 'env_secret_name',
              severity: 'high',
              label: '环境变量含密钥名',
              detail: '配置中声明了类似令牌的环境变量名（演示数据，绝不回显值）。',
            },
          ],
        },
        {
          client: 'Claude Code',
          configPath: '~/.claude/settings.json',
          serverName: 'demo-fs-read',
          transport: 'stdio',
          commandSummary: 'node mcp-fs.js C:\\work\\demo-project',
          envKeyCount: 0,
          flaggedEnvKeys: [],
          riskLevel: 'medium',
          risks: [
            {
              code: 'workspace_fs',
              severity: 'medium',
              label: '项目目录读取权限',
              detail: '仅代表被授予访问范围，不代表已经读取过敏感文件。',
            },
          ],
        },
      ],
      summary: '演示：已审计 2 份配置（另有 1 份不可读），发现 1 个高权限插件。',
    },
    operations: [
      {
        opId: 'rst-demo-001',
        timestamp: now - 180,
        kind: 'restore',
        scope: 'codex',
        title: '恢复上次配置',
        summary: '已恢复 1 项，另 1 项后来被改过，松松保留了现有内容。',
        status: 'partial_restored',
        sourceOpId: 'op-demo-001',
        items: [
          {
            targetId: 'codex_hooks',
            client: 'codex',
            title: '添加发送前检查 · hooks.json',
            filePath: '~/.codex/hooks.json',
            existedBefore: false,
            applyStatus: 'applied',
            restoreStatus: 'removed_created',
            restoredAt: now - 180,
          },
          {
            targetId: 'codex_telemetry',
            client: 'codex',
            title: '关闭可选数据上报 · config.toml',
            filePath: '~/.codex/config.toml',
            existedBefore: true,
            beforeSha256: '1111111111',
            afterSha256: '2222222222',
            backupPath: 'app/backups/op-demo-001/config.toml.bak',
            backupExpiresAt: now + 86_400 * 28,
            applyStatus: 'skipped',
            restoreStatus: 'conflict_preserved',
            conflictDiff:
              '文件当前内容指纹（99aa11bb22…）与上次应用后（2222222222…）不一致，说明后来发生过手工修改；已保留现有内容。',
          },
        ],
      },
      {
        opId: 'op-demo-001',
        timestamp: now - 600,
        kind: 'apply',
        scope: 'codex',
        title: '修改 Codex 配置',
        summary: '已写入 2 份配置文件（均已在应用受控目录逐文件备份）。',
        status: 'applied',
        items: [
          {
            targetId: 'codex_hooks',
            client: 'codex',
            title: '添加发送前检查 · hooks.json',
            filePath: '~/.codex/hooks.json',
            existedBefore: false,
            applyStatus: 'applied',
            restoreStatus: 'removed_created',
          },
          {
            targetId: 'codex_telemetry',
            client: 'codex',
            title: '关闭可选数据上报 · config.toml',
            filePath: '~/.codex/config.toml',
            existedBefore: true,
            backupPath: 'app/backups/op-demo-001/config.toml.bak',
            backupExpiresAt: now + 86_400 * 28,
            applyStatus: 'applied',
            restoreStatus: 'conflict_preserved',
            conflictDiff:
              '文件当前内容指纹（99aa11bb22…）与上次应用后（2222222222…）不一致，可选择仅恢复此文件或保留现状。',
          },
          {
            targetId: 'shared_hook_script',
            client: 'shared',
            title: '更新共享检查脚本 · dlp-pre-send-hook.ps1',
            filePath: '%LOCALAPPDATA%\\Songsong\\hooks\\dlp-pre-send-hook.ps1',
            existedBefore: true,
            backupPath: 'app/backups/op-demo-001/dlp-pre-send-hook.ps1.bak',
            backupExpiresAt: now - 3600,
            applyStatus: 'applied',
          },
        ],
      },
      {
        opId: 'chk-demo-001',
        timestamp: now - 45,
        kind: 'readonly_check',
        scope: 'all',
        title: '只读隐私体检',
        summary: '已只读核查本机配置，未修改任何文件。',
        status: 'readonly',
        items: [],
      },
    ],
    backupSummary: {
      retentionDays: 30,
      backupCount: 4,
      totalBytes: 18_432,
      expiredCount: 1,
    },
    observeReport: {
      observedAt: now - 30,
      driverlessMethod: 'Windows TCP Table（不拆包 TLS）',
      tunActive: true,
      watchedProcessCount: 2,
      totalConnections: 3,
      viaProxyCount: 2,
      directRemoteCount: 1,
      localIpcCount: 0,
      connections: [
        {
          client: 'Codex',
          processName: 'codex.exe',
          pid: 12440,
          remoteAddr: '127.0.0.1',
          remotePort: 7897,
          state: 'ESTABLISHED',
          classification: 'via_local_proxy',
          note: '演示：指向本机代理端口',
        },
        {
          client: 'Claude Code',
          processName: 'claude.exe',
          pid: 14820,
          remoteAddr: '127.0.0.1',
          remotePort: 7897,
          state: 'ESTABLISHED',
          classification: 'via_local_proxy',
          note: '演示：指向本机代理端口',
        },
        {
          client: 'Codex',
          processName: 'codex.exe',
          pid: 12440,
          remoteAddr: '198.18.0.12',
          remotePort: 443,
          state: 'ESTABLISHED',
          classification: 'direct_remote',
          note: '演示：Fake-IP 网段（宿主机 TUN 接管线索，不代表最终出口）',
        },
      ],
      telemetryDomainHits: [],
      summary: '演示：观测到 3 条活跃 TCP 连接线索（不代表最终公网出口）。',
    },
    hookTestResult: {
      blocked: true,
      timedOut: false,
      exitCode: 2,
      message: '演示：敏感样例已拦截（exit 2），普通样例正常放行（exit 0）。',
    },
    dlpPolicy: {
      version: 2,
      categoryActions: {
        private_key: 'block',
        api_key_jwt: 'block',
        db_connection: 'block',
        env_secret: 'block',
        git_auth_url: 'block',
        personal_pii: 'warn',
        internal_net: 'warn',
        local_path_user: 'off',
      },
      allowlist: [
        {
          fingerprint: 'sha256:9f86d081…d5f2',
          categoryId: 'api_key_jwt',
          label: '演示测试文档假令牌',
          addedAt: now - 86_400 * 3,
          expiresAt: now + 86_400 * 27,
          scope: 'global',
        },
      ],
      updatedAt: now - 86_400,
      migratedFromRedact: true,
    },
    changePlan: {
      planId: 'plan-demo-001',
      createdAt: now,
      scope: 'codex',
      accountId: 'acc-demo-codex-1',
      workspacePath: 'C:\\work\\demo-project',
      hookMode: 'standard',
      requestedActions: ['hooks', 'telemetry', 'file_deny'],
      headline: '将修改 Codex 的 3 项设置（含 1 个共享脚本）',
      scopeWarning: '这些改动会影响使用这套本机配置的 Codex 账号。当前尚未写入任何文件。',
      unchangedNote: 'Claude Code、其他客户端和网络设置保持原样。',
      targets: [
        {
          targetId: 'shared_hook_script',
          client: 'shared',
          scopeNote: '共享组件 · Codex 与 Claude Code 共用此脚本（更新后需重新验证）',
          title: '更新共享检查脚本 · dlp-pre-send-hook.ps1',
          filePath: '%LOCALAPPDATA%\\Songsong\\hooks\\dlp-pre-send-hook.ps1',
          actionKind: 'merge_update',
          existedBefore: true,
          beforeSha256: 'abc123',
          summary: '脚本有更新；与客户端配置同批预检，任一失败则不写入。',
          diffPreview: ['+ %LOCALAPPDATA%\\Songsong\\hooks\\dlp-pre-send-hook.ps1'],
          preservedItems: ['不修改用户项目中的同名自建脚本'],
          postVerifyHint: '更新后所有引用客户端的人工确认将自动标为过期。',
          selectedDefault: true,
        },
        {
          targetId: 'codex_hooks',
          client: 'codex',
          scopeNote: '仅限 Codex · 用户级设置',
          title: '更新发送前检查 · hooks.json',
          filePath: '~/.codex/hooks.json',
          actionKind: 'merge_update',
          existedBefore: true,
          beforeSha256: 'def456',
          summary: '保留已有的 2 条检查，合并写入松松发送前检查。',
          diffPreview: ['+ UserPromptSubmit: %LOCALAPPDATA%\\Songsong\\hooks\\dlp-pre-send-hook.ps1 (standard)'],
          preservedItems: ['保留已有的 2 条 UserPromptSubmit 检查（含同名自建脚本）及顺序'],
          postVerifyHint: '应用后请在 Codex 中执行 /hooks 审查并信任，再用合成样例验证。',
          selectedDefault: true,
        },
        {
          targetId: 'codex_telemetry',
          client: 'codex',
          scopeNote: '仅限 Codex · 用户级设置',
          title: '关闭可选数据上报 · config.toml',
          filePath: '~/.codex/config.toml',
          actionKind: 'merge_update',
          existedBefore: true,
          beforeSha256: 'ghi789',
          summary: '将关闭 1 项尚未关闭的 OTLP 导出开关。',
          diffPreview: ['+ [otel] exporter = "none"'],
          preservedItems: ['保留 model、MCP 及其他用户配置'],
          postVerifyHint: '重启 Codex 后生效。',
          selectedDefault: true,
        },
        {
          targetId: 'claude_settings',
          client: 'claude_manager',
          scopeNote: '不修改（不在当前所选范围）',
          title: 'Claude Code 设置 · settings.json',
          filePath: '~/.claude/settings.json',
          actionKind: 'no_change',
          existedBefore: true,
          beforeSha256: 'zzz000',
          summary: '当前仅选中 Codex，本文件不会被改动。',
          diffPreview: [],
          preservedItems: ['逐字节保持原样'],
          postVerifyHint: '',
          selectedDefault: false,
        },
      ],
    },
    demoAccounts: [
      {
        platformId: 'codex',
        accountId: 'demo-codex-1',
        label: 'work-demo@example.com',
        egressLabel: '日本东京 01',
      },
      {
        platformId: 'codex',
        accountId: 'demo-codex-2',
        label: 'personal-demo@example.com',
        egressLabel: '跟随电脑网络',
      },
      {
        platformId: 'claude_manager',
        accountId: 'demo-claude-1',
        label: 'claude-demo@example.com',
        egressLabel: '跟随电脑网络',
      },
    ],
    demoFingerprints: [
      {
        accountKey: 'codex:demo-codex-1',
        platformId: 'codex',
        accountId: 'demo-codex-1',
        accountLabel: 'work-demo@example.com',
        mode: 'simulated',
        installationIdMasked: '9f2a4c…8d1e',
        machineIdMasked: 'a1b2c3…9988',
        devDeviceIdMasked: '4e5f6a…2233',
        sqmIdMasked: '{DEMO…0001}',
        appliedTargets: ['~/.codex/installation_id'],
        localConfigStatus: 'matched',
        matchesLocalConfig: true,
        createdAt: now - 86_400 * 2,
        updatedAt: now - 3600,
        lastAppliedAt: now - 3600,
      },
      {
        accountKey: 'codex:demo-codex-2',
        platformId: 'codex',
        accountId: 'demo-codex-2',
        accountLabel: 'personal-demo@example.com',
        mode: 'simulated',
        installationIdMasked: 'c7d810…4f3a',
        machineIdMasked: 'b4c5d6…7766',
        devDeviceIdMasked: '8a9b0c…4455',
        sqmIdMasked: '{DEMO…0002}',
        appliedTargets: [],
        localConfigStatus: 'mismatched',
        matchesLocalConfig: false,
        createdAt: now - 3600,
        updatedAt: now - 3600,
        lastAppliedAt: null,
      },
    ],
  };
}
