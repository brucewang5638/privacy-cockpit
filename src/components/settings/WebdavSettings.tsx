import { useEffect, useRef, useState } from 'react';
import { Cloud, CloudUpload, RefreshCw, Trash2, X } from 'lucide-react';
import { getSelectionFromAutoBackupSettings, type AutoBackupSettings } from '../../services/scheduledBackupService';
import { useWebdavSync, type Confirmation } from './useWebdavSync';
import './WebdavSettings.css';

function time(value: string | null) {
  if (!value || !Number.isFinite(Date.parse(value))) return '暂无记录';
  return new Date(value).toLocaleString('zh-CN', { dateStyle: 'short', timeStyle: 'short' });
}

function scope(local: AutoBackupSettings) {
  const { includeAccounts, includeConfig } = getSelectionFromAutoBackupSettings(local);
  return includeAccounts ? (includeConfig ? '账号与配置' : '账号') : '配置';
}

const labels = { save: '确认保存', upload: '确认上传', restore: '确认恢复', delete: '删除远端文件' };

function Impact({ step, sync }: { step: Confirmation; sync: ReturnType<typeof useWebdavSync> }) {
  const { draft, local, saved } = sync;
  if (!draft || !local || !saved) return null;
  if (step.kind === 'delete') return <>
    <strong>从远端删除这份备份？</strong><code>{step.name}</code>
    <p>只删除所选远端文件，不影响本机账号或本地备份。工作台无法撤销，只有其他副本或服务器回收站可能帮助找回。</p>
  </>;
  if (step.kind === 'restore') {
    const { name, summary } = step.preview;
    return <>
      <strong>将这份备份恢复到本机？</strong><code>{name}</code>
      <p>{summary.accountCount} 个账号，涉及 {summary.platformCount} 个平台
        {summary.hasConfig && '，包含应用配置'}{summary.hasPrivacyExtras && '和隐私偏好'}。</p>
      <p>同名设置或账号信息可能被覆盖，客户端聊天文件和远端备份不变。仅恢复可信文件，操作前请先导出本机备份，恢复原状需要该副本。</p>
    </>;
  }
  if (step.kind === 'upload') return <>
    <strong>创建并上传{scope(local)}备份？</strong><code>{saved.url} · {saved.remote_dir}</code>
    <p>备份可能包含登录凭据。会创建本地副本并更新备份时间，按本机 {local.retention_days} 天、远端 {saved.retention_days} 天的规则清理过期备份。</p>
    <p>不改动当前账号和聊天文件。可删除上传的副本，已清理的备份只能从其他副本找回。</p>
  </>;
  return <>
    <strong>{draft.enabled ? '保存并启用 WebDAV 同步？' : '保存并关闭 WebDAV 同步？'}</strong>
    <code>{draft.url} · {draft.remoteDir}</code>
    {draft.enabled ? <p>上传范围为{scope(local)}，备份可能包含登录凭据，不含客户端会话。
      {local.enabled ? '下一次本机自动备份完成后会上传。' : '本机定时备份未开启，目前只能手动上传。'}
      上传时会清理超过 {draft.days} 天的远端备份，清理后需其他副本才能找回。</p>
      : <p>停止后续上传，保留已有远端文件和本机自动备份设置。</p>}
    <p>可重新修改设置。{draft.clearPassword ? '将清除本机保存的应用密码，再次连接需要重新输入。' : '已有备份不会随设置迁移。'}</p>
  </>;
}

