//! Codex CLI 的路径配置与发现。实例启动、恢复和预热都由这里生成执行计划。
use super::{account, atomic_write, process};
use crate::commands::cli_launch_path::executable_file;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{path::PathBuf, process::Command, time::Duration};

#[derive(Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct Config {
    pub codex_cli_path: Option<String>,
    pub node_path: Option<String>,
}

pub(crate) struct CodexCliResolvedRuntime {
    pub binary_path: String,
    pub node_path: Option<String>,
    pub version: String,
    pub(super) source: &'static str,
}

const MISSING: &str = "CLI_PATH_NOT_FOUND:codex_cli";

pub(crate) fn collect_runtime_search_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(path_var) = std::env::var_os("PATH") {
        for p in std::env::split_paths(&path_var) {
            if !p.as_os_str().is_empty() && !dirs.contains(&p) {
                dirs.push(p);
            }
        }
    }
    if let Some(home) = dirs::home_dir() {
        for rel in [".local/bin", ".npm-global/bin", ".volta/bin", ".cargo/bin"] {
            let cand = home.join(rel);
            if cand.is_dir() && !dirs.contains(&cand) {
                dirs.push(cand);
            }
        }
        #[cfg(target_os = "windows")]
        if let Some(appdata) = dirs::data_dir() {
            let npm = appdata.join("npm");
            if npm.is_dir() && !dirs.contains(&npm) {
                dirs.push(npm);
            }
        }
        #[cfg(target_os = "macos")]
        for abs in ["/opt/homebrew/bin", "/usr/local/bin"] {
            let cand = PathBuf::from(abs);
            if cand.is_dir() && !dirs.contains(&cand) {
                dirs.push(cand);
            }
        }
    }
    dirs
}

fn config_file() -> Result<PathBuf, String> {
    Ok(account::get_data_dir()?.join("codex_cli_paths.json"))
}
pub(crate) fn load_runtime_config() -> Result<Config, String> {
    match std::fs::read(config_file()?) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| "Codex CLI 路径配置损坏".into()),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(Config::default()),
        Err(err) => Err(format!("无法读取 Codex CLI 路径: {}", err.kind())),
    }
}

fn find(dirs: &[PathBuf], names: &[&str]) -> Option<PathBuf> {
    dirs.iter()
        .filter(|dir| dir.is_absolute())
        .flat_map(|dir| names.iter().map(move |name| dir.join(name)))
        .find(|path| executable_file(path))
}
fn trimmed(value: Option<String>) -> Option<String> {
    value
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}
fn locate(
    config: &Config,
    env: Option<PathBuf>,
    dirs: &[PathBuf],
) -> Result<CodexCliResolvedRuntime, String> {
    let names: &[&str] = if cfg!(windows) {
        &["codex.exe", "codex.cmd"]
    } else {
        &["codex"]
    };
    let (path, source) = if let Some(configured) = config.codex_cli_path.as_deref() {
        (PathBuf::from(configured), "configured")
    } else if let Some(path) = env {
        (path, "env")
    } else {
        (find(dirs, names).ok_or(MISSING)?, "path")
    };
    // 显式选择的路径不可用时，不能悄悄启动别的副本。
    let script = path
        .extension()
        .and_then(|s| s.to_str())
        .is_some_and(|ext| matches!(ext, "js" | "mjs" | "cjs"));
    if !path.is_absolute() || !path.is_file() || (!script && !executable_file(&path)) {
        return Err(MISSING.into());
    }
    let node_path = if script {
        let node = match &config.node_path {
            Some(node) => PathBuf::from(node),
            None => find(
                dirs,
                if cfg!(windows) {
                    &["node.exe"]
                } else {
                    &["node"]
                },
            )
            .ok_or("CLI_PATH_NOT_FOUND:node")?,
        };
        if !executable_file(&node) {
            return Err("CLI_PATH_NOT_FOUND:node".into());
        }
        Some(node.to_string_lossy().into_owned())
    } else {
        None
    };
    Ok(CodexCliResolvedRuntime {
        binary_path: path.to_string_lossy().into_owned(),
        node_path,
        version: String::new(),
        source,
    })
}

impl CodexCliResolvedRuntime {
    pub(crate) fn command(&self) -> Command {
        let mut command = self.base_command();
        process::apply_platform_proxy_env_to_command(&mut command, "codex");
        command
    }

