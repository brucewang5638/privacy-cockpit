//! Runtime client process reuse detection & config drift guard (P0-09).
//!
//! Detects:
//! - Already-running AI IDE/CLI processes that could reuse stale environment variables
//! - Config drift after client upgrades (SHA-256 baseline comparison)
//! - Concurrent external edits before writing privacy configs

use std::fs;
use std::path::Path;

use serde::{Deserialize, Serialize};
use sysinfo::System;

use super::privacy_vault::sha256_hex;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunningClientWarning {
    pub client: String,
    pub process_name: String,
    pub pid: u32,
    pub env_reuse_risk: bool,
    pub recommendation: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigDriftResult {
    pub path: String,
    pub exists: bool,
    pub drifted: bool,
    pub current_sha256: Option<String>,
    pub detail: String,
}

const WATCHED_CLIENTS: &[(&str, &str)] = &[
    ("codex", "Codex"),
    ("claude", "Claude Code"),
    ("code", "VS Code / Copilot"),
    ("cursor", "Cursor"),
    ("antigravity", "Antigravity"),
    ("windsurf", "Windsurf"),
];

pub fn detect_running_client_processes() -> Vec<RunningClientWarning> {
    let mut sys = System::new_all();
    sys.refresh_processes(sysinfo::ProcessesToUpdate::All, true);
    let mut out = Vec::new();

    for (pid, proc_info) in sys.processes() {
        let name = proc_info.name().to_string_lossy().to_lowercase();
        for (needle, label) in WATCHED_CLIENTS {
            if name == *needle || name == format!("{needle}.exe") {
                out.push(RunningClientWarning {
                    client: (*label).to_string(),
                    process_name: proc_info.name().to_string_lossy().to_string(),
                    pid: pid.as_u32(),
                    env_reuse_risk: true,
                    recommendation: format!(
                        "检测到 {label} 正在运行（PID {}）；切换账号或修改代理环境变量后需完全退出所有窗口再重启，避免复用旧进程环境。",
                        pid.as_u32()
                    ),
                });
                break;
            }
        }
    }
    out
}

pub fn check_expected_sha256(path: &Path, expected_sha256: Option<&str>) -> Result<(), String> {
    let Some(expected) = expected_sha256.map(|s| s.trim()).filter(|s| !s.is_empty()) else {
        return Ok(());
    };
    if !path.exists() {
        return Err(format!("目标文件已消失，拒绝覆盖：{}", path.display()));
    }
    let bytes = fs::read(path)
        .map_err(|e| format!("无法读取 {} 进行并发校验：{e}", path.display()))?;
    let current = sha256_hex(&bytes);
    if current != expected {
        return Err("检测到配置文件已被其他程序同时修改（SHA-256 不一致），已中止写入以避免覆盖。".to_string());
    }
    Ok(())
}

pub fn detect_config_drift(path: &Path, baseline_sha256: &str) -> ConfigDriftResult {
    if !path.exists() {
        return ConfigDriftResult {
            path: path.display().to_string(),
            exists: false,
            drifted: true,
            current_sha256: None,
            detail: "配置文件已丢失（可能被客户端升级或重置移除）。".to_string(),
        };
    }
    match fs::read(path) {
        Ok(bytes) => {
            let current = sha256_hex(&bytes);
            let drifted = current != baseline_sha256;
            ConfigDriftResult {
                path: path.display().to_string(),
                exists: true,
                drifted,
                current_sha256: Some(current),
                detail: if drifted {
                    "检测到配置内容已变化（可能由客户端升级或外部工具改写），需重新核验。".to_string()
                } else {
                    "与基线哈希一致，未发现漂移。".to_string()
                },
            }
        }
        Err(e) => ConfigDriftResult {
            path: path.display().to_string(),
            exists: true,
            drifted: true,
            current_sha256: None,
            detail: format!("无法读取配置文件（权限不足或被占用）：{e}"),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn concurrent_modification_check_rejects_stale_hash() {
        let dir = tempdir().expect("tempdir");
        let cfg = dir.path().join("config.toml");
        fs::write(&cfg, "analytics.enabled = false\n").expect("write v1");
        let hash_v1 = sha256_hex(&fs::read(&cfg).unwrap());

        assert!(check_expected_sha256(&cfg, Some(&hash_v1)).is_ok());

        // Simulate external concurrent edit
        fs::write(&cfg, "analytics.enabled = true\n").expect("external edit");
        assert!(check_expected_sha256(&cfg, Some(&hash_v1)).is_err());
    }

    #[test]
    fn config_drift_detects_client_upgrade_overwrite_and_deletion() {
        let dir = tempdir().expect("tempdir");
        let cfg = dir.path().join("settings.json");
        fs::write(&cfg, r#"{"env":{"DISABLE_TELEMETRY":"1"}}"#).expect("write baseline");
        let baseline = sha256_hex(&fs::read(&cfg).unwrap());

        assert!(!detect_config_drift(&cfg, &baseline).drifted);

        // Simulate client upgrade wiping settings
        fs::write(&cfg, r#"{}"#).expect("simulate upgrade wipe");
        assert!(detect_config_drift(&cfg, &baseline).drifted);

        // Simulate deletion
        fs::remove_file(&cfg).expect("delete cfg");
        let missing = detect_config_drift(&cfg, &baseline);
        assert!(missing.drifted && !missing.exists);
    }

    #[test]
    fn process_scanner_runs_without_panic() {
        let list = detect_running_client_processes();
        // We only assert deterministic execution and valid structure on host.
        for item in list {
            assert!(item.env_reuse_risk);
            assert!(item.pid > 0);
        }
    }
}
