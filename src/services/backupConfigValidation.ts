import type { DataTransferConfigBundle } from './dataTransferService';
import { validateDurableUiSettings } from '../utils/durableUiSettings';

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function rows(value: unknown): value is Record<string, unknown>[] {
  return Array.isArray(value) && value.every(record);
}

function textMap(value: unknown) {
  return record(value) && Object.values(value).every(item => typeof item === 'string');
}

function reference(value: unknown) {
  return record(value) && typeof value.platform === 'string'
    && value.platform.length > 0 && !(value.platform in Object.prototype);
}

function references(value: unknown) {
  return Array.isArray(value) && value.every(reference);
}

function groups(value: unknown) {
  return rows(value) && value.every(group => typeof group.id === 'string'
    && typeof group.name === 'string' && references(group.accountRefs));
}

function binding(value: unknown) {
  return record(value) && (value.bindAccountRef == null || reference(value.bindAccountRef));
}

function store(value: unknown) {
  return record(value) && binding(value.defaultSettings)
    && rows(value.instances) && value.instances.every(item => binding(item)
      && typeof item.id === 'string' && typeof item.name === 'string'
      && typeof item.userDataDir === 'string' && typeof item.createdAt === 'number');
}

// 缺失的集合不能当作空集合写回。仅校验导出协议，账号能否匹配须等本次导入完成再判断。
export function validateBackupConfig(value: unknown): asserts value is DataTransferConfigBundle {
  if (!record(value)) throw new Error('备份缺少配置内容。');
  const { user_config: user, group_settings: group, antigravity_wakeup: ag, codex_wakeup: codex } = value;
  if (!record(user) || !references(user.auto_switch_selected_account_refs)
    || !references(user.codex_auto_switch_selected_account_refs)
    || !record(group) || !textMap(group.groupMappings) || !textMap(group.groupNames)
    || !Array.isArray(group.groupOrder) || !group.groupOrder.every(id => typeof id === 'string')
    || !groups(value.account_groups) || !groups(value.codex_account_groups)
    || (value.platform_account_groups !== undefined && (!record(value.platform_account_groups)
      || !Object.values(value.platform_account_groups).every(groups)))
    || !rows(value.codex_model_providers)
    || !record(value.instance_stores) || !Object.values(value.instance_stores).every(store)
    || !record(value.current_account_refresh_minutes)
    || !Object.values(value.current_account_refresh_minutes).every(minutes => typeof minutes === 'number')) {
    throw new Error('备份中的账号关联、分组或应用配置不完整。');
  }
  if (!record(ag) || typeof ag.enabled !== 'boolean' || !rows(ag.tasks)
    || !ag.tasks.every(task => record(task.schedule) && references(task.schedule.selectedAccountRefs))
    || !record(codex) || typeof codex.enabled !== 'boolean' || !rows(codex.tasks)
    || !codex.tasks.every(task => references(task.account_refs)) || !rows(codex.model_presets)) {
    throw new Error('备份中的预热配置不完整。');
  }
  if (value.ui_preferences !== undefined) {
    if (!record(value.ui_preferences)) throw new Error('备份中的界面配置无效。');
    validateDurableUiSettings(value.ui_preferences);
  }
}
