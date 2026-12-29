import type { PlatformId } from '../types/platform';

export interface AgentPrivacyProfile {
  platformId: PlatformId;
  name: string;
  configPath: string;
  telemetryKey: string;
  telemetryTip: string;
  ignoreFile: string;
  rulesFile: string;
  idMatcher: string;
  socks5Supported: boolean;
  specialNote: string;
}

const PROFILES: Partial<Record<PlatformId, Omit<AgentPrivacyProfile, 'platformId'>>> = {
  codex: {
    name: 'Codex',
    configPath: '~/.codex/config.toml',
    telemetryKey: 'analytics.enabled = false + otel.exporter = "none"',
    telemetryTip: '仅关闭 analytics.enabled 后显式 OTLP 导出仍可能运行，必须同步关闭 otel.exporter。',
    ignoreFile: '.codexignore',
    rulesFile: 'AGENTS.md',
    idMatcher: 'codex',
    socks5Supported: true,
    specialNote: '官方支持 UserPromptSubmit Hook 与文件权限拒绝策略；当前后端尚未接入 Hook 运行时拦截。',
  },
  claude_manager: {
    name: 'Claude Code',
    configPath: '~/.claude/settings.json',
    telemetryKey: 'DISABLE_TELEMETRY=1',
    telemetryTip: '仅修改官方用户配置 ~/.claude/settings.json，避免直接改写内部状态文件。',
    ignoreFile: '.claudeignore',
    rulesFile: 'CLAUDE.md',
    idMatcher: 'claude',
    socks5Supported: false,
    specialNote: 'Claude Code 官方不支持 SOCKS 代理，仅支持 HTTP/HTTPS 代理；且提交前 Hook 仅可阻止、不可改写原文。',
  },
  antigravity: {
    name: 'Antigravity',
    configPath: '~/.antigravity/settings.json',
    telemetryKey: 'telemetry.telemetryLevel = "off"',
    telemetryTip: '客户端真实配置适配待第二阶段接入。',
    ignoreFile: '.gitignore',
    rulesFile: 'AGENTS.md',
    idMatcher: 'antigravity',
    socks5Supported: true,
    specialNote: '若需按账号管理独立出口策略，请在「网络出站保护」中为该账号明确选择「独立出口」或「普通模式」。',
  },
  cursor: {
    name: 'Cursor',
    configPath: '%APPDATA%\\Cursor\\User\\settings.json',
    telemetryKey: 'privacyMode = true',
    telemetryTip: '注意：Cursor 官方 Privacy Mode 不能解释为“数据完全不离开本机”。',
    ignoreFile: '.cursorignore',
    rulesFile: '.cursorrules',
    idMatcher: 'cursor',
    socks5Supported: true,
    specialNote: '.cursorignore 无法覆盖全部终端命令与 MCP 工具访问，不可将其当作硬安全边界。',
  },
  'github-copilot': {
    name: 'GitHub Copilot',
    configPath: '%APPDATA%\\Code\\User\\settings.json',
    telemetryKey: 'telemetry.telemetryLevel = "off"',
    telemetryTip: '关闭 VS Code 与 Copilot 扩展的远程遥测统计。',
    ignoreFile: '.copilotignore',
    rulesFile: '.github/copilot-instructions.md',
    idMatcher: 'copilot',
    socks5Supported: true,
    specialNote: 'Copilot 官方明确说明内容排除功能并非文件系统安全边界；同时留意 VS Code 复用已有进程环境变量。',
  },
  windsurf: {
    name: 'Windsurf',
    configPath: '%APPDATA%\\Windsurf\\User\\settings.json',
    telemetryKey: 'windsurf.telemetry = false',
    telemetryTip: '客户端真实配置适配待第二阶段接入。',
    ignoreFile: '.codeiumignore',
    rulesFile: '.windsurfrules',
    idMatcher: 'windsurf',
    socks5Supported: true,
    specialNote: 'Markdown 规则仅属 L1 行为引导，不等同于硬访问控制。',
  },
  trae: {
    name: 'Trae',
    configPath: '%APPDATA%\\Trae\\User\\settings.json',
    telemetryKey: 'telemetry.telemetryLevel = "off"',
    telemetryTip: '客户端真实配置适配待第二阶段接入。',
    ignoreFile: '.traeignore',
    rulesFile: '.trae/rules/privacy.md',
    idMatcher: 'trae',
    socks5Supported: true,
    specialNote: '可在「网络出站保护」按账号管理出口策略。',
  },
};

