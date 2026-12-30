# IPC 124 未见注册 / 227 未见调用分类审计（只读）

- 生成时间：`2026-12-30T14:18:15.876Z`
- Git Commit：`a12f24d`
- 采集命令：`node scripts/baselines/audit_ipc_classification.cjs`
- 约束声明：**本审计严格只读，未批量注册或删除任何 IPC 命令**。

## 一、静态调用但未见 `generate_handler![]` 注册（共 124 个）

| 分类 | 数量 | 处置建议 | 示例（最多 5 个） |
|---|---:|---|---|
| `codex_local_access_gateway` | 67 | Codex Local Access 网关接口（可能被动态/独立模块控制，留待 P5 核查） | `codex_local_access_activate`, `codex_local_access_append_accounts`, `codex_local_access_apply_claude_code_settings`, `codex_local_access_change_random_port`, `codex_local_access_chat_test` |
| `legacy_wakeup` | 28 | 旧版 Wakeup 任务接口（已有自动预热替代，待 P3 核实） | `cancel_wakeup_task`, `check_wakeup_timeouts`, `codex_wakeup_cancel_scope`, `codex_wakeup_cancel_stagger_round`, `codex_wakeup_clear_history` |
| `retired_chatgpt_plan` | 15 | ChatGPT Plan 历史接口（禁止盲注册，待 P3/P5 核实调用入口后下线） | `chatgpt_plan_bind_account`, `chatgpt_plan_cancel_login`, `chatgpt_plan_check_authorization`, `chatgpt_plan_disconnect`, `chatgpt_plan_join` |
| `codex_other_review` | 8 | Codex 其他未匹配调用（需核查 #[cfg] 或命令重命名） | `codex_account_proxy_recent_requests`, `codex_acp_runtime_ready`, `codex_large_upload_status`, `codex_large_upload_update`, `codex_list_instance_gateways` |
| `platform_cfg_only` | 3 | 平台条件编译接口（#[cfg] 门控，静态正则解析未展开属正常） | `gemini_desktop_open_account_picker`, `gemini_desktop_windows_login_cancel`, `gemini_desktop_windows_login_start` |
| `other_review` | 2 | 其他需人工核实项（禁止批量注册或删除） | `fetch_available_models`, `save_general_config` |
| `legacy_api_service` | 1 | 旧 API 服务接口（待 P5 核查） | `antigravity_api_service` |

## 二、已注册但未见前端静态字符串调用（共 228 个）

| 分类 | 数量 | 处置建议 | 示例（最多 5 个） |
|---|---:|---|---|
| `instance_or_dynamic` | 136 | 多实例 / 动态平台拼装调用（可能经模板字符串调用） | `antigravity_legacy_close_all_instances`, `antigravity_legacy_create_instance`, `antigravity_legacy_delete_instance`, `antigravity_legacy_get_instance_defaults`, `antigravity_legacy_list_instances` |
| `other_verify` | 40 | 其他已注册未见静态调用项（待 P5 核实） | `codebuddy_cli_available`, `codebuddy_list_sessions`, `delete_antigravity_recycled_accounts`, `delete_corrupted_file`, `desktop_cli_add_to_path` |
| `data_transfer` | 25 | 导入导出 / 备份恢复接口（保留） | `export_accounts`, `export_antigravity_recycled_accounts`, `export_claude_accounts`, `export_codebuddy_accounts`, `export_codebuddy_cn_accounts` |
| `codex_internal_or_legacy` | 17 | Codex 已注册未见静态调用（可能跨窗口或旧页残留） | `codex_managed_lb_provider_id`, `codex_proxy_catalog_bind`, `codex_proxy_catalog_clear_default`, `codex_proxy_catalog_dependencies`, `codex_proxy_catalog_group_insecure` |
| `privacy_module` | 5 | 隐私防护命令（部分为后台/CLI/自测入口，保留） | `privacy_inspect_host_proxy_env`, `privacy_scan_audit`, `privacy_vault_delete_secret`, `privacy_vault_has_secret`, `privacy_vault_store_secret` |
| `shell_window_updater` | 3 | 托盘 / 窗口 / 更新生命周期接口（保留） | `should_check_updates`, `update_gemini_desktop_account_note`, `update_gemini_desktop_account_tags` |
| `antigravity_internal_or_legacy` | 2 | Antigravity 已注册未见静态调用（待 P5 逐项核对） | `antigravity_legacy_active_accounts`, `antigravity_query_account_window_costs` |

## 三、跨进程写入风险核查摘要

| 目标文件 | 当前并发保护 | 风险等级 | 后续动作 |
|---|---|---|---|
| `fingerprint_profiles.json`（应用受控目录） | 进程内 `Mutex` + OS 级 `.lock` 文件（30s 陈旧锁回收）+ SHA-256 冲突校验 + 损坏拒覆写 | **低** | 已于 P0-a/P1-1 完成加固 |
| `~/.codex/installation_id`、IDE `storage.json` | 变更计划预检 SHA-256 + 原子写无 `.bak` 旁路 + 写后实时复核 | **中** | 运行中客户端仍可能覆盖；切号提示重启 |
| `~/.codex/auth.json`、`~/.claude.json` | 外部客户端可能随时刷新 token；P1-1 身份识别严格只读 | **中** | 写操作保持仅在显式切号时触发 |
| `change_journal.json`、`backup_manifest.json` | 原子写 + 逐文件独立备份 | **低-中** | P5 评估是否复用统一 OS `.lock` |
