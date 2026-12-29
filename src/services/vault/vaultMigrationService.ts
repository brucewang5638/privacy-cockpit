import { invoke } from '@tauri-apps/api/core';
import type { PlatformId } from '../../types/platform';
import { isTauriRuntime } from '../privacyShieldService';
import type {
  AgyToolsPreviewResult,
  CcSwitchPreviewResult,
  CustomProviderItem,
  DiscoveredToolSource,
  UnifiedScanResult,
  VaultMigrationReport,
} from './vaultTypes';

export interface ExistingProviderRef {
  id: string;
  platformId: string;
  name: string;
  baseUrl: string;
}

export interface ExistingAccountRef {
  id: string;
  platformId: string;
  email?: string | null;
  label?: string | null;
  orgId?: string | null;
}

/**
 * Existence-only local tool discovery (optionally scoped to one Agent/platform).
 * In browser preview mode, honestly returns empty list (never fabricates detected tools).
 */
export async function discoverLocalTools(
  platformFilter?: PlatformId | 'all' | null,
): Promise<DiscoveredToolSource[]> {
  if (!isTauriRuntime()) return [];
  const normalized = !platformFilter || platformFilter === 'all' ? null : platformFilter;
  return invoke<DiscoveredToolSource[]>('vault_discover_local_tools', {
    platformFilter: normalized,
  });
}

/**
 * Unified read-only account & provider candidate scan grouped by:
 * desktop_app -> cli -> ide_extension -> migration_tool.
 * NEVER returns plaintext tokens or API keys.
 */
export async function scanExtractableAccounts(params: {
  platformFilter?: PlatformId | 'all' | null;
  existingAccounts: ExistingAccountRef[];
  existingProviders: ExistingProviderRef[];
}): Promise<UnifiedScanResult> {
  const normalized =
    !params.platformFilter || params.platformFilter === 'all' ? null : params.platformFilter;
  if (!isTauriRuntime()) {
    return {
      platformFilter: normalized,
      items: [],
      detectedSources: [],
      warnings: [],
    };
  }
  return invoke<UnifiedScanResult>('vault_scan_extractable_accounts', {
    platformFilter: normalized,
    existingAccounts: params.existingAccounts,
    existingProviders: params.existingProviders,
  });
}

export async function importCodebuddyExtension(
  region: 'global' | 'cn' | 'cli',
): Promise<string> {
  if (!isTauriRuntime()) {
    throw new Error('当前为浏览器预览环境，请在桌面端导入 CodeBuddy 扩展或 CLI 账号。');
  }
  return invoke<string>('vault_import_codebuddy_extension', { region });
}

export async function previewCcSwitchSource(params: {
  filePath?: string;
  existingProviders: ExistingProviderRef[];
  existingAccounts: ExistingAccountRef[];
}): Promise<CcSwitchPreviewResult> {
  if (!isTauriRuntime()) {
    return {
      sourceLabel: params.filePath || '~/.cc-switch',
      sourceKind: 'missing',
      providers: [],
      accounts: [],
      warnings: ['当前为浏览器预览环境，请在桌面端客户端中执行本机 CC Switch 文件读取与安全迁移。'],
    };
  }
  return invoke<CcSwitchPreviewResult>('vault_preview_cc_switch', {
    filePath: params.filePath ?? null,
    existingProviders: params.existingProviders,
    existingAccounts: params.existingAccounts,
  });
}

export async function importCcSwitchSource(params: {
  filePath?: string;
  selectedProviderIds: string[];
  selectedAccountIds: string[];
  authorizeApiKeys: boolean;
  conflictStrategy: 'skip' | 'keep_both';
  existingProviders: ExistingProviderRef[];
  existingAccounts: ExistingAccountRef[];
}): Promise<VaultMigrationReport> {
  if (!isTauriRuntime()) {
    throw new Error('当前为浏览器预览环境，无法执行本机 CC Switch 迁移写入。');
  }
  return invoke<VaultMigrationReport>('vault_import_cc_switch', {
    filePath: params.filePath ?? null,
    selectedProviderIds: params.selectedProviderIds,
    selectedAccountIds: params.selectedAccountIds,
    authorizeApiKeys: params.authorizeApiKeys,
    conflictStrategy: params.conflictStrategy,
    existingProviders: params.existingProviders,
    existingAccounts: params.existingAccounts,
  });
}

export async function previewAgyToolsSource(
  existingAccounts: ExistingAccountRef[],
): Promise<AgyToolsPreviewResult> {
  if (!isTauriRuntime()) {
    return {
      sourceLabel: '~/.antigravity_tools',
      detected: false,
      accounts: [],
      warnings: ['当前为浏览器预览环境，请在桌面端客户端中预览 agy-tools 迁移数据。'],
    };
  }
  return invoke<AgyToolsPreviewResult>('vault_preview_agy_tools', { existingAccounts });
}

export async function importAgyToolsSource(
  existingAccounts: ExistingAccountRef[],
  selectedAccountIds?: string[],
): Promise<VaultMigrationReport> {
  if (!isTauriRuntime()) {
    throw new Error('当前为浏览器预览环境，无法执行 agy-tools 迁移。');
  }
  return invoke<VaultMigrationReport>('vault_import_agy_tools', {
    existingAccounts,
    selectedAccountIds: selectedAccountIds ?? null,
  });
}

export async function listDpapiCustomProviders(): Promise<CustomProviderItem[]> {
  if (!isTauriRuntime()) return [];
  return invoke<CustomProviderItem[]>('vault_list_custom_providers');
}

export async function saveDpapiCustomProvider(input: {
  id?: string;
  platformId: string;
  name: string;
  baseUrl: string;
  apiKey?: string;
  defaultModel: string;
  modelMapping?: Record<string, string>;
  notes?: string;
}): Promise<CustomProviderItem> {
  return invoke<CustomProviderItem>('vault_save_custom_provider', {
    input: {
      id: input.id ?? null,
      platformId: input.platformId,
      name: input.name,
      baseUrl: input.baseUrl,
      apiKey: input.apiKey || null,
      defaultModel: input.defaultModel,
      modelMapping: input.modelMapping ?? {},
      notes: input.notes ?? '',
    },
  });
}

export async function deleteDpapiCustomProvider(id: string): Promise<boolean> {
  return invoke<boolean>('vault_delete_custom_provider', { id });
}

export async function setActiveDpapiCustomProvider(
  platformId: string,
  id: string,
): Promise<CustomProviderItem[]> {
  return invoke<CustomProviderItem[]>('vault_set_active_custom_provider', { platformId, id });
}
