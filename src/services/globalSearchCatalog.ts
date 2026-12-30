import type { PlatformId } from '../types/platform';
import { maskSensitiveValue } from '../utils/privacy';

export type GlobalSearchGroup =
  | '隐私与防护'
  | '账号与额度'
  | '数据与扩展'
  | '设置与系统'
  | '已添加账号';

export type GlobalSearchIconKind =
  | 'home'
  | 'users'
  | 'shield'
  | 'activity'
  | 'puzzle'
  | 'hard-drive'
  | 'settings'
  | 'plus'
  | 'globe'
  | 'fingerprint'
  | 'archive'
  | 'history'
  | 'flame'
  | 'download'
  | 'log'
  | 'scan'
  | 'account';

export type GlobalSearchAction =
  | { kind: 'page'; page: string; selectAgent?: PlatformId | 'all' }
  | { kind: 'privacy_tab'; tab: 'redact' | 'network' | 'fingerprint' }
  | { kind: 'privacy_support_scope' }
  | { kind: 'settings_focus'; focus: 'backup' | 'recovery' }
  | { kind: 'open_add_account' }
  | { kind: 'check_update' }
  | { kind: 'open_logs' }
  | { kind: 'account'; platformId: PlatformId; accountId: string };

export interface GlobalSearchEntry {
  id: string;
  label: string;
  group: GlobalSearchGroup;
  hint?: string;
  keywords: string[];
  iconKind: GlobalSearchIconKind;
  platformId?: PlatformId;
  action: GlobalSearchAction;
}

export interface GlobalSearchAccountInput {
  id: string;
  platformId: PlatformId;
  label: string;
  subLabel?: string;
  planBadge?: string;
  tags?: string[];
  active?: boolean;
}

