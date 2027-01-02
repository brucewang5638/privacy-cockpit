import { invoke } from '@tauri-apps/api/core';

export const softwarePathFields = [
  { key: 'codex_app_path', label: 'Codex 程序路径' },
  { key: 'claude_app_path', label: 'Claude 程序路径' },
  { key: 'cursor_app_path', label: 'Cursor 程序路径' },
  { key: 'antigravity_app_path', label: 'Antigravity 程序路径' },
  { key: 'windsurf_app_path', label: 'Windsurf 程序路径' },
] as const;

export type SoftwarePathKey = typeof softwarePathFields[number]['key'];
export type SoftwarePaths = Partial<Record<SoftwarePathKey, string>>;

// 备份和设置页共用字段白名单。空字符串表示恢复自动识别，缺失字段保持原值。
export function pickSoftwarePaths(source: Record<string, unknown>): SoftwarePaths {
  const paths: SoftwarePaths = {};
  for (const { key } of softwarePathFields) {
    if (!Object.prototype.hasOwnProperty.call(source, key)) continue;
    const value = source[key];
    if (typeof value === 'string') paths[key] = value;
  }
  return paths;
}

export async function readSoftwarePaths(): Promise<SoftwarePaths> {
  const config = await invoke<Record<string, unknown>>('get_general_config');
  return pickSoftwarePaths(config);
}

export async function saveSoftwarePaths(source: Record<string, unknown>): Promise<void> {
  const updates = pickSoftwarePaths(source);
  if (Object.keys(updates).length) await invoke('patch_general_config', { updates });
}
