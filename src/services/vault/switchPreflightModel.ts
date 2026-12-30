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
  const runtimeConfirmed = runtimeStatus === 'confirmed';
  const runtimeProblem =
    runtimeStatus === 'read_error' ||
    runtimeStatus === 'conflict' ||
    runtimeStatus === 'unmanaged';
  const fpSupported = Boolean(caps.supportsDeviceFingerprint);

  const runningTasksCheck: SwitchPreflightCheckItem = runtimeConfirmed
    ? {
        id: 'running_tasks',
        title: '运行中任务',
        status: 'ok',
        summary: '已确认当前客户端运行态身份。',
        detail: '如果客户端仍在运行，切号后可能需要重启客户端才会读取新账号配置。',
      }
    : runtimeProblem
      ? {
          id: 'running_tasks',
          title: '运行中任务',
          status: 'warn',
          summary:
            runtimeStatus === 'read_error'
              ? `探测运行中的 ${platformLabel} 状态失败，请手动确认无进行中任务。`
              : runtimeStatus === 'conflict'
                ? `检测到运行中的 ${platformLabel} 身份冲突，切号前请先核对。`
                : `检测到未纳管的运行中 ${platformLabel} 会话，切号前请先核对。`,
          detail:
            activeState?.runtimeClient.detail ||
            '如果客户端仍在运行，切号后可能需要重启客户端才会读取新账号配置。',
        }
      : {
          id: 'running_tasks',
          title: '运行中任务',
          status: 'unknown',
          summary: `尚未直接探测运行中的 ${platformLabel} 任务；切号前建议确认没有正在执行的请求。`,
          detail: '如果客户端仍在运行，切号后可能需要重启客户端才会读取新账号配置。',
        };

  const checks: SwitchPreflightCheckItem[] = [
    runningTasksCheck,
    {
      id: 'project_files',
      title: '本地项目与大上下文',
      status: 'ok',
      summary: '全部保留，不执行全量复制。',
      detail: '代码仓库、项目文件与本地索引继续原地保留，只切换账号授权配置。',
    },
    {
      id: 'history_sessions',
      title: '历史会话能否继续',
      status: 'warn',
      summary: '本地记录保留，但能否在新账号下继续取决于客户端与服务端权限。',
      detail: '项目文件、历史会话与账号授权相互独立；换号后原对话可能无法在云端继续续聊。',
    },
    {
      id: 'next_request_account',
      title: '下一次请求使用的账号',
      status: 'ok',
      summary: `目标账号：${maskedTargetLabel}`,
      detail: fingerprintSyncEnabled
        ? fpSupported
          ? '已开启自动应用应用层软件编号（下次切号生效；不修改 Windows MachineGuid 或物理 MAC）。'
          : `当前 ${platformLabel} 暂不支持软件设备编号写入，将仅切换账号授权。`
        : '未开启软件设备编号自动同步，将沿用客户端现有本机配置。',
    },
    {
      id: 'unconfirmed_items',
      title: '暂时无法确认的事项',
      status: 'unknown',
      summary: runtimeConfirmed
        ? '服务端风控与会话关联策略无法由本机核验。'
        : '运行中客户端实际采用的账号、以及服务端风控与会话关联策略暂无法确认。',
      detail: '松松工作台不会承诺绝对账号隔离，请按实际范围与验证证据判断。',
    },
  ];

  return {
    targetAccount,
    maskedTargetLabel,
    platformLabel,
    fingerprintSyncEnabled,
    checks,
    unconfirmedCount: checks.filter((c) => c.status === 'unknown').length,
    boundaryNote:
      '本操作仅切换本机客户端授权配置（及已支持的软件编号），不复制项目与对话数据，也不代表绝对防关联。',
  };
}
