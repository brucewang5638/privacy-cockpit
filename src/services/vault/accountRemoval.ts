import { clientLabel } from './accountIdentity';
import type { PlatformId } from '../../types/platform';
import { maskAccountLabel } from '../../utils/privacy';
import type { RecycleBinPlatform } from '../accountRecycleBinService';
import type { UnifiedVaultAccount } from './vaultTypes';

type RemovalTarget = Pick<UnifiedVaultAccount, 'id' | 'platformId' | 'active' | 'claudeClient' | 'label' | 'planBadge'>;

// 回收站入口与当前能否移除分别判断。两个 Antigravity 客户端共享账号库。
export function recycleBinFor(platform: PlatformId | 'all'): RecycleBinPlatform | null {
  if (platform === 'antigravity_ide') return 'antigravity';
  if (platform === 'codex' || platform === 'antigravity' || platform === 'gemini_desktop') return platform;
  return null;
}

export async function confirmAccountRemoval<T extends RemovalTarget>(selection: readonly T[], actions: {
  labelFor: (platform: PlatformId) => string;
  confirm: (message: string, title: string, action: string) => Promise<boolean>;
  remove: (targets: T[]) => Promise<void>;
}): Promise<string | null> {
  // 确认框打开后即使用户切换筛选，也只能操作确认过的范围。
  const targets = [...selection];
  if (!targets.length) return null;
  const first = targets[0];
  const recyclable = targets.filter(item => recycleBinFor(item.platformId)).length;
  const permanent = targets.length - recyclable;
  const single = targets.length === 1;
  const description = single
    ? [clientLabel(first, actions.labelFor(first.platformId)), maskAccountLabel(first.label), first.planBadge].filter(Boolean).join(' · ')
    : `已选 ${targets.length} 个账号，涉及 ${new Set(targets.map(t => t.platformId)).size} 个平台。`;
  const message = [
    description,
    '将从本机账号中心移除所选账号，不删除项目文件，也不会注销服务商账号。',
    targets.some(item => item.active) && '包含当前账号。客户端可能仍保持登录，继续工作前请核对账号。',
    targets.some(item => recycleBinFor(item.platformId) === 'antigravity') && 'Antigravity 和 IDE 共用账号库，两边的列表都会改变。',
    recyclable > 0 && `${recyclable} 个会移入回收站，可在清空前恢复。`,
    permanent > 0 && `${permanent} 个无法从回收站恢复。请先备份或确认能重新登录，重新登录可能无法找回备注。`,
  ].filter(Boolean).join('\n');
  const accepted = await actions.confirm(message, single ? '确认移除账号' : '确认批量移除',
    permanent ? '确认移除' : '移入回收站');
  if (!accepted) return null;
  await actions.remove(targets);
  return permanent
    ? `已移除 ${targets.length} 个账号，其中 ${permanent} 个无法从回收站恢复。`
    : `已将 ${recyclable} 个账号移入回收站，可在页面底部的回收站恢复。`;
}
