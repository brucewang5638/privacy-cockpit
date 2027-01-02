//! Per-account clean / simulated software-level device fingerprint isolation.
//!
//! Hard safety redline:
//! - NEVER modifies host Windows `HKLM\SOFTWARE\Microsoft\Cryptography\MachineGuid`
//! - NEVER modifies physical NIC MAC driver settings
//! - ONLY writes user-space software telemetry identifiers (`~/.codex/installation_id`
//!   and existing VS Code-family `globalStorage/storage.json` files) with managed
//!   backups (zero sidecar `.bak` files in user/IDE directories).
//! - 导出 Windows Sandbox 配置，不启动沙盒或推断客户端隔离效果。

use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use chrono::Utc;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::privacy_vault::{atomic_write_bytes_no_bak, sha256_hex};

pub const FINGERPRINT_PROFILES_FILE: &str = "fingerprint_profiles.json";

const IDE_TARGETS: &[(&str, &str)] = &[
    ("vscode", "Code"),
    ("cursor", "Cursor"),
    ("windsurf", "Windsurf"),
    ("antigravity", "Antigravity"),
    ("kiro", "Kiro"),
    ("trae", "Trae"),
];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SimulatedFingerprintProfile {
    pub account_key: String,
    pub platform_id: String,
    pub account_id: String,
    pub account_label: String,
    /// "simulated" | "follow_local"
    pub mode: String,
    pub installation_id: String,
    pub machine_id: String,
    pub dev_device_id: String,
    pub sqm_id: String,
    pub mac_machine_id: String,
    #[serde(default)]
    pub applied_targets: Vec<String>,
    pub created_at: i64,
    pub updated_at: i64,
    pub last_applied_at: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ProfileReadError {
    Io(String),
    CorruptJson(String),
}

impl std::fmt::Display for ProfileReadError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Io(detail) => write!(
                f,
                "设备编号档案读取失败（已停止写入并保留原文件）：{detail}"
            ),
            Self::CorruptJson(detail) => write!(
                f,
                "设备编号档案 JSON 已损坏（已停止写入并保留原文件，请先核查或恢复备份）：{detail}"
            ),
        }
    }
}

