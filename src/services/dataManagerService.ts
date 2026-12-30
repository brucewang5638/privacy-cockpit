import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { isTauriRuntime } from './privacyShieldService';

export type DataCategory = 'cache' | 'logs' | 'temp' | 'sessions';
export type DeleteMode = 'trash' | 'permanent';

export const SCAN_PROGRESS_EVENT = 'agent-data:scan-progress';
export const SELF_APP_AGENT_ID = 'songsong_desk';

export interface DataDirectorySettings {
  currentPath: string | null;
  configuredPath: string | null;
  environmentOverride: boolean;
  restartRequired: boolean;
  error: string | null;
}

export interface DataBucketSizes {
  cache: number;
  logs: number;
  temp: number;
  sessions: number;
  core: number;
  total: number;
  safeCleanable: number;
}

export interface CleanableTarget {
  id: string;
  agentId: string;
  category: DataCategory;
  label: string;
  path: string;
  bytes: number;
  fileCount: number;
  safeByDefault: boolean;
}

export interface LargeDataItem {
  agentId: string;
  agentName: string;
  label: string;
  path: string;
  category: string;
  bytes: number;
}

export interface AgentStorageEntry {
  agentId: string;
  name: string;
  detected: boolean;
  roots: string[];
  sizes: DataBucketSizes;
  cleanableTargets: CleanableTarget[];
  incomplete: boolean;
}

export interface AgentDataOverview {
  scannedAtMs: number;
  totalBytes: number;
  safeCleanableBytes: number;
  sessionsBytes: number;
  coreBytes: number;
  agents: AgentStorageEntry[];
  largeItems?: LargeDataItem[];
}

export interface ScanProgressEvent {
  scanId: string;
  completedAgents: number;
  totalAgents: number;
  currentAgentId: string;
  currentAgentName: string;
  percent: number;
  partialEntry?: AgentStorageEntry | null;
}

export interface CleanupItemOutcome {
  targetId: string;
  path: string;
  category: string;
  status: 'cleaned' | 'partial' | 'skipped_locked' | 'rejected' | 'missing';
  freedBytes: number;
  deletedFiles: number;
  skippedFiles: number;
  message: string;
}

export interface AgentCleanupReport {
  freedBytes: number;
  deletedFiles: number;
  deletedDirs: number;
  skippedLocked: number;
  rejected: number;
  deleteMode?: string;
  backupPath?: string | null;
  items: CleanupItemOutcome[];
}

export interface AgentSessionItem {
  sessionId: string;
  agentId: string;
  title: string;
  workspacePath?: string | null;
  projectName?: string | null;
  sessionKind?: 'conversation' | 'subagent' | 'swarm' | 'external' | string | null;
  status?: string | null;
  updatedAtMs?: number | null;
  sizeBytes: number;
  messageCount?: number | null;
  sourcePath: string;
  storageKind: 'conversation' | 'sqlite_row' | string;
  canExport: boolean;
  canDeleteSingle: boolean;
}

export interface AgentSessionListResponse {
  agentId: string;
  agentName: string;
  totalCount: number;
  totalBytes: number;
  sessions: AgentSessionItem[];
  note?: string | null;
}

export interface ExportBackupRequest {
  agentIds?: string[];
  sessionPaths?: string[];
  includeSessions?: boolean;
  includeConfigs?: boolean;
  includeCredentials?: boolean;
  destinationPath?: string | null;
  saveLocalSnapshot?: boolean;
}

export interface ExportBackupReport {
  archivePath: string;
  localSnapshotPath?: string | null;
  fileCount: number;
  totalBytes: number;
  includeCredentials: boolean;
  skippedCount: number;
  warnings: string[];
}

export interface BackupAgentPreview {
  agentId: string;
  agentName: string;
  totalFiles: number;
  newFiles: number;
  conflictFiles: number;
  credentialFiles: number;
  totalBytes: number;
}

