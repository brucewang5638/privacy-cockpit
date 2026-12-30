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

// Unified per-platform request sequence table so a slow batch refresh
// can NEVER overwrite a newer single-platform refresh (or vice versa).
const seqByPlatform: Partial<Record<PlatformId, number>> = {};

function nextPlatformSeq(pid: PlatformId): number {
  const next = (seqByPlatform[pid] ?? 0) + 1;
  seqByPlatform[pid] = next;
  return next;
}

export function beginRefreshTokensForBatch(platforms: readonly PlatformId[]): Map<PlatformId, number> {
  const tokens = new Map<PlatformId, number>();
  for (const pid of platforms) {
    tokens.set(pid, nextPlatformSeq(pid));
  }
  return tokens;
}

export function applyBatchRefreshResult(
  tokens: Map<PlatformId, number>,
  items: PlatformActiveAccountState[],
): void {
  const nextStates: Partial<Record<PlatformId, PlatformActiveAccountState>> = {
    ...activeAccountStore.getState().states,
  };
  let appliedAny = false;
  for (const item of items) {
    if (!item || typeof item.platformId !== 'string') continue;
    const key = normalizeActiveAccountPlatformId(item.platformId) as PlatformId;
    const expectedSeq = tokens.get(key);
    if (expectedSeq !== undefined && seqByPlatform[key] !== expectedSeq) {
      continue;
    }
    if (expectedSeq === undefined && (seqByPlatform[key] ?? 0) > 0) {
      continue;
    }
    nextStates[key] = { ...item, platformId: key };
    appliedAny = true;
  }
  if (appliedAny || items.length === 0) {
    activeAccountStore.setState({ states: nextStates, loadError: null });
  }
}

export async function refreshFlagshipActiveAccounts(): Promise<void> {
  if (!isTauriRuntime()) return;
  const tokens = beginRefreshTokensForBatch(FLAGSHIP_ACTIVE_PLATFORMS);
  try {
    const list = await invoke<PlatformActiveAccountState[]>('list_flagship_active_account_states');
    applyBatchRefreshResult(tokens, list);
  } catch (err) {
    const nextStates: Partial<Record<PlatformId, PlatformActiveAccountState>> = {
      ...activeAccountStore.getState().states,
    };
    let updated = false;
    for (const pid of FLAGSHIP_ACTIVE_PLATFORMS) {
      if (seqByPlatform[pid] === tokens.get(pid)) {
        nextStates[pid] = makeReadErrorState(pid, err);
        updated = true;
      }
    }
    if (updated) {
      activeAccountStore.setState({ states: nextStates, loadError: displayError(err) });
    }
  }
}

function makeSupersededState(platformId: PlatformId): PlatformActiveAccountState {
  return {
    platformId,
    selectedAccountId: null,
    localConfig: {
      status: 'not_checked',
      accountId: null,
      displayHint: null,
      conflictAccountIds: [],
      reasonCode: 'REQUEST_SUPERSEDED',
      detail: '等待最新核验',
      checkedAt: Math.floor(Date.now() / 1000),
    },
    runtimeClient: DEFAULT_RUNTIME_NOT_CHECKED,
  };
}

export async function refreshPlatformActiveAccount(
  platformId: PlatformId,
): Promise<PlatformActiveAccountState | null> {
  if (!isTauriRuntime()) return null;
  const normalized = normalizeActiveAccountPlatformId(platformId);
  if (!isFlagshipActivePlatform(normalized as PlatformId)) return null;
  const key = normalized as PlatformId;
  const seq = nextPlatformSeq(key);
  try {
    const state = await invoke<PlatformActiveAccountState>('get_platform_active_account_state', {
      platformId: key,
    });
    if (seqByPlatform[key] !== seq) return makeSupersededState(key);
    const normalizedState: PlatformActiveAccountState = { ...state, platformId: key };
    activeAccountStore.setState((prev) => ({
      states: { ...prev.states, [key]: normalizedState },
      loadError: null,
    }));
    return normalizedState;
  } catch (err) {
    if (seqByPlatform[key] !== seq) return makeSupersededState(key);
    const errState = makeReadErrorState(key, err);
    activeAccountStore.setState((prev) => ({
      states: { ...prev.states, [key]: errState },
      loadError: displayError(err),
    }));
    return errState;
  }
}

export function resetActiveAccountSeqForTests(): void {
  for (const key of Object.keys(seqByPlatform) as PlatformId[]) {
    delete seqByPlatform[key];
  }
  activeAccountStore.setState({ states: {}, loadError: null });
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