impl std::error::Error for ProfileReadError {}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum LocalConfigStatus {
    Matched,
    Mismatched,
    Missing,
    Unreadable,
    Invalid,
    Unsupported,
    #[default]
    NotChecked,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ApplyOutcome {
    Written,
    AlreadyMatched,
    Skipped,
    Blocked,
    Failed,
    Conflict,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FingerprintProfileView {
    pub account_key: String,
    pub platform_id: String,
    pub account_id: String,
    pub account_label: String,
    pub mode: String,
    pub installation_id_masked: String,
    pub machine_id_masked: String,
    pub dev_device_id_masked: String,
    pub sqm_id_masked: String,
    pub applied_targets: Vec<String>,
    #[serde(default)]
    pub local_config_status: LocalConfigStatus,
    #[serde(default)]
    pub matches_local_config: bool,
    pub created_at: i64,
    pub updated_at: i64,
    pub last_applied_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyFingerprintResult {
    pub account_key: String,
    pub outcome: ApplyOutcome,
    #[serde(default)]
    pub local_config_status: LocalConfigStatus,
    pub updated_files: Vec<String>,
    pub backups_created: Vec<String>,
    pub skipped_targets: Vec<String>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportSandboxResult {
    pub wsb_path: String,
    pub mapped_workspace: Option<String>,
    pub message: String,
}

pub fn make_account_key(platform_id: &str, account_id: &str) -> String {
    let p = platform_id.trim();
    let a = account_id.trim();
    if p.is_empty() || a.is_empty() {
        "local:default".to_string()
    } else {
        format!("{p}:{a}")
    }
}

fn mask_id(raw: &str) -> String {
    let trimmed = raw.trim();
    let chars: Vec<char> = trimmed.chars().collect();
    if chars.len() <= 10 {
        return "****".to_string();
    }
    let head: String = chars.iter().take(6).collect();
    let tail: String = chars
        .iter()
        .rev()
        .take(4)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect();
    format!("{head}…{tail}")
}

impl SimulatedFingerprintProfile {
    pub fn to_view(&self) -> FingerprintProfileView {
        FingerprintProfileView {
            account_key: self.account_key.clone(),
            platform_id: self.platform_id.clone(),
            account_id: self.account_id.clone(),
            account_label: self.account_label.clone(),
            mode: self.mode.clone(),
            installation_id_masked: mask_id(&self.installation_id),
            machine_id_masked: mask_id(&self.machine_id),
            dev_device_id_masked: mask_id(&self.dev_device_id),
            sqm_id_masked: mask_id(&self.sqm_id),
            applied_targets: self.applied_targets.clone(),
            local_config_status: LocalConfigStatus::NotChecked,
            matches_local_config: false,
            created_at: self.created_at,
            updated_at: self.updated_at,
            last_applied_at: self.last_applied_at,
        }
    }

    pub fn to_view_with_local_match(
        &self,
        home: &Path,
        config_dir: Option<&Path>,
    ) -> FingerprintProfileView {
        let mut view = self.to_view();
        let status = inspect_local_config_status(self, home, config_dir);
        view.local_config_status = status;
        view.matches_local_config = status == LocalConfigStatus::Matched;
        view
    }
}

pub fn inspect_local_config_status(
    profile: &SimulatedFingerprintProfile,
    home: &Path,
    config_dir: Option<&Path>,
) -> LocalConfigStatus {
    let Some(norm) = normalize_fingerprint_target(&profile.platform_id) else {
        return LocalConfigStatus::Unsupported;
    };
    let target_path = if norm == "codex" {
        home.join(".codex").join("installation_id")
    } else {
        let Some(folder) = IDE_TARGETS
            .iter()
            .find(|(id, _)| *id == norm)
            .map(|(_, f)| *f)
        else {
            return LocalConfigStatus::Unsupported;
        };
        let Some(cfg_root) = config_dir else {
            return LocalConfigStatus::NotChecked;
        };
        cfg_root
            .join(folder)
            .join("User")
            .join("globalStorage")
            .join("storage.json")
    };
    if !target_path.exists() {
        return LocalConfigStatus::Missing;
    }
    let raw = match fs::read_to_string(&target_path) {
        Ok(content) => content,
        Err(_) => return LocalConfigStatus::Unreadable,
    };
    if norm == "codex" {
        let expected = profile.installation_id.trim();
        if expected.is_empty() {
            return LocalConfigStatus::Invalid;
        }
        return if raw.trim() == expected {
            LocalConfigStatus::Matched
        } else {
            LocalConfigStatus::Mismatched
        };
    }
    let Ok(json_val) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return LocalConfigStatus::Invalid;
    };
    let Some(obj) = json_val.as_object() else {
        return LocalConfigStatus::Invalid;
    };
    let matches = obj.get("telemetry.machineId").and_then(|v| v.as_str())
        == Some(profile.machine_id.as_str())
        && obj.get("telemetry.devDeviceId").and_then(|v| v.as_str())
            == Some(profile.dev_device_id.as_str())
        && obj.get("telemetry.sqmId").and_then(|v| v.as_str()) == Some(profile.sqm_id.as_str())
        && obj.get("telemetry.macMachineId").and_then(|v| v.as_str())
            == Some(profile.mac_machine_id.as_str());
    if matches {
        LocalConfigStatus::Matched
    } else {
        LocalConfigStatus::Mismatched
    }
}

pub fn profile_matches_local_config(
    profile: &SimulatedFingerprintProfile,
    home: &Path,
    config_dir: Option<&Path>,
) -> bool {
    inspect_local_config_status(profile, home, config_dir) == LocalConfigStatus::Matched
}

fn fresh_hex_64() -> String {
    let seed = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
    sha256_hex(seed.as_bytes())
}

pub fn generate_fresh_profile(
    platform_id: &str,
    account_id: &str,
    account_label: &str,
) -> SimulatedFingerprintProfile {
    let p = if platform_id.trim().is_empty() {
        "local"
    } else {
        platform_id.trim()
    };
    let a = if account_id.trim().is_empty() {
        "default"
    } else {
        account_id.trim()
    };
    let label = if account_label.trim().is_empty() {
        "本机通用默认配置"
    } else {
        account_label.trim()
    };
    let now = Utc::now().timestamp();
    SimulatedFingerprintProfile {
        account_key: make_account_key(p, a),
        platform_id: p.to_string(),
        account_id: a.to_string(),
        account_label: label.to_string(),
        mode: "simulated".to_string(),
        installation_id: Uuid::new_v4().to_string(),
        machine_id: fresh_hex_64(),
        dev_device_id: Uuid::new_v4().to_string(),
        sqm_id: format!("{{{}}}", Uuid::new_v4().to_string().to_uppercase()),
        mac_machine_id: fresh_hex_64(),
        applied_targets: Vec::new(),
        created_at: now,
        updated_at: now,
        last_applied_at: None,
    }
}

pub fn try_list_profiles_at(
    path: &Path,
) -> Result<Vec<SimulatedFingerprintProfile>, ProfileReadError> {
    let raw = match fs::read_to_string(path) {
        Ok(content) => content,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(err) => return Err(ProfileReadError::Io(err.to_string())),
    };
    serde_json::from_str::<Vec<SimulatedFingerprintProfile>>(&raw)
        .map_err(|err| ProfileReadError::CorruptJson(err.to_string()))
}

pub fn list_profiles_at(path: &Path) -> Vec<SimulatedFingerprintProfile> {
    try_list_profiles_at(path).unwrap_or_default()
}

pub fn normalize_fingerprint_target(raw: &str) -> Option<&'static str> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "codex" => Some("codex"),
        "vscode" | "code" => Some("vscode"),
        "cursor" => Some("cursor"),
        "windsurf" => Some("windsurf"),
        // antigravity_ide has a separate directory and is not aliased until independently verified.
        "antigravity" => Some("antigravity"),
        "kiro" => Some("kiro"),
        "trae" | "trae_cn" | "trae_solo" | "trae_solo_cn" => Some("trae"),
        _ => None,
    }
}

pub fn fingerprint_target_display_name(target_id: &str) -> &'static str {
    match target_id {
        "codex" => "Codex",
        "vscode" => "VS Code",
        "cursor" => "Cursor",
        "windsurf" => "Windsurf",
        "antigravity" => "Antigravity",
        "kiro" => "Kiro",
        "trae" => "Trae",
        _ => "未知客户端",
    }
}

pub fn resolve_fingerprint_target_path(
    target_id: &str,
    home: &Path,
    config_dir: Option<&Path>,
) -> Result<(&'static str, PathBuf), String> {
    let norm = normalize_fingerprint_target(target_id).ok_or_else(|| {
        "当前所选客户端不支持应用层软件指纹写入（请选择具体支持的单个客户端，或改用 Windows Sandbox 沙盒）。".to_string()
    })?;
    if norm == "codex" {
        let codex_dir = home.join(".codex");
        if !codex_dir.is_dir() {
            return Err("未检测到 ~/.codex 目录，不会凭空创建软件配置目录。".to_string());
        }
        return Ok((norm, codex_dir.join("installation_id")));
    }
    let folder = IDE_TARGETS
        .iter()
        .find(|(id, _)| *id == norm)
        .map(|(_, f)| *f)
        .ok_or_else(|| "未找到该客户端的软件指纹路径映射。".to_string())?;
    let cfg_root = config_dir.ok_or_else(|| "无法定位系统应用配置目录（config_dir）。".to_string())?;
    let storage_path = cfg_root
        .join(folder)
        .join("User")
        .join("globalStorage")
        .join("storage.json");
    if !storage_path.is_file() {
        return Err(format!(
            "未检测到该客户端的 storage.json 配置文件（{}），不会凭空创建。",
            storage_path.display()
        ));
    }
    Ok((norm, storage_path))
}

