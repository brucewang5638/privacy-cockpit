import type { ClaudeClient } from '../../types/claude';
import type { PlatformId } from '../../types/platform';

export type QuotaTone = 'ok' | 'warn' | 'err' | 'neutral';

/**
 * Authoritative 7-state model for local active-account identity recognition.
 * Matches `privacy_cockpit_core::account_identity::ActiveAccountStatus` serde schema.
 */
export type ActiveAccountStatus =
  | 'confirmed'
  | 'signed_out'
  | 'unmanaged'
  | 'conflict'
  | 'read_error'
  | 'unsupported'
  | 'not_checked';

export interface ObservedAccountIdentity {
  status: ActiveAccountStatus;
  accountId: string | null;
  displayHint: string | null;
  conflictAccountIds: string[];
  reasonCode: string | null;
  detail: string | null;
  checkedAt: number | null;
}

/**
 * Strictly separates user selection (`selectedAccountId`), local disk/system config
 * (`localConfig`), and running client process identity (`runtimeClient`).
 */
export interface PlatformActiveAccountState {
  platformId: PlatformId | string;
  selectedAccountId: string | null;
  localConfig: ObservedAccountIdentity;
  runtimeClient: ObservedAccountIdentity;
}

/** Independent status axis 1: authentication / account health. */
export type AccountAuthStatus =
  | 'ok'
  | 'reauth_required'
  | 'verification_required'
  | 'pending_oauth'
  | 'banned'
  | 'disabled'
  | 'unknown';

/** Independent status axis 2: quota / billing / subscription state. */
export type AccountResourceStatus =
  | 'healthy'
  | 'low'
  | 'exhausted'
  | 'expired'
  | 'overdue'
  | 'unlimited'
  | 'unsupported'
  | 'no_window'
  | 'unknown';

/** Independent status axis 3: last sync / cache freshness state. */
export type AccountSyncStatus =
  | 'ok'
  | 'syncing'
  | 'stale'
  | 'error'
  | 'never';

/** Explicit refresh lifecycle state (never conflated with cached quota value). */
export type QuotaRefreshStatus = 'idle' | 'refreshing' | 'succeeded' | 'failed';

/** Explicit freshness state of displayed quota figures. */
export type QuotaFreshness = 'fresh' | 'cached' | 'stale' | 'unknown';

/** Origin of the currently displayed quota figures. */
export type QuotaDataSource = 'live' | 'cache' | 'local_file' | 'none';

/**
 * Unified quota snapshot carried directly on `UnifiedVaultAccount`.
 * Separates authorization, resource availability, refresh lifecycle, freshness,
 * data source, last successful fetch time, and last attempt time.
 */
export interface QuotaSnapshot {
  authStatus: AccountAuthStatus;
  resourceStatus: AccountResourceStatus;
  refreshStatus: QuotaRefreshStatus;
  freshness: QuotaFreshness;
  source: QuotaDataSource;
  remainingPercent: number | null;
  /** Last confirmed successful quota query timestamp (epoch ms). Never advances on failure. */
  lastSuccessAt: number | null;
  /** Last quota query attempt timestamp (epoch ms). Advances on both success and failure. */
  lastAttemptAt: number | null;
  /** Monotonic client-side request version used to discard out-of-order responses. */
  requestVersion: number;
  errorCode: string | null;
  errorMessage: string | null;
  hasCachedData: boolean;
}

export type AlertSeverity = 'danger' | 'warning' | 'info';

export interface AccountAlertBadge {
  key: string;
  label: string;
  severity: AlertSeverity;
  detail?: string;
  /** Alerts that must never be buried inside "more" menus or collapsed rows. */
  persistent?: boolean;
}

export interface VaultQuotaMetric {
  key: string;
  label: string;
  tag?: string;
  valueText: string;
  percentage: number;
  tone: QuotaTone;
  subText?: string;
  hintText?: string;
  showProgress?: boolean;
  /** Presentation tier only — underlying data is NEVER sliced or discarded. */
  tier: 'primary' | 'secondary';
  used?: number;
  total?: number;
  left?: number;
  resetAt?: string | number | null;
}

export interface VaultQuotaWindow {
  id: string;
  period: string;
  percentage: number;
  resetText?: string;
  tone: QuotaTone;
  stale?: boolean;
  blockedByWeekly?: boolean;
}

