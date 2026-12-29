import { create } from 'zustand';
import {
  DEFAULT_DLP_ACTIONS,
  type DlpAction,
  type DlpCategoryId,
} from '../services/privacyDlpService';

import { syncConsentToBackend } from '../services/privacyShieldService';

export type ProtectionMode = 'standard' | 'enhanced' | 'custom';
export type RetentionDays = 7 | 30 | 90 | 180;

const STORAGE_KEY = 'songsong.self_privacy.v1';

interface PersistedSelfPrivacy {
  protectionMode: ProtectionMode;
  basicUsageStatsEnabled: boolean;
  localSemanticAnalysisEnabled: boolean;
  cloudSemanticEnabled: boolean; // Always defaults false
  storeRawTranscripts: boolean; // Always defaults false
  productTelemetryEnabled: boolean; // Always defaults false
  retentionDays: RetentionDays;
  dlpCategoryActions: Record<DlpCategoryId, DlpAction>;
  dlpFalsePositiveFingerprints: string[]; // Non-reversible hashes only!
}

const DEFAULTS: PersistedSelfPrivacy = {
  protectionMode: 'standard',
  basicUsageStatsEnabled: true,
  localSemanticAnalysisEnabled: true,
  cloudSemanticEnabled: false,
  storeRawTranscripts: false,
  productTelemetryEnabled: false,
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

interface SelfPrivacyStore extends PersistedSelfPrivacy {
  setProtectionMode: (mode: ProtectionMode) => void;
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
    retentionDays: state.retentionDays,
    dlpCategoryActions: state.dlpCategoryActions,
    dlpFalsePositiveFingerprints: state.dlpFalsePositiveFingerprints,
  };
}

export const useSelfPrivacyStore = create<SelfPrivacyStore>((set, get) => ({
  ...loadState(),
  setProtectionMode: (mode) => {
    const nextActions: Record<DlpCategoryId, DlpAction> =
      mode === 'enhanced'
        ? {
            private_key: 'block',
            api_key_jwt: 'block',
            db_connection: 'block',
            env_secret: 'block',
            git_auth_url: 'block',
            personal_pii: 'confirm',
            internal_net: 'redact',
            local_path_user: 'redact',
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
  setPref: (key, value) => {
    set((s) => {
      const next: PersistedSelfPrivacy = {
        ...pickPersisted(s),
        [key]: value,
      };
      saveState(next);
      if (key === 'basicUsageStatsEnabled' || key === 'localSemanticAnalysisEnabled') {
        void syncConsentToBackend(
          next.basicUsageStatsEnabled,
          next.localSemanticAnalysisEnabled,
        ).catch(() => {});
      }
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