/// Computes the exact replacement bytes, masked diff preview, and preserved-item notes
/// for a single fingerprint target. Fails closed on corrupt JSON.
pub fn compute_fingerprint_file_bytes(
    profile: &SimulatedFingerprintProfile,
    target_id: &str,
    target_path: &Path,
) -> Result<(Vec<u8>, Vec<String>, Vec<String>), String> {
    let norm = normalize_fingerprint_target(target_id).ok_or_else(|| {
        "当前所选客户端不支持应用层软件指纹写入。".to_string()
    })?;
    if norm == "codex" {
        let bytes = profile.installation_id.as_bytes().to_vec();
        let diff = vec![format!("+ installation_id = {}", mask_id(&profile.installation_id))];
        let preserved = vec![
            "仅更新 ~/.codex/installation_id；不修改 auth.json、config.toml 或 Windows MachineGuid".to_string(),
        ];
        return Ok((bytes, diff, preserved));
    }

    let raw = fs::read_to_string(target_path)
        .map_err(|e| format!("无法读取 {}：{e}", target_path.display()))?;
    let mut json_val: serde_json::Value = serde_json::from_str(&raw)
        .map_err(|e| format!("storage.json 格式损坏（{e}），已停止写入并保留原文件。"))?;
    let obj = json_val
        .as_object_mut()
        .ok_or_else(|| "storage.json 根节点不是 JSON 对象，已停止写入。".to_string())?;

    obj.insert(
        "telemetry.machineId".to_string(),
        serde_json::Value::String(profile.machine_id.clone()),
    );
    obj.insert(
        "telemetry.devDeviceId".to_string(),
        serde_json::Value::String(profile.dev_device_id.clone()),
    );
    obj.insert(
        "telemetry.sqmId".to_string(),
        serde_json::Value::String(profile.sqm_id.clone()),
    );
    obj.insert(
        "telemetry.macMachineId".to_string(),
        serde_json::Value::String(profile.mac_machine_id.clone()),
    );

    let encoded = serde_json::to_vec_pretty(&json_val)
        .map_err(|e| format!("序列化 {} 失败：{e}", target_path.display()))?;
    let diff = vec![
        format!("+ telemetry.machineId = {}", mask_id(&profile.machine_id)),
        format!("+ telemetry.devDeviceId = {}", mask_id(&profile.dev_device_id)),
        format!("+ telemetry.sqmId = {}", mask_id(&profile.sqm_id)),
        format!("+ telemetry.macMachineId = {}", mask_id(&profile.mac_machine_id)),
    ];
    let preserved = vec![
        "保留其他全部 IDE 设置与登录态；不修改 Windows 注册表 MachineGuid 或物理网卡 MAC".to_string(),
    ];
    Ok((encoded, diff, preserved))
}

fn profile_archive_lock_key(path: &Path) -> PathBuf {
    if let Ok(canon) = fs::canonicalize(path) {
        return canon;
    }
    if let (Some(parent), Some(name)) = (path.parent(), path.file_name()) {
        if let Ok(canon_parent) = fs::canonicalize(parent) {
            return canon_parent.join(name);
        }
    }
    path.to_path_buf()
}

struct FileLockGuard {
    _file: File,
}

fn lockfile_path_for(path: &Path) -> PathBuf {
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("fingerprint_profiles.json");
    path.with_file_name(format!("{name}.lock"))
}

fn acquire_cross_process_lock(path: &Path) -> Result<FileLockGuard, String> {
    let lock_path = lockfile_path_for(path);
    if let Some(parent) = lock_path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let mut file = OpenOptions::new()
        .create(true)
        .read(true)
        .write(true)
        .truncate(false)
        .open(&lock_path)
        .map_err(|err| {
            format!(
                "无法打开设备编号档案写入锁（{}），已中止写入：{err}",
                lock_path.display()
            )
        })?;
    let deadline = Instant::now() + Duration::from_secs(2);
    loop {
        match file.try_lock() {
            Ok(()) => {
                // Best-effort diagnostic metadata only; liveness is enforced strictly by the OS kernel lock.
                let _ = file.set_len(0);
                let _ = writeln!(file, "pid={} ts={}", std::process::id(), Utc::now().timestamp());
                let _ = file.flush();
                return Ok(FileLockGuard { _file: file });
            }
            Err(std::fs::TryLockError::WouldBlock) => {
                if Instant::now() >= deadline {
                    return Err(
                        "设备编号档案正被其他进程写入，请稍后重试（已中止覆盖）。".to_string(),
                    );
                }
                std::thread::sleep(Duration::from_millis(25));
            }
            Err(std::fs::TryLockError::Error(err)) => {
                return Err(format!(
                    "无法获取设备编号档案操作系统文件锁（{}），已中止写入：{err}",
                    lock_path.display()
                ));
            }
        }
    }
}

fn with_profiles_lock<T>(path: &Path, f: impl FnOnce() -> Result<T, String>) -> Result<T, String> {
    static PROFILE_ARCHIVE_LOCKS: OnceLock<Mutex<HashMap<PathBuf, Arc<Mutex<()>>>>> =
        OnceLock::new();
    let key = profile_archive_lock_key(path);
    let file_mutex = {
        let map_mutex = PROFILE_ARCHIVE_LOCKS.get_or_init(|| Mutex::new(HashMap::new()));
        let mut map = map_mutex
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        map.entry(key)
            .or_insert_with(|| Arc::new(Mutex::new(())))
            .clone()
    };
    let _guard = file_mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let _file_guard = acquire_cross_process_lock(path)?;
    f()
}

pub fn read_profiles_archive_sha256(path: &Path) -> Result<Option<String>, ProfileReadError> {
    match fs::read(path) {
        Ok(bytes) => Ok(Some(sha256_hex(&bytes))),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(ProfileReadError::Io(err.to_string())),
    }
}

