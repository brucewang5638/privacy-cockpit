//! 仅检查桌面程序和配套的 CLI，不启动进程或访问账号。
use std::path::PathBuf;
pub(crate) fn available() -> bool {
    let configured = crate::modules::config::get_user_config().workbuddy_app_path;
    let mut candidates = Vec::new();
    if !configured.trim().is_empty() {
        let configured = PathBuf::from(configured.trim());
        if configured.extension().is_some_and(|ext| ext == "app") {
            candidates.push(configured.join("Contents/MacOS/Electron"));
            candidates.push(configured.join("Contents/MacOS/WorkBuddy"));
        } else if configured.is_dir() {
            candidates.push(configured.join("WorkBuddy.exe"));
        } else {
            candidates.push(configured);
        }
    }
    #[cfg(target_os = "macos")]
    {
        candidates.push(PathBuf::from(
            "/Applications/WorkBuddy.app/Contents/MacOS/Electron",
        ));
        if let Some(home) = dirs::home_dir() {
            candidates.push(home.join("Applications/WorkBuddy.app/Contents/MacOS/Electron"));
        }
    }
    #[cfg(windows)]
    {
        if let Some(local) = std::env::var_os("LOCALAPPDATA") {
            candidates.push(PathBuf::from(local).join("Programs/WorkBuddy/WorkBuddy.exe"));
        }
        if let Some(programs) = std::env::var_os("PROGRAMFILES") {
            candidates.push(PathBuf::from(programs).join("WorkBuddy/WorkBuddy.exe"));
        }
    }
    discover_cli_from(candidates)
}

fn discover_cli_from(candidates: Vec<PathBuf>) -> bool {
    for executable in candidates {
        #[cfg(windows)]
        let executable =
            crate::modules::workbuddy_auth_crypto::official_node_executable(&executable);
        if !executable.is_file() {
            continue;
        }
        let Some(parent) = executable.parent() else {
            continue;
        };
        for relative in [
            "../Resources/app.asar.unpacked/cli/dist/codebuddy-lite-wb.mjs",
            "resources/app.asar.unpacked/cli/dist/codebuddy-lite-wb.mjs",
        ] {
            let cli = parent.join(relative);
            if cli.is_file() {
                if crate::commands::cli_launch_path::executable_file(&executable) {
                    return true;
                }
            }
        }
    }
    false
}
#[test]
fn a_runner_without_the_bundled_cli_is_not_enough() {
    let dir = tempfile::tempdir().unwrap();
    let exe = dir.path().join("WorkBuddy.exe");
    std::fs::write(&exe, "").unwrap();
    assert!(!discover_cli_from(vec![exe]));
}
