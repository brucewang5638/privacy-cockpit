import type { ClaudeClient } from '../../types/claude';
import { claudeLabel } from '../../services/vault/accountIdentity';

// 新增时可选客户端。重新授权必须沿用原目标，会话进行中也不能更换客户端。
export function ClaudeLoginTarget({ client, reauthorizing, locked, onChange }: {
  client: ClaudeClient;
  reauthorizing: boolean;
  locked: boolean;
  onChange: (client: ClaudeClient) => void;
}) {
  return <>
    {!reauthorizing && (
      <label className="ss-vault-field">
        <span>登录到哪个客户端</span>
        <select className="dt-input" value={client} disabled={locked}
          onChange={event => onChange(event.target.value as ClaudeClient)}>
          <option value="claude_desktop">{claudeLabel('claude_desktop')}</option>
          <option value="claude_code">{claudeLabel('claude_code')}</option>
        </select>
      </label>
    )}
    <p className="ss-vault-help">
      {client === 'claude_code'
        ? '将在终端启动官方登录，可能更改本机 Claude Code 的当前账号。取消导入不会撤销登录，切回需要原账号授权。'
        : '将打开 Claude Desktop 独立登录窗口。导入后仍需手动切换。'}
      两个客户端分别授权，项目文件保留在原处。
    </p>
  </>;
}