pub fn save_profiles_at(path: &Path, profiles: &[SimulatedFingerprintProfile]) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(profiles)
        .map_err(|e| format!("Failed to serialize fingerprint profiles: {e}"))?;
    atomic_write_bytes_no_bak(path, &bytes)
}

pub fn upsert_generated_profile_at(
    path: &Path,
    platform_id: &str,
    account_id: &str,
    account_label: &str,
) -> Result<SimulatedFingerprintProfile, String> {
    with_profiles_lock(path, || {
        let mut list = try_list_profiles_at(path).map_err(|e| e.to_string())?;
        let fresh = generate_fresh_profile(platform_id, account_id, account_label);
        if let Some(pos) = list.iter().position(|p| p.account_key == fresh.account_key) {
            list[pos] = fresh.clone();
        } else {
            list.push(fresh.clone());
        }
        save_profiles_at(path, &list)?;
        Ok(fresh)
    })
}

pub fn upsert_generated_profile_checked_at(
    path: &Path,
    platform_id: &str,
    account_id: &str,
    account_label: &str,
    expected_before_sha256: Option<&str>,
) -> Result<SimulatedFingerprintProfile, String> {
    with_profiles_lock(path, || {
        let live_sha = read_profiles_archive_sha256(path).map_err(|e| e.to_string())?;
        if live_sha.as_deref() != expected_before_sha256 {
            return Err("检测到设备编号档案在读取后被外部修改，已中止写入以避免覆盖。".to_string());
        }
        let mut list = try_list_profiles_at(path).map_err(|e| e.to_string())?;
        let fresh = generate_fresh_profile(platform_id, account_id, account_label);
        if let Some(pos) = list.iter().position(|p| p.account_key == fresh.account_key) {
            list[pos] = fresh.clone();
        } else {
            list.push(fresh.clone());
        }
        save_profiles_at(path, &list)?;
        Ok(fresh)
    })
}

pub fn mark_profile_applied_at(
    path: &Path,
    account_key: &str,
    applied_targets: &[String],
) -> Result<(), String> {
    with_profiles_lock(path, || {
        let mut list = try_list_profiles_at(path).map_err(|e| e.to_string())?;
        let now = Utc::now().timestamp();
        if let Some(item) = list.iter_mut().find(|p| p.account_key == account_key) {
            item.applied_targets = applied_targets.to_vec();
            item.last_applied_at = Some(now);
            item.updated_at = now;
            save_profiles_at(path, &list)?;
        }
        Ok(())
    })
}

/// Explicit user-initiated recovery helper for a corrupted fingerprint archive.
/// Copies the raw corrupted bytes to a uniquely named quarantine file in the same
/// directory, verifies byte-for-byte identity, then resets the active archive to `[]`.
pub fn quarantine_corrupt_profiles_archive_at(path: &Path) -> Result<PathBuf, String> {
    with_profiles_lock(path, || {
        match try_list_profiles_at(path) {
            Ok(_) => return Err("当前设备编号档案格式正常，无需隔离恢复。".to_string()),
            Err(ProfileReadError::Io(detail)) => {
                return Err(format!("设备编号档案无法读取，已中止隔离恢复：{detail}"))
            }
            Err(ProfileReadError::CorruptJson(_)) => {}
        }
        let raw_bytes = fs::read(path)
            .map_err(|e| format!("读取损坏档案失败，已中止恢复：{e}"))?;
        let parent = path
            .parent()
            .ok_or_else(|| "无法定位档案所在目录，已中止恢复。".to_string())?;
        let ts = Utc::now().format("%Y%m%d%H%M%S");
        let short_id = Uuid::new_v4().simple().to_string();
        let quarantine_name = format!("fingerprint_profiles.corrupt-{ts}-{}.json", &short_id[..8]);
        let quarantine_path = parent.join(quarantine_name);
        atomic_write_bytes_no_bak(&quarantine_path, &raw_bytes)?;
        let verified_bytes = fs::read(&quarantine_path)
            .map_err(|e| format!("校验隔离备份失败，已保留原文件：{e}"))?;
        if verified_bytes != raw_bytes {
            return Err("隔离备份内容核验不一致，已中止清空原档案。".to_string());
        }
        atomic_write_bytes_no_bak(path, b"[]")?;
        Ok(quarantine_path)
    })
}

fn backup_file_for_rollback(path: &Path) -> Result<Option<String>, String> {
    if !path.exists() {
        return Ok(None);
    }
    let ts = Utc::now().format("%Y%m%d%H%M%S");
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("config");
    let backup = path.with_file_name(format!("{file_name}.privacy-backup-{ts}"));
    fs::copy(path, &backup)
        .map_err(|e| format!("无法创建备份文件 {}: {e}", backup.display()))?;
    Ok(Some(backup.display().to_string()))
}

fn resolve_explicit_targets(
    profile: &SimulatedFingerprintProfile,
    selected_targets: Option<&[String]>,
) -> Result<Vec<&'static str>, String> {
    match selected_targets {
        Some(list) if !list.is_empty() => {
            let mut out = Vec::new();
            for raw in list {
                let norm = normalize_fingerprint_target(raw).ok_or_else(|| {
                    format!("不支持应用层软件指纹写入的目标：{raw}")
                })?;
                if !out.contains(&norm) {
                    out.push(norm);
                }
            }
            Ok(out)
        }
        // Strictly refuse broadcasting across all IDEs when no target list is passed.
        _ => {
            let norm = normalize_fingerprint_target(&profile.platform_id).ok_or_else(|| {
                "请明确指定单个支持的客户端目标（不会批量改写本机所有客户端）。".to_string()
            })?;
            Ok(vec![norm])
        }
    }
}

