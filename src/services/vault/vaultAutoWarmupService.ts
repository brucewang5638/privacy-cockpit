import { extractSoonestResetMs } from './vaultFilterSort';
import { supportsVaultWarmup, warmupVaultAccounts, type VaultWarmupSummary } from './vaultWarmupService';
import type { UnifiedVaultAccount } from './vaultTypes';
import { maskAccountLabel } from '../../utils/privacy';

export const AUTO_WARMUP_CHANGED_EVENT = 'privacy-cockpit:auto-warmup-changed';
const ENABLED_KEY = 'privacy_cockpit.auto_warmup.v1';
const STATE_KEY = 'privacy_cockpit.auto_warmup_state.v1';
const LAST_RUN_KEY = 'privacy_cockpit.auto_warmup_last_run.v1';

export const RESET_COOLDOWN_MS = 30 * 60 * 1000;
export const IDLE_COOLDOWN_MS = 4 * 60 * 60 * 1000;

export interface AutoWarmupAccountRecord {
  lastObservedPct: number | null;
  lastObservedResetMs: number | null;
  lastWarmupAtMs: number | null;
}

export interface AutoWarmupLastRun {
  timestampMs: number;
  count: number;
  labels: string[];
  error?: string;
}

export type AutoWarmupReason = 'quota_reset' | 'cycle_idle';

export interface AutoWarmupEvaluation {
  shouldWarmup: boolean;
  reason: AutoWarmupReason | null;
  nextRecord: AutoWarmupAccountRecord;
}

function getStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

function emitChanged(): void {
  try {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event(AUTO_WARMUP_CHANGED_EVENT));
    }
  } catch {
    // Ignore in non-browser environments.
  }
}

export function getAutoWarmupEnabled(): boolean {
  const storage = getStorage();
  if (!storage) return false;
  try {
    return storage.getItem(ENABLED_KEY) === '1';
  } catch {
    return false;
  }
}

export function setAutoWarmupEnabled(enabled: boolean): void {
  const storage = getStorage();
  if (storage) {
    try {
      storage.setItem(ENABLED_KEY, enabled ? '1' : '0');
    } catch {
      // Ignore storage quota errors.
    }
  }
  emitChanged();
}

export function getLastAutoWarmupRun(): AutoWarmupLastRun | null {
  const storage = getStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(LAST_RUN_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as AutoWarmupLastRun;
    return parsed && typeof parsed.timestampMs === 'number' ? parsed : null;
  } catch {
    return null;
  }
}

export function saveLastAutoWarmupRun(run: AutoWarmupLastRun): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(LAST_RUN_KEY, JSON.stringify(run));
  } catch {
    // Ignore storage quota errors.
  }
}

function loadStateMap(): Record<string, AutoWarmupAccountRecord> {
  const storage = getStorage();
  if (!storage) return {};
  try {
    const raw = storage.getItem(STATE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object'
      ? (parsed as Record<string, AutoWarmupAccountRecord>)
      : {};
  } catch {
    return {};
  }
}

function saveStateMap(map: Record<string, AutoWarmupAccountRecord>): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(STATE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors.
  }
}

function hasFullWindowWithoutFutureReset(account: UnifiedVaultAccount, nowMs: number): boolean {
  const primaries = account.quotaMetrics.filter((m) => m.tier === 'primary' && m.showProgress !== false);
  if (primaries.length > 0) {
    return primaries.some((metric) => {
      if (metric.percentage < 99) return false;
      if (metric.resetAt == null || String(metric.resetAt).trim() === '') return true;
      const ms = typeof metric.resetAt === 'number'
        ? (metric.resetAt > 1e12 ? metric.resetAt : metric.resetAt * 1000)
        : Date.parse(String(metric.resetAt));
      return !Number.isFinite(ms) || ms <= nowMs;
    });
  }
  const soonest = extractSoonestResetMs(account);
  return account.quotaPct != null && account.quotaPct >= 99 && (soonest == null || soonest <= nowMs);
}

