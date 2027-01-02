import type { PlatformId } from '../../types/platform';
import { displayError } from '../../utils/displayError';
import { maskAccountLabel } from '../../utils/privacy';
import type {
  ExistingAccountRef, ExistingProviderRef, importAgyToolsSource,
  importCcSwitchSource, importCodebuddyExtension,
} from './vaultMigrationService';
import { matchesAgentScope } from './vaultScanHelpers';
import type { CcSwitchPreviewResult, ExtractedAccountCandidate, MigrationItemResult, VaultMigrationReport } from './vaultTypes';

export interface ImportActions {
  onImportLocal: (platform: PlatformId) => Promise<string>;
  onImportExtension?: () => Promise<number>;
  importCodebuddyExtension: typeof importCodebuddyExtension;
  importCcSwitchSource: typeof importCcSwitchSource;
  importAgyToolsSource: typeof importAgyToolsSource;
}

interface ImportOptions {
  scopeAgent: PlatformId | 'all';
  ccFilePath: string;
  authorizeApiKeys: boolean;
  existingProviders: ExistingProviderRef[];
  existingAccounts: ExistingAccountRef[];
}

export function buildReportFromItems(
  srcName: string,
  items: MigrationItemResult[],
): VaultMigrationReport {
  return {
    source: srcName,
    succeeded: items.filter((i) => i.status === 'succeeded').length,
    existing: items.filter((i) => i.status === 'existing').length,
    needsAuth: items.filter((i) => i.status === 'needs_auth').length,
    failed: items.filter((i) => i.status === 'failed').length,
    importedAccounts: items.filter((i) => i.status === 'succeeded' && i.kind === 'account').length,
    importedProviders: items.filter((i) => i.status === 'succeeded' && i.kind === 'provider').length,
    items,
    providers: [],
  };
}

// 视图决定候选来源，执行器只处理已确认的快照。保留逐项执行顺序和部分失败的报告。
export async function executeVaultImport(
  items: ExtractedAccountCandidate[],
  { scopeAgent, ccFilePath, authorizeApiKeys, existingProviders, existingAccounts }: ImportOptions,
  { onImportLocal, onImportExtension, importCodebuddyExtension, importCcSwitchSource, importAgyToolsSource }: ImportActions,
): Promise<VaultMigrationReport> {
  const results: MigrationItemResult[] = [];
  const seen = new Set<string>();
  const ccProviderIds: string[] = [];
  const ccAccountIds: string[] = [];
  const agyIds: string[] = [];

  async function runOnce(key: string, item: ExtractedAccountCandidate, run: () => Promise<string>) {
    if (seen.has(key)) return;
    seen.add(key);
    const row = {
      id: item.id, kind: 'account' as const, platformId: item.platformId,
      name: item.importAction === 'extension_sync' ? item.sourceName : maskAccountLabel(item.label),
    };
    try {
      results.push({ ...row, status: 'succeeded', message: await run() });
    } catch (err) {
      results.push({ ...row, status: 'failed', message: displayError(err) });
    }
  }

  for (const item of items) {
    switch (item.importAction) {
      case 'cc_switch_provider':
        if (item.ccItemId) ccProviderIds.push(item.ccItemId);
        break;
      case 'cc_switch_account':
        if (item.ccItemId) ccAccountIds.push(item.ccItemId);
        break;
      case 'agy_tools':
        if (item.ccItemId) agyIds.push(item.ccItemId);
        break;
      case 'oauth_only':
        results.push({
          id: item.id, kind: 'account', platformId: item.platformId,
          name: maskAccountLabel(item.label), status: 'needs_auth', message: item.reason,
        });
        break;
      case 'extension_sync':
        await runOnce('extension', item, async () => {
          if (!onImportExtension) throw new Error('扩展同步回调未就绪。');
          const count = await onImportExtension();
          return count > 0 ? `已从扩展同步 ${count} 个账号。` : '扩展中暂无可新增账号。';
        });
        break;
      case 'codebuddy_cli':
      case 'codebuddy_cn_vscode_ext':
      case 'codebuddy_vscode_ext': {
        const mode = item.importAction === 'codebuddy_cli' ? 'cli'
          : item.importAction === 'codebuddy_cn_vscode_ext' ? 'cn' : 'global';
        await runOnce('codebuddy:' + mode, item, () => importCodebuddyExtension(mode));
        break;
      }
      case 'local_import':
        // App 和 CLI 共享同一授权时只向本机请求一次。
        await runOnce('local:' + item.platformId, item, () => onImportLocal(item.platformId as PlatformId));
        break;
    }
  }

  if (ccProviderIds.length > 0 || ccAccountIds.length > 0) {
    try {
      const ccRep = await importCcSwitchSource({
        filePath: ccFilePath.trim() || undefined,
        selectedProviderIds: ccProviderIds,
        selectedAccountIds: ccAccountIds,
        authorizeApiKeys,
        conflictStrategy: 'skip',
        existingProviders,
        existingAccounts,
      });
      results.push(...ccRep.items);
    } catch (err) {
      results.push({
        id: 'cc_switch',
        kind: 'provider',
        platformId: scopeAgent === 'all' ? 'codex' : scopeAgent,
        name: 'CC Switch',
        status: 'failed',
        message: displayError(err),
      });
    }
  }

  if (agyIds.length > 0) {
    try {
      const agyRep = await importAgyToolsSource(existingAccounts, agyIds);
      results.push(...agyRep.items);
    } catch (err) {
      results.push({
        id: 'agy_tools',
        kind: 'account',
        platformId: 'antigravity',
        name: 'Antigravity Tools',
        status: 'failed',
        message: displayError(err),
      });
    }
  }

  return buildReportFromItems('unified_scan', results);
}

// 只转换用户选定范围的来源，预览阶段保留遮罩值，不读取密钥原文。
export function ccSwitchCandidates(res: CcSwitchPreviewResult, scopeAgent: PlatformId | 'all') {
  const importedCandidates: ExtractedAccountCandidate[] = [];
  for (const p of res.providers) {
    if (!matchesAgentScope(scopeAgent, p.platformId)) continue;
    const isDirectAccount =
      p.hasApiKey && (p.platformId === 'codex' || p.platformId === 'claude_manager');
    const detail = [
      p.baseUrl,
      p.defaultModel ? `模型 ${p.defaultModel}` : '',
      p.apiKeyMasked ? `Key ${p.apiKeyMasked}` : '',
    ]
      .filter(Boolean)
      .join(' · ');
    importedCandidates.push({
      id: `cc_switch::provider::${p.id}`,
      sourceId: 'cc_switch',
      sourceName: 'CC Switch',
      category: 'migration_tool',
      kind: isDirectAccount ? 'account' : 'provider',
      platformId: p.platformId,
      label: p.name,
      detail,
      status: p.status,
      reason: p.reason,
      importAction: 'cc_switch_provider',
      ccItemId: p.id,
      hasApiKey: p.hasApiKey,
      sourcePath: res.sourceLabel,
    });
  }
  for (const a of res.accounts) {
    if (!matchesAgentScope(scopeAgent, a.platformId)) continue;
    importedCandidates.push({
      id: `cc_switch::account::${a.id}`,
      sourceId: 'cc_switch',
      sourceName: 'CC Switch',
      category: 'migration_tool',
      kind: 'account',
      platformId: a.platformId,
      label: a.label,
      detail: a.planLabel || '官方账号身份提示',
      status: a.status,
      reason: a.reason,
      importAction: 'cc_switch_account',
      ccItemId: a.id,
      hasApiKey: false,
      sourcePath: res.sourceLabel,
    });
  }

  return importedCandidates;
}
