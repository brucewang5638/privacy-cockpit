# Rust 后端待清理清单（`RUST_CLEANUP_CHECKLIST.md`）

前端已彻底移除以下 8 类历史包袱。等你本机安装 Rust 工具链（见 [RUST_SETUP.md](./RUST_SETUP.md)）后，建议配合 `cargo check` 按以下分类逐组删除并同步清理 `src-tauri/src/commands/mod.rs`、`src-tauri/src/modules/mod.rs` 与 `src-tauri/src/lib.rs` 的 `generate_handler![]`：

## 1. 应用多开整套（`instances`）
- `src-tauri/src/commands/*_instance*.rs`、`instance.rs`、`instance_list.rs`、`instance_storage_cleanup.rs`
- `src-tauri/src/modules/*_instance*.rs`、`instance.rs`、`instance_store.rs`、`instance_directory_ownership.rs`、`instance_storage_cleanup.rs`

## 2. 重型代理引擎 / Pelican（保留极简单地址出口代理）
- `src-tauri/src/commands/codex_proxy_engine.rs`、`codex_unified_proxy.rs`、`codex_proxy_catalog.rs`、`codex_proxy_country.rs`、`codex_pelican.rs`、`antigravity_proxy.rs`
- 对应的 `src-tauri/src/modules/` 重型代理/中转网关模块
- **保留**：`privacy_shield.rs`、`system_network_general.rs` 中的 `get_global_proxy_config` / `save_global_proxy_config`

## 3. 远程 SSH 服务器管理
- `src-tauri/src/commands/ssh_server.rs`、`remote_environment.rs`
- `src-tauri/src/modules/ssh_server*.rs`

## 4. 原版商业 / 杂项模块
- `src-tauri/src/commands/announcement.rs`、`remote_config.rs`、`system_apikey_fun_gemini_cli.rs`、`system_apikey_fun_vault.rs`
- `src-tauri/src/modules/announcement.rs`、`remote_config.rs`、`sponsor_route_sync.rs`

## 5. 2FA 验证器残留
- `src-tauri/src/commands/system_mfa_recovery.rs`、`system_mfa_vault.rs`
- `src-tauri/src/modules/mfa_vault_recovery_backup.rs`、`mfa_vault_store.rs`

## 6. WebSocket / Web 报表服务（本机 `19528` / `18081` 端口）
- `src-tauri/src/modules/websocket.rs`、`web_report.rs`
- *提示：清理后可进一步收窄本机监听暴露面，更符合隐私定位。*

## 7. Antigravity 唤醒任务调度器（已从主导航移除）
- `src-tauri/src/commands/wakeup.rs`
- `src-tauri/src/modules/wakeup*.rs`

## 8. 清理验证步骤
1. 删除上述文件中确认无其他平台依赖的模块。
2. 移除 `src-tauri/src/lib.rs` 中对应的 handler 注册与启动任务。
3. 运行 `cargo check --package cockpit-tools` 与 `cargo test --package cockpit-tools --lib` 确认零报错。
