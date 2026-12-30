use privacy_cockpit_core::account_identity::PlatformActiveAccountState;

use crate::modules::active_account_resolver;

#[tauri::command]
pub async fn get_platform_active_account_state(
    platform_id: String,
) -> Result<PlatformActiveAccountState, String> {
    tauri::async_runtime::spawn_blocking(move || {
        active_account_resolver::resolve_platform_active_account(&platform_id)
    })
    .await
    .map_err(|err| err.to_string())
}

#[tauri::command]
pub async fn list_flagship_active_account_states() -> Result<Vec<PlatformActiveAccountState>, String>
{
    tauri::async_runtime::spawn_blocking(
        active_account_resolver::list_flagship_active_account_states,
    )
    .await
    .map_err(|err| err.to_string())
}
