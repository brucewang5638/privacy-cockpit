import { create } from 'zustand';
import type { PlatformId } from '../../types/platform';
import type { NetworkPolicyMode } from '../../services/privacyStatusModel';
import { isTauriRuntime, listAccountEgressPolicies } from '../../services/privacyShieldService';

export interface AccountPrivacyProfile {
  accountKey: string;
  platformId: PlatformId;
  accountId: string;
  accountLabel: string;
  /** Explicit user choice: 'standard' (shared IP ok) vs 'dedicated_egress' (must differ). */
  networkPolicy: NetworkPolicyMode;
  useCustomProxy: boolean;
  proxyUrl: string;
  lastTestedIp?: string;
  lastTestedLatencyMs?: number;
  lastTestOk?: boolean;
  lastTestError?: string;
  lastTestedAt?: number;
  /** True ONLY when actual client process traffic was verified by desktop runtime. */
  clientConnectionVerified?: boolean;
  telemetryBlocked: boolean;
  updatedAt: number;
}

const STORAGE_KEY = 'songsong.account_privacy.v2';

export function makeAccountPrivacyKey(platformId: PlatformId, accountId: string): string {
  return `${platformId}:${accountId}`;
}

export function maskDeviceId(id: string): string {
  if (!id) return '未检测到';
  if (id.length <= 10) return '••••';
  return `${id.slice(0, 4)}••••${id.slice(-4)}`;
}

function loadProfiles(): Record<string, AccountPrivacyProfile> {
  try {
    if (typeof window === 'undefined') return {};
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object'
      ? (parsed as Record<string, AccountPrivacyProfile>)
      : {};
  } catch {
    return {};
  }
}

// 迁移需要确认重启后还能读取偏好，不能用当前内存状态代替已保存结果。
export function readStoredPrivacyProfile(platformId: PlatformId, accountId: string) {
  return loadProfiles()[makeAccountPrivacyKey(platformId, accountId)];
}

function saveProfiles(profiles: Record<string, AccountPrivacyProfile>): void {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(profiles));
    }
  } catch {}
}

export interface EgressAuditReport {
  /** Accounts sharing the exact same TESTED egress IP (never inferred from proxy URLs!). */
  sameTestedIpMap: Map<string, string[]>;
  /** Subset of accounts where user explicitly chose 'dedicated_egress' AND tested IP collides. */
  policyConflicts: Map<string, string[]>;
  dedicatedConfiguredKeys: Set<string>;
  policyConflictCount: number;
  sharedInfoCount: number;
}

/**
 * Evaluates cross-account egress IP consistency strictly from TESTED egress IPs.
 * Rule: Never claims different proxy URLs produce different egress IPs.
 */
export function auditAccountEgressConsistency(
  profiles: Record<string, AccountPrivacyProfile>,
  activeKeys: Array<{ key: string; label: string }>,
): EgressAuditReport {
  const ipBuckets = new Map<string, Array<{ key: string; label: string; policy: NetworkPolicyMode }>>();
  const dedicatedConfiguredKeys = new Set<string>();

  activeKeys.forEach(({ key, label }) => {
    const p = profiles[key];
    const policy: NetworkPolicyMode = p?.networkPolicy ?? 'standard';
    if (p?.useCustomProxy && p.proxyUrl.trim()) {
      dedicatedConfiguredKeys.add(key);
    }
    const testedIp = p?.lastTestOk ? p.lastTestedIp?.trim() : '';
    if (testedIp) {
      const list = ipBuckets.get(testedIp) ?? [];
      list.push({ key, label, policy });
      ipBuckets.set(testedIp, list);
    }
  });

  const sameTestedIpMap = new Map<string, string[]>();
  const policyConflicts = new Map<string, string[]>();

  ipBuckets.forEach((group) => {
    if (group.length < 2) return;
    group.forEach(({ key, policy }) => {
      const others = group.filter((g) => g.key !== key).map((g) => g.label);
      sameTestedIpMap.set(key, others);
      if (policy === 'dedicated_egress') {
        policyConflicts.set(key, others);
      }
    });
  });

  return {
    sameTestedIpMap,
    policyConflicts,
    dedicatedConfiguredKeys,
    policyConflictCount: policyConflicts.size,
    sharedInfoCount: Math.max(0, sameTestedIpMap.size - policyConflicts.size),
  };
}

