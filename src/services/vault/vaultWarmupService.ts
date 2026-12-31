import { invoke } from '@tauri-apps/api/core';
import type { PlatformId } from '../../types/platform';
import { testCodexWakeup } from '../codexWakeupService';
import type { UnifiedVaultAccount } from './vaultTypes';
import { displayError } from '../../utils/displayError';
import { maskAccountLabel } from '../../utils/privacy';

export const WARMUP_PROMPTS: readonly string[] = [
  'Reply with only OK.',
  'Say hi in one word.',
  'What is 1+1? Answer with only the number.',
  'Return one word: ready.',
  'Ping. Reply pong only.',
  'Output a single digit: 7.',
  'Answer with one letter: A.',
];

export interface VaultWarmupSummary {
  total: number;
  succeeded: number;
  failed: number;
  unsupported: number;
  errors: string[];
  succeededItems: UnifiedVaultAccount[];
}

export function pickRandomWarmupPrompt(rand: () => number = Math.random): string {
  const idx = Math.floor(rand() * WARMUP_PROMPTS.length);
  return WARMUP_PROMPTS[Math.max(0, Math.min(WARMUP_PROMPTS.length - 1, idx))];
}

export function supportsVaultWarmup(platformId: PlatformId): boolean {
  return (
    platformId === 'antigravity' ||
    platformId === 'antigravity_ide' ||
    platformId === 'codex'
  );
}

export async function warmupVaultAccounts(
  items: UnifiedVaultAccount[],
): Promise<VaultWarmupSummary> {
  const agyItems = items.filter(
    (item) => item.platformId === 'antigravity' || item.platformId === 'antigravity_ide',
  );
  const codexItems = items.filter((item) => item.platformId === 'codex');
  const unsupported = items.length - agyItems.length - codexItems.length;

  let succeeded = 0;
  let failed = 0;
  const errors: string[] = [];
  const succeededItems: UnifiedVaultAccount[] = [];

  if (agyItems.length > 0) {
    try {
      await invoke('wakeup_ensure_runtime_ready');
      const models = await invoke<Array<{ id?: string }>>('fetch_available_models');
      const model = models.find((entry) => typeof entry?.id === 'string' && entry.id.trim())?.id;
      if (!model) {
        throw new Error('未获取到可用于预热的模型');
      }
      for (const item of agyItems) {
        try {
          await invoke('trigger_wakeup', {
            accountId: item.id,
            model,
            prompt: pickRandomWarmupPrompt(),
            maxOutputTokens: 16,
            cancelScopeId: undefined,
          });
          succeeded += 1;
          succeededItems.push(item);
        } catch (err) {
          failed += 1;
          errors.push(`${maskAccountLabel(item.label)}: ${displayError(err)}`);
        }
      }
    } catch (err) {
      failed += agyItems.length;
      errors.push(`Antigravity: ${displayError(err)}`);
    }
  }

  if (codexItems.length > 0) {
    try {
      const runId = globalThis.crypto.randomUUID();
      const result = await testCodexWakeup(
        codexItems.map((item) => item.id),
        runId,
        pickRandomWarmupPrompt(),
      );
      const recordMap = new Map(result.records.map((rec) => [rec.account_id, rec]));
      for (const item of codexItems) {
        const rec = recordMap.get(item.id);
        if (rec?.success) {
          succeeded += 1;
          succeededItems.push(item);
        } else {
          failed += 1;
          errors.push(
            `${maskAccountLabel(item.label)}: ${displayError(rec?.error || '预热未成功返回')}`,
          );
        }
      }
    } catch (err) {
      failed += codexItems.length;
      errors.push(`Codex: ${displayError(err)}`);
    }
  }

  return {
    total: items.length,
    succeeded,
    failed,
    unsupported,
    errors,
    succeededItems,
  };
}
