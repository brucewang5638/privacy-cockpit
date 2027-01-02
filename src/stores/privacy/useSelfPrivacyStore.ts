import { create } from 'zustand';
import {
  DEFAULT_DLP_ACTIONS,
  type DlpAction,
  type DlpCategoryId,
} from '../../services/privacyDlpService';

import {
  fetchConsentFromBackend,
  syncConsentToBackend,
  type PrivacyConsentConfig,
} from '../../services/privacyShieldService';

export type ProtectionMode = 'standard' | 'enhanced' | 'custom';
export type RetentionDays = 7 | 30 | 90 | 180;
export type ConsentState =
  | 'uninitialized'
  | 'configured'
  | 'corrupt'
  | 'read_error'
  | 'session_paused'
  | string;

const STORAGE_KEY = 'songsong.self_privacy.v1';

interface PersistedSelfPrivacy {
  protectionMode: ProtectionMode;
  basicUsageStatsEnabled: boolean;
  localSemanticAnalysisEnabled: boolean;
  cloudSemanticEnabled: boolean; // Always defaults false
  storeRawTranscripts: boolean; // Always defaults false
  productTelemetryEnabled: boolean; // Always defaults false
  syncFingerprintOnAccountSwitch: boolean; // Optional per-account software fingerprint sync (default OFF)
  retentionDays: RetentionDays;
  dlpCategoryActions: Record<DlpCategoryId, DlpAction>;
  dlpFalsePositiveFingerprints: string[]; // Non-reversible hashes only!
}

// Fail-closed defaults: collection stays OFF until the Rust backend confirms explicit consent.
const DEFAULTS: PersistedSelfPrivacy = {
  protectionMode: 'standard',
  basicUsageStatsEnabled: false,
  localSemanticAnalysisEnabled: false,
  cloudSemanticEnabled: false,
  storeRawTranscripts: false,
  productTelemetryEnabled: false,
  syncFingerprintOnAccountSwitch: false,
  retentionDays: 30,
  dlpCategoryActions: { ...DEFAULT_DLP_ACTIONS },
  dlpFalsePositiveFingerprints: [],
};

function loadState(): PersistedSelfPrivacy {
  try {
    if (typeof window === 'undefined') return DEFAULTS;
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULTS;
    const parsed = JSON.parse(raw) as Partial<PersistedSelfPrivacy>;
    return {
      ...DEFAULTS,
      ...parsed,
      // Never trust cached consent toggles from localStorage on boot; Rust backend is authoritative.
      basicUsageStatsEnabled: false,
      localSemanticAnalysisEnabled: false,
      dlpCategoryActions: {
        ...DEFAULT_DLP_ACTIONS,
        ...(parsed.dlpCategoryActions ?? {}),
      },
      dlpFalsePositiveFingerprints: Array.isArray(parsed.dlpFalsePositiveFingerprints)
        ? parsed.dlpFalsePositiveFingerprints.filter((x) => typeof x === 'string')
        : [],
    };
  } catch {
    return DEFAULTS;
  }
}

function saveState(state: PersistedSelfPrivacy): void {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    }
  } catch {}
}

export interface StorageKeySummary {
  key: string;
  bytes: number;
  category: '隐私策略' | '对象刻画' | '账号配置' | '其他';
}

export function inspectLocalStorageUsage(): { totalBytes: number; items: StorageKeySummary[] } {
  if (typeof window === 'undefined') return { totalBytes: 0, items: [] };
  const items: StorageKeySummary[] = [];
  let totalBytes = 0;
  try {
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (!key) continue;
      if (!key.startsWith('songsong.') && !key.startsWith('agtools.')) continue;
      const val = window.localStorage.getItem(key) ?? '';
      const bytes = val.length * 2;
      totalBytes += bytes;
      const category: StorageKeySummary['category'] =
        key.includes('privacy') || key.includes('audit')
          ? '隐私策略'
          : key.includes('profile') || key.includes('usage')
            ? '对象刻画'
            : key.includes('account') || key.includes('vault') || key.includes('provider')
              ? '账号配置'
              : '其他';
      items.push({ key, bytes, category });
    }
  } catch {}
  items.sort((a, b) => b.bytes - a.bytes);
  return { totalBytes, items };
}

export interface ConsentUpdateResult {
  ok: boolean;
  error?: string;
}

