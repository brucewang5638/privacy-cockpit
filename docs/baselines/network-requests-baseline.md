# 实际网络请求与定时器审计基线

- 生成时间：`2026-12-30T13:37:04.531Z`
- Git Commit：`943175e`
- 采集命令：`node scripts/baselines/audit_network_endpoints.cjs`
- 说明：本文档为**静态源码审计基线**，不等同于真实桌面端运行时抓包验证。

## 一、P0-a / P3 移除广告、赞助、彩蛋与旧入口的影响核查

| 影响域 | 结论 | 源码依据 |
|---|---|---|
| 自动更新 (Auto Updater) | **无影响** | `src/App.tsx:2399` 已直接使用本地 `openAutomaticUpdatePrompt(update.version, "popup")`，不依赖 `remoteConfig.updatePromptMode`。 |
| 缓存线路加载 (Cached Relay Routes) | **无主动加载** | `App.tsx` 移除了 `fetchRemoteConfigState`，不再启动时触发 `remote_config_cached_routes` / `sponsor-routes-updated`；用户现有本地代理/自定义供应商配置不受影响。 |
| Codex OAuth App Version | **使用安全默认值** | `src-tauri/src/modules/remote_config.rs` 仍保留 `DEFAULT_CODEX_OAUTH_APP_VERSION = "26.820.60940"` 与本地缓存回退；`SettingsCodexPlatformPanel.tsx` / `QuickSettingsPopover.tsx` 仅只读 store 默认值。 |
| 账号刷新 (Account Refresh) | **无影响** | 不再因 `sponsor-routes-updated` 事件在后台额外触发 `codex/claude fetchAccounts()`；手动刷新与切号刷新链路完整保留。 |
| P3 历史功能清理 | **已下线入口** | 已从 `App.tsx` 移除 `Breakout` 彩蛋、`useEasterEggTrigger`、`InterfaceLayoutDialog`；已从 `SettingsAppearancePanel.tsx` 移除 `topRightAdVisible` 开关；已从 `tray.rs` 移除旧版 `SHOW_FLOATING_CARD` 菜单项并将主窗口恢复/导航/退出解耦至独立 `main_window_lifecycle.rs`。 |
| 保留红线 | **完整保留** | 保留 `cockpit-cli`、`cockpit-core`、`privacy-cockpit-core`、Claude 登录所需 Electron 依赖、全部 20+ 平台后端适配、`SessionNavigator` 及正式 `MascotPerch`。 |
| 残留旧页面引用 | **需知情** | 未删旧页面仍静态引用上述 store（详见下方清单），但 Rust `remote_config.rs` 已断开上游 feed；真机抓包尚未实测。 |

## 二、按用户场景梳理的网络行为

### 启动 (Startup)

- 验证状态：静态审计完成；需桌面端抓包复核
- 自动更新检查（Tauri updater / GitHub Releases，受更新提醒偏好控制）
- 【已于 P0-a 移除】`App.tsx` 启动时的 `fetchTopRightAdState()` / `fetchSponsorModuleState()` / `fetchRemoteConfigState(true)`
- 本机状态只读读取（账号列表、本机设备编号档案、隐私配置检查 — 无外网请求）

### 空闲 (Idle)

- 验证状态：静态审计完成；需空闲抓包复核
- 自动预热监控（`useAutoWarmupMonitor.ts`）：仅在用户显式开启「自动预热」开关且检测到周期重置时发送短请求
- 【已于 P0-a 移除】`App.tsx` 每 10 分钟 `setInterval` 轮询广告/赞助状态及每小时远端配置刷新
- 注意：若打开已废弃的旧悬浮窗 `FloatingCardWindow.tsx`，其内部仍残留 `fetchRemoteConfigState` 调用（留待 P3 下线）

### 切号 (Account Switch)

- 验证状态：静态审计完成；需真实客户端切号验证
- 切换目标平台账号并写入本机认证/配置；Codex 切号后回读本机 OAuth 身份确认
- 若开启设备编号联动：仅读写本机文件并复核 `LocalConfigStatus`（纯本地，无外网请求）

### 额度刷新 (Quota Refresh)

- 验证状态：静态审计完成；需逐平台实测
- 仅用户主动点击刷新（或显式预热/单号刷新）时请求对应官方/本地 CLI 接口（Codex / Claude / Antigravity 等）
- Antigravity 默认不走高风险 Token 直查（已移除 UI 入口并禁用 `direct_quota`）

### 隐私诊断 (Privacy Diagnostics)

- 验证状态：静态审计完成；需逐项确认触发提示
- 默认本地只读检查（Hook 健康、文件规则、MCP 配置、设备编号核对）不发送外网流量
- 仅在用户主动触发「测出口 IP / DNS 检测」时访问外部探测地址（如 `ipify` / `ifconfig.me` / DoH）

