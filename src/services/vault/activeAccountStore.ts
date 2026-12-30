import { invoke } from '@tauri-apps/api/core';
import { createStore } from 'zustand/vanilla';
import type { PlatformId } from '../../types/platform';
import { displayError } from '../../utils/displayError';
import { isTauriRuntime } from '../privacyShieldService';
import type {
  ActiveAccountStatus,
  ObservedAccountIdentity,
  PlatformActiveAccountState,
  UnifiedVaultAccount,
} from './vaultTypes';

export const FLAGSHIP_ACTIVE_PLATFORMS: readonly PlatformId[] = [
  'codex',
  'claude_manager',
  'antigravity',
  'antigravity_ide',
];

export type ActiveAccountKey = PlatformId | 'claude_code' | 'claude_desktop';

export function normalizeActiveAccountPlatformId(pid: string): ActiveAccountKey {
  const trimmed = pid.trim();
  if (trimmed === 'claude') return 'claude_manager';
  return trimmed as ActiveAccountKey;
}

export function isFlagshipActivePlatform(pid: PlatformId): boolean {
  return FLAGSHIP_ACTIVE_PLATFORMS.includes(normalizeActiveAccountPlatformId(pid) as PlatformId);
}

const DEFAULT_RUNTIME_NOT_CHECKED: ObservedAccountIdentity = {
  status: 'not_checked',
  accountId: null,
  displayHint: null,
  conflictAccountIds: [],
  reasonCode: 'RUNTIME_PROCESS_NOT_PROBED',
  detail: '未探测运行中的客户端进程；若切号前软件已在运行，请重启后再确认。',
  checkedAt: null,
};

function makeReadErrorState(platformId: PlatformId, error: unknown): PlatformActiveAccountState {
  return {
    platformId,
    selectedAccountId: null,
    localConfig: {
      status: 'read_error',
      accountId: null,
      displayHint: null,
      conflictAccountIds: [],
      reasonCode: 'IPC_READ_ERROR',
      detail: `读取本机账号状态失败：${displayError(error)}`,
      checkedAt: Math.floor(Date.now() / 1000),
    },
    runtimeClient: DEFAULT_RUNTIME_NOT_CHECKED,
  };
}

export interface ActiveAccountStoreData {
  states: Partial<Record<PlatformId, PlatformActiveAccountState>>;
  loadError: string | null;
}

export const activeAccountStore = createStore<ActiveAccountStoreData>(() => ({
  states: {},
  loadError: null,
}));

const reqSeqByPlatform: Partial<Record<PlatformId, number>> = {};
let flagshipSeq = 0;

export async function refreshFlagshipActiveAccounts(): Promise<void> {
  if (!isTauriRuntime()) return;
  const seq = ++flagshipSeq;
  try {
    const list = await invoke<PlatformActiveAccountState[]>('list_flagship_active_account_states');
    if (seq !== flagshipSeq) return;
    const nextStates: Partial<Record<PlatformId, PlatformActiveAccountState>> = {
      ...activeAccountStore.getState().states,
    };
    for (const item of list) {
      if (item && typeof item.platformId === 'string') {
        const key = normalizeActiveAccountPlatformId(item.platformId);
        nextStates[key as PlatformId] = { ...item, platformId: key };
      }
    }
    activeAccountStore.setState({ states: nextStates, loadError: null });
  } catch (err) {
    if (seq !== flagshipSeq) return;
    const nextStates: Partial<Record<PlatformId, PlatformActiveAccountState>> = {
      ...activeAccountStore.getState().states,
    };
    for (const pid of FLAGSHIP_ACTIVE_PLATFORMS) {
      nextStates[pid] = makeReadErrorState(pid, err);
    }
    activeAccountStore.setState({ states: nextStates, loadError: displayError(err) });
  }
}

export async function refreshPlatformActiveAccount(
  platformId: PlatformId,
): Promise<PlatformActiveAccountState | null> {
  if (!isTauriRuntime()) return null;
  const normalized = normalizeActiveAccountPlatformId(platformId);
  if (!isFlagshipActivePlatform(normalized as PlatformId)) return null;
  const key = normalized as PlatformId;
  const seq = (reqSeqByPlatform[key] ?? 0) + 1;
  reqSeqByPlatform[key] = seq;
  try {
    const state = await invoke<PlatformActiveAccountState>('get_platform_active_account_state', {
      platformId: key,
    });
    if (reqSeqByPlatform[key] !== seq) return activeAccountStore.getState().states[key] ?? null;
    const normalizedState: PlatformActiveAccountState = { ...state, platformId: key };
    activeAccountStore.setState((prev) => ({
      states: { ...prev.states, [key]: normalizedState },
      loadError: null,
    }));
    return normalizedState;
  } catch (err) {
    if (reqSeqByPlatform[key] !== seq) return activeAccountStore.getState().states[key] ?? null;
    const errState = makeReadErrorState(key, err);
    activeAccountStore.setState((prev) => ({
      states: { ...prev.states, [key]: errState },
      loadError: displayError(err),
    }));
    return errState;
  }
}