export function buildGlobalSearchCatalog(input: {
  accounts: GlobalSearchAccountInput[];
  platformLabels?: Partial<Record<PlatformId, string>>;
}): GlobalSearchEntry[] {
  const privacyEntries: GlobalSearchEntry[] = [
    {
      id: 'act-redact',
      label: '发送前检查文字与报错去敏',
      group: '隐私与防护',
      hint: '主动粘贴报错、日志或代码自动脱敏',
      keywords: ['redact', 'dlp', 'secret', 'key', 'token', '检查文字', '报错', '去敏', '脱敏', '密钥', '敏感信息'],
      iconKind: 'scan',
      action: { kind: 'privacy_tab', tab: 'redact' },
    },
    {
      id: 'nav-privacy',
      label: '隐私防护总览',
      group: '隐私与防护',
      hint: '发送内容 · 文件与插件 · 数据上报 · 网络连接',
      keywords: ['privacy', 'shield', 'overview', '隐私', '防护', '隐私防护', '总览', '风险'],
      iconKind: 'shield',
      action: { kind: 'page', page: 'privacy-shield' },
    },
    {
      id: 'act-network',
      label: '网络出口与分账号代理配置',
      group: '隐私与防护',
      hint: '自定义代理 · 备用代理 · 出口 IP 核验',
      keywords: ['proxy', 'network', 'ip', 'egress', 'clash', '代理', '网络', '出口', '备用代理', '网络体检'],
      iconKind: 'globe',
      action: { kind: 'privacy_tab', tab: 'network' },
    },
    {
      id: 'act-fingerprint',
      label: '设备编号开关与重置设备 ID',
      group: '隐私与防护',
      hint: '切号自动应用独立编号 · 查看或重置 ID',
      keywords: ['fingerprint', 'device', 'machine id', 'installation id', '指纹', '设备编号', '重置id', '独立编号', 'device id'],
      iconKind: 'fingerprint',
      action: { kind: 'privacy_tab', tab: 'fingerprint' },
    },
    {
      id: 'act-file-telemetry',
      label: '敏感文件拦截与客户端遥测审查',
      group: '隐私与防护',
      hint: '检查文件访问边界与数据上报状态',
      keywords: ['file', 'deny', 'telemetry', 'hook', '文件防护', '遥测', '上报', '拦截', '权限'],
      iconKind: 'shield',
      action: { kind: 'page', page: 'privacy-shield' },
    },
    {
      id: 'act-support-scope',
      label: '查看隐私防护支持范围',
      group: '隐私与防护',
      hint: '了解各客户端已验证能力与共享边界',
      keywords: ['support', 'scope', 'boundary', '支持范围', '边界', '兼容'],
      iconKind: 'shield',
      action: { kind: 'privacy_support_scope' },
    },
  ];

  const accountEntriesCore: GlobalSearchEntry[] = [
    {
      id: 'act-add-account',
      label: '添加账号 / 扫描本机与第三方工具',
      group: '账号与额度',
      hint: '自动合并重复账号并隐藏已导入项',
      keywords: ['add', 'scan', 'import', 'discover', '添加账号', '扫描', '导入', 'cc switch', 'agy-tools'],
      iconKind: 'plus',
      action: { kind: 'open_add_account' },
    },
    {
      id: 'act-oauth-login',
      label: '浏览器 OAuth 登录或重新授权账号',
      group: '账号与额度',
      hint: '支持授权码与回调链接登录新账号',
      keywords: ['oauth', 'login', 'reauth', 'auth code', '登录', '授权', '重新授权', '授权码'],
      iconKind: 'plus',
      action: { kind: 'open_add_account' },
    },
    {
      id: 'nav-overview',
      label: '账号中心（切换账号与查看额度）',
      group: '账号与额度',
      hint: '按可用度智能排序 · 套餐等级标签',
      keywords: ['account', 'vault', 'switch', 'quota', '账号', '账号中心', '切号', '切换账号', '额度', '订阅', '刷新额度'],
      iconKind: 'users',
      action: { kind: 'page', page: 'overview', selectAgent: 'all' },
    },
    {
      id: 'act-warmup',
      label: '账号自动预热开关（5h / 7 天周期）',
      group: '账号与额度',
      hint: '后台监看额度重置自动触发计时',
      keywords: ['warmup', 'wakeup', 'reset', '预热', '自动预热', '手动预热', '重置', '周期', '计时'],
      iconKind: 'flame',
      action: { kind: 'page', page: 'overview', selectAgent: 'all' },
    },
    {
      id: 'act-recycle-bin',
      label: '打开账号回收站恢复已删账号',
      group: '账号与额度',
      hint: '位于账号中心页面底部折叠栏',
      keywords: ['recycle', 'trash', 'restore', 'deleted', '回收站', '恢复账号', '误删'],
      iconKind: 'archive',
      action: { kind: 'page', page: 'overview', selectAgent: 'all' },
    },
    {
      id: 'act-custom-provider',
      label: '添加或管理自定义 API 供应商',
      group: '账号与额度',
      hint: '配置 Base URL 与加密保存 API Key',
      keywords: ['provider', 'api key', 'deepseek', 'openrouter', 'ollama', '自定义供应商', '供应商', '接口地址'],
      iconKind: 'users',
      action: { kind: 'page', page: 'overview', selectAgent: 'all' },
    },
  ];

  const dataAndExtensionEntries: GlobalSearchEntry[] = [
    {
      id: 'act-sessions',
      label: '浏览、搜索与管理本机 AI 会话记录',
      group: '数据与扩展',
      hint: '按项目目录定位、同步与清理会话',
      keywords: ['session', 'history', 'chat', 'index', '会话', '会话记录', '聊天记录', '索引', '定位目录'],
      iconKind: 'hard-drive',
      action: { kind: 'page', page: 'data-manager', selectAgent: 'all' },
    },
    {
      id: 'act-data-clean',
      label: '磁盘空间分析与安全清理缓存 / 日志',
      group: '数据与扩展',
      hint: '区分可重建缓存与受保护数据',
      keywords: ['clean', 'cache', 'logs', 'storage', 'space', '清理', '缓存', '空间', '日志', '数据管理', '回收站'],
      iconKind: 'hard-drive',
      action: { kind: 'page', page: 'data-manager', selectAgent: 'all' },
    },
    {
      id: 'act-data-backup',
      label: '备份与迁移各 AI 客户端数据',
      group: '数据与扩展',
      hint: '数据管理中的客户端数据导出与还原',
      keywords: ['client backup', 'data transfer', '数据备份', '客户端迁移', '数据导出'],
      iconKind: 'archive',
      action: { kind: 'page', page: 'data-manager', selectAgent: 'all' },
    },
    {
      id: 'act-skills',
      label: '同步技能（Skills）到其他 AI 工具',
      group: '数据与扩展',
      hint: '多客户端共享一份技能配置',
      keywords: ['skills', 'sync', '技能', '同步技能', '同步到其他工具', '插件'],
      iconKind: 'puzzle',
      action: { kind: 'page', page: 'extensions-hub', selectAgent: 'all' },
    },
    {
      id: 'act-mcp',
      label: '管理与审查 MCP 工具服务',
      group: '数据与扩展',
      hint: '查看各工具启用与权限范围',
      keywords: ['mcp', 'tools', 'server', '工具', '服务', '扩展', '技能mcp'],
      iconKind: 'puzzle',
      action: { kind: 'page', page: 'extensions-hub', selectAgent: 'all' },
    },
    {
      id: 'nav-insights',
      label: '对象刻画（本机 Token 用量与工作习惯复盘）',
      group: '数据与扩展',
      hint: '按时段与任务查看使用趋势',
      keywords: ['insights', 'usage', 'stats', 'token', '用量', '统计', '对象刻画', '复盘', '趋势'],
      iconKind: 'activity',
      action: { kind: 'page', page: 'usage-forecast' },
    },
    {
      id: 'nav-dashboard',
      label: '返回工作台首页',
      group: '数据与扩展',
      hint: '检查文字 · 打开项目 · 添加账号快捷入口',
      keywords: ['home', 'dashboard', '首页', '工作台', '主页'],
      iconKind: 'home',
      action: { kind: 'page', page: 'dashboard' },
    },
  ];

  const settingsEntries: GlobalSearchEntry[] = [
    {
      id: 'act-backup',
      label: '全部配置与账号备份导出 / 新环境导入',
      group: '设置与系统',
      hint: '迁移全部账号与偏好设置（不含外部会话）',
      keywords: ['backup', 'export', 'import', 'migrate', '备份', '导出', '导入', '迁移', '换机', '全部配置', '新环境'],
      iconKind: 'archive',
      action: { kind: 'settings_focus', focus: 'backup' },
    },
    {
      id: 'act-recovery',
      label: '操作记录与隐私配置撤销恢复',
      group: '设置与系统',
      hint: '查看改动记录并一键回滚',
      keywords: ['recovery', 'undo', 'history', 'restore', 'rollback', '恢复', '撤销', '操作记录', '回滚'],
      iconKind: 'history',
      action: { kind: 'settings_focus', focus: 'recovery' },
    },
    {
      id: 'act-analytics-consent',
      label: '本机统计与分析授权开关',
      group: '设置与系统',
      hint: '默认关闭，开启后仅在本机分析使用记录',
      keywords: ['consent', 'analytics', 'profiling', '授权', '统计开关', '本机分析', '数据保留'],
      iconKind: 'settings',
      action: { kind: 'page', page: 'settings' },
    },
    {
      id: 'act-oauth-browser',
      label: '配置 OAuth 浏览器打开方式（默认 / 无痕）',
      group: '设置与系统',
      hint: '全局控制登录授权时如何打开浏览器',
      keywords: ['browser', 'incognito', '无痕', '无痕窗口', '默认浏览器', '打开方式'],
      iconKind: 'globe',
      action: { kind: 'page', page: 'settings' },
    },
    {
      id: 'act-app-paths',
      label: '配置客户端软件安装路径',
      group: '设置与系统',
      hint: '找不到客户端时手动指定可执行文件路径',
      keywords: ['path', 'executable', '路径', '软件路径', '安装路径', '程序路径'],
      iconKind: 'settings',
      action: { kind: 'page', page: 'settings' },
    },
    {
      id: 'act-self-data-dir',
      label: '更改应用数据目录与清理孤儿目录',
      group: '设置与系统',
      hint: '清理自身缓存、孤儿实例与 ACP 缓存',
      keywords: ['data dir', 'orphan', 'acp', '数据目录', '孤儿目录', '自身缓存', 'acp缓存'],
      iconKind: 'hard-drive',
      action: { kind: 'page', page: 'settings' },
    },
    {
      id: 'act-language',
      label: '切换界面语言（简体中文 / English）',
      group: '设置与系统',
      hint: '即时切换应用显示语言',
      keywords: ['language', 'english', 'chinese', 'zh', 'en', '语言', '中文', '英文'],
      iconKind: 'settings',
      action: { kind: 'page', page: 'settings' },
    },
    {
      id: 'act-mascot',
      label: '松松吉祥物外沿伴随与安静模式',
      group: '设置与系统',
      hint: '控制窗口外沿趴着显示与仅手动查看提示',
      keywords: ['mascot', 'squirrel', 'quiet', 'perch', '松松', '松鼠', '吉祥物', '安静模式', '外沿'],
      iconKind: 'settings',
      action: { kind: 'page', page: 'settings' },
    },
    {
      id: 'act-update',
      label: '检查软件更新与后台自动下载',
      group: '设置与系统',
      hint: '查看新版本、自动检查与静默下载开关',
      keywords: ['update', 'version', 'upgrade', '更新', '升级', '版本', '自动更新'],
      iconKind: 'download',
      action: { kind: 'check_update' },
    },
    {
      id: 'act-logs',
      label: '打开应用运行日志与诊断',
      group: '设置与系统',
      hint: '排查故障与查看操作轨迹',
      keywords: ['log', 'debug', 'diagnostic', '日志', '运行日志', '诊断', '报错'],
      iconKind: 'log',
      action: { kind: 'open_logs' },
    },
  ];

  const accountEntries: GlobalSearchEntry[] = input.accounts.map((acc) => {
    const pfLabel = input.platformLabels?.[acc.platformId] ?? acc.platformId;
    const masked = maskSensitiveValue(acc.label, true);
    const parts = [pfLabel, acc.planBadge, acc.active ? '当前使用中' : undefined].filter(Boolean);
    return {
      id: `acc-${acc.platformId}-${acc.id}`,
      label: masked,
      group: '已添加账号',
      hint: parts.join(' · '),
      keywords: [
        acc.label,
        acc.subLabel ?? '',
        acc.planBadge ?? '',
        pfLabel,
        acc.platformId,
        ...(acc.tags ?? []),
      ].filter(Boolean),
      iconKind: 'account',
      platformId: acc.platformId,
      action: { kind: 'account', platformId: acc.platformId, accountId: acc.id },
    };
  });

  return [
    ...privacyEntries,
    ...accountEntriesCore,
    ...dataAndExtensionEntries,
    ...settingsEntries,
    ...accountEntries,
  ];
}

function scoreEntry(entry: GlobalSearchEntry, q: string): number {
  const label = entry.label.toLowerCase();
  if (label === q) return 100;
  if (label.startsWith(q)) return 85;
  if (label.includes(q)) return 70;
  for (const kw of entry.keywords) {
    const norm = kw.toLowerCase();
    if (norm === q) return 65;
    if (norm.startsWith(q)) return 55;
    if (norm.includes(q)) return 45;
  }
  if ((entry.hint ?? '').toLowerCase().includes(q)) return 25;
  return 0;
}

export function searchGlobalCatalog(
  entries: GlobalSearchEntry[],
  query: string,
): GlobalSearchEntry[] {
  const q = query.trim().toLowerCase();
  if (!q) {
    return entries.filter((entry) => entry.group !== '已添加账号');
  }
  const scored: Array<{ entry: GlobalSearchEntry; score: number; idx: number }> = [];
  entries.forEach((entry, idx) => {
    const score = scoreEntry(entry, q);
    if (score > 0) scored.push({ entry, score, idx });
  });
  scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.idx - b.idx));
  return scored.map((item) => item.entry);
}
