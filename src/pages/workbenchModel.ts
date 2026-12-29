import type { Page } from '../types/navigation';
import type { PlatformId } from '../types/platform';
import type { UnifiedVaultAccount } from '../services/vault/vaultTypes';
import type { PrivacyAuditReport } from '../services/privacyShieldService';
import type { AgentExtensionCoverage } from '../services/extensionCoverageService';
import {
  auditAccountEgressConsistency,
  makeAccountPrivacyKey,
  type AccountPrivacyProfile,
} from '../stores/useAccountPrivacyStore';
import {
  isSocksProxyUrl,
  platformSupportsSocks5,
} from '../services/privacyStatusModel';

export type WorkbenchTone = 'safe' | 'warning' | 'risk' | undefined;

export type WorkbenchActionTarget =
  | { kind: 'add_account' }
  | { kind: 'one_click_protect' }
  | { kind: 'navigate'; page: Page }
  | { kind: 'open_platform'; platformId: PlatformId }
  | { kind: 'refresh' };

export interface WorkbenchAttentionItem {
  id: string;
  severity: 'danger' | 'warning' | 'info';
  title: string;
  detail?: string;
  actionLabel: string;
  action: WorkbenchActionTarget;
}

export interface WorkbenchPrimaryAction {
  kind: 'add_account' | 'one_click_protect' | 'open_privacy' | 'switch_account' | 'refresh';
  label: string;
  emphasis: 'primary' | 'secondary';
  platformId?: PlatformId;
}

export interface WorkbenchCardState {
  id: 'accounts' | 'privacy' | 'extensions';
  title: string;
  value: string;
  sub: string;
  tone: WorkbenchTone;
  targetPage: Page;
}

export interface WorkbenchModelInput {
  tauriLive: boolean;
  loading: boolean;
  accounts: UnifiedVaultAccount[];
  providersCount: number;
  report: PrivacyAuditReport | null;
  proxyEnabled: boolean;
  proxyUrl: string;
  privacyProfiles: Record<string, AccountPrivacyProfile>;
  extensionCoverage: {
    loading: boolean;
    mcpTotal: number;
    skillsTotal: number;
    byAgent: Partial<Record<PlatformId, AgentExtensionCoverage>>;
  };
  platformLabel: (pid: PlatformId) => string;
}

export interface WorkbenchModel {
  primaryAction: WorkbenchPrimaryAction;
  squirrelMessage: string;
  activeAccountSummary: string | null;
  attentions: WorkbenchAttentionItem[];
  totalAttentionCount: number;
  cards: [WorkbenchCardState, WorkbenchCardState, WorkbenchCardState];
  telemetryDone: boolean;
  rulesDone: boolean;
  needsProtection: boolean;
  lastCheckedText: string | null;
}

const SEVERITY_RANK: Record<WorkbenchAttentionItem['severity'], number> = {
  danger: 0,
  warning: 1,
  info: 2,
};

function isAuthUnusable(acc: UnifiedVaultAccount): boolean {
  return (
    acc.authStatus === 'reauth_required' ||
    acc.authStatus === 'verification_required' ||
    acc.authStatus === 'banned' ||
    acc.authStatus === 'disabled'
  );
}

function authIssueLabel(acc: UnifiedVaultAccount): string {
  switch (acc.authStatus) {
    case 'reauth_required':
      return '登录已过期，需重新登录';
    case 'verification_required':
      return '需要完成账号验证';
    case 'banned':
      return '已被封禁';
    case 'disabled':
      return '已停用';
    default:
      return '需要处理';
  }
}

function isResourceUnusable(acc: UnifiedVaultAccount): boolean {
  return (
    acc.resourceStatus === 'exhausted' ||
    acc.resourceStatus === 'expired' ||
    acc.resourceStatus === 'overdue'
  );
}