export interface BackupImportPreview {
  archivePath: string;
  createdAtMs: number;
  sourceOs: string;
  containsCredentials: boolean;
  totalFiles: number;
  totalBytes: number;
  checksumValid: boolean;
  warnings: string[];
  agents: BackupAgentPreview[];
}

export interface ImportBackupRequest {
  archivePath: string;
  conflictPolicy: 'skip' | 'overwrite_with_backup';
  allowCredentials?: boolean;
  agentIds?: string[];
}

export interface ImportBackupReport {
  importedFiles: number;
  skippedExisting: number;
  overwrittenFiles: number;
  skippedCredentials: number;
  backupPath?: string | null;
  warnings: string[];
}

export interface LocalBackupSnapshot {
  name: string;
  path: string;
  kind: 'manual' | 'pre_delete' | 'pre_import' | string;
  sizeBytes: number;
  modifiedMs: number;
  fileCount?: number | null;
  containsCredentials: boolean;
}

export interface DataManagerAuditEntry {
  timestampMs: number;
  action: 'clean_targets' | 'delete_sessions' | 'export_backup' | 'import_backup' | string;
  agentId: string;
  targetCount: number;
  bytes: number;
  deleteMode?: string | null;
  backupPath?: string | null;
  summary: string;
}

export interface OrphanDirPreview {
  dirs?: Array<{ path: string; bytes?: number; name?: string }>;
  totalBytes?: number;
}

export interface AcpStoragePreview {
  previewId?: string;
  totalBytes?: number;
  recoveryBytes?: number;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val >= 100 || idx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}

