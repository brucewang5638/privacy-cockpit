import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  ArrowLeft,
  Globe,
  History,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { PlatformId } from '../types/platform';
import { getPlatformLabel, renderPlatformIcon } from '../utils/platformMeta';
import { useVaultAccounts } from '../services/songsongVaultService';
import { useAgentTreeStore } from '../stores/useAgentTreeStore';
import {
  auditAccountEgressConsistency,
  makeAccountPrivacyKey,
  useAccountPrivacyStore,
} from '../stores/useAccountPrivacyStore';
import { usePrivacyAuditStore } from '../stores/usePrivacyAuditStore';
import {
  computePrivacyPillStatus,
  isSocksProxyUrl,
  platformSupportsSocks5,
} from '../services/privacyStatusModel';
import {
  applyAccountFingerprint,
  applyFileDenyRules,
  applyTelemetryHardening,
  auditMcpPermissions,
  checkRunningClientProcesses,
  createCleanWorkspace,
  deployAntiprobeRules,
  exportWindowsSandboxWsb,
  generateAccountFingerprint,
  getPrivacyCapabilities,
  inspectHookHealth,
  installPromptHooks,
  isTauriRuntime,
  listAccountFingerprints,
  previewHardening,
  scanPrivacyAudit,
  testPromptHook,
  verifyFileProtection,
  type ExportSandboxResult,
  type FileProtectionVerifyReport,
  type FingerprintProfileView,
  type HardeningPreviewResult,
  type HookHealthReport,
  type HookSelfTestResult,
  type McpAuditReport,
  type PlatformCapabilityProfile,
  type PrivacyAuditReport,
  type RunningClientWarning,
} from '../services/privacyShieldService';
import {
  PrivacyChecklistTab,
  type FingerprintAccountOption,
  type PriorityRiskItem,
  type PrivacyTabId,
} from '../components/privacy/PrivacyChecklistTab';
import { DlpGuardTab } from '../components/privacy/DlpGuardTab';
import { NetworkEgressTab } from '../components/privacy/NetworkEgressTab';
import { PrivacyAdvancedTab } from '../components/privacy/PrivacyAdvancedTab';
import { Eli5Tip } from '../components/common/Eli5Tip';
import {
  AgentUnverifiedBanner,
  AgentVerificationBadge,
} from '../components/common/AgentVerificationBadge';
import './PrivacyShieldPage.css';

const PRIVACY_TABS: Array<{ id: PrivacyTabId; label: string; icon: ReactNode }> = [
  { id: 'checklist', label: '防护清单', icon: <ShieldCheck size={13} /> },
  { id: 'redact', label: '防泄密规则', icon: <SlidersHorizontal size={13} /> },
  { id: 'network', label: '上网出口', icon: <Globe size={13} /> },
  { id: 'advanced', label: '操作记录', icon: <History size={13} /> },
];