interface AccountPrivacyState {
  profiles: Record<string, AccountPrivacyProfile>;
  hydrateFromBackend: () => Promise<void>;
  ensureProfile: (platformId: PlatformId, accountId: string, accountLabel: string) => AccountPrivacyProfile;
  updateProfile: (
    platformId: PlatformId,
    accountId: string,
    accountLabel: string,
    patch: Partial<
      Pick<
        AccountPrivacyProfile,
        | 'networkPolicy'
        | 'useCustomProxy'
        | 'proxyUrl'
        | 'lastTestedIp'
        | 'lastTestedLatencyMs'
        | 'lastTestOk'
        | 'lastTestError'
        | 'lastTestedAt'
        | 'clientConnectionVerified'
        | 'telemetryBlocked'
      >
    >,
  ) => AccountPrivacyProfile;
}

export const useAccountPrivacyStore = create<AccountPrivacyState>((set, get) => ({
  profiles: loadProfiles(),
  hydrateFromBackend: async () => {
    if (!isTauriRuntime()) return;
    try {
      const records = await listAccountEgressPolicies();
      if (!Array.isArray(records) || records.length === 0) return;
      const merged = { ...get().profiles };
      for (const rec of records) {
        const pid = rec.platformId as PlatformId;
        const key = makeAccountPrivacyKey(pid, rec.accountId);
        const existing = merged[key];
        const policy: NetworkPolicyMode =
          rec.networkPolicy === 'dedicated_egress' ? 'dedicated_egress' : 'standard';
        merged[key] = {
          accountKey: key,
          platformId: pid,
          accountId: rec.accountId,
          accountLabel: rec.accountLabel || existing?.accountLabel || rec.accountId,
          networkPolicy: policy,
          useCustomProxy: Boolean(rec.useCustomProxy),
          // Prefer scrubbed host URL (never exposes raw credentials in UI state).
          proxyUrl: rec.hasCredentials ? rec.proxyUrlMasked : rec.proxyHostUrl || existing?.proxyUrl || '',
          lastTestedIp: rec.lastTestedIp ?? existing?.lastTestedIp,
          lastTestedLatencyMs: existing?.lastTestedLatencyMs,
          lastTestOk: rec.lastTestedIp ? true : existing?.lastTestOk,
          lastTestError: existing?.lastTestError,
          lastTestedAt: rec.lastTestedAt ?? existing?.lastTestedAt,
          clientConnectionVerified: existing?.clientConnectionVerified ?? false,
          telemetryBlocked: existing?.telemetryBlocked ?? true,
          updatedAt: rec.updatedAt || Date.now(),
        };
      }
      saveProfiles(merged);
      set({ profiles: merged });
    } catch {
      // Keep existing profiles if backend hydration fails temporarily.
    }
  },
  ensureProfile: (platformId, accountId, accountLabel) => {
    const key = makeAccountPrivacyKey(platformId, accountId);
    const existing = get().profiles[key];
    if (existing) return existing;
    const created: AccountPrivacyProfile = {
      accountKey: key,
      platformId,
      accountId,
      accountLabel,
      networkPolicy: 'standard',
      useCustomProxy: false,
      proxyUrl: '',
      telemetryBlocked: true,
      updatedAt: Date.now(),
    };
    const next = { ...get().profiles, [key]: created };
    saveProfiles(next);
    set({ profiles: next });
    return created;
  },
  updateProfile: (platformId, accountId, accountLabel, patch) => {
    const base = get().ensureProfile(platformId, accountId, accountLabel);
    const updated: AccountPrivacyProfile = {
      ...base,
      accountLabel,
      ...patch,
      updatedAt: Date.now(),
    };
    const next = { ...get().profiles, [base.accountKey]: updated };
    saveProfiles(next);
    set({ profiles: next });
    return updated;
  },
}));