pub fn apply_profile_to_clients(
    profile: &SimulatedFingerprintProfile,
    home: &Path,
    config_dir: Option<&Path>,
    selected_targets: Option<&[String]>,
) -> Result<ApplyFingerprintResult, String> {
    let targets = resolve_explicit_targets(profile, selected_targets)?;
    let mut updated_files = Vec::new();
    let mut backups_created = Vec::new();
    let mut skipped_targets = Vec::new();

    for target_id in targets {
        let target_path = match resolve_fingerprint_target_path(target_id, home, config_dir) {
            Ok((_, p)) => p,
            Err(_) => {
                skipped_targets.push(target_id.to_string());
                continue;
            }
        };
        let (encoded, _, _) = match compute_fingerprint_file_bytes(profile, target_id, &target_path) {
            Ok(res) => res,
            Err(_) => {
                skipped_targets.push(target_id.to_string());
                continue;
            }
        };
        if let Some(backup) = backup_file_for_rollback(&target_path)? {
            backups_created.push(backup);
        }
        atomic_write_bytes_no_bak(&target_path, &encoded)?;
        updated_files.push(target_path.display().to_string());
    }

    let message = if updated_files.is_empty() {
        "未检测到可写入的 AI 客户端配置文件（不会凭空创建软件目录）。".to_string()
    } else {
        format!(
            "已将模拟软件指纹应用到 {} 个客户端配置（已自动备份，可在「操作与恢复」一键还原；重启客户端后生效）。",
            updated_files.len()
        )
    };
    let local_config_status = inspect_local_config_status(profile, home, config_dir);
    let outcome = if updated_files.is_empty() {
        ApplyOutcome::Skipped
    } else if local_config_status == LocalConfigStatus::Matched || skipped_targets.is_empty() {
        ApplyOutcome::Written
    } else {
        ApplyOutcome::Conflict
    };

    Ok(ApplyFingerprintResult {
        account_key: profile.account_key.clone(),
        outcome,
        local_config_status,
        updated_files,
        backups_created,
        skipped_targets,
        message,
    })
}