## 三、仍残留引用旧 store 的源码位置（共 31 处，留待 P3 审计清理）

- `src/components/apiKeyFun/RelayRouteSelect.tsx:5: import { useRemoteConfigStore } from '../../stores/useRemoteConfigStore';`
- `src/components/apiKeyFun/RelayRouteSelect.tsx:18: useRemoteConfigStore(state => state.state.relayRoutes?.revision);`
- `src/components/codex/CodexModelProviderManager.tsx:102: import { useSponsorStore } from "../../stores/useSponsorStore";`
- `src/components/codex/CodexModelProviderManager.tsx:519: const sponsorModule = useSponsorStore((state) => state.state.sponsorModule);`
- `src/components/codex/CodexModelProviderManager.tsx:520: const fetchSponsorState = useSponsorStore((state) => state.fetchState);`
- `src/components/layout/useSideNavEntries.ts:20: import { useRemoteConfigStore } from '../../stores/useRemoteConfigStore';`
- `src/components/layout/useSideNavEntries.ts:57: const remoteHiddenPlatformIds = useRemoteConfigStore((state) => state.hiddenPlatformIds);`
- `src/components/platform/PlatformOverviewTabsHeader.tsx:32: import { useRemoteConfigStore } from '../../stores/useRemoteConfigStore';`
- `src/components/platform/PlatformOverviewTabsHeader.tsx:195: const remoteHiddenPlatformIds = useRemoteConfigStore((state) => state.hiddenPlatformIds);`
- `src/components/PlatformLayoutModal.tsx:34: import { useSponsorStore } from '../stores/useSponsorStore';`
- `src/components/PlatformLayoutModal.tsx:402: const apiRelayEntryEnabled = useSponsorStore((state) => Boolean(state.state.sponsorModule));`
- `src/components/QuickSettingsPopover.tsx:105: import { useRemoteConfigStore } from '../stores/useRemoteConfigStore';`
- `src/components/QuickSettingsPopover.tsx:529: const remoteCodexOAuthAppVersion = useRemoteConfigStore(`
- `src/components/workspace/useWorkspaceCatalog.tsx:2: import { useSponsorStore } from '../../stores/useSponsorStore';`
- `src/components/workspace/useWorkspaceCatalog.tsx:26: const sponsorVisible = useSponsorStore(state => Boolean(state.state.sponsorModule));`
- `src/components/workspace/WorkspaceRelay.tsx:5: import { useRemoteConfigStore } from '../../stores/useRemoteConfigStore';`
- `src/components/workspace/WorkspaceRelay.tsx:24: useRemoteConfigStore(state => state.state.relayRoutes?.revision);`
- `src/pages/ClaudeAccountsPage.tsx:107: import { useRemoteConfigStore } from '../stores/useRemoteConfigStore';`
- `src/pages/ClaudeAccountsPage.tsx:461: const remoteHiddenPlatformIds = useRemoteConfigStore((state) => state.hiddenPlatformIds);`
- `src/pages/DashboardPage.tsx:41: import { useSponsorStore } from '../stores/useSponsorStore';`
- `src/pages/DashboardPage.tsx:42: import { useRemoteConfigStore } from '../stores/useRemoteConfigStore';`
- `src/pages/DashboardPage.tsx:268: const remoteHiddenPlatformIds = useRemoteConfigStore((state) => state.hiddenPlatformIds);`
- `src/pages/DashboardPage.tsx:390: const apiRelayEntryEnabled = useSponsorStore((state) => Boolean(state.state.sponsorModule));`
- `src/pages/FloatingCardWindow.tsx:70: import { useRemoteConfigStore } from '../stores/useRemoteConfigStore';`
- `src/pages/FloatingCardWindow.tsx:307: const remoteHiddenPlatformIds = useRemoteConfigStore((state) => state.hiddenPlatformIds);`
- `src/pages/FloatingCardWindow.tsx:308: const fetchRemoteConfigState = useRemoteConfigStore((state) => state.fetchState);`
- `src/pages/SettingsCodexPlatformPanel.tsx:16: import { useRemoteConfigStore } from '../stores/useRemoteConfigStore';`
- `src/pages/SettingsCodexPlatformPanel.tsx:107: const remoteCodexOAuthAppVersion = useRemoteConfigStore(`
- `src/pages/useCodexAccountsBaseController.tsx:54: import { useSponsorStore } from "../stores/useSponsorStore";`
- `src/pages/useCodexAccountsBaseController.tsx:67: const sponsorModule = useSponsorStore((state) => state.state.sponsorModule);`
- `src/pages/useCodexAccountsBaseController.tsx:68: const fetchSponsorState = useSponsorStore((state) => state.fetchState);`

## 四、前端 `setInterval` 定时任务总览（共 28 处，展示前 40 处）

