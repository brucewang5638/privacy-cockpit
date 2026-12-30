# 七个主页面与关键弹窗视觉基线清单

- 生成时间：`2026-12-30T13:37:06.991Z`
- Git Commit：`943175e`
- 采集命令：`node scripts/baselines/collect_visual_baseline.cjs`
- 全局主题文件：`src/styles/privacy-theme.css`（46.9 KB，119 个 CSS 自定义变量）
- 浏览器视觉演示入口：`?privacyVisualDemo=1`（**注意：演示数据不代表桌面端真实数据实测**）
- 桌面原生窗口截图状态：**待桌面端实机采集**

## 一、七个主页面基线

| 页面 | 源码 | 行数 | 专属 CSS | CSS 大小 | 截图状态 |
|---|---|---:|---|---:|---|
| 工作台 | `src/pages/SongsongHomePage.tsx` | 447 | `src/pages/SongsongHomePage.css` | 3.5 KB | 待实机截图 |
| 账号中心 | `src/pages/SongsongAccountVaultPage.tsx` | 1656 | `src/pages/SongsongAccountVaultPage.css` | 33.5 KB | 待实机截图 |
| 隐私防护 | `src/pages/PrivacyShieldPage.tsx` | 735 | `src/pages/PrivacyShieldPage.css` | 30.9 KB | 待实机截图 |
| 对象刻画（使用画像） | `src/pages/AgentProfileInsightsPage.tsx` | 655 | `src/pages/AgentProfileInsightsPage.css` | 42.8 KB | 待实机截图 |
| 技能与 MCP（能力中心） | `src/pages/ExtensionsHubPage.tsx` | 1388 | `src/pages/ExtensionsHubPage.css` | 20.9 KB | 待实机截图 |
| 数据管理 | `src/pages/DataManagerPage.tsx` | 1425 | `src/pages/DataManagerPage.css` | 13.7 KB | 待实机截图 |
| 设置 | `src/pages/SongsongSettingsPage.tsx` | 1344 | `src/pages/SongsongSettingsPage.css` | 0.9 KB | 待实机截图 |

## 二、关键弹窗与抽屉基线

| 组件 | 源码 | 行数 | 专属 CSS | 截图状态 |
|---|---|---:|---|---|
| 添加账号 / 扫描导入弹窗 | `src/components/vault/AccountMigrationModal.tsx` | 1872 | 共用样式 | 待实机截图 |
| 账号详情抽屉 | `src/components/vault/AccountDetailDrawer.tsx` | 500 | 共用样式 | 待实机截图 |
| 账号回收站弹窗 | `src/components/AccountRecycleBinModal.tsx` | 266 | 共用样式 | 待实机截图 |
| 隐私变更预览弹窗 | `src/components/privacy/PrivacyChangePreview.tsx` | 248 | 共用样式 | 待实机截图 |
| 发送前粘贴检查弹窗 | `src/components/privacy/PreSendTextChecker.tsx` | 330 | 共用样式 | 待实机截图 |
| 泄露补救指引弹窗 | `src/components/privacy/LeakRemediationModal.tsx` | 278 | 共用样式 | 待实机截图 |
| 全局搜索面板（Ctrl+K） | `src/components/shell/SongsongShell.tsx` | 1154 | `src/components/shell/SongsongShell.css` | 待实机截图 |
| 更新通知弹窗 | `src/components/UpdateNotification.tsx` | 422 | 共用样式 | 待实机截图 |

## 三、后续桌面实机截图验收矩阵（P2/P4）

- 视口尺寸：`1015×946（窄窗对照）`、`1366×768（笔记本常用）`、`1440×900（桌面默认）`、`1920×1080（大屏）`
- DPI 缩放：`100%`、`125%`
- 主题：`dark`、`light`
- 跨平台一致性：Windows 与 macOS 默认 UI 必须保持一致（参照 `docs/ui-design-guidelines.md`）
- 重点状态：空态、加载中、读取失败、历史缓存、高风险提醒、未验证平台灰色标识、600px 高度弹窗可滚动
