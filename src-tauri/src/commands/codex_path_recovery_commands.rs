/// 原生菜单和后台切号不经过前端协调器。仅恢复原来的切号操作，保留账号和启动参数。
fn codex_path_recovery_payload(
    args: serde_json::Value,
    managed: Option<bool>,
    error: &str,
) -> Option<serde_json::Value> {
    if managed == Some(true) || error.trim() != "APP_PATH_NOT_FOUND:codex" {
        return None;
    }
    Some(serde_json::json!({
        "app": "codex",
        "retry": { "kind": "codexCommand", "command": "switch_codex_account", "args": args }
    }))
}

#[test]
fn path_recovery_only_resumes_unmanaged_switches_missing_the_codex_client() {
    let args = serde_json::json!({"accountId": "a", "launchMode": "cli"});
    let missing = "APP_PATH_NOT_FOUND:codex";
    let recovery = codex_path_recovery_payload(args.clone(), None, missing).unwrap();
    assert_eq!(recovery["retry"]["command"], "switch_codex_account");
    assert_eq!(recovery["retry"]["args"], args);
    assert!(codex_path_recovery_payload(args.clone(), Some(true), missing).is_none());
    assert!(codex_path_recovery_payload(args, None, "APP_PATH_NOT_FOUND:other").is_none());
}

#[tauri::command]
pub async fn switch_codex_account(
    app: AppHandle,
    account_id: String,
    auto_repair_mode: Option<codex_session_visibility::CodexSessionVisibilityAutoRepairMode>,
    reauth_token_generation: Option<u64>,
    launch_after_switch: Option<bool>,
    path_recovery_managed: Option<bool>,
    launch_mode: Option<crate::models::InstanceLaunchMode>,
    model_routing: Option<crate::models::CodexInstanceModelRouting>,
) -> Result<CodexAccount, String> {
    Box::pin(switch_codex_account_with_path_recovery(
        app,
        account_id,
        auto_repair_mode,
        reauth_token_generation,
        launch_after_switch,
        path_recovery_managed,
        launch_mode,
        model_routing,
        None,
    ))
    .await
}

async fn switch_codex_account_with_path_recovery(
    app: AppHandle,
    account_id: String,
    auto_repair_mode: Option<codex_session_visibility::CodexSessionVisibilityAutoRepairMode>,
    reauth_token_generation: Option<u64>,
    launch_after_switch: Option<bool>,
    path_recovery_managed: Option<bool>,
    launch_mode: Option<crate::models::InstanceLaunchMode>,
    model_routing: Option<crate::models::CodexInstanceModelRouting>,
    automatic: Option<active_switch::Plan>,
) -> Result<CodexAccount, String> {
    let args = serde_json::json!({
        "accountId": account_id,
        "autoRepairMode": auto_repair_mode,
        "reauthTokenGeneration": reauth_token_generation,
        "launchAfterSwitch": launch_after_switch,
        "launchMode": launch_mode,
        "modelRouting": model_routing,
    });
    let result = Box::pin(switch_codex_account_internal(
        app.clone(),
        account_id,
        auto_repair_mode,
        reauth_token_generation,
        launch_after_switch,
        launch_mode,
        model_routing,
        automatic,
    ))
    .await;
    if let Err(error) = &result {
        if let Some(payload) = codex_path_recovery_payload(args, path_recovery_managed, error) {
            let _ = app.emit("app:path_missing", payload);
        }
    }
    result
}
