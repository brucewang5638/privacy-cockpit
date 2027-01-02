import { updateTagsReal, updateNoteReal } from './songsongVaultService';
import { updateClaudeAccountNote } from './claudeService';
import { exportPortableAccount, importPortableAccount } from './accountTransferService';
import { useAccountPrivacyStore, makeAccountPrivacyKey } from '../stores/privacy/useAccountPrivacyStore';
import { restoreAccountPolicy } from './accountPolicyRestore';
import { listAccountEgressPolicies } from './privacyShieldService';
import { groupsFor, restoreGroups } from './portableAccountGroups';
import type { TransferIO } from './selectedAccountTransfer';

// 只复制账号策略，出口实测结果和设备验证证据不能沿用到另一台电脑。
export async function portableAccountIO(): Promise<TransferIO> {
  const records = await listAccountEgressPolicies();
  return {
    groupsFor, restoreGroups,
    exportOne: exportPortableAccount,
    importOne: importPortableAccount,
    settingsFor({ platformId, id }) {
      const profile = useAccountPrivacyStore.getState().profiles[makeAccountPrivacyKey(platformId, id)];
      const record = records.find(row => row.platformId === platformId && row.accountId === id);
      if (record?.hasCredentials) throw Error('代理密码仅保存在本机，请先单独配置该账号的网络出口。');
      return {
        networkPolicy: (record?.networkPolicy ?? profile?.networkPolicy) === 'dedicated_egress' ? 'dedicated_egress' : 'standard',
        useCustomProxy: record?.useCustomProxy ?? profile?.useCustomProxy ?? false,
        proxyUrl: record?.proxyHostUrl ?? profile?.proxyUrl ?? '',
        telemetryBlocked: profile?.telemetryBlocked ?? true,
      };
    },
    async restoreMetadata(platform, id, metadata) {
      // 部分平台导入只重建登录态，按新 ID 恢复可编辑字段，不向其他账号广播。
      await updateTagsReal(platform, id, metadata.tags);
      if (platform === 'codex' || platform === 'antigravity' || platform === 'antigravity_ide') {
        await updateNoteReal(platform, id, metadata.note);
      } else if (platform === 'claude_manager') {
        await updateClaudeAccountNote(id, metadata.note);
      } else if (metadata.note) {
        throw Error('该平台不支持单独写回备注。');
      }
    },
    restoreSettings: restoreAccountPolicy,
  };
}