export function getAgentPrivacyProfile(platformId: PlatformId, fallbackName?: string): AgentPrivacyProfile {
  const found = PROFILES[platformId];
  if (found) return { platformId, ...found };
  const label = fallbackName || platformId;
  return {
    platformId,
    name: label,
    configPath: `~/.${platformId}/config.json`,
    telemetryKey: 'DO_NOT_TRACK=1',
    telemetryTip: `${label} 尚未实现专属配置写入，仅继承全局环境变量与引导规则。`,
    ignoreFile: '.codexignore',
    rulesFile: 'AGENTS.md',
    idMatcher: platformId.toLowerCase(),
    socks5Supported: true,
    specialNote: `${label} 尚未接入真实后端适配，请勿将其视为已生效防护。`,
  };
}

export const DEMO_AGENT_ACCOUNTS: Array<{
  platformId: PlatformId;
  id: string;
  label: string;
  quotaPct: number;
  tag: '主力稳态' | '高活高频' | '配额告急' | '建议加固' | '闲置备用';
  weeklySeries: number[];
  hourHabits: [number, number, number, number];
}> = [
  { platformId: 'codex', id: 'demo-codex-1', label: 'codex-主力号', quotaPct: 86, tag: '高活高频', weeklySeries: [42, 58, 65, 61, 79, 86, 74], hourHabits: [18, 36, 28, 44] },
  { platformId: 'codex', id: 'demo-codex-2', label: 'codex-备份号', quotaPct: 92, tag: '闲置备用', weeklySeries: [6, 9, 8, 12, 10, 7, 11], hourHabits: [4, 8, 6, 5] },
  { platformId: 'claude_manager', id: 'demo-claude-1', label: 'claude-工作台', quotaPct: 72, tag: '主力稳态', weeklySeries: [34, 49, 53, 62, 68, 72, 66], hourHabits: [24, 42, 31, 18] },
  { platformId: 'claude_manager', id: 'demo-claude-2', label: 'claude-写作号', quotaPct: 58, tag: '建议加固', weeklySeries: [14, 19, 22, 17, 25, 21, 19], hourHabits: [12, 16, 26, 20] },
  { platformId: 'antigravity', id: 'demo-ag-1', label: 'antigravity-日常', quotaPct: 91, tag: '主力稳态', weeklySeries: [25, 31, 44, 40, 52, 58, 49], hourHabits: [20, 28, 34, 38] },
  { platformId: 'cursor', id: 'demo-cursor-1', label: 'cursor-冲刺号', quotaPct: 24, tag: '配额告急', weeklySeries: [20, 28, 22, 35, 39, 31, 29], hourHabits: [10, 22, 35, 42] },
  { platformId: 'github-copilot', id: 'demo-cp-1', label: 'copilot-开发号', quotaPct: 76, tag: '主力稳态', weeklySeries: [12, 18, 16, 22, 19, 25, 20], hourHabits: [14, 32, 22, 10] },
  { platformId: 'windsurf', id: 'demo-ws-1', label: 'windsurf-体验', quotaPct: 55, tag: '建议加固', weeklySeries: [8, 12, 10, 14, 15, 11, 13], hourHabits: [6, 14, 18, 12] },
  { platformId: 'trae', id: 'demo-trae-1', label: 'trae-日常号', quotaPct: 81, tag: '主力稳态', weeklySeries: [10, 14, 16, 12, 18, 15, 14], hourHabits: [8, 20, 16, 12] },
];
