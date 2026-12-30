'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const OUT_DIR = path.join(ROOT, 'docs', 'baselines');
fs.mkdirSync(OUT_DIR, { recursive: true });

const commit = execSync('git rev-parse --short HEAD', { cwd: ROOT, encoding: 'utf8' }).trim();
const generatedAt = new Date().toISOString();

const inspect = (label, file, cssFile) => {
  const full = path.join(ROOT, file);
  const exists = fs.existsSync(full);
  const lines = exists ? fs.readFileSync(full, 'utf8').split(/\r?\n/).length : 0;
  let cssBytes = 0;
  let cssExists = false;
  if (cssFile) {
    const cf = path.join(ROOT, cssFile);
    cssExists = fs.existsSync(cf);
    cssBytes = cssExists ? fs.statSync(cf).size : 0;
  }
  return { label, file, exists, lines, cssFile: cssFile || null, cssExists, cssBytes };
};

const mainPages = [
  inspect('工作台', 'src/pages/SongsongHomePage.tsx', 'src/pages/SongsongHomePage.css'),
  inspect('账号中心', 'src/pages/SongsongAccountVaultPage.tsx', 'src/pages/SongsongAccountVaultPage.css'),
  inspect('隐私防护', 'src/pages/PrivacyShieldPage.tsx', 'src/pages/PrivacyShieldPage.css'),
  inspect('对象刻画（使用画像）', 'src/pages/AgentProfileInsightsPage.tsx', 'src/pages/AgentProfileInsightsPage.css'),
  inspect('技能与 MCP（能力中心）', 'src/pages/ExtensionsHubPage.tsx', 'src/pages/ExtensionsHubPage.css'),
  inspect('数据管理', 'src/pages/DataManagerPage.tsx', 'src/pages/DataManagerPage.css'),
  inspect('设置', 'src/pages/SongsongSettingsPage.tsx', 'src/pages/SongsongSettingsPage.css'),
];

const keyModals = [
  inspect('添加账号 / 扫描导入弹窗', 'src/components/vault/AccountMigrationModal.tsx', null),
  inspect('账号详情抽屉', 'src/components/vault/AccountDetailDrawer.tsx', null),
  inspect('账号回收站弹窗', 'src/components/AccountRecycleBinModal.tsx', null),
  inspect('隐私变更预览弹窗', 'src/components/privacy/PrivacyChangePreview.tsx', null),
  inspect('发送前粘贴检查弹窗', 'src/components/privacy/PreSendTextChecker.tsx', null),
  inspect('泄露补救指引弹窗', 'src/components/privacy/LeakRemediationModal.tsx', null),
  inspect('全局搜索面板（Ctrl+K）', 'src/components/shell/SongsongShell.tsx', 'src/components/shell/SongsongShell.css'),
  inspect('更新通知弹窗', 'src/components/UpdateNotification.tsx', null),
];

const themeCssPath = path.join(ROOT, 'src/styles/privacy-theme.css');
const themeCss = fs.existsSync(themeCssPath) ? fs.readFileSync(themeCssPath, 'utf8') : '';
const themeVarCount = new Set([...themeCss.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g)].map((m) => m[1])).size;

const viewports = ['1015×946（窄窗对照）', '1366×768（笔记本常用）', '1440×900（桌面默认）', '1920×1080（大屏）'];
const jsonOut = {
  generatedAt,
  commit,
  themeCssBytes: Buffer.byteLength(themeCss, 'utf8'),
  themeVarCount,
  viewports,
  dpiScales: ['100%', '125%'],
  themes: ['dark', 'light'],
  visualDemoQuery: '?privacyVisualDemo=1',
  mainPages,
  keyModals,
  liveScreenshotsCaptured: false,
};

fs.writeFileSync(path.join(OUT_DIR, 'visual-baseline.json'), JSON.stringify(jsonOut, null, 2) + '\n');

const kb = (b) => (b ? `${(b / 1024).toFixed(1)} KB` : '共用样式');
const md = [
  '# 七个主页面与关键弹窗视觉基线清单',
  '',
  `- 生成时间：\`${generatedAt}\``,
  `- Git Commit：\`${commit}\``,
  '- 采集命令：`node scripts/baselines/collect_visual_baseline.cjs`',
  `- 全局主题文件：\`src/styles/privacy-theme.css\`（${kb(jsonOut.themeCssBytes)}，${themeVarCount} 个 CSS 自定义变量）`,
  '- 浏览器视觉演示入口：`?privacyVisualDemo=1`（**注意：演示数据不代表桌面端真实数据实测**）',
  '- 桌面原生窗口截图状态：**待桌面端实机采集**',
  '',
  '## 一、七个主页面基线',
  '',
  '| 页面 | 源码 | 行数 | 专属 CSS | CSS 大小 | 截图状态 |',
  '|---|---|---:|---|---:|---|',
  ...mainPages.map((p) => `| ${p.label} | \`${p.file}\` | ${p.lines} | ${p.cssFile ? `\`${p.cssFile}\`` : '无'} | ${kb(p.cssBytes)} | 待实机截图 |`),
  '',
  '## 二、关键弹窗与抽屉基线',
  '',
  '| 组件 | 源码 | 行数 | 专属 CSS | 截图状态 |',
  '|---|---|---:|---|---|',
  ...keyModals.map((m) => `| ${m.label} | \`${m.file}\` | ${m.lines} | ${m.cssFile ? `\`${m.cssFile}\`` : '共用样式'} | 待实机截图 |`),
  '',
  '## 三、后续桌面实机截图验收矩阵（P2/P4）',
  '',
  `- 视口尺寸：${viewports.map((v) => `\`${v}\``).join('、')}`,
  '- DPI 缩放：`100%`、`125%`',
  '- 主题：`dark`、`light`',
  '- 跨平台一致性：Windows 与 macOS 默认 UI 必须保持一致（参照 `docs/ui-design-guidelines.md`）',
  '- 重点状态：空态、加载中、读取失败、历史缓存、高风险提醒、未验证平台灰色标识、600px 高度弹窗可滚动',
  '',
].join('\n');

fs.writeFileSync(path.join(OUT_DIR, 'visual-baseline.md'), md);
console.log('Wrote visual-baseline.{md,json}');
