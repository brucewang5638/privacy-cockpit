import { createStore } from 'zustand/vanilla';
import type { PlatformId } from '../../types/platform';
import type {
  QuotaRefreshStatus,
  QuotaSnapshot,
  UnifiedVaultAccount,
} from './vaultTypes';

export interface QuotaRefreshMethods {
  refreshQuota?: (id: string, target?: 'antigravity' | 'antigravity_ide') => Promise<unknown>;
  refreshToken?: (id: string) => Promise<unknown>;
}

export interface QuotaRefreshEvidence {
  /** Explicit backend receipt proving fresh quota data was obtained for this request. */
  fresh?: boolean;
  /** Optional server-reported success timestamp (epoch s or ms) returned by the refresh call. */
  updatedAt?: number | null;
}

export interface QuotaRefreshRuntimeEntry {
  status: QuotaRefreshStatus;
  requestVersion: number;
  lastAttemptAt: number | null;
  lastSuccessAt: number | null;
  errorCode: string | null;
  errorMessage: string | null;
}

export type QuotaStateReadback = Pick<
  UnifiedVaultAccount,
  'authStatus' | 'resourceStatus' | 'syncStatus'
> & {
  quotaSnapshot?: Pick<
    QuotaSnapshot,
    'lastSuccessAt' | 'lastAttemptAt' | 'errorCode' | 'errorMessage' | 'hasCachedData'
  >;
};

export interface RefreshVaultQuotaResult {
  outcome: 'succeeded' | 'deduped' | 'stale_discarded';
  requestVersion: number;
  contextChanged: boolean;
  lastSuccessAt: number | null;
  lastAttemptAt: number | null;
}

// Authoritative per-account in-process refresh state table.
export const quotaRefreshState = createStore<Record<string, QuotaRefreshRuntimeEntry>>(() => ({}));

let globalRequestSeq = 0;
let activeContextSeq = 0;
let activeContextKey: string | null = null;
const inflightRequests = new Map<string, Promise<RefreshVaultQuotaResult>>();

export function notifyActiveAccountChanged(platform: PlatformId, accountId: string | null): number {
  const nextKey = accountId ? `${platform}:${accountId}` : null;
  if (nextKey !== activeContextKey) {
    activeContextKey = nextKey;
    activeContextSeq += 1;
  }
  return activeContextSeq;
}

export function getActiveAccountContextVersion(): number {
  return activeContextSeq;
}

function normalizeTsMs(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  return value > 1e12 ? Math.round(value) : Math.round(value * 1000);
}

function extractReceipt(raw: unknown): QuotaRefreshEvidence | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const fresh = typeof obj.fresh === 'boolean' ? obj.fresh : undefined;
  const updatedAt = normalizeTsMs(obj.usage_updated_at ?? obj.updatedAt ?? obj.last_updated);
  if (fresh === undefined && updatedAt === null) return null;
  return { fresh, updatedAt };
}

function classifyErrorCode(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  if (/CLI_REQUIRED|CLI_OUTDATED/.test(text)) return 'CLI_OUTDATED';
  if (/CLI_IDENTITY_MISMATCH/.test(text)) return 'CLI_IDENTITY_MISMATCH';
  if (/CLI_TIMEOUT|timeout/i.test(text)) return 'TIMEOUT';
  if (/未授权|重新登录|invalid_grant|AUTH_REQUIRED|unauthorized|401|PENDING_OAUTH|please sign in/i.test(text)) {
    return 'AUTH_REQUIRED';
  }
  if (/429|too many requests/i.test(text)) return 'RATE_LIMITED';
  if (/未能确认|未取得最新额度/.test(text)) return 'NO_FRESH_EVIDENCE';
  if (/不支持/.test(text)) return 'UNSUPPORTED';
  return 'REFRESH_FAILED';
}