interface SelfPrivacyStore extends PersistedSelfPrivacy {
  consentHydrated: boolean;
  consentSyncing: boolean;
  consentError: string | null;
  consentState: ConsentState;
  setProtectionMode: (mode: ProtectionMode) => void;
  hydrateConsentFromBackend: () => Promise<void>;
  setConsentPref: (
    key: 'basicUsageStatsEnabled' | 'localSemanticAnalysisEnabled',
    value: boolean,
  ) => Promise<ConsentUpdateResult>;
  setUnifiedLocalAnalytics: (enabled: boolean) => Promise<ConsentUpdateResult>;
  setPref: <K extends keyof PersistedSelfPrivacy>(key: K, value: PersistedSelfPrivacy[K]) => void;
  setDlpAction: (categoryId: DlpCategoryId, action: DlpAction) => void;
  toggleFalsePositive: (fingerprint: string) => void;
  clearFalsePositives: () => void;
  clearLocalProfilingData: () => number;
  exportPrivacySettingsJson: () => string;
}

function pickPersisted(state: SelfPrivacyStore): PersistedSelfPrivacy {
  return {
    protectionMode: state.protectionMode,
    basicUsageStatsEnabled: state.basicUsageStatsEnabled,
    localSemanticAnalysisEnabled: state.localSemanticAnalysisEnabled,
    cloudSemanticEnabled: state.cloudSemanticEnabled,
    storeRawTranscripts: state.storeRawTranscripts,
    productTelemetryEnabled: state.productTelemetryEnabled,
    syncFingerprintOnAccountSwitch: state.syncFingerprintOnAccountSwitch,
    retentionDays: state.retentionDays,
    dlpCategoryActions: state.dlpCategoryActions,
    dlpFalsePositiveFingerprints: state.dlpFalsePositiveFingerprints,
  };
}

function applyBackendConsent(
  config: PrivacyConsentConfig,
  set: (partial: Partial<SelfPrivacyStore>) => void,
  get: () => SelfPrivacyStore,
): void {
  const next: PersistedSelfPrivacy = {
    ...pickPersisted(get()),
    basicUsageStatsEnabled: Boolean(config.basicUsageStatsEnabled),
    localSemanticAnalysisEnabled:
      Boolean(config.basicUsageStatsEnabled) && Boolean(config.localSemanticEnabled),
  };
  saveState(next);
  set({
    ...next,
    consentHydrated: true,
    consentSyncing: false,
    consentError: null,
    consentState: config.consentState ?? 'configured',
  });
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  return '无法同步隐私授权到后端，请重试。';
}

