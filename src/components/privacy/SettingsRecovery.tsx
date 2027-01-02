import { useCallback, useEffect, useRef, useState } from 'react';
import {
  cleanupBackups, getBackupSummary, isTauriRuntime, listPrivacyOperations, restorePrivacyOperation,
  type BackupRetentionSummary, type PrivacyOperationRecord,
} from '../../services/privacyShieldService';
import { usePrivacyOverviewStore } from '../../stores/privacy/usePrivacyOverviewStore';
import { PrivacyHistoryTab } from './PrivacyHistoryTab';
import '../../pages/PrivacyShieldPage.css';

export function SettingsRecovery({ retentionDays }: { retentionDays: number }) {
  const [operations, setOperations] = useState<PrivacyOperationRecord[]>([]);
  const [summary, setSummary] = useState<BackupRetentionSummary | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [failed, setFailed] = useState(false);
  const version = useRef(0);
  const reload = useCallback(async () => {
    if (!isTauriRuntime()) return;
    const seq = ++version.current;
    try {
      const [records, backups] = await Promise.all([listPrivacyOperations(), getBackupSummary(retentionDays)]);
      if (seq !== version.current) return;
      setOperations(records);
      setSummary(backups);
      setFailed(false);
    } catch {
      if (seq === version.current) setFailed(true);
    }
  }, [retentionDays]);
  useEffect(() => { void reload(); }, [reload]);

  // 恢复仍由后端按操作编号逐项核对文件。即使只成功了一部分，也要重新读取记录。
  async function run(key: string, task: () => Promise<string>) {
    if (busyKey) return;
    setBusyKey(key);
    setNotice('');
    try {
      setNotice(await task());
    } catch {
      setNotice('操作未完成。请检查文件是否被占用，再核对下方记录。');
    } finally {
      await Promise.all([reload(), usePrivacyOverviewStore.getState().refresh().catch(() => {})]);
      setBusyKey(null);
    }
  }

  return (
    <div className="dt-body">
      {notice && <div className="dt-notice" role="status">{notice}</div>}
      {failed ? <div className="dt-notice is-error">无法读取备份。<button type="button" className="dt-btn" onClick={reload}>重试</button></div> :
        <PrivacyHistoryTab backendConnected={isTauriRuntime()} operations={operations}
          backupSummary={summary} busyKey={busyKey} onCheckNow={reload}
          onRestoreOperation={(opId, targetIds, forceOverwrite) => void run('restore-' + opId, async () =>
            (await restorePrivacyOperation({ opId, targetIds, forceOverwrite })).summary)}
          onCleanupBackups={(expiredOnly) => void run('cleanup-backups', async () => {
            const result = await cleanupBackups(expiredOnly);
            return '已删除 ' + result.removedCount + ' 份备份。' + (result.failedCount ? '另有 ' + result.failedCount + ' 份未删除。' : '');
          })} />}
    </div>
  );
}
