import { invoke } from '@tauri-apps/api/core';
import type { UpdateRuntimeInfo, VersionJumpInfo } from '../types/updater';

export type UpdateSettings = {
  auto_check: boolean;
  auto_install: boolean;
  remind_on_update: boolean;
  skipped_version: string;
};

// Tauri 接收驼峰参数，返回 Rust 字段名。只提交改动的字段，保留并发写入的其他偏好。
export type UpdateSettingsPatch = {
  autoCheck?: boolean;
  autoInstall?: boolean;
  remindOnUpdate?: boolean;
  skippedVersion?: string;
};

export function normalizeUpdateSettings(raw?: Partial<UpdateSettings> | null): UpdateSettings {
  return {
    auto_check: raw?.auto_check ?? true,
    auto_install: raw?.auto_install ?? true,
    remind_on_update: raw?.remind_on_update ?? true,
    skipped_version: (raw?.skipped_version ?? '').trim(),
  };
}

export function getUpdateSettings() {
  return invoke<Partial<UpdateSettings>>('get_update_settings').then(normalizeUpdateSettings);
}

export function patchUpdateSettings(patch: UpdateSettingsPatch) {
  return invoke<Partial<UpdateSettings>>('patch_update_settings', patch).then(normalizeUpdateSettings);
}

export const getUpdateRuntimeInfo = () => invoke<UpdateRuntimeInfo>('get_update_runtime_info');
export const checkVersionJump = () => invoke<VersionJumpInfo | null>('check_version_jump');
export const recordLastCheck = () => invoke<void>('update_last_check_time');
export const relaunchAfterUpdate = () => invoke<void>('relaunch_after_update');
export const installLinuxUpdate = (expectedVersion: string) =>
  invoke<void>('install_linux_update', { expectedVersion });

export function writeUpdateLog(level: 'info' | 'warn' | 'error', message: string) {
  // 日志写入失败不能改变安装、取消或重启的结果。
  void invoke<void>('update_log', { level, message }).catch(() => {});
}