export interface ActiveAccountSummary {
  status: ActiveAccountStatus;
  confirmedAccount: UnifiedVaultAccount | null;
  selectedAccount: UnifiedVaultAccount | null;
  shortLabel: string;
  detailText: string;
  tone: 'ok' | 'warn' | 'err' | 'muted';
}

/**
 * Pure cross-surface description shared by Account Center, Workbench, and Mascot.
 * Strictly avoids conflating user selection (`selectedAccountId`) with verified local config.
 */
export function describeActiveAccountStatus(
  state: PlatformActiveAccountState | undefined,
  accounts: UnifiedVaultAccount[],
): ActiveAccountSummary {
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const selectedAccount = state?.selectedAccountId
    ? byId.get(state.selectedAccountId) ?? null
    : null;

  if (!state) {
    return {
      status: 'not_checked',
      confirmedAccount: null,
      selectedAccount: null,
      shortLabel: '尚未检查本机登录',
      detailText: '尚未完成本机登录配置核对。',
      tone: 'muted',
    };
  }

  const lc = state.localConfig;
  switch (lc.status) {
    case 'confirmed': {
      const confirmedAccount = lc.accountId ? byId.get(lc.accountId) ?? null : null;
      return {
        status: 'confirmed',
        confirmedAccount,
        selectedAccount,
        shortLabel: '已确认本机登录',
        detailText:
          lc.detail ||
          '已核对本机登录配置并唯一匹配到纳管账号；运行中客户端状态取决于是否已重启。',
        tone: 'ok',
      };
    }
    case 'signed_out':
      return {
        status: 'signed_out',
        confirmedAccount: null,
        selectedAccount,
        shortLabel: '本机未登录',
        detailText:
          (lc.detail || '未检测到本机登录凭据。') +
          (selectedAccount ? '（上次选择记录不代表本机已登录）' : ''),
        tone: 'muted',
      };
    case 'unmanaged':
      return {
        status: 'unmanaged',
        confirmedAccount: null,
        selectedAccount,
        shortLabel: lc.displayHint ? `本机登录未纳管（${lc.displayHint}）` : '本机登录未纳管',
        detailText:
          lc.detail || '检测到本机客户端已登录，但该账号尚未纳管到账号中心。',
        tone: 'warn',
      };
    case 'conflict':
      return {
        status: 'conflict',
        confirmedAccount: null,
        selectedAccount,
        shortLabel: '本机账号身份冲突',
        detailText:
          lc.detail || '检测到多个纳管账号同时匹配当前本机登录，请人工核对后再操作。',
        tone: 'err',
      };
    case 'read_error':
      return {
        status: 'read_error',
        confirmedAccount: null,
        selectedAccount,
        shortLabel: '本机登录读取失败',
        detailText: lc.detail || '读取本机登录配置失败，当前无法确认使用中的账号。',
        tone: 'err',
      };
    case 'unsupported':
      return {
        status: 'unsupported',
        confirmedAccount: null,
        selectedAccount,
        shortLabel: '暂不支持本机识别',
        detailText:
          lc.detail || '当前客户端暂不支持实时核对本机登录身份，仅记录上次选择。',
        tone: 'muted',
      };
    case 'not_checked':
    default:
      return {
        status: 'not_checked',
        confirmedAccount: null,
        selectedAccount,
        shortLabel: '尚未检查本机登录',
        detailText: lc.detail || '尚未完成本机登录配置核对。',
        tone: 'muted',
      };
  }
}

/**
 * Runtime contract guard verifying a payload matches Rust `PlatformActiveAccountState` serde JSON.
 */
const VALID_ACTIVE_STATUSES = new Set<ActiveAccountStatus>([
  'confirmed',
  'signed_out',
  'unmanaged',
  'conflict',
  'read_error',
  'unsupported',
  'not_checked',
]);

export function isValidPlatformActiveAccountState(
  value: unknown,
): value is PlatformActiveAccountState {
  if (!value || typeof value !== 'object') return false;
  const obj = value as Record<string, unknown>;
  if (typeof obj.platformId !== 'string') return false;
  if (obj.selectedAccountId !== null && typeof obj.selectedAccountId !== 'string') return false;
  const checkObs = (obs: unknown) => {
    if (!obs || typeof obs !== 'object') return false;
    const o = obs as Record<string, unknown>;
    return (
      typeof o.status === 'string' &&
      VALID_ACTIVE_STATUSES.has(o.status as ActiveAccountStatus) &&
      (o.accountId === null || typeof o.accountId === 'string') &&
      (o.displayHint === null || typeof o.displayHint === 'string') &&
      Array.isArray(o.conflictAccountIds) &&
      o.conflictAccountIds.every((x) => typeof x === 'string') &&
      (o.reasonCode === null || typeof o.reasonCode === 'string') &&
      (o.detail === null || typeof o.detail === 'string') &&
      (o.checkedAt === null || typeof o.checkedAt === 'number')
    );
  };
  return checkObs(obj.localConfig) && checkObs(obj.runtimeClient);
}
