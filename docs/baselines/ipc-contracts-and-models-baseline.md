# 前后端通信契约与现有业务模型基线

- 生成时间：`2026-12-30T13:37:02.348Z`
- Git Commit：`943175e`
- 采集命令：`node scripts/baselines/collect_ipc_and_models.cjs`

## 一、Tauri 命令真实规模（消除“1,204 个命令等于全部暴露”的误解）

| 指标 | 数量 | 说明 |
|---|---:|---|
| `#[tauri::command]` 定义数 | **1204** | 全仓库 `src-tauri/src/` 源码定义 |
| `generate_handler![]` 实际注册数 | **1181** | `src-tauri/src/lib.rs` 实际注册（含条件编译项） |
| 前端静态 `invoke('...')` 命令数 | **1078** | 非测试 `src/**/*.{ts,tsx}` 静态字符串字面量 |
| 前端动态 `invoke(expr)` 调用点 | **37** | 需 P5 人工核查的间接调用 |
| 已注册且被静态调用 | **954** | 高置信度活跃命令 |
| 已注册但未见静态调用 | **227** | 可能为动态调用、独立窗口或历史残留 |
| 被静态调用但未见注册 | **124** | 需核查（可能为条件编译/误判/已移除命令） |
| 定义但未见注册 | **23** | 仅源码存在或通过其他宏/cfg 注册 |

### 静态调用但未在 `generate_handler![]` 中匹配到的命令（124）

- `antigravity_api_service`
- `cancel_wakeup_task`
- `chatgpt_plan_bind_account`
- `chatgpt_plan_cancel_login`
- `chatgpt_plan_check_authorization`
- `chatgpt_plan_disconnect`
- `chatgpt_plan_join`
- `chatgpt_plan_list_models`
- `chatgpt_plan_open_incognito_window`
- `chatgpt_plan_poll_login`
- `chatgpt_plan_release_authorization`
- `chatgpt_plan_remove_from_service`
- `chatgpt_plan_set_service_mode`
- `chatgpt_plan_start_login`
- `chatgpt_plan_submit_callback_url`
- `chatgpt_plan_unbind_account`
- `chatgpt_plan_verify`
- `check_wakeup_timeouts`
- `codex_account_proxy_recent_requests`
- `codex_acp_runtime_ready`
- `codex_large_upload_status`
- `codex_large_upload_update`
- `codex_list_instance_gateways`
- `codex_local_access_activate`
- `codex_local_access_append_accounts`
- `codex_local_access_apply_claude_code_settings`
- `codex_local_access_change_random_port`
- `codex_local_access_chat_test`
- `codex_local_access_chat_test_stream`
- `codex_local_access_clear_pool_failure`
- `codex_local_access_clear_request_affinity`
- `codex_local_access_clear_request_payloads`
- `codex_local_access_clear_stats`
- `codex_local_access_create_api_key`
- `codex_local_access_delete_account_pool`
- `codex_local_access_delete_api_key`
- `codex_local_access_detach_api_key_from_pool`
- `codex_local_access_get_overview`
- `codex_local_access_get_request_detail`
- `codex_local_access_get_request_payload_logging`
- `codex_local_access_get_request_payload_logging_status`
- `codex_local_access_get_state`
- `codex_local_access_is_current`
- `codex_local_access_kill_port`
- `codex_local_access_monthly_token_alert`
- `codex_local_access_prepare_restart`
- `codex_local_access_preview_claude_code_settings`
- `codex_local_access_query_account_window_stats`
- `codex_local_access_query_overload_attempts`
- `codex_local_access_query_overload_counts`
- `codex_local_access_query_request_logs`
- `codex_local_access_query_stats`
- `codex_local_access_recover_accounts`
- `codex_local_access_refresh_model_data`
- `codex_local_access_remove_account`
- `codex_local_access_reprice_request_logs`
- `codex_local_access_restart_sidecar`
- `codex_local_access_restore_claude_code_settings`
- `codex_local_access_resume_after_failed_update`
- `codex_local_access_rotate_api_key`
- `codex_local_access_rotate_named_api_key`
- `codex_local_access_save_account_pool`
- `codex_local_access_save_accounts`
- `codex_local_access_set_api_key_account_priority`
- `codex_local_access_set_enabled`
- `codex_local_access_test`
- `codex_local_access_test_models`
- `codex_local_access_update_access_scope`
- `codex_local_access_update_account_concurrency_limit`
- `codex_local_access_update_account_model_rules`
- `codex_local_access_update_account_quota_floor`
- `codex_local_access_update_account_speed`
- `codex_local_access_update_api_key`
- `codex_local_access_update_bound_oauth_account`
- `codex_local_access_update_client_base_url_host`
- `codex_local_access_update_custom_routing`
- `codex_local_access_update_debug_logs`
- `codex_local_access_update_image_generation_accounts`
- `codex_local_access_update_image_generation_main_model`
- `codex_local_access_update_image_generation_model`
- `codex_local_access_update_image_generation_model_catalog`
- `codex_local_access_update_model_pricings`
- `codex_local_access_update_model_rules`
- `codex_local_access_update_port`
- `codex_local_access_update_request_payload_logging`
- `codex_local_access_update_routing_options`
- `codex_local_access_update_routing_strategy`
- `codex_local_access_update_timeout_presets`
- `codex_local_access_update_timeouts`
- `codex_local_access_update_upstream_proxy_config`
- `codex_quota_resume_queue`
- `codex_restart_instance_gateway`
- `codex_stop_instance_gateway`
- `codex_wakeup_cancel_scope`
- `codex_wakeup_cancel_stagger_round`
- `codex_wakeup_clear_history`
- `codex_wakeup_get_cli_status`
- `codex_wakeup_get_overview`
- `codex_wakeup_get_pool_accounts`
- `codex_wakeup_get_state`
- `codex_wakeup_pending_confirmations`
- `codex_wakeup_release_scope`
- `codex_wakeup_respond_confirmation`
- `codex_wakeup_run_task`
- `codex_wakeup_save_state`
- `codex_wakeup_sessions`
- `codex_wakeup_test`
- `codex_wakeup_update_runtime_config`
- `confirm_wakeup_task`
- `fetch_available_models`
- `gemini_desktop_open_account_picker`
- `gemini_desktop_windows_login_cancel`
- `gemini_desktop_windows_login_start`
- `save_general_config`
- `trigger_wakeup`
- `wakeup_ensure_runtime_ready`
- `wakeup_get_default_transport_mode`
- `wakeup_initialize_state`
- `wakeup_load_state`
- `wakeup_sync_state`
- `wakeup_take_failure_alerts`
- `wakeup_verification_delete_history`
- `wakeup_verification_load_history`
- `wakeup_verification_run_batch`

