import { invoke } from '@tauri-apps/api/core';
import { isTauriRuntime } from '../privacyShieldService';
import type {
  AgyToolsPreviewResult,
  CcSwitchPreviewResult,
  CustomProviderItem,
  DiscoveredToolSource,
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
  orgId?: string | null;
}

/**
 * Existence-only local tool discovery.
 * In browser preview mode, honestly returns empty list (never fabricates detected tools).
 */
export async function discoverLocalTools(): Promise<DiscoveredToolSource[]> {
  if (!isTauriRuntime()) return [];
  return invoke<DiscoveredToolSource[]>('vault_discover_local_tools');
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
): Promise<VaultMigrationReport> {
  if (!isTauriRuntime()) {
    throw new Error('当前为浏览器预览环境，无法执行 agy-tools 迁移。');
  }
  return invoke<VaultMigrationReport>('vault_import_agy_tools', { existingAccounts });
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
