import type { PlatformId } from '../types/platform';
import {
  assignAccountsToPlatformGroup, createPlatformGroup, getPlatformGroups,
  invalidatePlatformGroupCache, removeAccountsFromPlatformGroup,
} from './platformGroupService';

async function readGroups(platform: PlatformId) {
  invalidatePlatformGroupCache(platform);
  return getPlatformGroups(platform);
}

export async function groupsFor(platform: PlatformId, id: string) {
  return (await readGroups(platform)).filter(group => group.accountIds.includes(id)).map(group => group.name);
}

export async function restoreGroups(platform: PlatformId, id: string, names: string[]) {
  const groups = await readGroups(platform);
  const wanted = new Set(names);
  // 跨机组 ID 不稳定。先消除同名歧义，再使用带版本校验的分组服务逐个变更目标账号。
  for (const name of wanted) {
    if (groups.filter(group => group.name === name).length > 1) throw Error('存在同名分组');
  }
  for (const name of wanted) {
    const group = groups.find(entry => entry.name === name) ?? await createPlatformGroup(platform, name);
    if (!group.accountIds.includes(id) && !await assignAccountsToPlatformGroup(platform, group.id, [id])) {
      throw Error('目标分组已变更');
    }
  }
  // 新分组添加完成后才移除该账号的旧归属，保留每个分组及其他成员。
  for (const group of groups) {
    if (group.accountIds.includes(id) && !wanted.has(group.name)) {
      await removeAccountsFromPlatformGroup(platform, group.id, [id]);
    }
  }
  const actual = await groupsFor(platform, id);
  if (actual.length !== wanted.size || actual.some(name => !wanted.has(name))) throw Error('分组复核未通过');
}