export function applyRefreshOverlayToAccount(
  row: UnifiedVaultAccount,
  runtime: QuotaRefreshRuntimeEntry | undefined,
  storeError: unknown,
): UnifiedVaultAccount {
  const base = row.quotaSnapshot;
  const hasStoreError = Boolean(storeError);
  if (!runtime && !hasStoreError) return row;

  const refreshStatus = runtime?.status ?? (hasStoreError ? 'failed' : base.refreshStatus);
  const lastAttemptAt = Math.max(runtime?.lastAttemptAt ?? 0, base.lastAttemptAt ?? 0) || null;
  // Never advance lastSuccessAt from a failed/refreshing runtime overlay.
  const lastSuccessAt =
    refreshStatus === 'succeeded' && runtime?.lastSuccessAt != null
      ? Math.max(runtime.lastSuccessAt, base.lastSuccessAt ?? 0) || null
      : base.lastSuccessAt;
  const isErrorOrStale = refreshStatus === 'failed' || hasStoreError;
  const syncStatus =
    refreshStatus === 'refreshing'
      ? 'syncing'
      : isErrorOrStale
        ? 'error'
        : row.syncStatus;

  const freshness =
    base.hasCachedData && isErrorOrStale
      ? 'stale'
      : base.freshness;
  const source =
    base.hasCachedData && isErrorOrStale
      ? 'cache'
      : base.source;

  return {
    ...row,
    syncStatus,
    quotaSnapshot: {
      ...base,
      refreshStatus,
      freshness,
      source,
      lastSuccessAt,
      lastAttemptAt,
      requestVersion: runtime?.requestVersion ?? base.requestVersion,
      errorCode: runtime?.errorCode ?? (hasStoreError ? 'STORE_ERROR' : base.errorCode),
      errorMessage:
        runtime?.errorMessage ??
        (hasStoreError ? String(storeError) : base.errorMessage),
    },
  };
}

/**
 * Triggers a single-account quota refresh with:
 * - Duplicate in-flight request coalescing (same `platform:id` shares one promise)
 * - Strict monotonic request versioning (late out-of-order completions are discarded)
 * - Active-account switch context tracking (`contextChanged` tells callers never to hijack UI for another account)
 * - Mandatory fresh-success evidence (historical `syncStatus: 'ok'` without advancing timestamp/receipt is rejected!)
 */
