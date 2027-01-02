import { useEffect, useRef, useState } from 'react';
import { useWebdavBackupList } from '../../hooks/useWebdavBackupList';
import { getAutoBackupSettings, type AutoBackupSettings } from '../../services/scheduledBackupService';
import { importFullEnvironmentBackup } from '../../services/fullEnvironmentBackupService';
import {
  getWebdavSyncSettings, saveWebdavSyncSettings, testWebdavSyncConnection,
  type WebdavSyncSettings,
} from '../../services/webdavSyncService';
import {
  checkSavedSource, connectionError, previewBackup, removeBackup, settingsInput, toDraft,
  uploadSnapshot, type WebdavDraft,
} from '../../services/webdavBackup';

export type Confirmation =
  | { kind: 'save' }
  | { kind: 'upload' }
  | { kind: 'delete'; name: string }
  | { kind: 'restore'; preview: Awaited<ReturnType<typeof previewBackup>> };

export function useWebdavSync() {
  const [saved, setSaved] = useState<WebdavSyncSettings>();
  const [local, setLocal] = useState<AutoBackupSettings>();
  const [draft, setDraft] = useState<WebdavDraft>();
  const [busy, setBusy] = useState('正在读取本机设置…');
  const [notice, setNotice] = useState<{ text: string; error?: boolean }>();
  const [confirm, setConfirm] = useState<Confirmation>();
  const [listed, setListed] = useState(false);
  const list = useWebdavBackupList();
  const { selectSource } = list;
  const working = useRef(false);
  const dirty = saved && draft && JSON.stringify(toDraft(saved)) !== JSON.stringify(draft);

  // 打开窗口只读本机配置。远端列表、连接测试与创建目录均由用户主动发起。
  useEffect(() => {
    let cancelled = false;
    void Promise.all([getWebdavSyncSettings(), getAutoBackupSettings()]).then(([remote, backup]) => {
      if (cancelled) return;
      setSaved(remote);
      setLocal(backup);
      setDraft(toDraft(remote));
      selectSource(remote);
    }).catch(() => {
      if (!cancelled) setNotice({ text: '无法读取备份设置，请在桌面端重新打开。', error: true });
    }).finally(() => { if (!cancelled) setBusy(''); });
    return () => { cancelled = true; };
  }, [selectSource]);

  function change(values: Partial<WebdavDraft>) {
    if (!draft || working.current) return;
    setDraft({ ...draft, ...values });
    setNotice(undefined);
  }

  function input() {
    if (!saved || !draft) return;
    try {
      return settingsInput(saved, draft);
    } catch (error) {
      setNotice({ text: error instanceof Error && error.name !== 'TypeError'
        ? error.message : '请检查服务器地址。', error: true });
    }
  }

  function ask(step?: Confirmation) {
    if (working.current || (step?.kind === 'save' && !input())) return;
    setNotice(undefined);
    setConfirm(step);
  }

  async function run(label: string, fallback: string, task: () => Promise<void>) {
    if (working.current) return;
    working.current = true;
    setBusy(label);
    setNotice(undefined);
    try {
      await task();
    } catch (error) {
      setNotice({ text: connectionError(error, fallback), error: true });
    } finally {
      working.current = false;
      setBusy('');
    }
  }

  function test() {
    const params = input();
    if (!params) return;
    if (!params.username || (!params.password && (!saved?.has_password || params.clearPassword))) {
      setNotice({ text: '测试连接需要账号和应用密码。', error: true });
      return;
    }
    return run('正在测试连接…', '无法连接，请核对服务器地址、应用密码和目录权限。', async () => {
      const result = await testWebdavSyncConnection(params);
      if (!result.ok) throw new Error();
      setNotice({ text: '连接成功，可以读取远端目录。测试不会保存设置。' });
    });
  }

  function refresh() {
    if (!saved || dirty) return;
    return run('正在读取远端备份…', '无法读取远端备份，请检查连接。', async () => {
      await checkSavedSource(saved);
      await list.refresh();
      setListed(true);
    });
  }

  function preview(name: string) {
    if (!saved || dirty) return;
    return run('正在下载并检查备份…', '无法预览，请检查连接和备份格式。尚未导入。', async () => {
      const next = await previewBackup(saved, name);
      setSaved({ ...saved, last_download_at: new Date().toISOString(), last_download_file_name: name });
      setConfirm({ kind: 'restore', preview: next });
    });
  }

  function execute() {
    if (!confirm || !saved || !local || working.current) return;
    setConfirm(undefined);
    if (confirm.kind === 'save') {
      const params = input();
      if (!params) return;
      return run('正在保存…', '保存失败，请检查连接设置和应用密码。', async () => {
        await checkSavedSource(saved);
        const next = await saveWebdavSyncSettings(params);
        selectSource(next);
        setListed(false);
        setSaved(next);
        setDraft(toDraft(next));
        setNotice({ text: next.enabled ? '已保存同步设置。' : '已保存设置并关闭同步，已有备份仍保留。' });
      });
    }
    if (dirty) return;
    if (confirm.kind === 'upload') {
      return run('正在创建并上传备份…', '备份未完成，请检查本地存储与连接设置。', async () => {
        const { result, maintenanceFailed } = await uploadSnapshot(saved, local);
        const uploaded = result.uploaded_files;
        const changed = new Set([...result.deleted_files, ...uploaded.map(file => file.file_name)]);
        list.update(saved, files => [...uploaded, ...files.filter(file => !changed.has(file.file_name))]);
        setSaved({ ...saved, last_upload_at: result.uploaded_at, last_upload_file_name: uploaded[0]?.file_name ?? null });
        setNotice({ text: '已上传 ' + uploaded.length + ' 份备份，清理 ' + result.deleted_files.length +
          ' 份远端过期备份。' + (maintenanceFailed ? '本机清理或备份时间更新失败，请检查。' : ''), error: maintenanceFailed });
      });
    }
    if (confirm.kind === 'delete') {
      return run('正在删除远端备份…', '无法确认删除结果，请刷新远端列表。', async () => {
        await removeBackup(saved, confirm.name);
        list.update(saved, files => files.filter(file => file.file_name !== confirm.name));
        setNotice({ text: '已删除所选远端备份，本机文件未改动。' });
      });
    }
    return run('正在恢复本机数据…', '恢复未完成，部分数据可能已经写入。请核对账号与设置。', async () => {
      const result = await importFullEnvironmentBackup(confirm.preview.json);
      setNotice({ text: '已导入 ' + result.importedAccountCount + ' 个账号' +
        (result.restoredConfig ? '并恢复配置' : '') + '。' +
        (result.warnings.length ? result.warnings.join(' ') : ''), error: result.warnings.length > 0 });
    });
  }

  return { saved, draft, local, dirty, busy, notice, confirm, change, ask, test, refresh, listed,
    preview, execute, files: list.files, listError: listed && Boolean(list.error) };
}
