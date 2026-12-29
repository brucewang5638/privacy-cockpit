# 后台服务与外联行为审计清单（隐私工作台 / Privacy Cockpit）

> 审计基准提交：`7b2e3ec` → Step 1 独立工程化治理  
> 原则：**用户没有主动开启的非必要联网功能，默认不产生网络请求；已删除 UI 入口的功能，不得在后台自启。**

| 后台服务 / 入口 | 代码位置 | 启动条件 | 联网目的 | 用户授权 / 开关 | 治理结果 |
| --- | --- | --- | --- | --- | --- |
| `wakeup_scheduler`（Antigravity 定时唤醒） | `src-tauri/src/lib.rs` | 原先随启动无条件恢复并启动线程 | 定时向 AI 后端发起唤醒请求 | 原 UI 页面 `WakeupTasksPage.tsx` 已删除 | **已停用**：从 `lib.rs` 启动流程移除 `restore_state_from_disk` / `ensure_started` |
| `codex_wakeup_scheduler`（Codex 定时唤醒） | `src-tauri/src/lib.rs` | 原先随启动无条件启动并执行 startup tasks | 定时向 Codex 后端发起唤醒请求 | 原 UI 入口已精简 | **已停用**：从 `lib.rs` 启动流程移除 `ensure_started` / `trigger_startup_tasks_if_needed` |
| `codex_model_catalog::initialize` | `src-tauri/src/modules/codex_model_catalog.rs` | 启动时 spawn | 原先每小时静默拉取 `jlcodes99/cockpit-tools` 与 `router-for-me` 模型目录/价格 | 无明确授权开关 | **已收口**：移除上游 URL 与每小时轮询，仅加载本地内置数据与已有缓存；手动刷新受 `external_network_enabled` 控制 |
| `announcement`（公告 / 广告 / 赞助商） | `src-tauri/src/modules/announcement.rs` | 前端/命令按需调用 | 原先拉取 `jlcodes99/cockpit-tools/main/announcements.json` | 无独立内容源 | **已断开**：无本地覆盖文件时直接返回空公告、无广告、无赞助商，零外联 |
| `remote_config`（远程配置） | `src-tauri/src/modules/remote_config.rs` | 前端/命令按需调用 | 原先拉取 `jlcodes99/cockpit-tools/main/remote-config.json` | 无独立配置源 | **已断开**：无本地覆盖文件时直接返回内置默认配置，零外联 |
| `tauri-plugin-updater` / `should_check_updates` | `src-tauri/src/lib.rs`, `src-tauri/src/commands/update.rs`, `src-tauri/src/modules/update_checker.rs` | 启动及每小时检查 | 原先请求 `jlcodes99/cockpit-tools` Releases 并信任原版公钥 | `UpdateSettings.auto_check` 原默认 `true` | **已断开**：移除 `tauri.conf.json` 中的上游 `endpoints`/`pubkey`；`auto_check` 默认 `false`；无自有公钥+端点时跳过注册插件并返回 `false` |
| `account_usage_attribution::run` | `src-tauri/src/modules/account_usage_attribution.rs` | 启动时 spawn（30s 轮询） | 纯本地归因计算，无外联 | `privacy_vault::assert_collection_authorized()` | **已加固**：授权文件缺失/损坏/未开启时一律 fail-closed，跳过采样 |
| `codex_pelican::monitor::start` | `src-tauri/src/modules/codex_pelican_monitor.rs` | 启动时 spawn | 仅在用户显式启用调度任务后运行 | SQLite `monitor_schedules.enabled = 1` | **保留**：无任务时阻塞在 `CHANGED.notified()`（Idle），零网络请求 |
| `codex_proxy_catalog::auto_refresh_loop` | `src-tauri/src/modules/codex_proxy_catalog.rs` | 启动时 spawn（60s 检查） | 仅刷新用户自己添加且勾选 `auto_update` 的代理订阅源 | 每条订阅源显式 `auto_update` | **保留**：无订阅源或未启用 `auto_update` 时零网络请求 |
| `provider_token_keeper::ensure_started` | `src-tauri/src/modules/provider_token_keeper.rs` | 启动后延迟 5 分钟 | 为用户已导入的账号刷新 OAuth token（维持正常登录态） | 受 `token_keeper` 配置与已导入账号控制 | **保留（核心业务）**：无账号时零外联 |
| `codex_quota_sync::ensure_started` | `src-tauri/src/modules/codex_quota_sync.rs` | 启动时 spawn | 按活跃账号触发额度查询 | 依赖已导入 Codex 账号及禁用邮箱列表 | **保留（核心业务）**：无账号时零外联 |
| `codex_subscription_refresh::run` | `src-tauri/src/modules/codex_subscription_refresh.rs` | 启动时 spawn | 查询已导入账号订阅信息 | 依赖已导入 OAuth 账号 | **保留（核心业务）**：无账号时零外联 |
| `auto_local_import::ensure_started` | `src-tauri/src/modules/auto_local_import.rs` | 启动时 spawn | 监听本机已登录 AI 客户端账号变动并同步（纯本地文件/SQLite 读取） | 按平台监控开关控制 | **保留（核心业务）**：纯本地读取，不主动发网络请求 |
| `codex_proxy_desktop_router::restore_on_startup` | `src-tauri/src/lib.rs` | 启动时 spawn | 恢复用户已开启的本地代理路由 | 用户配置开关 | **保留（核心业务）** |
| `ssh_server::run_api_service_sync` | `src-tauri/src/lib.rs` | 启动时 spawn | 恢复用户已保存的 SSH 隧道 | 用户配置 SSH 主机列表 | **保留（核心业务）**：未配置 SSH 主机时零外联 |
| `websocket::start_server` / `web_report::apply_server_config` | `src-tauri/src/lib.rs` | 启动时 spawn | 仅绑定本机回环 / 按用户网页查询配置启动 | 本地服务配置 | **保留（核心业务）** |

## 剩余风险与待实机验证项
- 本机需在 GUI 实机启动下抓包（例如 Wireshark / Fiddler / Windows 资源监视器）验证「全新空账号状态启动 10 分钟内对外网络请求为 0」。
- `codex_proxy_catalog::auto_refresh_loop` 目前受订阅源自身 `auto_update` 控制，后续可考虑联动全局 `external_network_enabled` 开关。
- `UpdateSettings` 处于已禁用状态，待 Step 3 用户生成自有签名密钥并配置 GitHub Secrets 后方可启用独立更新通道。