function formatCheckedTime(ts?: number): string | null {
  if (!ts || !Number.isFinite(ts) || ts <= 0) return null;
  const ms = ts > 1e12 ? ts : ts * 1000;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return null;
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function formatActiveQuota(acc: UnifiedVaultAccount): string | null {
  const firstPrimary = acc.quotaMetrics.find((m) => m.tier === 'primary');
  if (firstPrimary?.valueText) {
    return `${firstPrimary.label} ${firstPrimary.valueText}`;
  }
  if (typeof acc.quotaPct === 'number' && Number.isFinite(acc.quotaPct)) {
    return `剩余额度 ${Math.max(0, Math.min(100, Math.round(acc.quotaPct)))}%`;
  }
  return null;
}

export function buildWorkbenchModel(input: WorkbenchModelInput): WorkbenchModel {
  const {
    tauriLive,
    loading,
    accounts,
    providersCount,
    report,
    proxyEnabled,
    proxyUrl,
    privacyProfiles,
    extensionCoverage,
    platformLabel,
  } = input;

  const backendLive = tauriLive && Boolean(report?.backendConnected);
  const totalAccounts = accounts.length;
  const authUnusable = accounts.filter(isAuthUnusable);
  const authUnusableIds = new Set(authUnusable.map((a) => `${a.platformId}:${a.id}`));
  const exhaustedAccounts = accounts.filter(
    (a) => !authUnusableIds.has(`${a.platformId}:${a.id}`) && isResourceUnusable(a),
  );
  const usableCount = Math.max(0, totalAccounts - authUnusable.length - exhaustedAccounts.length);

  const activeAccount = accounts.find((a) => a.active) ?? null;
  const activeAccountIsUnusable = Boolean(
    activeAccount && (isAuthUnusable(activeAccount) || isResourceUnusable(activeAccount)),
  );

  const activeAccountSummary = activeAccount
    ? [
        `当前 ${platformLabel(activeAccount.platformId)}`,
        activeAccount.label,
        formatActiveQuota(activeAccount),
      ]
        .filter(Boolean)
        .join(' · ')
    : null;

  // Privacy & egress audit
  const telemetryDone =
    backendLive &&
    Boolean(report?.environment.doNotTrack) &&
    Boolean(report?.environment.otelDisabled) &&
    Boolean(report?.environment.disableTelemetry);
  const rulesDone = backendLive && Boolean(report?.environment.antiprobeRulesInstalled);
  const pendingFixes = backendLive ? (telemetryDone ? 0 : 1) + (rulesDone ? 0 : 1) : 0;
  const needsProtection = backendLive && pendingFixes > 0;

  const hasProxyConfigured = proxyEnabled && Boolean(proxyUrl.trim());
  const egressAudit = auditAccountEgressConsistency(
    privacyProfiles,
    accounts.map((a) => ({
      key: makeAccountPrivacyKey(a.platformId, a.id),
      label: a.label,
    })),
  );
  const unsupportedProxyCount = Object.values(privacyProfiles).filter(
    (p) =>
      p.useCustomProxy &&
      p.proxyUrl.trim() &&
      !platformSupportsSocks5(p.platformId) &&
      isSocksProxyUrl(p.proxyUrl),
  ).length;
  const hasProxyConflict = egressAudit.policyConflictCount > 0 || unsupportedProxyCount > 0;
  const anyProxyVerified = Object.values(privacyProfiles).some((p) =>
    Boolean(p.clientConnectionVerified),
  );
  const proxyUnverified = backendLive && hasProxyConfigured && !anyProxyVerified;

  const sensitiveCount = backendLive ? report?.workspace.sensitiveFilesFound.length ?? 0 : 0;
  const riskDimensions = backendLive
    ? (report?.dimensions ?? []).filter(
        (d) =>
          d.status === 'risk' &&
          !(sensitiveCount > 0 && d.key === 'workspace_git'),
      )
    : [];
  const highRiskCount = (sensitiveCount > 0 ? 1 : 0) + riskDimensions.length;

  // Build exception-first attention list (empty when healthy!)
  const allAttentions: WorkbenchAttentionItem[] = [];

  for (const acc of authUnusable) {
    allAttentions.push({
      id: `auth-${acc.platformId}-${acc.id}`,
      severity: 'danger',
      title: `${platformLabel(acc.platformId)} 账号「${acc.label}」${authIssueLabel(acc)}`,
      actionLabel: '去处理',
      action: { kind: 'open_platform', platformId: acc.platformId },
    });
  }

  if (sensitiveCount > 0) {
    allAttentions.push({
      id: 'privacy-sensitive-files',
      severity: 'danger',
      title: `工作区检测到 ${sensitiveCount} 个敏感文件`,
      detail: '建议立即核查是否被误纳入对话上下文或仓库。',
      actionLabel: '查看防护',
      action: { kind: 'navigate', page: 'privacy-shield' },
    });
  }

  for (const dim of riskDimensions) {
    allAttentions.push({
      id: `privacy-risk-${dim.key}`,
      severity: 'danger',
      title: `${dim.title}存在高风险`,
      detail: dim.summary || undefined,
      actionLabel: '查看防护',
      action: { kind: 'navigate', page: 'privacy-shield' },
    });
  }

  if (hasProxyConflict) {
    allAttentions.push({
      id: 'proxy-conflict',
      severity: 'danger',
      title:
        unsupportedProxyCount > 0
          ? `检测到 ${unsupportedProxyCount} 个账号使用了不受支持的 SOCKS5 代理`
          : `检测到 ${egressAudit.policyConflictCount} 处账号出口策略冲突`,
      actionLabel: '检查代理',
      action: { kind: 'navigate', page: 'privacy-shield' },
    });
  }

  const activeExhausted = exhaustedAccounts.find((a) => a.active);
  if (activeExhausted) {
    allAttentions.push({
      id: `active-exhausted-${activeExhausted.platformId}-${activeExhausted.id}`,
      severity: 'warning',
      title: `当前 ${platformLabel(activeExhausted.platformId)} 账号额度耗尽或已过期`,
      actionLabel: '切换账号',
      action: { kind: 'open_platform', platformId: activeExhausted.platformId },
    });
  } else if (exhaustedAccounts.length > 0) {
    const first = exhaustedAccounts[0];
    allAttentions.push({
      id: 'accounts-exhausted',
      severity: 'warning',
      title:
        exhaustedAccounts.length === 1
          ? `${platformLabel(first.platformId)} 账号「${first.label}」额度耗尽或已过期`
          : `${exhaustedAccounts.length} 个账号额度耗尽或已过期`,
      actionLabel: '查看账号',
      action: { kind: 'open_platform', platformId: first.platformId },
    });
  }

  if (backendLive && report?.workspace.exposesUsernameInPath) {
    allAttentions.push({
      id: 'workspace-username',
      severity: 'warning',
      title: '项目路径包含系统用户名',
      detail: report.workspace.workspacePath || undefined,
      actionLabel: '查看建议',
      action: { kind: 'navigate', page: 'privacy-shield' },
    });
  }

  if (needsProtection) {
    const missing: string[] = [];
    if (!telemetryDone) missing.push('遥测未关');
    if (!rulesDone) missing.push('防探测规则未装');
    allAttentions.push({
      id: 'privacy-hardening',
      severity: 'warning',
      title: `基础隐私加固未完成（${missing.join('、')}）`,
      actionLabel: '一键防护',
      action: { kind: 'one_click_protect' },
    });
  }

  if (proxyUnverified) {
    allAttentions.push({
      id: 'proxy-unverified',
      severity: 'warning',
      title: '代理配置已保存，实际连接尚未验证',
      actionLabel: '去验证',
      action: { kind: 'navigate', page: 'privacy-shield' },
    });
  }

  for (const acc of accounts) {
    if (
      acc.extras.subscriptionRemainingDays != null &&
      acc.extras.subscriptionRemainingDays > 0 &&
      acc.extras.subscriptionRemainingDays <= 5
    ) {
      allAttentions.push({
        id: `expiring-${acc.platformId}-${acc.id}`,
        severity: 'info',
        title: `${platformLabel(acc.platformId)} 订阅将于 ${acc.extras.subscriptionRemainingDays} 天后到期`,
        actionLabel: '查看账号',
        action: { kind: 'open_platform', platformId: acc.platformId },
      });
    } else if (
      acc.active &&
      !isResourceUnusable(acc) &&
      typeof acc.quotaPct === 'number' &&
      acc.quotaPct <= 15
    ) {
      allAttentions.push({
        id: `low-quota-${acc.platformId}-${acc.id}`,
        severity: 'info',
        title: `当前 ${platformLabel(acc.platformId)} 账号剩余额度仅 ${Math.round(acc.quotaPct)}%`,
        actionLabel: '查看备用',
        action: { kind: 'open_platform', platformId: acc.platformId },
      });
    }
  }

  allAttentions.sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]);
  const attentions = allAttentions.slice(0, 4);

  // Single dynamic primary button
  let primaryAction: WorkbenchPrimaryAction;
  if (!loading && totalAccounts === 0) {
    primaryAction = { kind: 'add_account', label: '添加账号', emphasis: 'primary' };
  } else if (needsProtection) {
    primaryAction = { kind: 'one_click_protect', label: '一键防护', emphasis: 'primary' };
  } else if (highRiskCount > 0 || hasProxyConflict) {
    primaryAction = { kind: 'open_privacy', label: '处理风险', emphasis: 'primary' };
  } else if (activeAccountIsUnusable && activeAccount) {
    primaryAction = {
      kind: 'switch_account',
      label: '切换可用账号',
      platformId: activeAccount.platformId,
      emphasis: 'primary',
    };
  } else {
    primaryAction = { kind: 'refresh', label: '重新检查', emphasis: 'secondary' };
  }

  // Real-state squirrel message (NO chicken soup!)
  const egressText = hasProxyConfigured
    ? proxyUnverified
      ? '代理待验证'
      : `走代理`
    : '当前直连';

  let squirrelMessage: string;
  if (loading) {
    squirrelMessage = '正在汇总账号、隐私防护与工具状态…';
  } else if (!backendLive) {
    squirrelMessage =
      '当前为浏览器预览模式，无法读取本机真实状态；在桌面端打开即可自动体检并管理账号。';
  } else if (totalAccounts === 0) {
    squirrelMessage =
      '还没有导入账号，点右上角「添加账号」，我帮你一次扫出本机 App、CLI 和 IDE 插件账号。';
  } else if (allAttentions.length > 0) {
    const first = allAttentions[0];
    squirrelMessage =
      allAttentions.length === 1
        ? `有 1 件事需要关注：${first.title}。`
        : `有 ${allAttentions.length} 件事需要关注，优先处理：${first.title}。`;
  } else {
    squirrelMessage = `当前 ${usableCount}/${totalAccounts} 个账号可用，已检查的基础隐私防护正常，${egressText}。`;
  }

  // 3 Glanceable real-state summary cards (no nested buttons!)
  const accountSubParts: string[] = [];
  if (totalAccounts === 0) {
    accountSubParts.push(
      providersCount > 0
        ? `已配 ${providersCount} 个自定义供应商`
        : '点右上角即可自动扫描本机账号',
    );
  } else {
    if (exhaustedAccounts.length > 0) accountSubParts.push(`${exhaustedAccounts.length} 个耗尽`);
    if (authUnusable.length > 0) accountSubParts.push(`${authUnusable.length} 个需处理`);
    if (providersCount > 0) accountSubParts.push(`${providersCount} 个供应商`);
    if (accountSubParts.length === 0) accountSubParts.push('全部账号状态正常');
  }

  const accountCard: WorkbenchCardState = {
    id: 'accounts',
    title: 'AI 账号',
    value: !tauriLive && totalAccounts === 0
      ? '未验证（预览）'
      : totalAccounts === 0
        ? '尚未导入'
        : `${usableCount} / ${totalAccounts} 可用`,
    sub: accountSubParts.join(' · '),
    tone: !tauriLive && totalAccounts === 0
      ? undefined
      : authUnusable.length > 0
        ? 'risk'
        : exhaustedAccounts.length > 0
          ? 'warning'
          : totalAccounts > 0
            ? 'safe'
            : undefined,
    targetPage: 'overview',
  };

  const privacyValue = !backendLive
    ? '未验证（预览）'
    : highRiskCount > 0 || hasProxyConflict
      ? `${highRiskCount + (hasProxyConflict ? 1 : 0)} 项高风险`
      : pendingFixes > 0
        ? `待加固 ${pendingFixes} 项`
        : proxyUnverified
          ? '代理待验证'
          : '基础已加固';

  const privacyTone: WorkbenchTone = !backendLive
    ? undefined
    : highRiskCount > 0 || hasProxyConflict
      ? 'risk'
      : pendingFixes > 0 || proxyUnverified
        ? 'warning'
        : 'safe';

  const privacyCard: WorkbenchCardState = {
    id: 'privacy',
    title: '隐私防护',
    value: privacyValue,
    sub: !backendLive
      ? '桌面端连接后才能真实检查'
      : `${egressText} · 遥测${telemetryDone ? '已关' : '未关'} · 防探测${rulesDone ? '已装' : '未装'}`,
    tone: privacyTone,
    targetPage: 'privacy-shield',
  };

  const agentCovList = Object.values(extensionCoverage.byAgent).filter(
    (c): c is AgentExtensionCoverage => Boolean(c),
  );
  const totalSlots = agentCovList.reduce((sum, c) => sum + c.mcpTotal + c.skillsTotal, 0);
  const installedSlots = agentCovList.reduce(
    (sum, c) => sum + c.mcpInstalled + c.skillsInstalled,
    0,
  );

  const extensionsCard: WorkbenchCardState = {
    id: 'extensions',
    title: '技能与 MCP',
    value: !tauriLive
      ? '未验证（预览）'
      : extensionCoverage.loading
        ? '检查中…'
        : totalSlots === 0
          ? '尚未装配'
          : `${installedSlots} / ${totalSlots} 已装配`,
    sub: !tauriLive
      ? '桌面端可检查各 Agent 覆盖率'
      : `${extensionCoverage.mcpTotal} 个 MCP · ${extensionCoverage.skillsTotal} 个技能`,
    tone: !tauriLive || extensionCoverage.loading || totalSlots === 0
      ? undefined
      : installedSlots === totalSlots
        ? 'safe'
        : 'warning',
    targetPage: 'extensions-hub',
  };

  return {
    primaryAction,
    squirrelMessage,
    activeAccountSummary,
    attentions,
    totalAttentionCount: allAttentions.length,
    cards: [accountCard, privacyCard, extensionsCard],
    telemetryDone,
    rulesDone,
    needsProtection,
    lastCheckedText: backendLive ? formatCheckedTime(report?.scannedAt) : null,
  };
}