function WebdavDialog({ close }: { close: () => void }) {
  const sync = useWebdavSync();
  const { draft, saved, local, change, busy, dirty, notice, confirm, ask } = sync;
  const dialog = useRef<HTMLDialogElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const [tab, setTab] = useState<'connection' | 'files'>('connection');
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    if (body.current) body.current.scrollTop = 0;
    if (confirm) back.current?.focus();
  }, [confirm, tab, notice]);
  const connected = saved?.has_password && saved.username.trim();
  const showFiles = tab === 'files';
  return (
    <dialog ref={dialog} className="dt-modal is-lg ss-dav" aria-label="WebDAV 同步"
      onCancel={e => { e.preventDefault(); if (!busy) { if (confirm) ask(); else close(); } }}>
      <header className="dt-modal-head">
        <h2 className="dt-modal-title">WebDAV 同步</h2>
        <button type="button" className="dt-btn-ghost dt-btn-icon" aria-label="关闭 WebDAV 同步" disabled={!!busy} onClick={close}><X size={16} /></button>
      </header>
      <div className="dt-modal-body" ref={body}>
        {!confirm && saved && draft && local && <>
          <div className="ss-dav-bar">
            <div className="dt-segmented" role="group" aria-label="WebDAV 操作">
              <button className={'dt-seg-btn' + (!showFiles ? ' is-active' : '')} aria-pressed={!showFiles}
                disabled={!!busy} onClick={() => { ask(); setTab('connection'); }}>连接设置</button>
              <button className={'dt-seg-btn' + (showFiles ? ' is-active' : '')} aria-pressed={showFiles}
                disabled={!!busy || !!dirty || !connected} onClick={() => { setTab('files'); void sync.refresh(); }}>远端备份</button>
            </div>
            <span>{!connected ? '尚未配置' : saved.enabled ? '已启用同步' : '已关闭同步'}</span>
          </div>
          {!showFiles ? <>
            <fieldset className="ss-dav-fields" disabled={!!busy}>
              <label className="ss-dav-wide">服务器地址
                <input className="dt-input" type="url" value={draft.url} spellCheck={false} autoComplete="off"
                  onChange={e => change({ url: e.target.value })} placeholder="https://dav.example.com/" />
              </label>
              <label>账号
                <input className="dt-input" autoComplete="off" value={draft.username} spellCheck={false}
                  onChange={e => change({ username: e.target.value })} />
              </label>
              <label>应用密码
                <input className="dt-input" type="password" autoComplete="new-password" value={draft.password}
                  disabled={draft.clearPassword} onChange={e => change({ password: e.target.value })}
                  placeholder={saved.has_password ? '已保存，留空沿用' : '请输入 WebDAV 应用密码'} />
              </label>
              <label>远端目录
                <input className="dt-input" value={draft.remoteDir} onChange={e => change({ remoteDir: e.target.value })} />
              </label>
              <label>远端保留天数（1–365）
                <input className="dt-input" type="number" min={1} max={365} value={draft.days} onChange={e => change({ days: e.target.value })} />
              </label>
              {saved.has_password && <label className="ss-dav-clear ss-dav-wide">
                <input type="checkbox" checked={draft.clearPassword}
                  onChange={e => change({ clearPassword: e.target.checked, password: '', ...(e.target.checked ? { enabled: false } : {}) })} />
                保存时清除本机应用密码并关闭同步
              </label>}
            </fieldset>
            <div className="ss-dav-bar">
              <div><strong>启用同步</strong><p>按本机备份范围上传{scope(local)}。{local.enabled ? '自动备份完成后同步。' : '本机自动备份未开启。'}</p></div>
              <button className="dt-switch" role="switch" aria-label="启用 WebDAV 同步" aria-checked={draft.enabled}
                disabled={!!busy || draft.clearPassword} onClick={() => change({ enabled: !draft.enabled })} />
            </div>
            <p>测试连接会访问服务器，目录不存在时会尝试创建。备份可能包含登录凭据，请使用可信的 HTTPS 服务。
              {dirty ? '保存后才能管理远端备份。' : ''}</p>
            {/^http:/.test(draft.url.trim().toLowerCase()) && <div className="dt-notice is-warn">HTTP 传输未加密，账号、应用密码和备份内容可能暴露。</div>}
          </> : <>
            <div className="ss-dav-meta">
              <strong>{saved.url} · {saved.remote_dir}</strong>
              <p>最近上传 {time(saved.last_upload_at)}　最近下载 {time(saved.last_download_at)}</p>
            </div>
            <div className="ss-dav-bar">
              <strong>远端备份（{sync.files.length}）</strong>
              <button className="dt-btn" disabled={!!busy} onClick={() => void sync.refresh()}><RefreshCw size={14} />刷新列表</button>
            </div>
            {sync.listError ? <p role="alert">无法更新列表，请检查连接后刷新。保留上次读取的结果。</p>
              : sync.listed && !sync.files.length && <p>此目录还没有工作台备份。</p>}
            {sync.files.map((file, index) => (
              <div className="ss-dav-file" key={file.file_name}>
                <div><strong>{file.file_name}</strong><p>{time(file.modified_at)} · {Math.ceil(file.size_bytes / 1024)} KB</p></div>
                <button className="dt-btn" disabled={!!busy || sync.listError} onClick={() => void sync.preview(file.file_name)}>
                  {index === 0 ? '预览最新备份' : '预览恢复'}
                </button>
                <button className="dt-btn dt-btn-icon dt-danger" disabled={!!busy || sync.listError}
                  aria-label={'删除远端备份 ' + file.file_name} onClick={() => ask({ kind: 'delete', name: file.file_name })}><Trash2 size={14} /></button>
              </div>
            ))}
          </>}
        </>}
        {confirm && <div className="ss-dav-impact"><Impact step={confirm} sync={sync} /></div>}
      </div>
      {(busy || notice) && <div className={'dt-notice ss-dav-status' + (notice?.error ? ' is-error' : ' is-info')}
        role={notice?.error ? 'alert' : 'status'}>{busy || notice?.text}</div>}
      <footer className="dt-modal-foot">
        {confirm ? <>
          <button ref={back} className="dt-btn" onClick={() => ask()}>取消</button>
          <button className={'dt-btn-primary' + (confirm.kind === 'delete' ? ' dt-danger' : '')}
            onClick={() => void sync.execute()}>{labels[confirm.kind]}</button>
        </> : <>
          <button className="dt-btn-ghost" disabled={!!busy} onClick={close}>{dirty ? '放弃更改' : '关闭'}</button>
          {draft && (!showFiles ? <>
            <button className="dt-btn" disabled={!!busy} onClick={() => void sync.test()}>测试连接</button>
            <button className="dt-btn-primary" disabled={!!busy || !dirty} onClick={() => ask({ kind: 'save' })}>保存设置</button>
          </> : <button className="dt-btn-primary" disabled={!!busy || !saved?.enabled}
            onClick={() => ask({ kind: 'upload' })}><CloudUpload size={14} />立即上传</button>)}
        </>}
      </footer>
    </dialog>
  );
}

export function WebdavSettings({ disabled }: { disabled: boolean }) {
  const [open, setOpen] = useState(false);
  return <>
    <div className="dt-row">
      <div className="dt-row-info">
        <span className="dt-row-label">WebDAV 同步</span>
        <span className="dt-row-desc">将本机备份上传到自己的服务器，或预览并恢复远端备份。</span>
      </div>
      <div className="dt-row-control">
        <button className="dt-btn" disabled={disabled} onClick={() => setOpen(true)}><Cloud size={14} />管理同步</button>
      </div>
    </div>
    {open && <WebdavDialog close={() => setOpen(false)} />}
  </>;
}
