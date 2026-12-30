# Rust 编译警告分类基线

- 生成时间：`2026-12-30T13:33:38.294Z`
- Git Commit：`88a7f81`（采集于提交前的 `943175e` 等价 Rust 工作树，代码内容一致）
- Rust 工具链：`rustc 1.101.0 (4fe83d837 2026-12-22)`
- 采集命令：`node scripts/baselines/collect_rust_warnings.cjs`（内部运行 `cargo check --manifest-path src-tauri/Cargo.toml --lib --bins --message-format=json`）
- 去重后警告总数：**923**

## 按 Crate 统计

| Crate | 警告数 | 占比 |
|---|---:|---:|
| `privacy_cockpit_lib` | 922 | 99.9% |
| `muda` | 1 | 0.1% |

## 按 Lint 类别统计

| Lint / Code | 警告数 | 占比 |
|---|---:|---:|
| `dead_code` | 855 | 92.6% |
| `private_interfaces` | 39 | 4.2% |
| `unused_imports` | 18 | 2.0% |
| `unused_mut` | 3 | 0.3% |
| `unused_variables` | 3 | 0.3% |
| `deprecated` | 2 | 0.2% |
| `unused_parens` | 1 | 0.1% |
| `unused_doc_comments` | 1 | 0.1% |
| `unreachable_code` | 1 | 0.1% |

## Top 25 警告文件

| 文件 | 警告数 |
|---|---:|
| `src-tauri/src/modules/codex_app_enhancements/fast.rs` | 55 |
| `src-tauri/src/modules/codex_protocol.rs` | 42 |
| `src-tauri/src/modules/../../../crates/cockpit-core/src/modules/provider_account_index.rs` | 32 |
| `src-tauri/src/modules/codex_request_summary.rs` | 31 |
| `src-tauri/src/modules/chatgpt_plan_oauth.rs` | 29 |
| `src-tauri/src/modules/trae_session_transfer.rs` | 26 |
| `src-tauri/src/modules/chatgpt_plan_http.rs` | 22 |
| `src-tauri/src/modules/process_codex_runtime.rs` | 22 |
| `src-tauri/src/modules/chatgpt_plan_service.rs` | 20 |
| `src-tauri/src/modules/chatgpt_plan.rs` | 19 |
| `src-tauri/src/modules/chatgpt_plan_official_health.rs` | 18 |
| `src-tauri/src/modules/codex_session_resume.rs` | 18 |
| `src-tauri/src/models/codex_local_access.rs` | 17 |
| `src-tauri/src/modules/codex_app_enhancements.rs` | 17 |
| `src-tauri/src/modules/codex_app_enhancements/browser_preload.rs` | 17 |
| `src-tauri/src/modules/codex_model_catalog.rs` | 17 |
| `src-tauri/src/modules/codex_agent_identity.rs` | 15 |
| `src-tauri/src/modules/codex_api_identity.rs` | 15 |
| `src-tauri/src/modules/chatgpt_plan_binding.rs` | 14 |
| `src-tauri/src/modules/trae_instance.rs` | 12 |
| `src-tauri/src/modules/claude_instance.rs` | 11 |
| `src-tauri/src/modules/codex_workbuddy_models.rs` | 11 |
| `src-tauri/src/modules/process_close_lifecycle.rs` | 11 |
| `src-tauri/src/modules/codex_account_projection.rs` | 10 |
| `src-tauri/src/commands/chatgpt_plan.rs` | 10 |

## 治理原则（留待 P5/P6）

- 本阶段仅建立只读基线，不批量清理历史警告，避免与 P0 可靠性修改混提交。
- `dead_code` / `unused_imports` 需结合实际 `generate_handler![]` 注册与跨平台 `#[cfg(...)]` 条件编译核查，不可盲删。
- `unused_dependencies`（Manifest 级警告）需先核查 feature / test / CLI / release 脚本依赖。
