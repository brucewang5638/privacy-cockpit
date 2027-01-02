import { invoke } from '@tauri-apps/api/core';
import { deleteGeminiDesktopRecycledAccounts, listGeminiDesktopRecycledAccounts } from './geminiDesktopService';
import { save } from '@tauri-apps/plugin-dialog';

export interface RecycledAccount {
  id: string;
  account_id: string;
  email: string;
  account_name?: string | null;
  plan_type?: string | null;
  deleted_at: number;
}

export type RecycleBinPlatform = 'codex' | 'antigravity' | 'gemini_desktop';

// 明确列出平台契约，避免用字符串拼接出并不存在的批量删除或导出命令。
const recycleCommands = {
  antigravity: {
    list: 'list_antigravity_recycled_accounts',
    restore: 'restore_antigravity_recycled_account',
    export: 'export_antigravity_recycled_accounts',
  },
  codex: {
    list: 'list_codex_recycled_accounts',
    restore: 'restore_codex_recycled_account',
    export: 'export_codex_recycled_accounts',
  },
  gemini_desktop: { restore: 'restore_gemini_desktop_recycled_account' },
} as const;

export async function listRecycledAccounts(platform: RecycleBinPlatform): Promise<RecycledAccount[]> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      platform === 'gemini_desktop'
        ? listGeminiDesktopRecycledAccounts().then((records) => records.map(({ recycle_id, deleted_at, account }) => ({
          id: recycle_id,
          account_id: account.id,
          email: account.email || account.display_name || account.user_alias || account.id,
          account_name: account.display_name ?? null,
          plan_type: account.plan_tier ?? null,
          deleted_at,
        })))
        : invoke<RecycledAccount[]>(recycleCommands[platform].list),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error('RECYCLE_BIN_READ_TIMEOUT')), 15_000);
      }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
}
export const restoreRecycledAccount = (platform: RecycleBinPlatform, recycleId: string) =>
  invoke<void>(recycleCommands[platform].restore, { recycleId });

// Clearing takes the confirmed entry IDs so later arrivals stay in the bin.
export function deleteRecycledAccounts(platform: RecycleBinPlatform, recycleIds: string[], empty: boolean) {
  if (platform === 'gemini_desktop') return deleteGeminiDesktopRecycledAccounts(recycleIds);
  if (platform === 'antigravity') {
    return invoke<void>('delete_antigravity_recycled_accounts', { recycleIds });
  }
  return empty
    ? invoke<void>('empty_codex_recycle_bin', { recycleIds })
    : invoke<void>('delete_codex_recycled_account', { recycleId: recycleIds[0] });
}

// Resolve only after the complete snapshot has been saved. Cancellation must
// never advance an export-and-delete operation to its destructive step.
export async function saveRecycledAccounts(platform: RecycleBinPlatform, recycleIds: string[]): Promise<boolean> {
  if (platform === 'gemini_desktop' || recycleIds.length === 0) return false;
  const ids = [...recycleIds];
  const path = await save({
    defaultPath: `${platform}-recycle-bin-${new Date().toISOString().replace(/[:.]/g, '-')}.json`,
    filters: [{ name: 'JSON', extensions: ['json'] }],
  });
  if (!path) return false;
  await invoke<void>(recycleCommands[platform].export, { recycleIds: ids, path });
  return true;
}