export const useSelfPrivacyStore = create<SelfPrivacyStore>((set, get) => ({
  ...loadState(),
  consentHydrated: false,
  consentSyncing: false,
  consentError: null,
  consentState: 'uninitialized',
  setProtectionMode: (mode) => {
    const nextActions: Record<DlpCategoryId, DlpAction> =
      mode === 'enhanced'
        ? {
            private_key: 'block',
            api_key_jwt: 'block',
            db_connection: 'block',
            env_secret: 'block',
            git_auth_url: 'block',
            personal_pii: 'block',
            internal_net: 'warn',
            local_path_user: 'warn',
          }
        : mode === 'standard'
          ? { ...DEFAULT_DLP_ACTIONS }
          : { ...get().dlpCategoryActions };
    set((s) => {
      const next: PersistedSelfPrivacy = {
        ...pickPersisted(s),
        protectionMode: mode,
        dlpCategoryActions: nextActions,
      };
      saveState(next);
      return next;
    });
  },
  hydrateConsentFromBackend: async () => {
    set({ consentSyncing: true, consentError: null });
    try {
      const config = await fetchConsentFromBackend();
      if (!config) {
        // Browser preview runtime without Tauri backend: stay fail-closed.
        set({
          basicUsageStatsEnabled: false,
          localSemanticAnalysisEnabled: false,
          consentHydrated: true,
          consentSyncing: false,
          consentError: null,
          consentState: 'uninitialized',
        });
        return;
      }
      applyBackendConsent(config, set, get);
    } catch (err) {
      // Fail-closed: backend read failed -> pause collection and surface error.
      set({
        basicUsageStatsEnabled: false,
        localSemanticAnalysisEnabled: false,
        consentHydrated: true,
        consentSyncing: false,
        consentError: errorMessage(err),
        consentState: 'read_error',
      });
    }
  },
  setConsentPref: async (key, value) => {
    const current = get();
    const targetBasic = key === 'basicUsageStatsEnabled' ? value : current.basicUsageStatsEnabled;
    const targetSemantic =
      key === 'localSemanticAnalysisEnabled'
        ? targetBasic && value
        : targetBasic && current.localSemanticAnalysisEnabled;

    // If pausing, immediately fail-closed locally while persisting to backend.
    if (!value) {
      set({
        basicUsageStatsEnabled: targetBasic,
        localSemanticAnalysisEnabled: targetSemantic,
        consentSyncing: true,
        consentError: null,
      });
    } else {
      set({ consentSyncing: true, consentError: null });
    }

    try {
      const saved = await syncConsentToBackend(targetBasic, targetSemantic);
      if (!saved) {
        const message = '当前运行环境无桌面端后端，无法持久化隐私授权。';
        set({
          basicUsageStatsEnabled: false,
          localSemanticAnalysisEnabled: false,
          consentHydrated: true,
          consentSyncing: false,
          consentError: message,
        });
        return { ok: false, error: message };
      }
      applyBackendConsent(saved, set, get);
      return { ok: true };
    } catch (err) {
      const message = errorMessage(err);
      // Never silently claim success. Keep paused when pausing fails, and refuse enabling on failure.
      set({
        basicUsageStatsEnabled: !value ? false : current.basicUsageStatsEnabled,
        localSemanticAnalysisEnabled: !value
          ? targetBasic
            ? false
            : false
          : current.localSemanticAnalysisEnabled,
        consentSyncing: false,
        consentError: message,
      });
      return { ok: false, error: message };
    }
  },
  setUnifiedLocalAnalytics: async (enabled) => {
    const current = get();
    if (!enabled) {
      set({
        basicUsageStatsEnabled: false,
        localSemanticAnalysisEnabled: false,
        consentSyncing: true,
        consentError: null,
      });
    } else {
      set({ consentSyncing: true, consentError: null });
    }

    try {
      const saved = await syncConsentToBackend(enabled, enabled);
      if (!saved) {
        const message = '当前运行环境无桌面端后端，无法持久化隐私授权。';
        set({
          basicUsageStatsEnabled: false,
          localSemanticAnalysisEnabled: false,
          consentHydrated: true,
          consentSyncing: false,
          consentError: message,
        });
        return { ok: false, error: message };
      }
      applyBackendConsent(saved, set, get);
      return { ok: true };
    } catch (err) {
      const message = errorMessage(err);
      set({
        basicUsageStatsEnabled: !enabled ? false : current.basicUsageStatsEnabled,
        localSemanticAnalysisEnabled: !enabled ? false : current.localSemanticAnalysisEnabled,
        consentSyncing: false,
        consentError: message,
      });
      return { ok: false, error: message };
    }
  },
  setPref: (key, value) => {
    if (key === 'basicUsageStatsEnabled' || key === 'localSemanticAnalysisEnabled') {
      void get().setConsentPref(key, Boolean(value));
      return;
    }
    set((s) => {
      const next: PersistedSelfPrivacy = {
        ...pickPersisted(s),
        [key]: value,
      };
      saveState(next);
      return next;
    });
  },
  setDlpAction: (categoryId, action) => {
    set((s) => {
      const next: PersistedSelfPrivacy = {
        ...pickPersisted(s),
        protectionMode: 'custom',
        dlpCategoryActions: {
          ...s.dlpCategoryActions,
          [categoryId]: action,
        },
      };
      saveState(next);
      return next;
    });
  },
  toggleFalsePositive: (fingerprint) => {
    set((s) => {
      const exists = s.dlpFalsePositiveFingerprints.includes(fingerprint);
      const nextList = exists
        ? s.dlpFalsePositiveFingerprints.filter((x) => x !== fingerprint)
        : [...s.dlpFalsePositiveFingerprints, fingerprint].slice(-200);
      const next: PersistedSelfPrivacy = {
        ...pickPersisted(s),
        dlpFalsePositiveFingerprints: nextList,
      };
      saveState(next);
      return next;
    });
  },
  clearFalsePositives: () => {
    set((s) => {
      const next: PersistedSelfPrivacy = {
        ...pickPersisted(s),
        dlpFalsePositiveFingerprints: [],
      };
      saveState(next);
      return next;
    });
  },
  clearLocalProfilingData: () => {
    if (typeof window === 'undefined') return 0;
    let removed = 0;
    const keysToRemove: string[] = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const k = window.localStorage.key(i);
      if (
        k &&
        (k.startsWith('songsong.profile_') || k === 'agtools.antigravity.token_usage.range.v1')
      ) {
        keysToRemove.push(k);
      }
    }
    keysToRemove.forEach((k) => {
      window.localStorage.removeItem(k);
      removed += 1;
    });
    return removed;
  },
  exportPrivacySettingsJson: () =>
    JSON.stringify(
      {
        exportedAt: new Date().toISOString(),
        note: '仅包含隐私偏好配置，不含任何 API Key、密码或原始对话文本。',
        settings: pickPersisted(get()),
      },
      null,
      2,
    ),
}));
