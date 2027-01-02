import { useEffect, useRef, useState } from 'react';
import { save } from '@tauri-apps/plugin-dialog';
import { invoke } from '@tauri-apps/api/core';
import { createTransport, openTransport, restoreTransport, type TransferChoice } from '../../services/selectedAccountTransfer';
import { portableAccountIO } from '../../services/portableAccountIO';
import type { UnifiedVaultAccount } from '../../services/vault/vaultTypes';
import './AccountTransferDialog.css';

type Props = { onClose: () => void } & (
  { accounts: UnifiedVaultAccount[]; file?: never } | { file: string; accounts?: never }
);
function localOnly(account: UnifiedVaultAccount) {
  return ['grok', 'gemini', 'gemini_desktop'].includes(account.platformId) || account.claudeClient === 'claude_desktop';
}

export function AccountTransferDialog({ accounts, file, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [pass, setPass] = useState('');
  const [repeat, setRepeat] = useState('');
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof openTransport>>>();
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  const choices: TransferChoice[] = accounts ?? preview ?? [];
  const unsupported = accounts?.some(localOnly);
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);

  async function submit() {
    if (lock.current || done || unsupported) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      if (accounts) {
        if (pass.trim().length < 10 || pass !== repeat) {
          setError('请使用至少 10 位的口令，两次输入需相同。');
          return;
        }
        const path = await save({ defaultPath: 'songsong-accounts-' + new Date().toISOString().slice(0, 10) + '.json',
          filters: [{ name: '松松加密迁移包', extensions: ['json'] }] });
        if (!path) return;
        const json = await createTransport(accounts, pass, await portableAccountIO());
        await invoke('save_text_file', { path, content: json });
        setDone('已导出所选账号。请在另一台电脑的「设置 → 全部配置与账号备份 → 导入备份或迁移包」中选择这个文件。');
      } else if (!preview) {
        setPreview(await openTransport(file!, pass));
      } else {
        const result = await restoreTransport(preview, await portableAccountIO());
        setDone('已核对导入身份 ' + result.imported + ' 个。请到账号中心核对授权和网络出口。' + result.warnings.join(' '));
        setPreview(undefined);
      }
      setPass('');
      setRepeat('');
    } catch {
      // 平台错误可能包含账号原文或代理地址，不直接渲染底层异常。
      setError(accounts ? '未完成导出。请检查保存位置、所选账号是否可迁移，或是否含本机保险库中的代理密码。可取消后分开导出。'
        : preview ? '无法恢复，请先检查本机账号和网络策略。' : '无法解锁，请核对口令和文件完整性。');
    } finally {
      setBusy(false);
      lock.current = false;
    }
  }
  return <dialog ref={dialog} className="dt-modal ss-transfer" aria-labelledby="transfer-heading"
    onCancel={event => { event.preventDefault(); if (!lock.current) onClose(); }}>
    <header className="dt-modal-head"><h2 className="dt-modal-title" id="transfer-heading">
      {accounts ? '导出所选账号与配置' : '导入账号迁移包'}
    </h2></header>
    <div className="dt-modal-body">
      {done ? <p role="status">{done}</p> : <>
        {choices.length > 0 && <div>
          <strong>本次涉及 {choices.length} 个账号</strong>
          <ul>{choices.map(item => <li key={item.platformId + ':' + item.id}>{item.label} · {item.platformId}</li>)}</ul>
        </div>}
        {unsupported ? <p role="alert">所选账号包含本机绑定的登录态。Claude Desktop、Grok 和 Gemini Desktop 请在新电脑重新登录。取消后请只选择可迁移的账号。</p>
          : accounts ? <p>文件含可迁移的登录凭据、账号记录、分组名称、标签、备注和网络隐私设置，可能含密码或双重验证密钥。仅交给可信设备，口令另行保管，忘记后只能重新导出。不会导出其他账号、聊天、全局设置或本机验证结果。设备绑定的授权需重新登录。</p>
          : preview ? <p>确认后将写入上述账号，按源端恢复分组归属、网络及隐私设置。会创建缺少的分组，保留其他成员。同一账号可能被合并或覆盖，部分平台会刷新额度或重新激活当前账号。不会恢复聊天或全局设置。请先备份本机，只有用原备份才能还原。仅导入可信来源的文件。</p>
          : <p>先解锁查看账号范围。确认导入前不会写入账号或配置。</p>}
        {!unsupported && !preview && <>
          <label>迁移口令<input type="password" className="dt-input" autoComplete="new-password" value={pass}
            disabled={busy} placeholder={accounts ? '至少 10 位' : '输入导出时的口令'} onChange={e => setPass(e.target.value)} /></label>
          {accounts && <label>再次输入口令<input type="password" autoComplete="new-password" className="dt-input"
            disabled={busy} value={repeat} onChange={e => setRepeat(e.target.value)} /></label>}
        </>}
        {error && <p role="alert">{error}</p>}
      </>}
    </div>
    <footer className="dt-modal-foot">
      <button className="dt-btn" type="button" disabled={busy} onClick={onClose}>{done ? '完成' : '取消'}</button>
      {!done && !unsupported && <button className="dt-btn-primary" type="button" disabled={busy} onClick={() => void submit()}>
        {busy ? '处理中…' : accounts ? '加密并导出' : preview ? '确认导入所列账号' : '解锁并预览'}
      </button>}
    </footer>
  </dialog>;
}
