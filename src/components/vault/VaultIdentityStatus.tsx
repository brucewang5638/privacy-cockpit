import type { PlatformId } from '../../types/platform';
import { maskAccountLabel } from '../../utils/privacy';
import { claudeLabel, clientKeys, isFlagshipActivePlatform, type ActiveStates } from '../../services/vault/accountIdentity';
import { describeActiveAccountStatus, refreshPlatformActiveAccount } from '../../services/vault/activeAccountStore';
import type { UnifiedVaultAccount } from '../../services/vault/vaultTypes';

export function VaultIdentityStatus({ platform, items, states }: {
  platform: PlatformId | 'all';
  items: UnifiedVaultAccount[];
  states: ActiveStates;
}) {
  if (platform === 'all' || !isFlagshipActivePlatform(platform) || !items.length) return null;
  return clientKeys(platform).map(key => {
    const client = key === 'claude_code' || key === 'claude_desktop' ? key : undefined;
    const rows = client ? items.filter(row => row.claudeClient === client) : items;
    const summary = describeActiveAccountStatus(states[key], rows);
    if (!client && (summary.status === 'confirmed' || summary.status === 'not_checked')) return null;
    const isError = summary.tone === 'err';
    const account = summary.confirmedAccount;
    const tone = isError ? ' is-error' : account ? '' : summary.tone === 'warn' ? ' is-warn' : ' is-neutral';
    // 统一入口同时展示两端，避免同邮箱或加密会话让用户误以为两端一定共用授权。
    const description = account
      ? `本机配置已匹配 ${maskAccountLabel(account.label)}`
      : summary.status === 'confirmed' ? '本机账号不在当前列表中，请刷新账号。'
        : summary.status === 'unsupported' && client
          ? '暂时无法核对本机登录，请在客户端确认。' : summary.detailText;
    return (
      <div key={key} className={`dt-notice${tone}`} role={isError ? 'alert' : 'status'}>
        <span><strong>{client ? claudeLabel(client) : summary.shortLabel}</strong> · {description}</span>
        {(client || summary.status === 'read_error') && (
          <button type="button" className="dt-btn"
            aria-label={client ? `重新核对 ${claudeLabel(client)}` : '重试核对'}
            onClick={() => void refreshPlatformActiveAccount(key)}>
            {client ? '重新核对' : '重试核对'}
          </button>
        )}
      </div>
    );
  });
}
