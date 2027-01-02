import { claudeLabel, clientLabel, type ActiveStates } from '../services/vault/accountIdentity';
import type { Page } from '../types/navigation';
import type { PlatformId } from '../types/platform';
import type {
  PlatformActiveAccountState,
  UnifiedVaultAccount,
} from '../services/vault/vaultTypes';
import type { PrivacySummary } from '../services/privacyOverview';
import type { AgentExtensionCoverage } from '../services/extensionCoverageService';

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
  activeAccountStates?: ActiveStates;
  providersCount: number;
  privacy: PrivacySummary;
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
  if (acc.quotaSnapshot.resourceStatus === 'unlimited') return '无限额度';
  if (acc.quotaSnapshot.resourceStatus === 'unsupported') return '暂不支持额度查询';
  if (acc.quotaSnapshot.resourceStatus === 'no_window') return '无时间窗口';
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
    activeAccountStates,
    providersCount,
    privacy,
    extensionCoverage,
    platformLabel,
  } = input;

  const totalAccounts = accounts.length;
  const authUnusable = accounts.filter(isAuthUnusable);
  const authUnusableIds = new Set(authUnusable.map((a) => `${a.platformId}:${a.id}`));
  const exhaustedAccounts = accounts.filter(
    (a) => !authUnusableIds.has(`${a.platformId}:${a.id}`) && isResourceUnusable(a),
  );
  // 未知、旧缓存和失败状态不能用“总数减去异常数”推断为可用。
  // 统一基于 `quotaSnapshot` 判断（无限额度可用，暂不支持/无窗口不误报耗尽）。
  const confirmed = (acc: UnifiedVaultAccount) => {
    const snap = acc.quotaSnapshot;
    const authOk = snap.authStatus === 'ok';
    const freshOk = snap.refreshStatus !== 'failed' && snap.refreshStatus !== 'refreshing' && snap.freshness !== 'stale' && acc.syncStatus === 'ok';
    const resOk = snap.resourceStatus === 'healthy' || snap.resourceStatus === 'low' || snap.resourceStatus === 'unlimited';
    return authOk && freshOk && resOk;
  };
  const isNeutralNonQuota = (acc: UnifiedVaultAccount) =>
    acc.quotaSnapshot.resourceStatus === 'unsupported' || acc.quotaSnapshot.resourceStatus === 'no_window';
  const usableCount = accounts.filter(confirmed).length;
  const unconfirmed = accounts.filter(
    (a) => !confirmed(a) && !isNeutralNonQuota(a) && !isAuthUnusable(a) && !isResourceUnusable(a),
  );

  const accountLabel = (account: UnifiedVaultAccount) => clientLabel(account, platformLabel(account.platformId));
  const identityLabel = (id: string) => id === 'claude_code' || id === 'claude_desktop'
    ? claudeLabel(id) : platformLabel(id as PlatformId);
  const activeAccounts = accounts.filter(account => account.active);
  const activeAccount = activeAccounts.find(account => isAuthUnusable(account) || isResourceUnusable(account));
  const hasClaudeClients = activeAccountStates?.claude_code || activeAccountStates?.claude_desktop;

  const identityIssues = Object.values(activeAccountStates ?? {}).filter(
    (s): s is PlatformActiveAccountState =>
      Boolean(
        s &&
          !(s.platformId === 'claude_manager' && hasClaudeClients) &&
          (s.localConfig.status === 'conflict' ||
            s.localConfig.status === 'read_error' ||
            s.localConfig.status === 'unmanaged'),
      ),
  );

  // 两个客户端可以同时有当前配置，不能用账号列表顺序替用户选出一个。
  const activeAccountSummary = activeAccounts.length
    ? activeAccounts.map(account => [
        `当前 ${accountLabel(account)}`,
        account.label,
        confirmed(account) ? formatActiveQuota(account)
          : isAuthUnusable(account) || isResourceUnusable(account) ? '当前不可用' : '状态待确认',
      ].filter(Boolean).join(' · ')).join(' ｜ ')
    : identityIssues.length > 0
      ? identityIssues
          .slice(0, 1)
          .map((s) => {
            const pf = identityLabel(s.platformId);
            if (s.localConfig.status === 'conflict') return `${pf} 本机账号身份冲突（待核对）`;
            if (s.localConfig.status === 'read_error') return `${pf} 本机登录读取失败`;
            return s.localConfig.displayHint
              ? `${pf} 本机登录未纳管（${s.localConfig.displayHint}）`
              : `${pf} 本机登录未纳管`;
          })[0]
      : null;

  // 直接展示同一范围的检查结论，禁止用环境变量或其他账号的线路推断保护状态。
  const { conclusion, scope, workspace } = privacy;
  const needsProtection = tauriLive && conclusion.primaryAction === 'preview_fixes';
  const needsReview = tauriLive && (conclusion.pillTone === 'warning' || conclusion.pillTone === 'risk');
  const scopeLabel = scope === 'all' ? '全局' : platformLabel(scope);
  const project = workspace.split(/[\\/]/).filter(Boolean).pop() ?? '项目未检查';

  // Build exception-first attention list (empty when healthy!)
  const allAttentions: WorkbenchAttentionItem[] = [];

  for (const issue of identityIssues) {
    const pid = issue.platformId === 'claude_code' || issue.platformId === 'claude_desktop'
      ? 'claude_manager' : issue.platformId as PlatformId;
    const isErr = issue.localConfig.status === 'conflict' || issue.localConfig.status === 'read_error';
    allAttentions.push({
      id: `identity-${issue.platformId}-${issue.localConfig.status}`,
      severity: isErr ? 'danger' : 'warning',
      title:
        issue.localConfig.status === 'conflict'
          ? `${identityLabel(issue.platformId)} 检测到本机账号身份冲突`
          : issue.localConfig.status === 'read_error'
            ? `${identityLabel(issue.platformId)} 本机登录状态读取失败`
            : `${identityLabel(issue.platformId)} 本机登录账号尚未纳管`,
      detail: issue.localConfig.detail ?? undefined,
      actionLabel: '去核对',
      action: { kind: 'open_platform', platformId: pid },
    });
  }

  for (const acc of authUnusable) {
    allAttentions.push({
      id: `auth-${acc.platformId}-${acc.id}`,
      severity: 'danger',
      title: `${accountLabel(acc)} 账号「${acc.label}」${authIssueLabel(acc)}`,
      actionLabel: '去处理',
      action: { kind: 'open_platform', platformId: acc.platformId },
    });
  }

  if (needsReview) {
    allAttentions.push({
      id: 'privacy-overview',
      severity: conclusion.pillTone === 'risk' ? 'danger' : 'warning',
      title: conclusion.headline,
      detail: `${scopeLabel} · ${project} · ${conclusion.detail}`,
      actionLabel: needsProtection ? '预览防护改动' : '查看防护',
      action: needsProtection ? { kind: 'one_click_protect' } : { kind: 'navigate', page: 'privacy-shield' },
    });
  }

  if (unconfirmed.length > 0) {
    const first = unconfirmed.find((a) => a.active) ?? unconfirmed[0];
    allAttentions.push({
      id: `unconfirmed-${first.platformId}-${first.id}`,
      severity: 'warning',
      title: `${accountLabel(first)} 账号「${first.label}」状态待确认`,
      detail: first.authStatus === 'pending_oauth' ? '等待登录授权。'
        : first.quotaSnapshot.refreshStatus === 'refreshing' || first.syncStatus === 'syncing' ? '正在刷新额度。'
        : first.quotaSnapshot.refreshStatus === 'failed' || first.syncStatus === 'error'
          ? (first.quotaSnapshot.hasCachedData ? '上次刷新失败，当前显示历史缓存。' : '上次刷新失败，请重试。')
        : first.quotaSnapshot.freshness === 'stale' ? '当前显示历史缓存，建议刷新确认。'
        : '还没查到登录状态或额度。',
      actionLabel: '查看账号',
      action: { kind: 'open_platform', platformId: first.platformId },
    });
  }
  const activeExhausted = exhaustedAccounts.find((a) => a.active);
  if (activeExhausted) {
    allAttentions.push({
      id: `active-exhausted-${activeExhausted.platformId}-${activeExhausted.id}`,
      severity: 'warning',
      title: `当前 ${accountLabel(activeExhausted)} 账号额度耗尽或已过期`,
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
          ? `${accountLabel(first)} 账号「${first.label}」额度耗尽或已过期`
          : `${exhaustedAccounts.length} 个账号额度耗尽或已过期`,
      actionLabel: '查看账号',
      action: { kind: 'open_platform', platformId: first.platformId },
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
        title: `${accountLabel(acc)} 订阅将于 ${acc.extras.subscriptionRemainingDays} 天后到期`,
        actionLabel: '查看账号',
        action: { kind: 'open_platform', platformId: acc.platformId },
      });
    } else if (
      acc.active &&
      confirmed(acc) &&
      typeof acc.quotaPct === 'number' &&
      acc.quotaPct <= 15
    ) {
      allAttentions.push({
        id: `low-quota-${acc.platformId}-${acc.id}`,
        severity: 'info',
        title: `当前 ${accountLabel(acc)} 账号剩余额度仅 ${Math.round(acc.quotaPct)}%`,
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
    primaryAction = { kind: 'one_click_protect', label: '预览防护改动', emphasis: 'primary' };
  } else if (needsReview && conclusion.primaryAction !== 'rescan') {
    primaryAction = { kind: 'open_privacy', label: '查看防护', emphasis: 'primary' };
  } else if (activeAccount) {
    primaryAction = {
      kind: 'switch_account',
      label: '切换可用账号',
      platformId: activeAccount.platformId,
      emphasis: 'primary',
    };
  } else {
    primaryAction = { kind: 'refresh', label: '重新检查', emphasis: 'secondary' };
  }

  let squirrelMessage: string;
  if (loading) {
    squirrelMessage = '正在检查账号、隐私和工具…';
  } else if (!tauriLive) {
    squirrelMessage =
      '这里只能预览。请在桌面应用中检查隐私、管理账号。';
  } else if (totalAccounts === 0) {
    squirrelMessage =
      '还没有账号。点「添加账号」查找本机账号。';
  } else if (allAttentions.length > 0) {
    const first = allAttentions[0];
    const nextStep = first.title.replace(/[。！]$/, '');
    squirrelMessage =
      allAttentions.length === 1
        ? `${nextStep}。`
        : `有 ${allAttentions.length} 件事需要关注。${nextStep}。`;
  } else {
    squirrelMessage = `当前 ${usableCount}/${totalAccounts} 个账号可用。${conclusion.headline}`;
  }

  // 3 Glanceable real-state summary cards (no nested buttons!)
  const accountSubParts: string[] = [];
  if (totalAccounts === 0) {
    accountSubParts.push(
      providersCount > 0
        ? `已配 ${providersCount} 个自定义供应商`
        : '点「添加账号」开始查找',
    );
  } else {
    if (exhaustedAccounts.length > 0) accountSubParts.push(`${exhaustedAccounts.length} 个耗尽`);
    if (authUnusable.length > 0) accountSubParts.push(`${authUnusable.length} 个需处理`);
    if (unconfirmed.length > 0) accountSubParts.push(`${unconfirmed.length} 个待确认`);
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
        : exhaustedAccounts.length > 0 || unconfirmed.length > 0
          ? 'warning'
          : totalAccounts > 0
            ? 'safe'
            : undefined,
    targetPage: 'overview',
  };

  const privacyCard: WorkbenchCardState = {
    id: 'privacy',
    title: '隐私防护',
    value: tauriLive ? conclusion.pillLabel : '未验证（预览）',
    sub: tauriLive ? `${scopeLabel} · ${project} · ${conclusion.headline}` : '桌面端可检查实际配置',
    tone: !tauriLive || conclusion.pillTone === 'muted' ? undefined : conclusion.pillTone,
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
          ? '还没添加工具'
          : `${installedSlots} / ${totalSlots} 已添加`,
    sub: !tauriLive
      ? '在桌面应用中查看各平台的工具'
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
    lastCheckedText: tauriLive ? formatCheckedTime(privacy.scannedAt) : null,
  };
}
