import type { Page } from '../../types/navigation';

export type MascotQuickActionId =
  | 'check_text'
  | 'rescan'
  | 'open_accounts'
  | 'open_privacy'
  | 'add_account'
  | 'open_leak_help'
  | 'open_settings'
  | 'open_home';

export interface MascotQuickAction {
  id: MascotQuickActionId;
  label: string;
}

const GENERAL_TIPS = [
  '小技巧：在左侧树上把任意平台拖进「常用平台」，就能置顶。',
  '小技巧：按 Ctrl+K 可以快速直达任意平台、隐私项或设置。',
  '小技巧：我们不会修改 Windows MachineGuid 或物理网卡 MAC，放心用。',
  '小技巧：换电脑前去「设置」导出配置，就能保存为 JSON 备份。',
  '小技巧：不确定某个选项是什么意思？点旁边的「?」看大白话说明。',
];

const PAGE_TIPS: Partial<Record<Page, string[]>> = {
  dashboard: [
    '小技巧：贴报错给 AI 前，点「检查一段文字」可以先找出疑似密钥。',
    '小技巧：选一个项目目录，我可以帮你查敏感文件和插件权限。',
  ],
  overview: [
    '小技巧：在「账号中心」点「添加账号」，可扫描本机已有账号或配置 DeepSeek。',
    '小技巧：点刷新按钮才会逐个查最新额度，进入页面不会乱发请求。',
  ],
  'privacy-shield': [
    '小技巧：高风险项点开后会给出具体步骤，改完记得重启对应软件生效。',
    '小技巧：切换「设备编号」里的开关后，切号时会自动保持各账号独立编号。',
  ],
  'data-manager': [
    '小技巧：清理缓存默认移入系统回收站，会话记录和关键配置都会受保护。',
  ],
  'extensions-hub': [
    '小技巧：选中某个具体平台只看它自己的能力；回到全部视图可看图标分布。',
  ],
  'mcp-manager': [
    '小技巧：选中某个具体平台只看它自己的能力；回到全部视图可看图标分布。',
  ],
  'skills-manager': [
    '小技巧：选中某个具体平台只看它自己的能力；回到全部视图可看图标分布。',
  ],
};

function salutationFromPeriod(periodLabel: string): string {
  if (periodLabel === '破晓' || periodLabel === '晨光') return '早上好';
  if (periodLabel === '正午') return '中午好';
  if (periodLabel === '午后') return '下午好';
  if (periodLabel === '黄昏') return '傍晚好';
  if (periodLabel === '初夜' || periodLabel === '星夜' || periodLabel === '静夜') return '晚上好';
  return '你好';
}

export function buildMascotGreeting(periodLabel: string, page?: Page): string {
  const hello = salutationFromPeriod(periodLabel);
  switch (page) {
    case 'dashboard':
      return `嗨，${hello}！今天想先检查文字、查项目，还是管理账号？`;
    case 'privacy-shield':
      return `嗨，${hello}！我在这儿帮你盯着隐私风险，有需要随时点我。`;
    case 'data-manager':
      return `嗨，${hello}！清理前都会先让你确认并走回收站，放心看吧。`;
    case 'extensions-hub':
    case 'mcp-manager':
    case 'skills-manager':
      return `嗨，${hello}！想同步技能或工具，点条目就能看各平台状态。`;
    case 'settings':
      return `嗨，${hello}！这里可以调备份恢复，也能切换我是不是趴在窗口外沿。`;
    case 'usage-forecast':
      return `嗨，${hello}！本机统计默认关闭，开启后数据也只留在你的电脑上。`;
    default:
      return `嗨，${hello}！账号切换和额度都在这儿，随时可以叫我帮忙。`;
  }
}

export function getMascotContextActions(page?: Page): MascotQuickAction[] {
  switch (page) {
    case 'dashboard':
      return [
        { id: 'check_text', label: '检查一段文字' },
        { id: 'rescan', label: '重新检查' },
        { id: 'open_accounts', label: '去账号中心' },
      ];
    case 'privacy-shield':
      return [
        { id: 'check_text', label: '检查一段文字' },
        { id: 'open_leak_help', label: '怀疑误发了？' },
      ];
    case 'data-manager':
      return [
        { id: 'open_settings', label: '备份与恢复' },
        { id: 'open_home', label: '回工作台' },
      ];
    case 'extensions-hub':
    case 'mcp-manager':
    case 'skills-manager':
      return [
        { id: 'open_privacy', label: '查看插件风险' },
        { id: 'open_home', label: '回工作台' },
      ];
    case 'settings':
      return [
        { id: 'open_home', label: '回工作台' },
        { id: 'open_privacy', label: '去隐私防护' },
      ];
    case 'usage-forecast':
      return [
        { id: 'open_home', label: '回工作台' },
        { id: 'open_settings', label: '统计开关' },
      ];
    default:
      return [
        { id: 'add_account', label: '添加账号' },
        { id: 'open_privacy', label: '去隐私防护' },
      ];
  }
}

export function getMascotPageTip(page: Page | undefined, recent: string[]): string {
  const pool = [...(page ? PAGE_TIPS[page] ?? [] : []), ...GENERAL_TIPS];
  const fresh = pool.filter((line) => !recent.includes(line));
  const list = fresh.length > 0 ? fresh : pool;
  return list[Math.floor(Math.random() * list.length)];
}