    pub(super) fn base_command(&self) -> Command {
        let command = if let Some(node) = &self.node_path {
            let mut cmd = Command::new(node);
            cmd.arg(&self.binary_path);
            cmd
        } else {
            Command::new(&self.binary_path)
        };
        #[cfg(windows)]
        let command = {
            use std::os::windows::process::CommandExt;
            let mut command = command;
            command.creation_flags(0x08000000);
            command
        };
        command
    }
}
fn discover(config: &Config) -> Result<CodexCliResolvedRuntime, String> {
    locate(
        config,
        std::env::var_os("CODEX_CLI_PATH")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from),
        &collect_runtime_search_dirs(),
    )
}
fn probe(config: &Config) -> Result<CodexCliResolvedRuntime, String> {
    let mut cli = discover(config)?;
    let output = cockpit_core::modules::process_timeout::output_with_timeout(
        cli.command().arg("--version"),
        Duration::from_secs(5),
    )
    .map_err(|_| MISSING)?;
    let version = String::from_utf8_lossy(&output.stdout);
    let version = version.lines().next().unwrap_or_default().trim();
    if !output.status.success()
        || version.is_empty()
        || !version.to_ascii_lowercase().contains("codex")
    {
        return Err(MISSING.into());
    }
    cli.version = version.to_string();
    Ok(cli)
}
pub(crate) fn resolve_cli_runtime() -> Result<CodexCliResolvedRuntime, String> {
    probe(&load_runtime_config()?)
}
pub(crate) fn build_resolved_cli_command() -> Result<Command, String> {
    Ok(resolve_cli_runtime()?.command())
}

fn describe(config: &Config, result: Result<CodexCliResolvedRuntime, String>) -> Value {
    let mut summary = json!({"configuredCodexCliPath":config.codex_cli_path,"configuredNodePath":config.node_path,
        "checkedAt":chrono::Utc::now().timestamp_millis(),"available":result.is_ok()});
    match result {
        Ok(found) => {
            summary["binaryPath"] = json!(found.binary_path);
            summary["source"] = json!(found.source);
            if !found.version.is_empty() {
                summary["version"] = json!(found.version);
            }
        }
        Err(reason) => {
            summary["requiredRuntimePaths"] = json!([if reason.ends_with(":node") {
                "node_path"
            } else {
                "codex_cli_path"
            }]);
            summary["message"] = json!(reason);
        }
    }
    summary
}

pub(crate) fn status() -> Result<Value, String> {
    let config = load_runtime_config()?;
    // 备份枚举只做本机文件检查，绝不在导出过程中运行配置指定的程序。
    Ok(describe(&config, discover(&config)))
}
pub(crate) fn update(cli: Option<String>, node: Option<String>) -> Result<Value, String> {
    let config = Config {
        codex_cli_path: trimmed(cli),
        node_path: trimmed(node),
    };
    let result = probe(&config);
    if result.is_ok() || (config.codex_cli_path.is_none() && config.node_path.is_none()) {
        atomic_write::write_string_atomic(
            &config_file()?,
            &serde_json::to_string(&config).map_err(|e| e.to_string())?,
        )?;
    }
    Ok(describe(&config, result))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn explicit_paths_win_and_missing_paths_never_fall_back() {
        let exe = std::env::current_exe().unwrap();
        let config = Config {
            codex_cli_path: Some(exe.to_string_lossy().into_owned()),
            node_path: None,
        };
        assert_eq!(
            locate(&config, Some("absent".into()), &[]).unwrap().source,
            "configured"
        );
        let missing = Config {
            codex_cli_path: Some("relative".into()),
            node_path: None,
        };
        assert!(locate(&missing, Some(exe), &[]).is_err());
        assert!(find(&[".".into()], &["codex"]).is_none());
    }
    #[test]
    fn javascript_entry_requires_an_executable_node() {
        let dir = tempfile::tempdir().unwrap();
        let script = dir.path().join("codex cli.js");
        std::fs::write(&script, "").unwrap();
        let mut config = Config {
            codex_cli_path: Some(script.display().to_string()),
            node_path: None,
        };
        assert!(locate(&config, None, &[]).is_err());
        config.node_path = Some(std::env::current_exe().unwrap().display().to_string());
        let cli = locate(&config, None, &[]).unwrap();
        assert_eq!(cli.command().get_args().next(), Some(script.as_os_str()));
        assert_eq!(trimmed(Some("  ".into())), None);
    }
}
