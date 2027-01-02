import { invoke } from '@tauri-apps/api/core';
import type { PlatformId } from '../../types/platform';
import type { QuotaPoint } from './quotaTrend';

export type HistoryDays = 1 | 7 | 30;
export type QuotaHistory = {
  selected: string | null;
  series: { key: string; label: string }[];
  points: QuotaPoint[];
};
interface CodexPoint {
  observedAt: number;
  shortRemaining: number | null;
  weeklyRemaining: number | null;
}
export function hasQuotaHistory(platform: PlatformId) {
  return platform === 'codex' || platform === 'antigravity' || platform === 'antigravity_ide' || platform === 'cursor';
}

export async function readQuotaHistory(
  platform: PlatformId, accountId: string, days: HistoryDays, metric: string | null, now: number,
): Promise<QuotaHistory> {
  if (!hasQuotaHistory(platform)) throw new Error('该平台暂无本机额度历史。');
  const range = { accountId, from: now - days * 86_400_000, to: now };
  if (platform !== 'codex') {
    return invoke<QuotaHistory>('get_platform_quota_history', {
      ...range, platform: platform === 'antigravity_ide' ? 'antigravity' : platform, metric,
    });
  }
  // Rust 已按账号身份和窗口时长归类，单周额度可能在主窗口，不再按槽位猜测。
  const { points } = await invoke<{ points: CodexPoint[] }>('get_codex_quota_history', {
    ...range, intervalMinutes: days === 1 ? 5 : 15,
  });
  const series = [
    { key: 'short', label: '短周期', field: 'shortRemaining' },
    { key: 'weekly', label: '周额度', field: 'weeklyRemaining' },
  ] as const;
  const available = series.filter(s => points.some(p => p[s.field] != null));
  const selected = available.find(s => s.key === metric) ?? available[0];
  return {
    series: available, selected: selected?.key ?? null,
    points: selected ? points.map(p => ({
      observedAt: p.observedAt, remaining: p[selected.field], resetAt: null,
    })) : [],
  };
}
