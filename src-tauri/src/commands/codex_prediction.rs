//! 仅处理 Codex 输入预测偏好。全局开关独立于账号和提供方覆盖项。
use crate::modules::config::{
    self,
    prediction::{Choice, Policy, Target},
    UserConfig,
};
use serde::Serialize;

#[derive(Serialize)]
pub(crate) struct PredictionSettings {
    enabled: bool,
    policy: Policy,
}

impl From<UserConfig> for PredictionSettings {
    fn from(config: UserConfig) -> Self {
        Self {
            enabled: config.codex_app_native_predictions_enabled,
            policy: config.codex_pool_predictions,
        }
    }
}

#[tauri::command]
pub(crate) fn get_codex_prediction_settings() -> PredictionSettings {
    config::get_user_config().into()
}

#[tauri::command]
pub(crate) async fn set_codex_prediction_policy(
    target: Target,
    choice: Choice,
) -> Result<PredictionSettings, String> {
    // 在通用配置的事务里只更新目标项，返回同次提交的快照，避免并发覆盖其他偏好。
    tokio::task::spawn_blocking(move || {
        config::patch_user_config(move |current| current.codex_pool_predictions.set(target, choice))
            .map(PredictionSettings::from)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn changing_policy_does_not_enable_the_global_switch() {
        let mut cfg = UserConfig::default();
        cfg.codex_app_native_predictions_enabled = false;
        let target = serde_json::from_str(r#"{"scope":"account","id":"one"}"#).unwrap();
        cfg.codex_pool_predictions
            .set(target, Choice::Deny)
            .unwrap();
        let view = serde_json::to_value(PredictionSettings::from(cfg)).unwrap();
        assert_eq!(view["enabled"], false);
        assert_eq!(view["policy"]["accounts"]["one"], "deny");
        assert_eq!(view["policy"]["api"], "inherit");
    }
    #[test]
    fn invalid_target_does_not_change_saved_preferences() {
        let mut saved = Policy::default();
        let before = saved.clone();
        assert!(saved
            .set(Target::Provider { id: "  ".into() }, Choice::Allow)
            .is_err());
        assert_eq!(saved, before);
    }
}
