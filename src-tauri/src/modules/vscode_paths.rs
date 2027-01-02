//! 桌面端使用本进程的运行时设置，其余目录规则与 CLI 共用。
pub use cockpit_core::modules::vscode_paths::*;

pub fn resolve_preferred_vscode_data_root() -> Result<std::path::PathBuf, String> {
    preferred_data_root_for(&super::config::get_user_config().vscode_app_path)
}
