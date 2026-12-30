import { invoke } from '@tauri-apps/api/core';
import type { PlatformId } from '../../types/platform';

const DEFAULT_INSTANCE_ID = '__default__';

type RestartHandler = () => Promise<void>;

const RESTART_HANDLERS: Partial<Record<PlatformId, RestartHandler>> = {
  antigravity: async () => {
    await invoke('antigravity_launch_current', { runtimeTarget: 'legacy' });
  },
  antigravity_ide: async () => {
    await invoke('antigravity_launch_current', { runtimeTarget: 'ide' });
  },
  codex: async () => {
    await invoke('codex_start_instance', { instanceId: DEFAULT_INSTANCE_ID });
  },
  claude_manager: async () => {
    await invoke('claude_start_instance', { instanceId: DEFAULT_INSTANCE_ID });
  },
  cursor: async () => {
    await invoke('cursor_launch_current');
  },
  windsurf: async () => {
    await invoke('windsurf_start_instance', { instanceId: DEFAULT_INSTANCE_ID });
  },
  kiro: async () => {
    await invoke('kiro_start_instance', { instanceId: DEFAULT_INSTANCE_ID });
  },
  zed: async () => {
    await invoke('zed_restart_default_session');
  },
  trae: async () => {
    await invoke('trae_launch_current');
  },
  trae_cn: async () => {
    await invoke('trae_launch_current', { platformId: 'trae_cn' });
  },
  qoder: async () => {
    await invoke('qoder_start_instance', { instanceId: DEFAULT_INSTANCE_ID });
  },
  // Qoder CN 无独立的默认实例启动命令，不能启动国际版代替。
  codebuddy: async () => {
    await invoke('codebuddy_launch_current');
  },
  codebuddy_cn: async () => {
    await invoke('codebuddy_cn_launch_current');
  },
  workbuddy: async () => {
    await invoke('workbuddy_start_instance', { instanceId: DEFAULT_INSTANCE_ID });
  },
  workbuddy_ai: async () => {
    await invoke('workbuddy_ai_launch_current');
  },
  zcode: async () => {
    await invoke('zcode_launch_current');
  },
  t3code: async () => {
    await invoke('t3code_launch_current');
  },
  orca: async () => {
    await invoke('orca_start_or_restart');
  },
  'github-copilot': async () => {
    await invoke('github_copilot_start_instance', { instanceId: DEFAULT_INSTANCE_ID });
  },
  grok: async () => {
    await invoke('grok_start_instance', { instanceId: DEFAULT_INSTANCE_ID });
  },
  minimaxcode: async () => {
    await invoke('minimax_code_start_instance', { instanceId: DEFAULT_INSTANCE_ID });
  },
  gemini_desktop: async () => {
    await invoke('gemini_desktop_launch');
  },
};

export function supportsClientRestart(platformId: PlatformId): boolean {
  return Boolean(RESTART_HANDLERS[platformId]);
}

export async function restartPlatformClient(platformId: PlatformId): Promise<void> {
  const handler = RESTART_HANDLERS[platformId];
  if (!handler) {
    throw new Error('当前平台暂不支持一键重启客户端。');
  }
  await handler();
}
