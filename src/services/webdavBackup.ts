import {
  deleteWebdavBackupFile, getWebdavSyncSettings, readWebdavBackupFile, uploadAutoBackupToWebdav,
  type SaveWebdavSyncSettingsParams, type WebdavSyncSettings,
} from './webdavSyncService';
import {
  createManagedBackup, getAutoBackupSettings, getSelectionFromAutoBackupSettings,
  type AutoBackupSettings,
} from './scheduledBackupService';
import { inspectFullEnvironmentBackup } from './fullEnvironmentBackupService';

export function toDraft(settings: WebdavSyncSettings) {
  return {
    url: settings.url, username: settings.username, remoteDir: settings.remote_dir,
    days: String(settings.retention_days), enabled: settings.enabled,
    password: '', clearPassword: false,
  };
}
export type WebdavDraft = ReturnType<typeof toDraft>;

function endpoint(raw: string) {
  const url = new URL(raw.trim());
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('请输入不含账号、密码、查询参数或片段的 HTTP 或 HTTPS 地址。');
  }
  return url.href.replace(/\/?$/, '/');
}

export function settingsInput(saved: WebdavSyncSettings, draft: WebdavDraft): SaveWebdavSyncSettingsParams {
  if (!/^https?:\/\/[^/\s]+/i.test(draft.url.trim())) throw new Error('请填写完整的服务器地址。');
  const url = endpoint(draft.url);
  const username = draft.username.trim();
  const password = draft.clearPassword ? null : draft.password.trim() || null;
  const remoteDir = draft.remoteDir.trim().replace(/^\/+|\/+$/g, '');
  const retentionDays = Number(draft.days);
  if (!remoteDir || remoteDir.split('/').some(part => !part.trim() || part === '..' || part === '.')
      || /[\\?#]/.test(remoteDir)) throw new Error('请填写有效的远端目录，例如 cockpit-tools。');
  if (!Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > 365) {
    throw new Error('保留天数应为 1 到 365 之间的整数。');
  }
  // 更换目标时留空不能发送之前的应用密码。Rust 在读取当前配置后还会再次核对。
  if (saved.has_password && !password && !draft.clearPassword &&
      (url !== endpoint(saved.url) || username !== saved.username.trim())) {
    throw new Error('更换服务地址或账号后，请重新填写应用密码。');
  }
  if (draft.enabled && (!username || draft.clearPassword || (!password && !saved.has_password))) {
    throw new Error('开启同步需要账号和应用密码。清除密码前请先关闭同步。');
  }
  return { url, username, password, clearPassword: draft.clearPassword, remoteDir, retentionDays, enabled: draft.enabled };
}

export function connectionError(error: unknown, fallback: string): string {
  // 远端响应可能回显地址、认证信息或备份内容，界面只展示已知的本地错误。
  const reason = error instanceof Error ? error.message : String(error);
  if (reason.includes('已关闭外连')) return '已关闭外连，WebDAV 暂不可用。';
  if (reason.includes('不在允许域名列表')) return '该服务器不在允许访问的域名列表内。';
  if (reason.includes('设置已变化')) return '备份设置已变化，请重新打开 WebDAV 同步后再操作。';
  if (reason.includes('本地备份已生成')) return '本地备份已生成，远端上传或过期清理未确认。请刷新列表核对。';
  return fallback;
}

export async function checkSavedSource(saved: WebdavSyncSettings) {
  const latest = await getWebdavSyncSettings();
  if (JSON.stringify(toDraft(latest)) !== JSON.stringify(toDraft(saved)) ||
      latest.has_password !== saved.has_password) throw new Error('备份设置已变化');
  return latest;
}

export async function uploadSnapshot(saved: WebdavSyncSettings, expected: AutoBackupSettings) {
  if (!saved.enabled || !saved.has_password) throw new Error('请先开启同步并保存应用密码。');
  const local = await getAutoBackupSettings();
  if (local.include_accounts !== expected.include_accounts || local.include_config !== expected.include_config ||
      local.retention_days !== expected.retention_days) throw new Error('备份设置已变化');
  await checkSavedSource(saved);
  // 保持原手动上传行为。上传的是本机受管备份的 ZIP，范围与定时备份一致。
  const backup = await createManagedBackup({
    trigger: 'manual', selection: getSelectionFromAutoBackupSettings(local),
    retentionDays: local.retention_days, markAsLastRun: true,
  });
  await checkSavedSource(saved);
  try {
    const result = await uploadAutoBackupToWebdav(backup.file_name);
    return { result, maintenanceFailed: Boolean(backup.cleanup_error || backup.last_run_error) };
  } catch {
    throw new Error('本地备份已生成');
  }
}

export async function previewBackup(saved: WebdavSyncSettings, name: string) {
  await checkSavedSource(saved);
  const json = await readWebdavBackupFile(name);
  // 只在内存中保留这一份预览。确认恢复时直接使用它，不再次下载可能变动的文件。
  return { name, json, summary: inspectFullEnvironmentBackup(json) };
}

export async function removeBackup(saved: WebdavSyncSettings, name: string) {
  await checkSavedSource(saved);
  await deleteWebdavBackupFile(name);
}