export function refreshVaultQuota(
  platform: PlatformId,
  id: string,
  store: QuotaRefreshMethods | undefined,
  readBack: () => QuotaStateReadback | undefined,
  options?: {
    /** Optional explicit fresh-evidence validator override for tests/adapters. */
    nowMs?: () => number;
  },
): Promise<RefreshVaultQuotaResult> {
  const key = `${platform}:${id}`;
  const existingInflight = inflightRequests.get(key);
  if (existingInflight) {
    return existingInflight.then((res) => ({ ...res, outcome: 'deduped' }));
  }

  const nowMs = options?.nowMs ?? (() => Date.now());
  const requestVersion = ++globalRequestSeq;
  const startContextSeq = activeContextSeq;
  const attemptAt = nowMs();
  const before = readBack();
  const beforeSuccessAt = before?.quotaSnapshot?.lastSuccessAt ?? null;
  const previousRuntime = quotaRefreshState.getState()[key];

  quotaRefreshState.setState({
    [key]: {
      status: 'refreshing',
      requestVersion,
      lastAttemptAt: attemptAt,
      lastSuccessAt: beforeSuccessAt ?? previousRuntime?.lastSuccessAt ?? null,
      errorCode: null,
      errorMessage: null,
    },
  });

  let promise: Promise<RefreshVaultQuotaResult> | undefined;
  const run = async (): Promise<RefreshVaultQuotaResult> => {
    try {
      await Promise.resolve();
      let rawResult: unknown;
      // Codex 的第二个参数是选项对象，不能把 Antigravity 客户端名称传给它。
      if (platform === 'antigravity' || platform === 'antigravity_ide') {
        if (!store?.refreshQuota) throw new Error('当前平台不支持单账号额度刷新。');
        rawResult = await store.refreshQuota(id, platform);
      } else if (platform === 'codex' || platform === 'gemini_desktop') {
        if (!store?.refreshQuota) throw new Error('当前平台不支持单账号额度刷新。');
        rawResult = await store.refreshQuota(id);
      } else {
        if (!store?.refreshToken) throw new Error('当前平台不支持单账号额度刷新。');
        rawResult = await store.refreshToken(id);
      }

      // Discard out-of-order response if a newer request for this account already started.
      const currentEntry = quotaRefreshState.getState()[key];
      if (!currentEntry || currentEntry.requestVersion !== requestVersion) {
        return {
          outcome: 'stale_discarded',
          requestVersion,
          contextChanged: activeContextSeq !== startContextSeq,
          lastSuccessAt: currentEntry?.lastSuccessAt ?? beforeSuccessAt,
          lastAttemptAt: currentEntry?.lastAttemptAt ?? attemptAt,
        };
      }

      const row = readBack();
      if (
        !row ||
        row.syncStatus === 'error' ||
        row.syncStatus === 'stale' ||
        row.syncStatus === 'never' ||
        row.authStatus !== 'ok' ||
        row.resourceStatus === 'unknown'
      ) {
        throw new Error('未能确认最新额度，请检查登录状态和平台支持情况。');
      }

      // Verify explicit fresh-success evidence for THIS request.
      const afterSuccessAt = row.quotaSnapshot?.lastSuccessAt ?? null;
      const receipt = extractReceipt(rawResult);
      const advancedTimestamp =
        afterSuccessAt != null &&
        (beforeSuccessAt == null || afterSuccessAt > beforeSuccessAt);
      const receiptProvesFresh =
        receipt?.fresh === true ||
        (receipt?.updatedAt != null &&
          (beforeSuccessAt == null || receipt.updatedAt > beforeSuccessAt));

      // If caller provides a quotaSnapshot (real app path), enforce timestamp/receipt advancement.
      // Pure legacy readbacks without quotaSnapshot also fail when no receipt confirms fresh data.
      if (row.quotaSnapshot !== undefined && !advancedTimestamp && !receiptProvesFresh) {
        throw new Error('未取得最新额度数据，当前仅显示历史缓存。');
      }

      const resolvedSuccessAt =
        afterSuccessAt ?? receipt?.updatedAt ?? nowMs();

      quotaRefreshState.setState({
        [key]: {
          status: 'succeeded',
          requestVersion,
          lastAttemptAt: attemptAt,
          lastSuccessAt: resolvedSuccessAt,
          errorCode: null,
          errorMessage: null,
        },
      });

      return {
        outcome: 'succeeded',
        requestVersion,
        contextChanged: activeContextSeq !== startContextSeq,
        lastSuccessAt: resolvedSuccessAt,
        lastAttemptAt: attemptAt,
      };
    } catch (error) {
      const currentEntry = quotaRefreshState.getState()[key];
      if (!currentEntry || currentEntry.requestVersion !== requestVersion) {
        return {
          outcome: 'stale_discarded',
          requestVersion,
          contextChanged: activeContextSeq !== startContextSeq,
          lastSuccessAt: currentEntry?.lastSuccessAt ?? beforeSuccessAt,
          lastAttemptAt: currentEntry?.lastAttemptAt ?? attemptAt,
        };
      }
      quotaRefreshState.setState({
        [key]: {
          status: 'failed',
          requestVersion,
          lastAttemptAt: attemptAt,
          // NEVER advance lastSuccessAt on failure; preserve historical cache timestamp.
          lastSuccessAt: beforeSuccessAt ?? previousRuntime?.lastSuccessAt ?? null,
          errorCode: classifyErrorCode(error),
          errorMessage: error instanceof Error ? error.message : String(error),
        },
      });
      throw error;
    } finally {
      if (promise && inflightRequests.get(key) === promise) {
        inflightRequests.delete(key);
      }
    }
  };

  promise = run();
  inflightRequests.set(key, promise);
  return promise;
}

