import type { PlatformId } from '../../types/platform';
import { maskSensitiveValue } from '../../utils/privacy';
import { getPlatformCapabilities } from './platformAdapters';
import type {
  PlatformActiveAccountState,
  UnifiedVaultAccount,
} from './vaultTypes';

export interface SwitchPreflightCheckItem {
  id:
    | 'running_tasks'
    | 'project_files'
    | 'history_sessions'
    | 'next_request_account'
    | 'unconfirmed_items';
  title: string;
  status: 'ok' | 'warn' | 'unknown';
  summary: string;
  detail: string;
}

export interface SwitchPreflightPlan {
  targetAccount: UnifiedVaultAccount;
  maskedTargetLabel: string;
  platformLabel: string;
  fingerprintSyncEnabled: boolean;
  checks: SwitchPreflightCheckItem[];
  unconfirmedCount: number;
  boundaryNote: string;
}

/**
 * Builds the 5-item pre-switch verification checklist required by AGENTS.md §4.
 * Strictly separates project files, conversation history, and account authorization,
 * and never claims full hardware/device isolation or zero cross-account risk.
 */
export function buildSwitchPreflightPlan(params: {
  targetAccount: UnifiedVaultAccount;
  platformLabel: string;
  activeState?: PlatformActiveAccountState;
  fingerprintSyncEnabled: boolean;
}): SwitchPreflightPlan {
  const { targetAccount, platformLabel, activeState, fingerprintSyncEnabled } = params;
  const pid: PlatformId = targetAccount.platformId;
  const caps = getPlatformCapabilities(pid);
  const maskedTargetLabel = maskSensitiveValue(targetAccount.label, true);
  const runtimeStatus = activeState?.runtimeClient.status ?? 'not_checked';
  const fpSupported = Boolean(caps.supportsDeviceFingerprint);
  // 身份探测没有任务状态。即使已读到登录账号，也不能推断请求已经完成。
  const runtimeWarning = {
    read_error: '读取客户端身份失败。',
    conflict: '客户端身份存在冲突。',
    unmanaged: '客户端存在未纳管的会话。',
  };
  const warning = runtimeStatus === 'read_error' || runtimeStatus === 'conflict' || runtimeStatus === 'unmanaged'
    ? runtimeWarning[runtimeStatus] : '';
  const runningTasksCheck: SwitchPreflightCheckItem = {
    id: 'running_tasks',
    title: '运行中任务',
    status: warning ? 'warn' : 'unknown',
    summary: `${warning}无法确认是否还有任务在运行。`,
    detail: targetAccount.claudeClient === 'claude_code'
      ? '切换会更新 Claude Code 授权。请先等终端任务结束，已打开的终端可能需要重新启动。'
      : targetAccount.claudeClient === 'claude_desktop'
        ? '切换会关闭并重新打开 Claude Desktop。请先保存工作，等待请求结束。'
        : `切换可能会重启 ${platformLabel}。请先保存工作，等正在执行的请求结束后再切换。`,
  };

  const checks: SwitchPreflightCheckItem[] = [
    runningTasksCheck,
    {
      id: 'project_files',
      title: '项目目录',
      status: 'ok',
      summary: '项目文件留在原目录。',
      detail: '如有尚未保存的编辑，请先在客户端保存。',
    },
    {
      id: 'history_sessions',
      title: '历史会话能否继续',
      status: 'warn',
      summary: '能否继续取决于客户端和新账号的权限。',
      detail: '即使本机留有历史记录，新账号也可能无法继续原对话。',
    },
    {
      id: 'next_request_account',
      title: '下一次请求使用的账号',
      status: 'warn',
      summary: `计划使用 ${maskedTargetLabel}，切换后请核对客户端中的账号。`,
      detail: fingerprintSyncEnabled
        ? fpSupported
          ? '已开启设备编号同步，切号时将尝试更新本机软件设置。'
          : `当前 ${platformLabel} 暂不支持软件设备编号写入，将仅切换账号授权。`
        : '未开启软件设备编号自动同步，将沿用客户端现有本机配置。',
    },
    {
      id: 'unconfirmed_items',
      title: '暂时无法确认的事项',
      status: 'unknown',
      summary: '无法提前确认客户端何时读取新授权。',
      detail: '如果仍显示原账号，请先核对切换结果，必要时重启客户端。要切回原账号，需要它的授权仍然有效。',
    },
  ];

  return {
    targetAccount,
    maskedTargetLabel,
    platformLabel,
    fingerprintSyncEnabled,
    checks,
    unconfirmedCount: checks.filter((c) => c.status === 'unknown').length,
    boundaryNote: targetAccount.claudeClient === 'claude_code'
      ? '只更新 Claude Code 的登录配置，不切换 Claude Desktop。'
      : targetAccount.claudeClient === 'claude_desktop'
        ? '只切换 Claude Desktop，不更改 Claude Code 的授权。会话列表沿用已有同步设置。'
        : '换号会更新本机授权，不复制项目与对话数据。不同账号仍可能共用客户端设置。',
  };
}
