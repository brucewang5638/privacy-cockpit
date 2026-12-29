import { invoke } from '@tauri-apps/api/core';
import { isTauriRuntime } from './privacyShieldService';

export type DataCategory = 'cache' | 'logs' | 'temp' | 'sessions';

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
  items: CleanupItemOutcome[];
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

export async function scanAgentDataOverview(): Promise<AgentDataOverview | null> {
  if (!isTauriRuntime()) return null;
  return invoke<AgentDataOverview>('agent_data_scan_overview');
}

export async function cleanAgentDataTargets(
  targetIds: string[],
  allowSessions: boolean,
): Promise<AgentCleanupReport> {
  if (!isTauriRuntime()) {
    throw new Error('当前为浏览器预览环境，请在桌面端执行本机数据清理。');
  }
  return invoke<AgentCleanupReport>('agent_data_clean_targets', {
    targetIds,
    allowSessions,
  });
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