- `src/App.tsx:2122: intervalId = window.setInterval(() => {`
- `src/App.tsx:2366: intervalId = window.setInterval(() => {`
- `src/components/AnnouncementCenter.tsx:179: const refreshTimer = window.setInterval(`
- `src/components/codebuddy-suite/WorkbuddyExpiringCreditsBadge.tsx:49: const timer = hasExpiring ? window.setInterval(tick, TICK_MS) : 0;`
- `src/components/codex/CodexPoolForecastPanel.tsx:240: const timer = window.setInterval(() => setNow(Date.now()), 60_000);`
- `src/components/codex/CodexQuotaHistoryPage.tsx:235: if (/^\d+$/.test(value) && minutes >= 1 && minutes <= 1440) setInterval(minutes);`
- `src/components/codex/CodexRemoteServiceDetails.tsx:48: const timer = setInterval(update, 60_000);`
- `src/components/codex/CodexTeamQuotaHistory.tsx:27: const timer = window.setInterval(() => setNow(Date.now()), 30_000);`
- `src/components/codex/pelican/CodexPelicanHost.tsx:78: const timer = window.setInterval(() => {`
- `src/components/codex/pelican/PelicanResults.tsx:192: const timer = window.setInterval(() => tick((value) => value + 1), 1000);`
- `src/components/codex/useCodexProxyCardData.ts:99: timer = setInterval(() => { void read(); }, PROXY_CARD_REFRESH_MS);`
- `src/components/CodexResetCreditExpiry.tsx:25: const timer = window.setInterval(tick, 30_000);`
- `src/components/CodexWakeupConfirmation.tsx:65: const timer = window.setInterval(() => {`
- `src/components/LogViewerModal.tsx:207: timer = window.setInterval(refreshIfVisible, POLL_INTERVAL_MS);`
- `src/components/privacy/NetworkEgressTab.tsx:260: const timer = window.setInterval(() => {`
- `src/components/TopCenterPromoBanner.tsx:30: const timer = window.setInterval(() => {`
- `src/hooks/useAccountGroupRevisionSync.ts:28: timer = window.setInterval(check, 5_000);`
- `src/hooks/useAutoWarmupMonitor.ts:88: intervalTimer = window.setInterval(() => {`
- `src/hooks/useCodexAccountWindowStats.ts:50: timer = window.setInterval(refresh, 30_000);`
- `src/hooks/useWorkbuddyProbeAutoRecheck.ts:128: const timer = window.setInterval(() => { void scan(); }, SCAN_INTERVAL_MS);`
- `src/pages/CodexOverloadHistory.tsx:47: timer = window.setInterval(() => poll(false), POLL_INTERVAL_MS);`
- `src/pages/FloatingCardWindow.tsx:1550: const timerId = window.setInterval(() => {`
- `src/pages/QoderAccountsPage.tsx:1226: const timer = window.setInterval(() => {`
- `src/services/songsongAmbient.ts:372: syncTimer = window.setInterval(syncAmbientNow, 60_000);`
- `src/utils/autoRefreshScheduler.ts:147: timerId = window.setInterval(scheduleDueTasks, tickMs);`
- `src/utils/codexLocalAccessStateUpdates.ts:56: timer = window.setInterval(() => {`
- `src/utils/mainWindowContentVisibility.ts:153: const id = window.setInterval(() => {`
- `src/utils/wakeupNotificationListener.ts:59: setInterval(async () => {`

## 五、重点文件内的外网 URL 静态扫描

| 文件 | URL 数 | 示例（最多 5 条） |
|---|---:|---|
| `src/App.tsx` | 0 | 无 |
| `src/hooks/useAutoWarmupMonitor.ts` | 0 | 无 |
| `src/services/remoteConfigService.ts` | 0 | 无 |
| `src/services/sponsorService.ts` | 0 | 无 |
| `src/stores/useRemoteConfigStore.ts` | 0 | 无 |
| `src/stores/useSponsorStore.ts` | 0 | 无 |
| `src/stores/useTopRightAdStore.ts` | 0 | 无 |
| `src/pages/FloatingCardWindow.tsx` | 0 | 无 |
| `src/pages/useCodexAccountsBaseController.tsx` | 0 | 无 |
| `src-tauri/src/modules/remote_config.rs` | 0 | 无 |
| `src-tauri/src/commands/privacy_shield.rs` | 6 | `https://api.ipify.org?format=json`, `https://ifconfig.me/ip`, `http://127.0.0.1:`, `https://223.5.5.5/resolve?name=api.openai.com&type=A`, `https://1.1.1.1/dns-query?name=api.openai.com&type=A` |

## 六、待真机补验项

- 在 Windows 桌面端开启系统代理/抓包工具，实测冷启动后 0–15 分钟空闲期间的真实出站域名清单。
- 验证「自动预热」关闭状态下零后台模型请求。
- 验证隐私页「本地只读检查」期间零外部 IP/DNS 探测请求。
