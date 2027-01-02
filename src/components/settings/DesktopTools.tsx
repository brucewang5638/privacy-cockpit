import { invoke } from '@tauri-apps/api/core';
import { useRef, useState } from 'react';
import { issueInjectConfirmToken } from '../../services/codebuddyCnService';
import type { InjectOutcome } from '../../services/injectOutcome';

interface CliStatus {
  supported: boolean; installed: boolean; bundled: boolean; updateAvailable: boolean;
  onPath: boolean | null; canAddToPath: boolean; installPath?: string; shadowedBy?: string;
  hostReady: boolean; verificationCommand?: string;
}
interface TerminalStatus {
  profilePaths: string[]; installedProfilePaths: string[]; pointerPresent: boolean;
}
interface IdeTarget { name: string; configDir: string; pluginInstalled: boolean }

const prompts = {
  install: ['确认安装', '把随应用提供的 CLI 写入下方路径，已有同名文件会被替换。不会修改 PATH。保留原文件副本方可恢复原版本。'],
  path: ['确认添加', '将安装目录加入当前用户的 PATH，不改变系统级设置。新终端生效。可在用户环境变量或 Shell 配置中移除该目录。'],
  enable: ['确认启用', '向下列启动文件添加松松管理的代码段。新终端执行 codebuddy 时跟随工作台所选账号。不会替换账号库，可在此关闭。请先备份自定义启动文件。'],
  disable: ['确认关闭', '从下列启动文件中移除松松的跟随代码段，保留其他配置和账号。重开终端生效，之后可在此重新启用。'],
};
type Operation = keyof typeof prompts;