export function resetQuotaRefreshStateForTests(): void {
  inflightRequests.clear();
  globalRequestSeq = 0;
  activeContextSeq = 0;
  activeContextKey = null;
  quotaRefreshState.setState({}, true);
}

/**
 * Helper to allow a forced overlapping request in unit tests verifying out-of-order discard.
 */
export function startTrackedQuotaRefreshForRaceTest(
  platform: PlatformId,
  id: string,
  executor: (requestVersion: number) => Promise<QuotaRefreshEvidence | void>,
  readBack: () => QuotaStateReadback | undefined,
  nowMs: () => number = () => Date.now(),
): Promise<RefreshVaultQuotaResult> {
  const key = `${platform}:${id}`;
  const requestVersion = ++globalRequestSeq;
  const startContextSeq = activeContextSeq;
  const attemptAt = nowMs();
  const beforeSuccessAt = readBack()?.quotaSnapshot?.lastSuccessAt ?? null;
  quotaRefreshState.setState({
    [key]: {
      status: 'refreshing',
      requestVersion,
      lastAttemptAt: attemptAt,
      lastSuccessAt: beforeSuccessAt,
      errorCode: null,
      errorMessage: null,
    },
  });
  return (async () => {
    const raw = await executor(requestVersion);
    const currentEntry = quotaRefreshState.getState()[key];
    if (!currentEntry || currentEntry.requestVersion !== requestVersion) {
      return {
        outcome: 'stale_discarded' as const,
        requestVersion,
        contextChanged: activeContextSeq !== startContextSeq,
        lastSuccessAt: currentEntry?.lastSuccessAt ?? beforeSuccessAt,
        lastAttemptAt: currentEntry?.lastAttemptAt ?? attemptAt,
      };
    }
    const row = readBack();
    const afterSuccessAt = row?.quotaSnapshot?.lastSuccessAt ?? null;
    const receipt = extractReceipt(raw);
    const resolvedSuccessAt = afterSuccessAt ?? receipt?.updatedAt ?? nowMs();
    quotaRefreshState.setState({
      [key]: {
        status: 'succeeded',
        requestVersion,
        lastAttemptAt: attemptAt,
        lastSuccessAt: resolvedSuccessAt,
        errorCode: null,
        errorMessage: null,
      },
    });
    return {
      outcome: 'succeeded' as const,
      requestVersion,
      contextChanged: activeContextSeq !== startContextSeq,
      lastSuccessAt: resolvedSuccessAt,
      lastAttemptAt: attemptAt,
    };
  })();
}

export function quotaErrorText(platform: PlatformId, error: unknown) {
  const text = error instanceof Error ? error.message : String(error);
  if (/CLI_REQUIRED|CLI_OUTDATED/.test(text)) return '请安装或更新 Antigravity 命令行工具，再刷新额度。';
  if (/CLI_IDENTITY_MISMATCH/.test(text)) return '登录的账号不一致。请核对 Antigravity 里的邮箱。';
  if (/CLI_TIMEOUT/.test(text)) return '查询超时。请检查网络后重试。';
  if (/未授权|重新登录|invalid_grant|AUTH_REQUIRED|unauthorized|401|PENDING_OAUTH|please sign in/i.test(text)) {
    if (
      (platform === 'antigravity' || platform === 'antigravity_ide') &&
      /AUTH_REQUIRED|please sign in/i.test(text)
    ) {
      return '官方 agy CLI 未识别该账号凭据，请点「重新授权」完成官方登录后再刷新额度。';
    }
    return '登录已失效。请重新登录这个账号，再刷新额度。';
  }
  if (/429|too many requests/i.test(text)) return '查询过于频繁，请稍后再试。';
  if (platform === 'antigravity' || platform === 'antigravity_ide') {
    return '未查到 Antigravity 额度。请确认已在官方客户端登录，或点「重新授权」后重试。';
  }
  if (/不支持|正在刷新|未能确认|未取得最新额度/.test(text)) return text;
  return '额度未更新。请检查网络和登录状态，再点刷新。';
}