export interface VaultQuotaGroup {
  family: 'gemini' | 'claude' | 'carbon' | 'other';
  label: string;
  windows: VaultQuotaWindow[];
}

export interface VaultDetailField {
  key: string;
  label: string;
  value: string;
  mono?: boolean;
}

export interface VaultAccountProvenance {
  addedSource: string;
  createdAtText?: string;
  lastSyncedAtText?: string;
  lastRefreshedAtText?: string;
  lastSwitchedAtText?: string;
  lastError?: string;
}

export interface VaultPlatformExtras {
  teamName?: string;
  orgId?: string;
  stableAccountId?: string;
  subscriptionExpiryText?: string;
  subscriptionRemainingDays?: number | null;
  subscriptionExpired?: boolean;
  resetCreditsAvailable?: number | null;
  resetCreditsExpiryText?: string;
  availableCreditsText?: string;
  loginProvider?: string;
  userIdText?: string;
  addOnExpiryText?: string;
  hostedDomain?: string;
  tags: string[];
  note: string;
  hasSensitiveNote?: boolean;
  authAction?: 'verify' | 'login' | null;
  detailFields: VaultDetailField[];
}

export type RuntimeOs = 'windows' | 'macos' | 'linux' | 'unknown';

export type FeatureVerificationLevel =
  | 'real_client_verified'
  | 'automated_tested'
  | 'implemented_unverified'
  | 'unsupported';

export interface PlatformFeatureVerificationMatrix {
  accountSwitch: FeatureVerificationLevel;
  quotaQuery: FeatureVerificationLevel;
  sessionManagement: FeatureVerificationLevel;
  deviceFingerprint: FeatureVerificationLevel;
  preSendCheck: FeatureVerificationLevel;
}

export interface VaultPlatformCapabilities {
  platformId: PlatformId;
  label: string;
  supportsSwitch: boolean;
  supportsSingleRefresh: boolean;
  supportsAllRefresh: boolean;
  supportsOAuth: boolean;
  supportsLocalImport: boolean;
  supportsJsonImport: boolean;
  supportsApiKeyImport: boolean;
  supportsExport: boolean;
  supportsTags: boolean;
  supportsNotes: boolean;
  supportsCliLaunch: boolean;
  supportsSubscriptionRefresh: boolean;
  supportsExtensionSync: boolean;
  supportsAgyToolsImport: boolean;
  /** P1-4 unified capability flags (optional for backward compatibility with older fixtures). */
  supportsActiveAccountDetection?: boolean;
  supportsDeviceFingerprint?: boolean;
  supportsPreSendHook?: boolean;
  supportsSessionManagement?: boolean;
  supportsSocks5Proxy?: boolean;
  deviceFingerprintTargetId?: string | null;
  osNotes?: Partial<Record<RuntimeOs, string>>;
  osCapabilityOverrides?: Partial<
    Record<
      RuntimeOs,
      Partial<
        Pick<
          VaultPlatformCapabilities,
          | 'supportsSwitch'
          | 'supportsOAuth'
          | 'supportsActiveAccountDetection'
          | 'supportsDeviceFingerprint'
          | 'supportsPreSendHook'
          | 'supportsSocks5Proxy'
          | 'deviceFingerprintTargetId'
        >
      >
    >
  >;
  osFeatureVerification?: Partial<
    Record<RuntimeOs, Partial<PlatformFeatureVerificationMatrix>>
  >;
  featureVerification?: PlatformFeatureVerificationMatrix;
  unsupportedNotes?: string;
}

/**
 * Layer 3 — Unified display model produced by per-platform adapters.
 * Preserves ALL raw business metrics with zero truncation.
 */
export interface UnifiedVaultAccount {
  claudeClient?: ClaudeClient;
  id: string;
  platformId: PlatformId;
  label: string;
  subLabel?: string;
  planBadge?: string;
  planClass?: string;
  planTitle?: string;
  active: boolean;
  /** Live local config recognition status for this account's platform (when probed). */
  localIdentityStatus?: ActiveAccountStatus;
  /** True when user last selected this account inside Privacy Cockpit (never spoofed as `active`). */
  selectedInApp?: boolean;
  authStatus: AccountAuthStatus;
  resourceStatus: AccountResourceStatus;
  syncStatus: AccountSyncStatus;
  /** Unified authoritative quota snapshot consumed across Account Center, Workbench, Mascot, and filters. */
  quotaSnapshot: QuotaSnapshot;
  alerts: AccountAlertBadge[];
  quotaPct: number | null;
  /** Full untruncated list of quota metrics. */
  quotaMetrics: VaultQuotaMetric[];
  /** Optional grouped quota windows (e.g., Antigravity Gemini / Claude / Carbon). */
  quotaGroups?: VaultQuotaGroup[];
  footerMeta?: string;
  switchedAtText?: string;
  provenance: VaultAccountProvenance;
  extras: VaultPlatformExtras;
  capabilities: VaultPlatformCapabilities;
  source: 'live';
}