export function evaluateAutoWarmupCandidate(
  account: UnifiedVaultAccount,
  prev: AutoWarmupAccountRecord | undefined,
  nowMs: number,
): AutoWarmupEvaluation {
  const currentPct = account.quotaPct ?? null;
  const soonestResetMs = extractSoonestResetMs(account);
  const nextRecord: AutoWarmupAccountRecord = {
    lastObservedPct: currentPct,
    lastObservedResetMs: soonestResetMs,
    lastWarmupAtMs: prev?.lastWarmupAtMs ?? null,
  };

  if (!supportsVaultWarmup(account.platformId) || account.authStatus !== 'ok') {
    return { shouldWarmup: false, reason: null, nextRecord };
  }

  const lastWarmup = prev?.lastWarmupAtMs ?? null;
  const quotaDeadlinePassed =
    prev?.lastObservedResetMs != null && nowMs >= prev.lastObservedResetMs;
  const quotaRefilledToFull =
    prev?.lastObservedPct != null &&
    prev.lastObservedPct < 99 &&
    currentPct != null &&
    currentPct >= 99;

  if (quotaDeadlinePassed || quotaRefilledToFull) {
    const cooledDown = lastWarmup == null || nowMs - lastWarmup >= RESET_COOLDOWN_MS;
    if (cooledDown) {
      return { shouldWarmup: true, reason: 'quota_reset', nextRecord };
    }
    return { shouldWarmup: false, reason: null, nextRecord };
  }

  if (hasFullWindowWithoutFutureReset(account, nowMs)) {
    const cooledDown = lastWarmup == null || nowMs - lastWarmup >= IDLE_COOLDOWN_MS;
    if (cooledDown) {
      return { shouldWarmup: true, reason: 'cycle_idle', nextRecord };
    }
  }

  return { shouldWarmup: false, reason: null, nextRecord };
}

export interface AutoWarmupPassResult {
  checked: number;
  triggered: number;
  succeeded: number;
  failed: number;
  labels: string[];
  errors: string[];
}

export async function runAutoWarmupPass(
  accounts: UnifiedVaultAccount[],
  deps?: {
    nowMs?: number;
    shouldContinue?: () => boolean;
    warmup?: (items: UnifiedVaultAccount[]) => Promise<VaultWarmupSummary>;
    refreshAccount?: (account: UnifiedVaultAccount) => Promise<void>;
  },
): Promise<AutoWarmupPassResult> {
  const nowMs = deps?.nowMs ?? Date.now();
  const warmupFn = deps?.warmup ?? warmupVaultAccounts;
  const stateMap = loadStateMap();

  const due: Array<{ account: UnifiedVaultAccount; reason: AutoWarmupReason }> = [];
  for (const account of accounts) {
    const key = `${account.platformId}:${account.id}`;
    const evaluation = evaluateAutoWarmupCandidate(account, stateMap[key], nowMs);
    stateMap[key] = evaluation.nextRecord;
    if (evaluation.shouldWarmup && evaluation.reason) {
      due.push({ account, reason: evaluation.reason });
    }
  }

  let triggered = 0;
  let succeeded = 0;
  let failed = 0;
  const labels: string[] = [];
  const errors: string[] = [];

  for (const { account } of due) {
    // 开关在上一个请求期间可能已经关闭。已发出的请求照实记账，不能继续发送或刷新。
    if (deps?.shouldContinue && !deps.shouldContinue()) break;
    triggered += 1;
    const key = `${account.platformId}:${account.id}`;
    try {
      const summary = await warmupFn([account]);
      if (summary.succeeded > 0) {
        succeeded += summary.succeeded;
        labels.push(maskAccountLabel(account.label));
        stateMap[key] = {
          ...stateMap[key],
          lastWarmupAtMs: nowMs,
        };
        if (deps?.refreshAccount && (!deps.shouldContinue || deps.shouldContinue())) {
          await deps.refreshAccount(account).catch(() => {});
        }
      } else {
        failed += Math.max(1, summary.failed);
        if (summary.errors.length > 0) errors.push(...summary.errors);
      }
    } catch (err) {
      failed += 1;
      errors.push(`${maskAccountLabel(account.label)}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  saveStateMap(stateMap);
  if (triggered > 0) {
    saveLastAutoWarmupRun({
      timestampMs: nowMs,
      count: succeeded,
      labels,
      error: errors.length > 0 ? errors[0] : undefined,
    });
    emitChanged();
  }

  return {
    checked: accounts.length,
    triggered,
    succeeded,
    failed,
    labels,
    errors,
  };
}