export function DesktopTools({ enabled }: { enabled: boolean }) {
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [cli, setCli] = useState<CliStatus>();
  const [shell, setShell] = useState<TerminalStatus>();
  const [action, setAction] = useState<Operation>();
  const [message, setMessage] = useState('');
  async function run(op?: Operation) {
    if (!enabled || lock.current || (op && op !== action)) return;
    lock.current = true;
    setBusy(true);
    setAction(undefined);
    setMessage('');
    try {
      if (!op) {
        // 检查只读。两个工具独立加载，部分不可用仍可操作另一项。
        const [a, b] = await Promise.allSettled([invoke<CliStatus>('desktop_cli_status'),
          invoke<TerminalStatus>('codebuddy_cli_terminal_follow_status')]);
        setCli(a.status === 'fulfilled' ? a.value : undefined);
        setShell(b.status === 'fulfilled' ? b.value : undefined);
        if (a.status === 'rejected' || b.status === 'rejected') setMessage('部分状态读取失败，请重新检查。');
      } else if (op === 'install' || op === 'path') {
        const next = op === 'install' ? await invoke<CliStatus>('desktop_cli_install')
          : await invoke<CliStatus>('desktop_cli_add_to_path');
        setCli(next);
        setMessage(!next.installed ? '未确认安装，请重新检查。' : op === 'install' ?
          '已安装。请在终端运行下方验证命令。' : '已提交路径更改。请打开新终端验证。');
      } else {
        const next = op === 'enable' ? await invoke<TerminalStatus>('codebuddy_cli_terminal_follow_install')
          : await invoke<TerminalStatus>('codebuddy_cli_terminal_follow_uninstall');
        setShell(next);
        const complete = op === 'enable' ? next.installedProfilePaths.length === next.profilePaths.length
          : !next.installedProfilePaths.length;
        setMessage(complete ? '已更新终端配置。请打开新终端验证。' : '部分配置未完成，请重新检查。');
      }
    } catch {
      setCli(undefined);
      setShell(undefined);
      setMessage('未确认完成，部分文件可能已经更改。请检查文件权限，再重新检查工具状态。');
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  const paths = action === 'enable' || action === 'disable' ? shell?.profilePaths : [cli?.installPath];
  const disabled = busy || !enabled || !!action;
  return <section className="dt-section">
    <div className="dt-section-head"><h2 className="dt-section-label">命令行与终端</h2></div>
    <div className="dt-group">
      <div className="dt-row">
        <div className="dt-row-info">
          <span className="dt-row-label">松松命令行工具</span>
          <span className="dt-row-desc">{!enabled ? '请在桌面应用中检查。' : !cli ? '检查本机 CLI 和 CodeBuddy 终端跟随状态。'
            : !cli.supported ? '当前系统不支持安装。' : cli.installed ?
              '已安装 · ' + (cli.onPath ? '已加入 PATH' : '请核对终端路径') : cli.bundled ? '可从应用安装' : '当前应用包未附带 CLI。'}</span>
          {cli?.verificationCommand && <code className="ss-tool-path">{cli.verificationCommand}</code>}
          {cli?.shadowedBy && <span className="dt-row-desc ss-tool-path">终端优先使用 {cli.shadowedBy}</span>}
          {cli?.installed && !cli.hostReady && <span className="dt-row-desc">桌面连接尚未就绪，请核对本机服务设置。</span>}
        </div>
        <div className="dt-row-control ss-tool-actions">
          <button type="button" className="dt-btn" disabled={disabled} onClick={() => void run()}>{busy ? '处理中…' : '检查工具'}</button>
          {cli?.supported && cli.bundled && (!cli.installed || cli.updateAvailable) &&
            <button className="dt-btn" disabled={disabled} onClick={() => setAction('install')}>{cli.installed ? '更新 CLI' : '安装 CLI'}</button>}
          {cli?.installed && cli.canAddToPath && !cli.onPath &&
            <button className="dt-btn" disabled={disabled} onClick={() => setAction('path')}>添加到 PATH</button>}
        </div>
      </div>
      {shell && <div className="dt-row">
        <div className="dt-row-info">
          <span className="dt-row-label">CodeBuddy 终端跟随</span>
          <span className="dt-row-desc">已配置 {shell.installedProfilePaths.length} / {shell.profilePaths.length} 个启动文件。
            {shell.installedProfilePaths.length > 0 && !shell.pointerPresent && '尚无可跟随的账号，请先在账号中心选择。'}</span>
        </div>
        <div className="dt-row-control ss-tool-actions">
          {shell.profilePaths.length > shell.installedProfilePaths.length &&
            <button className="dt-btn" disabled={disabled} onClick={() => setAction('enable')}>启用终端跟随</button>}
          {shell.installedProfilePaths.length > 0 &&
            <button className="dt-btn" disabled={disabled} onClick={() => setAction('disable')}>关闭终端跟随</button>}
        </div>
      </div>}
      {action && <div className="ss-set-review" role="alert">
        {prompts[action][1]}
        {paths?.map(path => <code key={path} className="ss-tool-path">{path}</code>)}
        <div className="dt-row-control">
          <button className="dt-btn" onClick={() => setAction(undefined)}>取消</button>
          <button className="dt-btn-primary" disabled={busy} onClick={() => void run(action)}>{prompts[action][0]}</button>
        </div>
      </div>}
      {message && <div role="status" className="ss-set-review">{message}</div>}
    </div>
  </section>;
}

export function JetBrainsConnection({ accountId, label }: { accountId: string; label: string }) {
  const [targets, setTargets] = useState<IdeTarget[]>([]);
  const [target, setTarget] = useState<IdeTarget>();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  async function run(selected?: IdeTarget) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setMessage('');
    setTarget(undefined);
    setTargets([]);
    try {
      if (!selected) {
        const installed = (await invoke<IdeTarget[]>('jetbrains_list_targets')).filter(row => row.pluginInstalled);
        setTargets(installed);
        if (!installed.length) setMessage('没有找到已安装 CodeBuddy 插件的 IDEA 或 PyCharm，请安装后重试。');
        return;
      }
      // 预览只读，确认时才申请一次性令牌，后端再次校验所选目录。
      const confirmToken = await issueInjectConfirmToken('jetbrains');
      const outcome = await invoke<InjectOutcome>('inject_codebuddy_cn_to_jetbrains', {
        accountId, configDir: selected.configDir, confirmToken,
      });
      if (!outcome.ok || outcome.target !== 'jetbrains' || outcome.count !== 1 ||
          outcome.written[0] !== selected.configDir) throw Error('目标未确认');
      setMessage('已写入 ' + selected.name + '，请完全退出并重启该 IDE，再核对插件账号。');
    } catch {
      setMessage(selected ? '未能确认写入，请检查插件登录状态并重新查找 IDE。' : '未能读取 IDE 列表，请重试。');
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return <section className="ss-drawer-sec">
    <h3 className="ss-drawer-title">JetBrains 的 CodeBuddy 插件</h3>
    {!target && <div className="ss-tool-actions">
      <button type="button" className="dt-btn" disabled={busy} onClick={() => void run()}>查找 IDE</button>
      {targets.map(item => <button type="button" className="dt-btn" key={item.configDir} title={item.configDir}
        onClick={() => setTarget(item)}>{'选择 ' + item.name}</button>)}
    </div>}
    {target && <div role="alert" className="ss-vault-help">
      将 {target.name} 的 CodeBuddy 登录账号改为 {label}？只写入下列配置目录，不会关闭 IDE 或更改其他 IDE。恢复需重新登录原账号。
      <code className="ss-tool-path">{target.configDir}</code>
      <div className="ss-tool-actions">
        <button className="dt-btn" onClick={() => setTarget(undefined)}>取消</button>
        <button className="dt-btn-primary" onClick={() => void run(target)}>确认写入</button>
      </div>
    </div>}
    {message && <p className="ss-vault-help" role="status">{message}</p>}
  </section>;
}
