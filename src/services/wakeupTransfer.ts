import type { CodexWakeupModelPreset, CodexWakeupTask, CodexWakeupState } from '../types/codexWakeup';
import type { AntigravityWakeupState } from './antigravityWakeupStateService';
import type { DataTransferAccountRef } from './dataTransferService';

type MapIds = (platform: 'antigravity' | 'codex', ids?: string[]) => DataTransferAccountRef[];
type ResolveRefs = (refs?: DataTransferAccountRef[]) => { ids: string[]; unresolved: number };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

type GenericRecord = Record<string, unknown>;
type WakeupTaskRecord = GenericRecord & { enabled?: boolean; schedule?: GenericRecord };

export interface ExportedAntigravityWakeupState {
  enabled: boolean;
  tasks: WakeupTaskRecord[];
}

interface ExportedCodexWakeupTask extends Omit<CodexWakeupTask, 'account_ids'> {
  account_refs: DataTransferAccountRef[];
}

export interface ExportedCodexWakeupState {
  enabled: boolean;
  tasks: ExportedCodexWakeupTask[];
  model_presets: CodexWakeupModelPreset[];
  runtime: {
    codex_cli_path?: string;
    node_path?: string;
  };
}

export function exportAntigravityWakeupState(
  rawState: AntigravityWakeupState,
  mapAccountIdsToRefs: MapIds,
): ExportedAntigravityWakeupState {
  return {
    enabled: rawState.enabled,
    tasks: rawState.tasks.map(({ executionMode, confirmTimeoutMinutes, ...task }) => {
      const rawSchedule: GenericRecord = { ...task.schedule };
      const nextTask: WakeupTaskRecord = {
        ...task,
        schedule: rawSchedule,
        execution_mode: executionMode ?? task.execution_mode,
        confirm_timeout_minutes: confirmTimeoutMinutes ?? task.confirm_timeout_minutes,
      };
      const refs = mapAccountIdsToRefs(
        'antigravity',
        Array.isArray(rawSchedule.selectedAccounts)
          ? (rawSchedule.selectedAccounts as string[])
          : undefined,
      );
      delete rawSchedule.selectedAccounts;
      rawSchedule.selectedAccountRefs = refs;
      nextTask.schedule = rawSchedule;
      return nextTask;
    }),
  };
}

export function importAntigravityWakeupState(
  state: ExportedAntigravityWakeupState,
  resolveAccountRefsToIds: ResolveRefs,
): { state: ExportedAntigravityWakeupState; unresolved: number; disabledTasks: number } {
  let unresolved = 0;
  let disabledTasks = 0;

  const tasks = state.tasks.map((task) => {
    const nextTask: WakeupTaskRecord = { ...task };
    const rawSchedule = isRecord(task.schedule) ? { ...task.schedule } : {};
    const resolved = resolveAccountRefsToIds(
      Array.isArray(rawSchedule.selectedAccountRefs)
        ? (rawSchedule.selectedAccountRefs as DataTransferAccountRef[])
        : undefined,
    );
    unresolved += resolved.unresolved;
    delete rawSchedule.selectedAccountRefs;
    rawSchedule.selectedAccounts = resolved.ids;
    nextTask.schedule = rawSchedule;
    if (resolved.ids.length === 0 && task.enabled === true) {
      nextTask.enabled = false;
      disabledTasks += 1;
    }
    return nextTask;
  });

  return {
    state: {
      enabled: state.enabled,
      tasks,
    },
    unresolved,
    disabledTasks,
  };
}

export function exportCodexWakeupState(
  state: CodexWakeupState,
  mapAccountIdsToRefs: MapIds,
  runtime: { codex_cli_path?: string; node_path?: string },
): ExportedCodexWakeupState {
  return {
    enabled: state.enabled,
    model_presets: state.model_presets,
    runtime,
    // 只携带可重新匹配的账号引用。错峰进度绑定旧账号 ID，不能跨机器复制。
    tasks: state.tasks.map(({ account_ids, stagger_progress: _progress, ...task }) => ({
      ...task,
      account_refs: mapAccountIdsToRefs('codex', account_ids),
    })),
  };
}

export function importCodexWakeupState(
  state: ExportedCodexWakeupState,
  resolveAccountRefsToIds: ResolveRefs,
): {
  state: {
    enabled: boolean;
    tasks: CodexWakeupTask[];
    model_presets: CodexWakeupModelPreset[];
  };
  hasLocalPaths: boolean;
  unresolved: number;
  disabledTasks: number;
} {
  let unresolved = 0;
  let disabledTasks = 0;

  const tasks = state.tasks.map((task) => {
    const resolved = resolveAccountRefsToIds(task.account_refs);
    unresolved += resolved.unresolved;
    const restoredTask: CodexWakeupTask = {
      ...task,
      account_ids: resolved.ids,
    };
    delete (restoredTask as unknown as Record<string, unknown>).account_refs;
    delete restoredTask.stagger_progress;
    if (resolved.ids.length === 0 && !restoredTask.use_api_service_pool && restoredTask.enabled) {
      restoredTask.enabled = false;
      disabledTasks += 1;
    }
    return restoredTask;
  });

  return {
    state: {
      enabled: state.enabled,
      tasks,
      model_presets: state.model_presets,
    },
    // 备份内的程序路径只用于提醒，禁止探测或运行备份指定的程序。
    hasLocalPaths: [state.runtime?.codex_cli_path, state.runtime?.node_path]
      .some(value => typeof value === 'string' && value.trim().length > 0),
    unresolved,
    disabledTasks,
  };
}