export function PrivacyShieldPage() {
  const { t } = useTranslation();
  const selectedAgent = useAgentTreeStore((s) => s.selectedAgent);
  const selectedAccountId = useAgentTreeStore((s) => s.selectedAccountId);
  const setSelectedAgent = useAgentTreeStore((s) => s.setSelectedAgent);
  const selectAccount = useAgentTreeStore((s) => s.selectAccount);

  const privacyProfiles = useAccountPrivacyStore((s) => s.profiles);
  const hydrateEgressFromBackend = useAccountPrivacyStore((s) => s.hydrateFromBackend);
  const addEvent = usePrivacyAuditStore((s) => s.addEvent);

  const vaultAll = useVaultAccounts('all');
  const allAccounts = useMemo(() => {
    const out: Array<{ platformId: PlatformId; id: string; label: string }> = [];
    vaultAll.items.forEach((a) => out.push({ platformId: a.platformId, id: a.id, label: a.label }));
    return out;
  }, [vaultAll.items]);

  const activeAccount = useMemo(() => {
    if (selectedAgent === 'all' || !selectedAccountId) return null;
    return (
      allAccounts.find((a) => a.platformId === selectedAgent && a.id === selectedAccountId) ??
      allAccounts.find((a) => a.id === selectedAccountId) ??
      null
    );
  }, [allAccounts, selectedAccountId, selectedAgent]);

  const [activeTab, setActiveTab] = useState<PrivacyTabId>('checklist');
  const [report, setReport] = useState<PrivacyAuditReport | null>(null);
  const [capabilities, setCapabilities] = useState<PlatformCapabilityProfile[]>([]);
  const [hookHealth, setHookHealth] = useState<HookHealthReport | null>(null);
  const [fileVerify, setFileVerify] = useState<FileProtectionVerifyReport | null>(null);
  const [mcpAudit, setMcpAudit] = useState<McpAuditReport | null>(null);
  const [fingerprints, setFingerprints] = useState<FingerprintProfileView[]>([]);
  const [lastSandboxExport, setLastSandboxExport] = useState<ExportSandboxResult | null>(null);
  const [runningClients, setRunningClients] = useState<RunningClientWarning[]>([]);
  const [preview, setPreview] = useState<HardeningPreviewResult | null>(null);
  const [hookTestResult, setHookTestResult] = useState<HookSelfTestResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);

  const showNotice = useCallback((text: string, error = false) => setNotice({ text, error }), []);

  // When drilling into a specific account from 账号库, land directly on 上网出口
  useEffect(() => {
    if (selectedAgent !== 'all' && selectedAccountId) {
      setActiveTab('network');
    }
  }, [selectedAccountId, selectedAgent]);

  const refreshAll = useCallback(async (ws?: string) => {
    setLoading(true);
    try {
      const [audit, caps, health, running, fps] = await Promise.all([
        scanPrivacyAudit(ws),
        getPrivacyCapabilities(),
        inspectHookHealth().catch(() => null),
        checkRunningClientProcesses().catch(() => []),
        listAccountFingerprints().catch(() => []),
        hydrateEgressFromBackend(),
      ]);
      setReport(audit);
      setCapabilities(caps);
      setHookHealth(health);
      setRunningClients(running);
      setFingerprints(fps);

      if (audit.backendConnected) {
        const wsPath = audit.workspace.workspacePath || undefined;
        const [verified, mcp] = await Promise.all([
          wsPath ? verifyFileProtection(wsPath).catch(() => null) : Promise.resolve(null),
          auditMcpPermissions(wsPath).catch(() => null),
        ]);
        setFileVerify(verified);
        setMcpAudit(mcp);
      } else {
        setFileVerify(null);
        setMcpAudit(null);
      }
    } catch (err) {
      showNotice(`检查失败：${String(err)}`, true);
    } finally {
      setLoading(false);
    }
  }, [hydrateEgressFromBackend, showNotice]);

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  const egressAudit = useMemo(
    () =>
      auditAccountEgressConsistency(
        privacyProfiles,
        allAccounts.map((a) => ({
          key: makeAccountPrivacyKey(a.platformId, a.id),
          label: a.label,
        })),
      ),
    [allAccounts, privacyProfiles],
  );

  const unsupportedProxies = useMemo(() => {
    return Object.values(privacyProfiles).filter(
      (p) =>
        p.useCustomProxy &&
        p.proxyUrl.trim() &&
        !platformSupportsSocks5(p.platformId) &&
        isSocksProxyUrl(p.proxyUrl),
    );
  }, [privacyProfiles]);

  // Honest priority risk list (zero fake risks)
  const risks = useMemo<PriorityRiskItem[]>(() => {
    const out: PriorityRiskItem[] = [];
    unsupportedProxies.forEach((p) => {
      out.push({
        id: `socks-${p.accountKey}`,
        severity: 'risk',
        title: `Claude Code 账号「${p.accountLabel}」填了不支持的 SOCKS5 代理`,
        summary: 'Claude Code 官方只支持 http:// 和 https:// 代理，改一下就能正常用。',
        targetTab: 'network',
        actionLabel: '去修改代理',
      });
    });
    if (egressAudit.policyConflictCount > 0) {
      out.push({
        id: 'egress-conflict',
        severity: 'risk',
        title: `有 ${egressAudit.policyConflictCount} 个设为「独立出口」的账号撞 IP 了`,
        summary: '这些账号实测出来的出口 IP 跟别的账号相同，建议换一个节点。',
        targetTab: 'network',
        actionLabel: '去查看出口',
      });
    }
    if (report?.backendConnected) {
      if (report.workspace.gitRemoteHasRisk) {
        out.push({
          id: 'git-remote',
          severity: 'risk',
          title: 'Git 远程地址里可能带着账号密码或令牌',
          summary: '报错或贴日志时容易一并泄露，建议改用 SSH 或系统凭据管理器。',
          targetTab: 'advanced',
          actionLabel: '查看详情',
        });
      }
      const exposedCount =
        fileVerify?.files.filter((f) => f.protectionLevel === 'exposed').length ?? 0;
      if (exposedCount > 0) {
        out.push({
          id: 'exposed-files',
          severity: 'risk',
          title: `当前目录有 ${exposedCount} 个私密文件（.env / 私钥）还没上锁`,
          summary: '点「锁住 .env 与私钥」就能禁止 Claude Code 直接读取它们。',
          targetTab: 'checklist',
          actionLabel: '去上锁',
        });
      }
      if (mcpAudit && mcpAudit.highRiskCount > 0) {
        out.push({
          id: 'mcp-high-risk',
          severity: 'risk',
          title: `发现 ${mcpAudit.highRiskCount} 个高风险 MCP 插件`,
          summary: '存在明文密钥写进环境变量或过宽目录权限，建议在「组件 4/5」排查。',
          targetTab: 'checklist',
          actionLabel: '去查看',
        });
      }
    }
    return out;
  }, [egressAudit.policyConflictCount, fileVerify, mcpAudit, report, unsupportedProxies]);

  const highRiskCount = risks.filter((r) => r.severity === 'risk').length;

  // Compute honest 5-piece shield completion state
  const hookInstalled = Boolean(
    hookHealth?.scriptInstalled && (hookHealth.claudeHookRegistered || hookHealth.codexHookRegistered),
  );
  const exposedFilesCount =
    fileVerify?.files.filter((f) => f.protectionLevel === 'exposed').length ?? 0;
  const telemetryHardened =
    Boolean(report?.backendConnected) &&
    Boolean(report?.telemetrySwitches.length) &&
    Boolean(report?.telemetrySwitches.every((s) => s.hardened));
  const filesLocked =
    Boolean(report?.backendConnected) &&
    Boolean(fileVerify?.claudeDenyConfigured) &&
    Boolean(report?.environment.antiprobeRulesInstalled);

  const piece1Done = Boolean(report?.backendConnected && hookInstalled && !hookHealth?.definitionChanged);
  const piece2Done = Boolean(filesLocked && exposedFilesCount === 0);
  const piece3Done = telemetryHardened;
  const piece4Done = Boolean(report?.backendConnected && mcpAudit !== null && mcpAudit.highRiskCount === 0);
  const piece5Done = Boolean(report?.backendConnected && fingerprints.some((f) => Boolean(f.lastAppliedAt)));
  const pieceDone: [boolean, boolean, boolean, boolean, boolean] = [
    piece1Done,
    piece2Done,
    piece3Done,
    piece4Done,
    piece5Done,
  ];
  const doneCount = pieceDone.filter(Boolean).length;

  const unconfiguredDefenses = report?.backendConnected ? 5 - doneCount : 0;

  const fingerprintAccountOptions = useMemo<FingerprintAccountOption[]>(
    () =>
      allAccounts.map((a) => ({
        platformId: a.platformId,
        accountId: a.id,
        label: a.label,
      })),
    [allAccounts],
  );

  const pillState = computePrivacyPillStatus({
    scanned: Boolean(report?.backendConnected) || highRiskCount > 0,
    backendConnected: Boolean(report?.backendConnected),
    highRiskCount,
    pendingCount: unconfiguredDefenses,
    partialCount: report?.backendConnected ? 1 : 0,
    unverifiedCount: report?.backendConnected ? 3 : 4,
    allRequiredVerified: false,
  });

  const handlePreviewHardening = async () => {
    try {
      const res = await previewHardening();
      setPreview(res);
      setActiveTab('checklist');
      showNotice('已展开要修改的文件清单（尚未改动你的电脑）。');
    } catch (err) {
      showNotice(String(err), true);
    }
  };

  const handleApplyHardening = async () => {
    if (!isTauriRuntime()) {
      showNotice('未连接桌面端，没有修改任何本机文件。', true);
      return;
    }
    setBusyKey('telemetry');
    try {
      const res = await applyTelemetryHardening();
      addEvent({
        module: 'telemetry',
        action: '关闭 AI 软件默认数据上报',
        resultStatus: 'configured',
        summary: res.message,
        backupPath: res.backupsCreated[0],
        targetPath: res.updatedFiles[0],
      });
      showNotice(res.message);
      await refreshAll();
    } catch (err) {
      showNotice(String(err), true);
    } finally {
      setBusyKey(null);
    }
  };

  const handleInstallHooks = async () => {
    if (!isTauriRuntime()) {
      showNotice('未连接桌面端，无法安装自动门卫。', true);
      return;
    }
    setBusyKey('install-hooks');
    try {
      const res = await installPromptHooks('standard');
      addEvent({
        module: 'dlp',
        action: '安装发前防泄密门卫',
        resultStatus: 'configured',
        summary: `已更新 ${res.updatedConfigs.length} 个客户端配置（已自动备份，可一键撤销）。`,
        backupPath: res.backupsCreated[0],
        targetPath: res.updatedConfigs[0],
      });
      showNotice('自动门卫装好了！可点「演练测试」验证效果；Codex 首次使用请点一次「信任」。');
      await refreshAll();
    } catch (err) {
      showNotice(`安装门卫失败：${String(err)}`, true);
    } finally {
      setBusyKey(null);
    }
  };

  const handleTestHook = async () => {
    if (!isTauriRuntime()) {
      showNotice('未连接桌面端，无法运行演练测试。', true);
      return;
    }
    setBusyKey('test-hook');
    try {
      const res = await testPromptHook(
        'OPENAI_API_KEY=sk-SYNTHETIC0000000000TESTONLY9999',
        'standard',
      );
      setHookTestResult(res);
      addEvent({
        module: 'dlp',
        action: '演练测试发前门卫',
        resultStatus: res.blocked ? 'verified' : 'risk',
        summary: res.message,
      });
      showNotice(res.message, !res.blocked);
    } catch (err) {
      showNotice(`测试失败：${String(err)}`, true);
    } finally {
      setBusyKey(null);
    }
  };

  const handleLockSensitiveFiles = async () => {
    if (!isTauriRuntime()) {
      showNotice('未连接桌面端，无法修改本机文件规则。', true);
      return;
    }
    setBusyKey('lock-files');
    try {
      const ws = report?.workspace.workspacePath ?? '';
      const denyRes = await applyFileDenyRules();
      const ruleRes = await deployAntiprobeRules(ws);
      const verified = ws ? await verifyFileProtection(ws).catch(() => null) : null;
      if (verified) setFileVerify(verified);
      addEvent({
        module: 'file',
        action: '锁住 .env 与私钥文件',
        resultStatus: 'configured',
        summary: `已写入 Claude 拒绝读取规则并部署防探测与忽略规则（共更新 ${denyRes.updatedFiles.length + ruleRes.updatedFiles.length} 个文件）。`,
        backupPath: denyRes.backupsCreated[0],
        targetPath: denyRes.updatedFiles[0],
      });
      showNotice('已锁住 .env 和私钥文件（提示：终端命令或外部插件仍建议配合系统沙箱）。');
      await refreshAll();
    } catch (err) {
      showNotice(`上锁失败：${String(err)}`, true);
    } finally {
      setBusyKey(null);
    }
  };

  const handleVerifyFiles = async () => {
    const ws = report?.workspace.workspacePath ?? '';
    if (!isTauriRuntime() || !ws) {
      showNotice('未连接桌面端或没有可检查的工作区目录。', true);
      return;
    }
    setBusyKey('verify-files');
    try {
      const verified = await verifyFileProtection(ws);
      setFileVerify(verified);
      const exposed = verified?.files.filter((f) => f.protectionLevel === 'exposed').length ?? 0;
      showNotice(
        exposed > 0
          ? `检查完成：发现 ${exposed} 个敏感文件还没上锁。`
          : '检查完成：当前目录顶层没有未保护的 .env 或私钥文件。',
        exposed > 0,
      );
    } catch (err) {
      showNotice(`检查目录失败：${String(err)}`, true);
    } finally {
      setBusyKey(null);
    }
  };

  const handleCreateCleanWorkspace = async (projectName: string) => {
    if (!isTauriRuntime()) {
      showNotice('未连接桌面端，无法创建本地文件夹。', true);
      return;
    }
    setBusyKey('clean-ws');
    try {
      const res = await createCleanWorkspace(projectName);
      addEvent({
        module: 'file',
        action: '创建不含真名的干净目录',
        resultStatus: 'configured',
        summary: `已创建目录：${res.path}`,
        targetPath: res.path,
      });
      showNotice(`已创建干净目录：${res.path}`);
      await refreshAll(res.path);
    } catch (err) {
      showNotice(String(err), true);
    } finally {
      setBusyKey(null);
    }
  };

  const handleRecheckProcesses = async () => {
    setBusyKey('processes');
    try {
      const list = await checkRunningClientProcesses().catch(() => []);
      setRunningClients(list);
      showNotice(
        list.length > 0
          ? '仍有 AI 软件在运行，彻底退出再重开后新保护才会生效。'
          : '当前没有检测到正在运行的受监控 AI 软件。',
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleAuditMcp = async () => {
    if (!isTauriRuntime()) {
      showNotice('未连接桌面端，无法扫描本机 MCP 配置。', true);
      return;
    }
    setBusyKey('mcp-audit');
    try {
      const res = await auditMcpPermissions(report?.workspace.workspacePath || undefined);
      setMcpAudit(res);
      if (res) {
        addEvent({
          module: 'mcp',
          action: 'MCP 插件权限审计',
          resultStatus: res.highRiskCount > 0 ? 'risk' : res.mediumRiskCount > 0 ? 'partial' : 'verified',
          summary: res.summary,
        });
        showNotice(res.summary, res.highRiskCount > 0);
      }
    } catch (err) {
      showNotice(`MCP 审计失败：${String(err)}`, true);
    } finally {
      setBusyKey(null);
    }
  };

  const handleGenerateFingerprint = async (account: FingerprintAccountOption) => {
    if (!isTauriRuntime()) {
      showNotice('未连接桌面端，无法生成模拟设备指纹。', true);
      return;
    }
    setBusyKey('fp-gen');
    try {
      const profile = await generateAccountFingerprint(
        account.platformId,
        account.accountId,
        account.label,
      );
      setFingerprints((prev) => {
        const idx = prev.findIndex((p) => p.accountKey === profile.accountKey);
        if (idx >= 0) {
          const next = [...prev];
          next[idx] = profile;
          return next;
        }
        return [...prev, profile];
      });
      addEvent({
        module: 'fingerprint',
        action: `生成模拟设备指纹（${account.label}）`,
        resultStatus: 'configured',
        summary: `已生成随机软件级 ID（installation_id ${profile.installationIdMasked}），尚未写入客户端。`,
      });
      showNotice(`已为「${account.label}」生成新的模拟设备指纹，点击「应用到当前客户端」即可生效。`);
    } catch (err) {
      showNotice(`生成失败：${String(err)}`, true);
    } finally {
      setBusyKey(null);
    }
  };

  const handleApplyFingerprint = async (account: FingerprintAccountOption) => {
    if (!isTauriRuntime()) {
      showNotice('未连接桌面端，无法应用模拟设备指纹。', true);
      return;
    }
    setBusyKey('fp-apply');
    try {
      const res = await applyAccountFingerprint(account.platformId, account.accountId);
      addEvent({
        module: 'fingerprint',
        action: `应用模拟设备指纹（${account.label}）`,
        resultStatus: res.updatedFiles.length > 0 ? 'configured' : 'unverified',
        summary: res.message,
        backupPath: res.backupsCreated[0],
        targetPath: res.updatedFiles[0],
      });
      showNotice(res.message, res.updatedFiles.length === 0);
      const nextFps = await listAccountFingerprints().catch(() => fingerprints);
      setFingerprints(nextFps);
    } catch (err) {
      showNotice(`应用失败：${String(err)}`, true);
    } finally {
      setBusyKey(null);
    }
  };

  const handleExportSandbox = async () => {
    if (!isTauriRuntime()) {
      showNotice('未连接桌面端，无法导出 Windows Sandbox 配置。', true);
      return;
    }
    setBusyKey('fp-wsb');
    try {
      const res = await exportWindowsSandboxWsb(report?.workspace.workspacePath || undefined);
      setLastSandboxExport(res);
      addEvent({
        module: 'fingerprint',
        action: '导出 Windows Sandbox 隔离配置 (.wsb)',
        resultStatus: 'configured',
        summary: `已导出至 ${res.wsbPath}`,
        targetPath: res.wsbPath,
      });
      showNotice(res.message);
    } catch (err) {
      showNotice(`导出失败：${String(err)}`, true);
    } finally {
      setBusyKey(null);
    }
  };

  const handleOneClickProtect = async () => {
    if (!isTauriRuntime() || !report?.backendConnected) {
      showNotice('未连接桌面端，无法一键开启本机保护。', true);
      return;
    }
    setBusyKey('one-click');
    const done: string[] = [];
    const errors: string[] = [];
    try {
      // 1. Telemetry hardening if any switch is unhardened
      if (report.telemetrySwitches.some((s) => !s.hardened)) {
        try {
          const res = await applyTelemetryHardening();
          done.push('已关闭默认数据上报');
          addEvent({
            module: 'telemetry',
            action: '一键保护：关闭数据上报',
            resultStatus: 'configured',
            summary: res.message,
            backupPath: res.backupsCreated[0],
            targetPath: res.updatedFiles[0],
          });
        } catch (err) {
          errors.push(`关闭上报失败：${String(err)}`);
        }
      }

      // 2. Prompt hook install if missing or drifted
      if (!hookInstalled || hookHealth?.definitionChanged) {
        try {
          const res = await installPromptHooks('standard');
          done.push('已安装发前防泄密门卫');
          addEvent({
            module: 'dlp',
            action: '一键保护：安装发前门卫',
            resultStatus: 'configured',
            summary: `已更新 ${res.updatedConfigs.length} 个客户端配置。`,
            backupPath: res.backupsCreated[0],
            targetPath: res.updatedConfigs[0],
          });
        } catch (err) {
          errors.push(`安装门卫失败：${String(err)}`);
        }
      }

      // 3. Claude file deny + antiprobe rules if not yet configured
      if (!filesLocked) {
        try {
          const ws = report.workspace.workspacePath ?? '';
          const denyRes = await applyFileDenyRules();
          await deployAntiprobeRules(ws);
          done.push('已锁住 .env 与私钥');
          addEvent({
            module: 'file',
            action: '一键保护：锁住私密文件',
            resultStatus: 'configured',
            summary: '已写入读取拒绝规则并部署防探测与忽略规则。',
            backupPath: denyRes.backupsCreated[0],
            targetPath: denyRes.updatedFiles[0],
          });
        } catch (err) {
          errors.push(`锁住私密文件失败：${String(err)}`);
        }
      }

      // 4. Refresh read-only MCP audit (never silently modifies IDE fingerprints without explicit click)
      try {
        const mcp = await auditMcpPermissions(report.workspace.workspacePath || undefined);
        setMcpAudit(mcp);
        if (mcp) {
          done.push(mcp.highRiskCount > 0 ? `MCP 审计发现 ${mcp.highRiskCount} 个高风险` : '已完成 MCP 权限审计');
        }
      } catch (err) {
        errors.push(`MCP 审计失败：${String(err)}`);
      }

      await refreshAll();

      if (errors.length > 0) {
        showNotice([...done, ...errors].join('；'), true);
      } else if (done.length > 0) {
        showNotice(`${done.join('，')}。所有修改前都已自动备份，随时可撤销。`);
      } else {
        showNotice('常用防线都已开启，无需重复操作。');
      }
    } finally {
      setBusyKey(null);
    }
  };

  const scopeTitle = activeAccount
    ? `${activeAccount.label} · 隐私防护`
    : selectedAgent === 'all'
      ? '隐私防护'
      : `${getPlatformLabel(selectedAgent, t)} · 隐私防护`;

  return (
    <div className="dt-page">
      <header className="dt-toolbar">
        <div className="dt-toolbar-left">
          {selectedAgent !== 'all' && (
            <button
              type="button"
              className="dt-btn dt-btn-icon"
              title="返回全局"
              aria-label="返回全局"
              onClick={() => {
                if (activeAccount) selectAccount(selectedAgent, null);
                else setSelectedAgent('all');
              }}
            >
              <ArrowLeft size={14} />
            </button>
          )}
          {selectedAgent !== 'all' && renderPlatformIcon(selectedAgent, 16)}
          <h1 className="dt-toolbar-title">{scopeTitle}</h1>
          {selectedAgent !== 'all' && (
            <AgentVerificationBadge platformId={selectedAgent} variant="pill" />
          )}
          <span className={`ps-badge is-${pillState.tone}`}>{pillState.label}</span>
          <Eli5Tip text="用大白话帮你管好 4 件事：防手滑发密码、锁住私密文件、关掉偷偷上报、管好上网出口。所有修改都会自动备份，随时能撤销。" />
          {!isTauriRuntime() && <span className="dt-tag">未连桌面端</span>}
        </div>

        <div className="dt-toolbar-right">
          <button
            type="button"
            className="dt-btn"
            disabled={loading || busyKey !== null}
            onClick={() => void refreshAll()}
          >
            <RefreshCw size={13} className={loading ? 'spin' : undefined} />
            <span>重新检查</span>
          </button>
          <button
            type="button"
            className="dt-btn-primary"
            disabled={!report?.backendConnected || busyKey !== null || doneCount === 5}
            onClick={() => void handleOneClickProtect()}
          >
            <ShieldCheck size={13} />
            <span>
              {busyKey === 'one-click'
                ? '正在拼装…'
                : report?.backendConnected && doneCount === 5
                  ? '盾牌已完整'
                  : '一键拼齐盾牌'}
            </span>
          </button>
        </div>
      </header>

      {/* 4-Tab ELI5 Sub-Nav */}
      <nav className="oc-subnav" aria-label="隐私防护模块">
        {PRIVACY_TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            className={`oc-subnav-btn${activeTab === tab.id ? ' is-active' : ''}`}
            aria-current={activeTab === tab.id ? 'page' : undefined}
            onClick={() => setActiveTab(tab.id)}
          >
            <span className="oc-subnav-icon">{tab.icon}</span>
            <span>{tab.label}</span>
          </button>
        ))}
      </nav>

      <main className="dt-body">
        {notice && (
          <div className={`dt-notice${notice.error ? ' is-error' : ''}`} role="status">
            <span>{notice.text}</span>
            <button
              type="button"
              className="dt-btn-ghost dt-btn-icon"
              onClick={() => setNotice(null)}
              aria-label="关闭提示"
            >
              <X size={13} />
            </button>
          </div>
        )}

        {selectedAgent !== 'all' && <AgentUnverifiedBanner platformId={selectedAgent} />}

        {activeTab === 'checklist' && (
          <PrivacyChecklistTab
            report={report}
            hookHealth={hookHealth}
            fileVerify={fileVerify}
            mcpAudit={mcpAudit}
            fingerprints={fingerprints}
            accountOptions={fingerprintAccountOptions}
            lastSandboxExport={lastSandboxExport}
            runningClients={runningClients}
            highRiskCount={highRiskCount}
            pieceDone={pieceDone}
            risks={risks}
            preview={preview}
            busyKey={busyKey}
            hookTestResult={hookTestResult}
            onOneClickProtect={() => void handleOneClickProtect()}
            onPreviewHardening={() => void handlePreviewHardening()}
            onApplyHardening={() => void handleApplyHardening()}
            onInstallHooks={() => void handleInstallHooks()}
            onTestHook={() => void handleTestHook()}
            onLockSensitiveFiles={() => void handleLockSensitiveFiles()}
            onVerifyFiles={() => void handleVerifyFiles()}
            onAuditMcp={() => void handleAuditMcp()}
            onGenerateFingerprint={(acc) => void handleGenerateFingerprint(acc)}
            onApplyFingerprint={(acc) => void handleApplyFingerprint(acc)}
            onExportSandbox={() => void handleExportSandbox()}
            onCreateCleanWorkspace={handleCreateCleanWorkspace}
            onRecheckProcesses={() => void handleRecheckProcesses()}
            onSelectTab={setActiveTab}
            onNotice={showNotice}
          />
        )}

        {activeTab === 'redact' && (
          <DlpGuardTab
            hookHealth={hookHealth}
            hookTestResult={hookTestResult}
            busyKey={busyKey}
            onInstallHooks={() => void handleInstallHooks()}
            onTestHook={() => void handleTestHook()}
            onNotice={showNotice}
          />
        )}

        {activeTab === 'network' && (
          <NetworkEgressTab
            selectedAgent={selectedAgent}
            selectedAccountId={selectedAccountId}
            runningClients={runningClients}
            onNotice={showNotice}
          />
        )}

        {activeTab === 'advanced' && (
          <PrivacyAdvancedTab
            report={report}
            capabilities={capabilities}
            onNotice={showNotice}
          />
        )}
      </main>
    </div>
  );
}