## 二、事件通道概览

- 前端 `listen / subscribeTauriEvent` 静态事件名：**14**
- Rust `.emit / .emit_to` 静态事件名：**58**
- 前端主动 `emit` 静态事件名：**3**

## 三、现有权威业务模型清单（P1 应在其上演进，避免再造第三套模型）

| 领域 | 现有文件 | 核心符号 |
|---|---|---|
| 统一账号身份与能力 | `src/services/vault/vaultTypes.ts` | `UnifiedVaultAccount, VaultPlatformCapabilities, AccountAuthStatus, AccountResourceStatus, AccountSyncStatus` |
| 账号中心服务与切号结果 | `src/services/songsongVaultService.ts` | `AccountSwitchResult, VaultAccountItem, useVaultAccounts` |
| 设备编号与本机核对（前端） | `src/services/privacyShieldService.ts` | `LocalConfigStatus, FingerprintApplyOutcome, FingerprintProfileView, ApplyFingerprintResult` |
| 设备编号摘要与读取态 | `src/services/vault/vaultAccountPrivacySummary.ts` | `FingerprintLoadState, AccountFingerprintSummary, AccountNetworkSummary, hasAppliedFingerprintTarget` |
| 隐私能力八态模型 | `src/services/privacyStatusModel.ts` | `CapabilityStatus (verified/configured/partial/risk/unverified/not_implemented/unsupported/na)` |
| 平台验证标记 | `src/utils/platformVerification.ts` | `VERIFIED_AGENT_IDS, getAgentVerification, isAgentVerified` |
| 套餐徽标与未知状态 | `src/presentation/platformPlanBadge.ts` | `PlanBadge (isUnknown), getPlatformPlanBadge, getSnapshotPlanBadge` |
| 设备编号档案与本机核对（Rust） | `crates/privacy-cockpit-core/src/privacy_fingerprint.rs` | `ProfileReadError, LocalConfigStatus, ApplyOutcome, try_list_profiles_at, inspect_local_config_status, quarantine_corrupt_profiles_archive_at` |
| 隐私变更计划与备份恢复（Rust） | `crates/privacy-cockpit-core/src/privacy_change_plan.rs` | `build_change_plan_full_at, apply_change_plan_full_at, restore_operation_at` |
| Antigravity 双目录解析（Rust） | `src-tauri/src/modules/antigravity_paths.rs` | `default_user_data_dir, ide_user_data_dir, legacy_default_user_data_dir` |

## 四、已知契约分裂点（P1 优先收敛目标）

1. **额度刷新与缓存并发态**：目前各平台 Store 与 `UnifiedVaultAccount` 之间仍存在多套刷新时间/错误状态字段，P1 需收口为多维 `QuotaSnapshot`（同时保留历史成功值 + 本次刷新态 + 授权态 + 错误码）。
2. **账号当前活跃态**：Codex、Antigravity 与其他平台各自有独立的“本机正在使用账号”判定路径，P1 需统一为可验证的 `ActiveAccount` 契约。
3. **设备编号前后端类型**：当前仍依赖手工同步 Rust serde `rename_all` 与 TS 接口，P1/P5 应补齐契约测试防止字段漂移。
4. **Antigravity 双客户端目录**：`antigravity_paths.rs` 明确区分 `Antigravity` 与 `Antigravity IDE`，P0-a 已让设备编号对 `antigravity_ide` fail-closed，P1 需把该区分推广到全部能力声明。