export interface CustomProviderItem {
  id: string;
  platformId: PlatformId;
  name: string;
  baseUrl: string;
  defaultModel: string;
  modelMapping?: Record<string, string>;
  notes?: string;
  websiteUrl?: string | null;
  source?: 'manual' | 'cc_switch';
  sourceId?: string | null;
  apiKeyMasked?: string | null;
  hasApiKeyStored?: boolean;
  /** Plaintext key kept only for browser-preview fallback; never persisted in Tauri manifest. */
  apiKey?: string;
  active?: boolean;
  updatedAt: number;
}

export interface DiscoveredToolSource {
  id: string;
  name: string;
  category: 'migration_tool' | 'desktop_app' | 'cli' | 'ide_extension';
  platformId?: string | null;
  importAction:
    | 'cc_switch'
    | 'agy_tools'
    | 'local_import'
    | 'extension_sync'
    | 'codebuddy_vscode_ext'
    | 'codebuddy_cn_vscode_ext'
    | 'codebuddy_cli'
    | 'oauth_only';
  detected: boolean;
  detectedPaths: string[];
  supportsAccounts: boolean;
  supportsProviders: boolean;
  description: string;
  authNote: string;
}

export type ExtractedImportAction =
  | 'local_import'
  | 'extension_sync'
  | 'codebuddy_vscode_ext'
  | 'codebuddy_cn_vscode_ext'
  | 'codebuddy_cli'
  | 'cc_switch_provider'
  | 'cc_switch_account'
  | 'agy_tools'
  | 'oauth_only';

export interface ExtractedAccountCandidate {
  id: string;
  sourceId: string;
  sourceName: string;
  category: 'desktop_app' | 'cli' | 'ide_extension' | 'migration_tool';
  kind: 'account' | 'provider';
  platformId: string;
  label: string;
  detail: string;
  status: MigrationCandidateStatus;
  reason: string;
  importAction: ExtractedImportAction;
  ccItemId?: string | null;
  hasApiKey: boolean;
  sourcePath?: string | null;
}

export interface UnifiedScanResult {
  platformFilter?: string | null;
  items: ExtractedAccountCandidate[];
  detectedSources: DiscoveredToolSource[];
  warnings: string[];
}

export type MigrationCandidateStatus = 'new' | 'duplicate' | 'conflict' | 'needs_auth';

export interface CcSwitchProviderCandidate {
  id: string;
  appType: string;
  platformId: string;
  name: string;
  baseUrl: string;
  defaultModel: string;
  modelMapping: Record<string, string>;
  notes: string;
  websiteUrl?: string | null;
  hasApiKey: boolean;
  apiKeyMasked?: string | null;
  status: MigrationCandidateStatus;
  reason: string;
}

export interface MigrationAccountCandidate {
  id: string;
  platformId: string;
  label: string;
  email?: string | null;
  orgId?: string | null;
  planLabel?: string | null;
  source: string;
  status: MigrationCandidateStatus;
  reason: string;
}

export interface CcSwitchPreviewResult {
  sourceLabel: string;
  sourceKind: 'sql_export' | 'sqlite_db' | 'directory' | 'missing';
  providers: CcSwitchProviderCandidate[];
  accounts: MigrationAccountCandidate[];
  warnings: string[];
}

export interface AgyToolsPreviewResult {
  sourceLabel: string;
  detected: boolean;
  accounts: MigrationAccountCandidate[];
  warnings: string[];
}

export interface MigrationItemResult {
  id: string;
  kind: 'provider' | 'account';
  platformId: string;
  name: string;
  status: 'succeeded' | 'existing' | 'needs_auth' | 'failed';
  message: string;
}

export interface VaultMigrationReport {
  source: string;
  succeeded: number;
  existing: number;
  needsAuth: number;
  failed: number;
  importedAccounts: number;
  importedProviders: number;
  items: MigrationItemResult[];
  providers: CustomProviderItem[];
}