export function formatRelativeTime(ms: number | null | undefined): string {
  if (!ms || !Number.isFinite(ms)) return '—';
  const diff = Date.now() - ms;
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export async function getCachedAgentDataOverview(): Promise<AgentDataOverview | null> {
  if (!isTauriRuntime()) return null;
  return invoke<AgentDataOverview | null>('agent_data_get_cached_overview');
}

export async function scanAgentDataOverview(scanId?: string): Promise<AgentDataOverview | null> {
  if (!isTauriRuntime()) return null;
  return invoke<AgentDataOverview>('agent_data_scan_overview', { scanId: scanId ?? null });
}

export async function subscribeAgentScanProgress(
  handler: (event: ScanProgressEvent) => void,
): Promise<UnlistenFn | null> {
  if (!isTauriRuntime()) return null;
  return listen<ScanProgressEvent>(SCAN_PROGRESS_EVENT, (evt) => handler(evt.payload));
}

export async function scanSingleAgentData(agentId: string): Promise<AgentDataOverview | null> {
  if (!isTauriRuntime()) return null;
  return invoke<AgentDataOverview>('agent_data_scan_single_agent', { agentId });
}

export async function cleanAgentDataTargets(
  targetIds: string[],
  allowSessions: boolean,
  options?: { deleteMode?: DeleteMode; backupBeforeDelete?: boolean },
): Promise<AgentCleanupReport> {
  if (!isTauriRuntime()) {
    throw new Error('当前为浏览器预览环境，请在桌面端执行本机数据清理。');
  }
  return invoke<AgentCleanupReport>('agent_data_clean_targets', {
    targetIds,
    allowSessions,
    deleteMode: options?.deleteMode ?? 'trash',
    backupBeforeDelete: options?.backupBeforeDelete ?? false,
  });
}

export async function listAgentSessions(agentId: string): Promise<AgentSessionListResponse | null> {
  if (!isTauriRuntime()) return null;
  return invoke<AgentSessionListResponse>('agent_data_list_sessions', { agentId });
}

export async function deleteAgentSessions(
  agentId: string,
  sessionPaths: string[],
  options?: { deleteMode?: DeleteMode; backupBeforeDelete?: boolean },
): Promise<AgentCleanupReport> {
  if (!isTauriRuntime()) {
    throw new Error('当前为浏览器预览环境，请在桌面端执行会话删除。');
  }
  return invoke<AgentCleanupReport>('agent_data_delete_sessions', {
    agentId,
    sessionPaths,
    deleteMode: options?.deleteMode ?? 'trash',
    backupBeforeDelete: options?.backupBeforeDelete ?? true,
  });
}

export async function exportAgentBackup(request: ExportBackupRequest): Promise<ExportBackupReport> {
  if (!isTauriRuntime()) {
    throw new Error('当前为浏览器预览环境，请在桌面端导出备份。');
  }
  return invoke<ExportBackupReport>('agent_data_export_backup', { request });
}

export async function previewAgentBackup(archivePath: string): Promise<BackupImportPreview> {
  if (!isTauriRuntime()) {
    throw new Error('当前为浏览器预览环境，请在桌面端预览备份。');
  }
  return invoke<BackupImportPreview>('agent_data_preview_backup', { archivePath });
}

export async function importAgentBackup(request: ImportBackupRequest): Promise<ImportBackupReport> {
  if (!isTauriRuntime()) {
    throw new Error('当前为浏览器预览环境，请在桌面端导入备份。');
  }
  return invoke<ImportBackupReport>('agent_data_import_backup', { request });
}

export async function listLocalBackups(): Promise<LocalBackupSnapshot[]> {
  if (!isTauriRuntime()) return [];
  return invoke<LocalBackupSnapshot[]>('agent_data_list_backups');
}

export async function deleteLocalBackup(path: string): Promise<void> {
  if (!isTauriRuntime()) {
    throw new Error('当前为浏览器预览环境，请在桌面端删除备份。');
  }
  return invoke('agent_data_delete_backup', { path });
}

export async function listDataAuditLogs(limit = 50): Promise<DataManagerAuditEntry[]> {
  if (!isTauriRuntime()) return [];
  return invoke<DataManagerAuditEntry[]>('agent_data_list_audit_logs', { limit });
}

export async function openAgentDataPath(path: string): Promise<void> {
  if (!isTauriRuntime()) {
    throw new Error('当前为浏览器预览环境，无法打开系统文件管理器。');
  }
  return invoke('agent_data_open_path', { path });
}

export async function scanOrphanInstances(): Promise<OrphanDirPreview | null> {
  if (!isTauriRuntime()) return null;
  return invoke<OrphanDirPreview>('scan_orphan_instance_dirs');
}

export async function deleteOrphanInstances(paths: string[]): Promise<unknown> {
  return invoke('delete_orphan_instance_dirs', { paths });
}

export async function scanAcpCache(): Promise<AcpStoragePreview | null> {
  if (!isTauriRuntime()) return null;
  return invoke<AcpStoragePreview>('scan_acp_storage');
}

export async function clearAcpCache(previewId: string, includeRecovery = false): Promise<unknown> {
  return invoke('clear_acp_storage', { previewId, includeRecovery });
}

export async function getDataDirectorySettings(): Promise<DataDirectorySettings | null> {
  if (!isTauriRuntime()) return null;
  return invoke<DataDirectorySettings>('get_data_directory_settings');
}

export async function setDataDirectory(path: string | null): Promise<DataDirectorySettings> {
  if (!isTauriRuntime()) {
    throw new Error('当前为浏览器预览环境，请在桌面端修改数据存储目录。');
  }
  return invoke<DataDirectorySettings>('set_data_directory', { path });
}

export async function openSelfDataFolder(): Promise<void> {
  if (!isTauriRuntime()) {
    throw new Error('当前为浏览器预览环境，无法打开系统文件管理器。');
  }
  return invoke('open_data_folder');
}

export async function scanSelfAppStorage(): Promise<AgentStorageEntry | null> {
  if (!isTauriRuntime()) return null;
  return invoke<AgentStorageEntry>('self_app_scan_storage');
}

export async function cleanSelfAppTargets(targetIds: string[]): Promise<AgentCleanupReport> {
  if (!isTauriRuntime()) {
    throw new Error('当前为浏览器预览环境，请在桌面端执行本机缓存清理。');
  }
  return invoke<AgentCleanupReport>('self_app_clean_targets', { targetIds });
}