fn xml_escape(input: &str) -> String {
    input
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

// 只有显式选择的最小项目目录才能映射。解析链接后再排除主目录及其父级。
fn readonly_sandbox_project(project: &Path, home: &Path) -> Result<String, String> {
    if !project.is_absolute() || !project.is_dir() {
        return Err("请选择可访问的项目目录。".into());
    }
    let real = fs::canonicalize(project).map_err(|e| format!("无法核实共享目录: {e}"))?;
    let home = fs::canonicalize(home).map_err(|e| format!("无法核实主目录: {e}"))?;
    if real.parent().is_none() || home.starts_with(&real) {
        return Err("不能共享整个主目录或磁盘，请单独选择项目文件夹。".into());
    }
    // 保留调用方显示的绝对路径，避免把 Windows 扩展路径前缀写入配置。
    Ok(project.display().to_string())
}

pub fn export_windows_sandbox_wsb_at(
    output_dir: &Path,
    workspace_path: Option<&Path>,
) -> Result<ExportSandboxResult, String> {
    let valid_ws = match workspace_path {
        None => None,
        Some(project) => {
            let home = dirs::home_dir().ok_or("无法核实主目录，已取消共享。")?;
            Some(readonly_sandbox_project(project, &home)?)
        }
    };
    fs::create_dir_all(output_dir)
        .map_err(|e| format!("无法创建沙盒配置目录 {}: {e}", output_dir.display()))?;

    let mapped_block = if let Some(ref host_folder) = valid_ws {
        let escaped = xml_escape(host_folder);
        format!(
            r#"  <MappedFolders>
    <MappedFolder>
      <HostFolder>{escaped}</HostFolder>
      <SandboxFolder>C:\Users\WDAGUtilityAccount\Desktop\workspace</SandboxFolder>
      <ReadOnly>true</ReadOnly>
    </MappedFolder>
  </MappedFolders>
"#
        )
    } else {
        String::new()
    };

    let xml = format!(
        r#"<Configuration>
  <VGpu>Default</VGpu>
  <Networking>Disable</Networking>
  <AudioInput>Disable</AudioInput>
  <VideoInput>Disable</VideoInput>
  <ClipboardRedirection>Disable</ClipboardRedirection>
  <ProtectedClient>Enable</ProtectedClient>
{mapped_block}</Configuration>
"#
    );

    let wsb_path = output_dir.join("songsong-clean-sandbox.wsb");
    atomic_write_bytes_no_bak(&wsb_path, xml.as_bytes())?;

    Ok(ExportSandboxResult {
        wsb_path: wsb_path.display().to_string(),
        message: match &valid_ws {
            Some(path) => format!("已导出配置，尚未启动。沙盒可只读查看 {path}，网络与剪贴板已禁用。"),
            None => "已导出配置，尚未启动。未共享目录，网络与剪贴板已禁用。".to_string(),
        },
        mapped_workspace: valid_ws,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn generate_fresh_profile_produces_valid_distinct_ids() {
        let a = generate_fresh_profile("codex", "acc-1", "A@test.com");
        let b = generate_fresh_profile("codex", "acc-1", "A@test.com");

        assert!(Uuid::parse_str(&a.installation_id).is_ok());
        assert!(Uuid::parse_str(&a.dev_device_id).is_ok());
        assert_eq!(a.machine_id.len(), 64);
        assert_eq!(a.mac_machine_id.len(), 64);
        assert!(a.sqm_id.starts_with('{') && a.sqm_id.ends_with('}'));
        assert_ne!(a.installation_id, b.installation_id);
        assert_ne!(a.machine_id, b.machine_id);
        assert_ne!(a.dev_device_id, b.dev_device_id);
    }

    #[test]
    fn persistence_roundtrip_and_upsert() {
        let dir = tempdir().expect("tempdir");
        let path = dir.path().join(FINGERPRINT_PROFILES_FILE);

        let p1 = upsert_generated_profile_at(&path, "codex", "u1", "User 1").expect("upsert 1");
        let p2 = upsert_generated_profile_at(&path, "cursor", "u2", "User 2").expect("upsert 2");
        assert_eq!(list_profiles_at(&path).len(), 2);

        let p1_new = upsert_generated_profile_at(&path, "codex", "u1", "User 1").expect("rotate 1");
        let list = list_profiles_at(&path);
        assert_eq!(list.len(), 2);
        assert_ne!(p1.machine_id, p1_new.machine_id);
        assert!(list.iter().any(|p| p.account_key == p2.account_key));
    }

    #[test]
    fn apply_profile_backs_up_preserves_unrelated_json_and_skips_missing_ides() {
        let home_dir = tempdir().expect("home");
        let cfg_dir = tempdir().expect("cfg");

        let codex_dir = home_dir.path().join(".codex");
        fs::create_dir_all(&codex_dir).expect("codex dir");
        let install_file = codex_dir.join("installation_id");
        fs::write(&install_file, "old-install-id").expect("write old id");

        let cursor_storage = cfg_dir
            .path()
            .join("Cursor")
            .join("User")
            .join("globalStorage")
            .join("storage.json");
        fs::create_dir_all(cursor_storage.parent().unwrap()).expect("cursor storage dir");
        fs::write(
            &cursor_storage,
            r#"{"theme":"dark","telemetry.machineId":"real-host-id","keepMe":true}"#,
        )
        .expect("write cursor storage");

        let profile = generate_fresh_profile("cursor", "acc-x", "Account X");

        // Passing None MUST strictly target ONLY the profile's own platform ("cursor"),
        // leaving Codex installation_id untouched!
        let single_res = apply_profile_to_clients(&profile, home_dir.path(), Some(cfg_dir.path()), None)
            .expect("apply single");
        assert_eq!(single_res.updated_files.len(), 1);
        assert_eq!(fs::read_to_string(&install_file).unwrap(), "old-install-id");

        // Explicit multi-target list updates ONLY those exact targets
        let explicit = vec!["codex".to_string(), "cursor".to_string(), "kiro".to_string()];
        let res = apply_profile_to_clients(
            &profile,
            home_dir.path(),
            Some(cfg_dir.path()),
            Some(&explicit),
        )
        .expect("apply explicit");

        assert_eq!(res.updated_files.len(), 2);
        assert_eq!(res.backups_created.len(), 2);
        assert!(res.backups_created.iter().all(|b| b.contains(".privacy-backup-")));
        assert!(res.skipped_targets.contains(&"kiro".to_string()));
        assert_eq!(fs::read_to_string(&install_file).unwrap(), profile.installation_id);

        let updated_json: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&cursor_storage).unwrap()).unwrap();
        assert_eq!(updated_json["theme"], "dark");
        assert_eq!(updated_json["keepMe"], true);
        assert_eq!(updated_json["telemetry.machineId"], profile.machine_id);
        assert_eq!(updated_json["telemetry.devDeviceId"], profile.dev_device_id);
        assert_eq!(updated_json["telemetry.sqmId"], profile.sqm_id);
        assert_eq!(updated_json["telemetry.macMachineId"], profile.mac_machine_id);
    }

    #[test]
    fn export_windows_sandbox_wsb_escapes_xml_chars() {
        assert_eq!(xml_escape("A&B <proj> \"x\" 'y'"), "A&amp;B &lt;proj&gt; &quot;x&quot; &apos;y&apos;");

        let out_dir = tempdir().expect("out");
        let ws = out_dir.path().join("A&B 'proj'");
        fs::create_dir_all(&ws).expect("ws dir");

        assert!(readonly_sandbox_project(out_dir.path(), out_dir.path()).is_err());
        assert!(readonly_sandbox_project(&ws.join(".."), out_dir.path()).is_err());
        assert!(readonly_sandbox_project(out_dir.path(), &ws).is_err());
        let default = export_windows_sandbox_wsb_at(out_dir.path(), None).unwrap();
        let xml = fs::read_to_string(default.wsb_path).unwrap();
        assert!(default.mapped_workspace.is_none() && !xml.contains("<MappedFolder"));
        assert!(xml.contains("<Networking>Disable</Networking>"));
        let res = export_windows_sandbox_wsb_at(out_dir.path(), Some(&ws)).expect("export");
        let xml = fs::read_to_string(&res.wsb_path).expect("read wsb");
        assert!(xml.contains("<Configuration>"));
        assert!(xml.contains("<ReadOnly>true</ReadOnly>"));
        assert!(xml.contains("<Networking>Disable</Networking>"));
        assert!(xml.contains("<ClipboardRedirection>Disable</ClipboardRedirection>"));
        assert!(xml.contains("A&amp;B &apos;proj&apos;"));
        assert!(!xml.contains("A&B 'proj'"));
    }

    #[test]
    fn profile_matches_local_config_verifies_codex_and_ide_storage() {
        let home_dir = tempdir().expect("home");
        let cfg_dir = tempdir().expect("cfg");

        let codex_dir = home_dir.path().join(".codex");
        fs::create_dir_all(&codex_dir).expect("codex dir");
        let install_file = codex_dir.join("installation_id");
        let codex_profile = generate_fresh_profile("codex", "c1", "Codex 1");

        // Missing file -> false
        assert!(!profile_matches_local_config(&codex_profile, home_dir.path(), Some(cfg_dir.path())));

        // Mismatch -> false
        fs::write(&install_file, "other-id").expect("write other");
        assert!(!codex_profile.to_view_with_local_match(home_dir.path(), Some(cfg_dir.path())).matches_local_config);

        // Exact match (trimmed) -> true
        fs::write(&install_file, format!("{}\n", codex_profile.installation_id)).expect("write match");
        assert!(codex_profile.to_view_with_local_match(home_dir.path(), Some(cfg_dir.path())).matches_local_config);

        // IDE storage.json tests
        let agy_storage = cfg_dir
            .path()
            .join("Antigravity")
            .join("User")
            .join("globalStorage")
            .join("storage.json");
        fs::create_dir_all(agy_storage.parent().unwrap()).expect("agy dir");
        let agy_profile = generate_fresh_profile("antigravity", "a1", "Agy 1");

        // Corrupt JSON -> false
        fs::write(&agy_storage, "{bad json").expect("write corrupt");
        assert!(!profile_matches_local_config(&agy_profile, home_dir.path(), Some(cfg_dir.path())));

        // Partial match (missing macMachineId) -> false
        fs::write(
            &agy_storage,
            serde_json::json!({
                "telemetry.machineId": agy_profile.machine_id,
                "telemetry.devDeviceId": agy_profile.dev_device_id,
                "telemetry.sqmId": agy_profile.sqm_id,
            })
            .to_string(),
        )
        .expect("write partial");
        assert!(!profile_matches_local_config(&agy_profile, home_dir.path(), Some(cfg_dir.path())));

        // All 4 keys match -> true
        fs::write(
            &agy_storage,
            serde_json::json!({
                "telemetry.machineId": agy_profile.machine_id,
                "telemetry.devDeviceId": agy_profile.dev_device_id,
                "telemetry.sqmId": agy_profile.sqm_id,
                "telemetry.macMachineId": agy_profile.mac_machine_id,
                "theme": "dark"
            })
            .to_string(),
        )
        .expect("write full");
        assert!(agy_profile.to_view_with_local_match(home_dir.path(), Some(cfg_dir.path())).matches_local_config);

        // to_view() without paths stays not_checked / false
        assert_eq!(agy_profile.to_view().local_config_status, LocalConfigStatus::NotChecked);
        assert!(!agy_profile.to_view().matches_local_config);
    }

    #[test]
    fn corrupt_profile_archive_refuses_overwrite_and_preserves_bytes() {
        let dir = tempdir().expect("tempdir");
        let path = dir.path().join(FINGERPRINT_PROFILES_FILE);
        let corrupt = r#"[{"accountKey":"codex:old", broken json"#;
        fs::write(&path, corrupt).expect("write corrupt");

        let read_err = try_list_profiles_at(&path).expect_err("must reject corrupt json");
        assert!(matches!(read_err, ProfileReadError::CorruptJson(_)));

        let upsert_err = upsert_generated_profile_at(&path, "codex", "new", "New User")
            .expect_err("must not overwrite corrupt archive");
        assert!(upsert_err.contains("已损坏"));
        assert_eq!(fs::read_to_string(&path).expect("read back"), corrupt);

        let mark_err = mark_profile_applied_at(&path, "codex:old", &["/x".to_string()])
            .expect_err("must not overwrite corrupt archive on mark");
        assert!(mark_err.contains("已损坏"));
        assert_eq!(fs::read_to_string(&path).expect("read back"), corrupt);
    }

    #[test]
    fn missing_profile_archive_allows_initial_creation() {
        let dir = tempdir().expect("tempdir");
        let path = dir.path().join(FINGERPRINT_PROFILES_FILE);
        assert!(try_list_profiles_at(&path).expect("missing is ok").is_empty());
        upsert_generated_profile_at(&path, "codex", "first", "First").expect("init ok");
        assert_eq!(try_list_profiles_at(&path).expect("read back").len(), 1);
    }

    #[test]
    fn inspect_local_config_status_distinguishes_all_states() {
        let home_dir = tempdir().expect("home");
        let cfg_dir = tempdir().expect("cfg");
        let codex_dir = home_dir.path().join(".codex");
        fs::create_dir_all(&codex_dir).expect("codex dir");
        let install_file = codex_dir.join("installation_id");

        let codex = generate_fresh_profile("codex", "c1", "Codex");
        assert_eq!(
            inspect_local_config_status(&codex, home_dir.path(), Some(cfg_dir.path())),
            LocalConfigStatus::Missing
        );
        fs::write(&install_file, "different").expect("write mismatch");
        assert_eq!(
            inspect_local_config_status(&codex, home_dir.path(), Some(cfg_dir.path())),
            LocalConfigStatus::Mismatched
        );
        fs::write(&install_file, &codex.installation_id).expect("write match");
        assert_eq!(
            inspect_local_config_status(&codex, home_dir.path(), Some(cfg_dir.path())),
            LocalConfigStatus::Matched
        );

        let mut empty_id = codex.clone();
        empty_id.installation_id = "   ".to_string();
        assert_eq!(
            inspect_local_config_status(&empty_id, home_dir.path(), Some(cfg_dir.path())),
            LocalConfigStatus::Invalid
        );

        let agy = generate_fresh_profile("antigravity", "a1", "Agy");
        assert_eq!(
            inspect_local_config_status(&agy, home_dir.path(), None),
            LocalConfigStatus::NotChecked
        );
        let agy_storage = cfg_dir
            .path()
            .join("Antigravity")
            .join("User")
            .join("globalStorage")
            .join("storage.json");
        fs::create_dir_all(agy_storage.parent().unwrap()).expect("agy dir");
        fs::write(&agy_storage, "not-json").expect("write invalid json");
        assert_eq!(
            inspect_local_config_status(&agy, home_dir.path(), Some(cfg_dir.path())),
            LocalConfigStatus::Invalid
        );

        let unsupported = generate_fresh_profile("claude_manager", "cl1", "Claude");
        assert_eq!(
            inspect_local_config_status(&unsupported, home_dir.path(), Some(cfg_dir.path())),
            LocalConfigStatus::Unsupported
        );
    }

    #[test]
    fn antigravity_ide_is_not_aliased_to_classic_antigravity() {
        assert_eq!(normalize_fingerprint_target("antigravity"), Some("antigravity"));
        assert_eq!(normalize_fingerprint_target("antigravity_ide"), None);
        let ide_profile = generate_fresh_profile("antigravity_ide", "a1", "Agy IDE");
        let home_dir = tempdir().expect("home");
        let cfg_dir = tempdir().expect("cfg");
        assert_eq!(
            inspect_local_config_status(&ide_profile, home_dir.path(), Some(cfg_dir.path())),
            LocalConfigStatus::Unsupported
        );
    }

    #[test]
    fn concurrent_upserts_preserve_all_profiles() {
        let dir = tempdir().expect("tempdir");
        let path = Arc::new(dir.path().join(FINGERPRINT_PROFILES_FILE));
        let mut handles = Vec::new();
        for idx in 0..8 {
            let p = Arc::clone(&path);
            handles.push(std::thread::spawn(move || {
                upsert_generated_profile_at(
                    &p,
                    "codex",
                    &format!("acc-{idx}"),
                    &format!("Account {idx}"),
                )
                .expect("concurrent upsert should succeed");
            }));
        }
        for h in handles {
            h.join().expect("thread join");
        }
        let saved = try_list_profiles_at(&path).expect("saved archive must parse cleanly");
        assert_eq!(saved.len(), 8);
        for idx in 0..8 {
            let key = format!("codex:acc-{idx}");
            assert!(
                saved.iter().any(|p| p.account_key == key),
                "missing concurrent profile {key}"
            );
        }
    }

    #[test]
    fn external_modification_conflict_aborts_write_and_preserves_external_edit() {
        let dir = tempdir().expect("tempdir");
        let path = dir.path().join(FINGERPRINT_PROFILES_FILE);
        upsert_generated_profile_at(&path, "codex", "a", "Account A").expect("seed A");
        let snapshot_sha = read_profiles_archive_sha256(&path)
            .expect("read sha")
            .expect("file exists");

        // Simulate external modification adding Account B
        upsert_generated_profile_at(&path, "cursor", "b", "Account B").expect("external B");

        let err = upsert_generated_profile_checked_at(
            &path,
            "codex",
            "c",
            "Account C",
            Some(snapshot_sha.as_str()),
        )
        .expect_err("stale hash must abort write");
        assert!(err.contains("外部修改"));

        let saved = try_list_profiles_at(&path).expect("archive valid");
        assert_eq!(saved.len(), 2);
        assert!(saved.iter().any(|p| p.account_key == "codex:a"));
        assert!(saved.iter().any(|p| p.account_key == "cursor:b"));
        assert!(!saved.iter().any(|p| p.account_key == "codex:c"));
    }

    #[test]
    fn corrupt_archive_quarantine_preserves_raw_bytes_and_recovers() {
        let dir = tempdir().expect("tempdir");
        let path = dir.path().join(FINGERPRINT_PROFILES_FILE);
        let corrupt = b"[{\"accountKey\":\"codex:lost\", INVALID";
        fs::write(&path, corrupt).expect("write corrupt");

        assert!(upsert_generated_profile_at(&path, "codex", "x", "X").is_err());

        let quarantine_path =
            quarantine_corrupt_profiles_archive_at(&path).expect("quarantine succeeds");
        assert!(quarantine_path.exists());
        assert_eq!(fs::read(&quarantine_path).expect("read quarantine"), corrupt);
        assert_eq!(try_list_profiles_at(&path).expect("recovered empty").len(), 0);

        upsert_generated_profile_at(&path, "codex", "fresh", "Fresh").expect("upsert after recovery");
        assert_eq!(try_list_profiles_at(&path).expect("read back").len(), 1);
    }

    #[test]
    fn cross_process_lockfile_blocks_when_held_and_releases_on_drop() {
        let dir = tempdir().expect("tempdir");
        let path = dir.path().join(FINGERPRINT_PROFILES_FILE);
        let lock_path = lockfile_path_for(&path);
        let holder = OpenOptions::new()
            .create(true)
            .read(true)
            .write(true)
            .truncate(false)
            .open(&lock_path)
            .expect("open lockfile");
        holder.try_lock().expect("acquire simulated external lock");

        let err = upsert_generated_profile_at(&path, "codex", "blocked", "Blocked")
            .expect_err("active external OS lock must fail closed");
        assert!(err.contains("其他进程写入"));
        assert!(!path.exists());

        drop(holder);
        upsert_generated_profile_at(&path, "codex", "ok", "OK").expect("write succeeds after release");
        assert!(path.exists());
        // Verify lock is no longer held after drop (lockfile kept to avoid unlink races).
        let check = OpenOptions::new()
            .read(true)
            .write(true)
            .open(&lock_path)
            .expect("reopen lockfile");
        check.try_lock().expect("lock must be released on drop");
    }

    #[test]
    fn fingerprint_contract_json_matches_ts_schema() {
        let profile = generate_fresh_profile("codex", "acc-1", "User 1");
        let view = profile.to_view();
        let v = serde_json::to_value(&view).expect("serialize view");
        let obj = v.as_object().expect("view object");
        for key in [
            "accountKey",
            "platformId",
            "accountId",
            "accountLabel",
            "mode",
            "installationIdMasked",
            "machineIdMasked",
            "devDeviceIdMasked",
            "sqmIdMasked",
            "appliedTargets",
            "localConfigStatus",
            "matchesLocalConfig",
            "createdAt",
            "updatedAt",
            "lastAppliedAt",
        ] {
            assert!(obj.contains_key(key), "missing FingerprintProfileView key {key}");
        }
        assert_eq!(obj["localConfigStatus"], "not_checked");

        let res = ApplyFingerprintResult {
            account_key: profile.account_key,
            outcome: ApplyOutcome::AlreadyMatched,
            local_config_status: LocalConfigStatus::Matched,
            updated_files: Vec::new(),
            backups_created: Vec::new(),
            skipped_targets: Vec::new(),
            message: "ok".to_string(),
        };
        let rv = serde_json::to_value(&res).expect("serialize apply result");
        let robj = rv.as_object().expect("apply result object");
        assert_eq!(robj["outcome"], "already_matched");
        assert_eq!(robj["localConfigStatus"], "matched");
        for key in ["accountKey", "outcome", "localConfigStatus", "updatedFiles", "backupsCreated", "skippedTargets", "message"] {
            assert!(robj.contains_key(key), "missing ApplyFingerprintResult key {key}");
        }
    }
}
