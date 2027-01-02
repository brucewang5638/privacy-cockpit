//! 账号库、路径设置与备份各自调用独立用例，读取规则不会启动预热。
use crate::modules::{
    account_warmup, codex_cli_runtime as cli,
    wakeup_rules::{self as rules, Rules},
};
use serde_json::{json, Value};

async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn wakeup_initialize_state(legacy_state: Option<Rules>) -> Result<Rules, String> {
    blocking(move || rules::antigravity(legacy_state)).await
}
#[tauri::command]
pub(crate) async fn wakeup_load_state() -> Result<Rules, String> {
    blocking(|| rules::antigravity(None)).await
}
#[tauri::command]
pub(crate) async fn wakeup_sync_state(
    enabled: bool,
    tasks: Vec<Value>,
    expected_rules_revision: Option<u64>,
) -> Result<Rules, String> {
    blocking(move || {
        rules::save_antigravity(
            Rules {
                enabled,
                tasks,
                ..Default::default()
            },
            expected_rules_revision,
        )
    })
    .await
}
#[tauri::command]
pub(crate) async fn codex_wakeup_get_state() -> Result<Rules, String> {
    blocking(rules::codex).await
}

#[tauri::command]
pub(crate) async fn codex_wakeup_save_state(
    enabled: bool,
    tasks: Vec<Value>,
    model_presets: Vec<Value>,
    model_preset_migrations: Vec<String>,
) -> Result<Rules, String> {
    blocking(move || {
        rules::save_codex(Rules {
            enabled,
            tasks,
            model_presets,
            model_preset_migrations,
            ..Default::default()
        })
    })
    .await
}
#[tauri::command]
pub(crate) async fn codex_wakeup_cancel_stagger_round(task_id: String) -> Result<Rules, String> {
    blocking(move || rules::cancel_stagger(&task_id)).await
}
#[tauri::command]
pub(crate) async fn codex_wakeup_load_history() -> Result<Value, String> {
    blocking(|| {
        Ok(json!({"records":rules::results()?,"migrationPending":false,"migrationError":null}))
    })
    .await
}
#[tauri::command]
pub(crate) async fn codex_wakeup_get_cli_status() -> Result<Value, String> {
    blocking(cli::status).await
}
#[tauri::command]
pub(crate) async fn codex_wakeup_update_runtime_config(
    codex_cli_path: Option<String>,
    node_path: Option<String>,
) -> Result<Value, String> {
    blocking(move || cli::update(codex_cli_path, node_path)).await
}
#[tauri::command]
pub(crate) async fn codex_wakeup_test(
    account_ids: Vec<String>,
    run_id: String,
    prompt: String,
) -> Result<Value, String> {
    account_warmup::codex(account_ids, run_id, prompt).await
}
#[tauri::command]
pub(crate) async fn warmup_antigravity_account(
    account_id: String,
    prompt: String,
) -> Result<(), String> {
    account_warmup::antigravity(account_id, prompt).await
}

#[tauri::command]
pub(crate) async fn codex_acp_runtime_ready(platform: String, force: bool) -> Result<bool, String> {
    match platform.as_str() {
        "antigravity" => {
            let status = crate::modules::antigravity_cli_install::status(force).await;
            match status.state.as_str() {
                "ready" => Ok(true),
                "missing" | "outdated" => Ok(false),
                _ => Err("ACP_RUNTIME_CHECK_FAILED".into()),
            }
        }
        "workbuddy" => blocking(|| Ok(crate::modules::workbuddy_cli_probe::available())).await,
        _ => Err("不支持的运行环境".into()),
    }
}
