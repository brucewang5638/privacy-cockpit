//! Real persisted privacy consent gate and Windows DPAPI credential vault (P0-03).
//!
//! Safety guarantees:
//! - Collection consent persists on disk and is enforced on backend sync/query commands.
//! - Re-enabling consent records `resumed_at_ts` so callers do not silently backfill paused gaps.
//! - Secrets stored in Windows DPAPI vault are encrypted with user-scoped CryptProtectData
//!   (CRYPTPROTECT_UI_FORBIDDEN) and NEVER written in plaintext or logged.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

/// Session-wide fail-closed latch: once the user asks to pause collection,
/// this stays true for the process lifetime until a consented enable is
/// successfully persisted to disk (even if the pause write itself fails).
static SESSION_FORCE_PAUSED: AtomicBool = AtomicBool::new(false);

pub const VAULT_DIR_PROD: &str = "privacy-cockpit";
pub const VAULT_DIR_DEV: &str = "privacy-cockpit-dev";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrivacyConsentConfig {
    pub basic_usage_stats_enabled: bool,
    pub local_semantic_enabled: bool,
    pub paused_since_ts: Option<i64>,
    pub resumed_at_ts: Option<i64>,
    pub updated_at: i64,
    #[serde(default = "default_consent_state")]
    pub consent_state: String, // "uninitialized" | "configured" | "corrupt" | "read_error"
}

fn default_consent_state() -> String {
    "uninitialized".to_string()
}

impl PrivacyConsentConfig {
    fn fail_closed(state: &str) -> Self {
        Self {
            basic_usage_stats_enabled: false,
            local_semantic_enabled: false,
            paused_since_ts: None,
            resumed_at_ts: None,
            updated_at: Utc::now().timestamp(),
            consent_state: state.to_string(),
        }
    }
}

impl Default for PrivacyConsentConfig {
    fn default() -> Self {
        Self::fail_closed("uninitialized")
    }
}

pub fn is_dev_vault_profile() -> bool {
    if let Ok(value) = std::env::var("PRIVACY_COCKPIT_PROFILE")
        .or_else(|_| std::env::var("COCKPIT_TOOLS_PROFILE"))
    {
        if value.trim().eq_ignore_ascii_case("dev") {
            return true;
        }
        if value.trim().eq_ignore_ascii_case("prod") {
            return false;
        }
    }
    cfg!(debug_assertions)
}

pub fn app_privacy_dir_for(base: &Path, dev: bool) -> PathBuf {
    base.join(if dev { VAULT_DIR_DEV } else { VAULT_DIR_PROD })
}

pub fn app_privacy_dir() -> Result<PathBuf, String> {
    let dir = if let Ok(explicit) = std::env::var("PRIVACY_COCKPIT_VAULT_DIR") {
        let trimmed = explicit.trim();
        if !trimmed.is_empty() {
            PathBuf::from(trimmed)
        } else {
            let base = dirs::data_local_dir()
                .or_else(dirs::home_dir)
                .ok_or_else(|| "Cannot resolve local data directory".to_string())?;
            app_privacy_dir_for(&base, is_dev_vault_profile())
        }
    } else {
        let base = dirs::data_local_dir()
            .or_else(dirs::home_dir)
            .ok_or_else(|| "Cannot resolve local data directory".to_string())?;
        app_privacy_dir_for(&base, is_dev_vault_profile())
    };
    fs::create_dir_all(&dir)
        .map_err(|e| format!("Failed to create privacy data dir {}: {e}", dir.display()))?;
    Ok(dir)
}

pub fn default_consent_path() -> Result<PathBuf, String> {
    Ok(app_privacy_dir()?.join("privacy_consent.json"))
}

pub fn default_vault_path() -> Result<PathBuf, String> {
    Ok(app_privacy_dir()?.join("privacy_dpapi_vault.json"))
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    format!("{:x}", hasher.finalize())
}

fn backup_path_for(target: &Path) -> PathBuf {
    let name = target
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("file");
    target.with_file_name(format!("{name}.bak"))
}

/// Safely replace `target` atomically WITHOUT creating a sidecar `.bak` file next to it.
/// Used for managed user configs & project files whose backups live strictly in
/// the controlled `app_privacy_dir/backups/` directory with explicit manifest tracking.
pub fn atomic_write_bytes_no_bak(target: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create dir {}: {e}", parent.display()))?;
    }
    let mut last_err = String::new();
    for attempt in 0..5 {
        match crate::atomic_io::write_bytes_atomic(target, bytes) {
            Ok(()) => return Ok(()),
            Err(err) => {
                last_err = err;
                let retryable = last_err.contains("Permission denied")
                    || last_err.contains("Access is denied")
                    || last_err.contains("os error 5")
                    || last_err.contains("os error 32")
                    || last_err.contains("sharing violation");
                if !retryable || attempt == 4 {
                    break;
                }
                std::thread::sleep(Duration::from_millis(20 * (attempt + 1) as u64));
            }
        }
    }
    Err(last_err)
}

/// Safely replace `target` without ever deleting the existing file first.
/// Reuses `atomic_write::write_bytes_atomic` (per-path mutex, fsynced temp file,
/// direct atomic rename), keeps a rolling `.bak` of the previous non-empty file,
/// and retries transient Windows sharing/permission locks briefly.
pub fn atomic_write_bytes(target: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create dir {}: {e}", parent.display()))?;
    }
    if target.is_file() {
        if let Ok(existing) = fs::read(target) {
            if !existing.is_empty() {
                let backup = backup_path_for(target);
                let _ = crate::atomic_io::write_bytes_atomic(&backup, &existing);
            }
        }
    }
    let mut last_err = String::new();
    for attempt in 0..5 {
        match crate::atomic_io::write_bytes_atomic(target, bytes) {
            Ok(()) => return Ok(()),
            Err(err) => {
                last_err = err;
                let retryable = last_err.contains("Permission denied")
                    || last_err.contains("Access is denied")
                    || last_err.contains("os error 5")
                    || last_err.contains("os error 32")
                    || last_err.contains("sharing violation");
                if !retryable || attempt == 4 {
                    break;
                }
                std::thread::sleep(Duration::from_millis(20 * (attempt + 1) as u64));
            }
        }
    }
    Err(last_err)
}

pub fn read_consent_at(path: &Path) -> PrivacyConsentConfig {
    let raw = match fs::read_to_string(path) {
        Ok(raw) => raw,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            return PrivacyConsentConfig::fail_closed("uninitialized");
        }
        Err(_) => {
            return PrivacyConsentConfig::fail_closed("read_error");
        }
    };
    match serde_json::from_str::<PrivacyConsentConfig>(&raw) {
        Ok(mut cfg) => {
            if cfg.consent_state.is_empty() || cfg.consent_state == "uninitialized" {
                cfg.consent_state = "configured".to_string();
            }
            cfg
        }
        Err(_) => PrivacyConsentConfig::fail_closed("corrupt"),
    }
}

pub fn set_consent_at(
    path: &Path,
    basic_usage_stats_enabled: bool,
    local_semantic_enabled: bool,
) -> Result<PrivacyConsentConfig, String> {
    let prev = read_consent_at(path);
    let now = Utc::now().timestamp();
    let (paused_since_ts, resumed_at_ts) =
        match (prev.basic_usage_stats_enabled, basic_usage_stats_enabled) {
            (true, false) => (Some(now), prev.resumed_at_ts),
            (false, true) => (None, Some(now)),
            (false, false) => (prev.paused_since_ts.or(Some(now)), prev.resumed_at_ts),
            (true, true) => (None, prev.resumed_at_ts),
        };

    let next = PrivacyConsentConfig {
        basic_usage_stats_enabled,
        local_semantic_enabled: basic_usage_stats_enabled && local_semantic_enabled,
        paused_since_ts,
        resumed_at_ts,
        updated_at: now,
        consent_state: "configured".to_string(),
    };
    let json = serde_json::to_vec_pretty(&next)
        .map_err(|e| format!("Failed to serialize consent config: {e}"))?;
    atomic_write_bytes(path, &json)?;
    Ok(next)
}

pub fn assert_collection_authorized_at(path: &Path) -> Result<PrivacyConsentConfig, String> {
    let cfg = read_consent_at(path);
    if !cfg.basic_usage_stats_enabled {
        let msg = match cfg.consent_state.as_str() {
            "uninitialized" => "尚未授权数据采集，请先在「隐私防护 → 自身隐私」中确认授权。",
            "corrupt" => "隐私授权文件已损坏，已自动暂停数据采集，请重新确认授权。",
            "read_error" => "读取隐私授权文件失败，已自动暂停数据采集，请检查权限。",
            _ => "数据采集已在「自身隐私」中关闭，后台已停止读取与统计。",
        };
        return Err(msg.to_string());
    }
    Ok(cfg)
}

pub fn get_consent() -> PrivacyConsentConfig {
    if SESSION_FORCE_PAUSED.load(Ordering::Acquire) {
        return PrivacyConsentConfig {
            basic_usage_stats_enabled: false,
            local_semantic_enabled: false,
            paused_since_ts: Some(Utc::now().timestamp()),
            resumed_at_ts: None,
            updated_at: Utc::now().timestamp(),
            consent_state: "session_paused".to_string(),
        };
    }
    match default_consent_path() {
        Ok(p) => read_consent_at(&p),
        Err(_) => PrivacyConsentConfig::fail_closed("read_error"),
    }
}

pub fn set_consent(
    basic_usage_stats_enabled: bool,
    local_semantic_enabled: bool,
) -> Result<PrivacyConsentConfig, String> {
    if !basic_usage_stats_enabled {
        // Fail-closed immediately for the current session even if persistence fails.
        SESSION_FORCE_PAUSED.store(true, Ordering::Release);
    }
    let p = default_consent_path()?;
    let saved = set_consent_at(&p, basic_usage_stats_enabled, local_semantic_enabled)?;
    if saved.basic_usage_stats_enabled {
        SESSION_FORCE_PAUSED.store(false, Ordering::Release);
    }
    Ok(saved)
}

pub fn assert_collection_authorized() -> Result<PrivacyConsentConfig, String> {
    if SESSION_FORCE_PAUSED.load(Ordering::Acquire) {
        return Err("本次会话已强制暂停数据采集（授权同步失败或已关闭），请重试保存授权。".to_string());
    }
    let p = default_consent_path()?;
    assert_collection_authorized_at(&p)
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct DpapiVaultFile {
    version: u32,
    entries: BTreeMap<String, VaultEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VaultEntry {
    protection: String, // "dpapi-user" on Windows
    ciphertext_b64: String,
    updated_at: i64,
}

#[cfg(target_os = "windows")]
fn protect_bytes(plaintext: &[u8]) -> Result<Vec<u8>, String> {
    use std::ptr;
    use windows::Win32::Foundation::{LocalFree, HLOCAL};
    use windows::Win32::Security::Cryptography::{
        CryptProtectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };

    let input = CRYPT_INTEGER_BLOB {
        cbData: plaintext.len() as u32,
        pbData: plaintext.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: ptr::null_mut(),
    };

    let ok = unsafe {
        CryptProtectData(
            &input,
            None,
            None,
            None,
            None,
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
    };
    if let Err(e) = ok {
        return Err(format!("Windows DPAPI CryptProtectData failed: {e}"));
    }

    let encrypted = unsafe {
        std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec()
    };
    unsafe {
        let _ = LocalFree(HLOCAL(output.pbData as *mut _));
    }
    Ok(encrypted)
}

#[cfg(target_os = "windows")]
fn unprotect_bytes(ciphertext: &[u8]) -> Result<Vec<u8>, String> {
    use std::ptr;
    use windows::Win32::Foundation::{LocalFree, HLOCAL};
    use windows::Win32::Security::Cryptography::{
        CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };

    let input = CRYPT_INTEGER_BLOB {
        cbData: ciphertext.len() as u32,
        pbData: ciphertext.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: ptr::null_mut(),
    };

    let ok = unsafe {
        CryptUnprotectData(
            &input,
            None,
            None,
            None,
            None,
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
    };
    if let Err(e) = ok {
        return Err(format!("Windows DPAPI CryptUnprotectData failed: {e}"));
    }

    let decrypted = unsafe {
        std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec()
    };
    unsafe {
        let _ = LocalFree(HLOCAL(output.pbData as *mut _));
    }
    Ok(decrypted)
}

#[cfg(not(target_os = "windows"))]
fn protect_bytes(_plaintext: &[u8]) -> Result<Vec<u8>, String> {
    Err("DPAPI credential vault is currently implemented for Windows only".to_string())
}

#[cfg(not(target_os = "windows"))]
fn unprotect_bytes(_ciphertext: &[u8]) -> Result<Vec<u8>, String> {
    Err("DPAPI credential vault is currently implemented for Windows only".to_string())
}

fn read_vault_file(path: &Path) -> Result<DpapiVaultFile, String> {
    if !path.exists() {
        return Ok(DpapiVaultFile {
            version: 1,
            entries: BTreeMap::new(),
        });
    }
    let raw = fs::read_to_string(path)
        .map_err(|e| format!("Failed to read vault file {}: {e}", path.display()))?;
    serde_json::from_str::<DpapiVaultFile>(&raw)
        .map_err(|e| format!("Vault file corrupted {}: {e}", path.display()))
}

pub fn store_secret_at(path: &Path, key: &str, secret: &str) -> Result<(), String> {
    let trimmed_key = key.trim();
    if trimmed_key.is_empty() {
        return Err("Secret key must not be empty".to_string());
    }
    if secret.is_empty() {
        return Err("Secret value must not be empty".to_string());
    }
    let mut vault = read_vault_file(path)?;
    vault.version = 1;
    let encrypted = protect_bytes(secret.as_bytes())?;
    vault.entries.insert(
        trimmed_key.to_string(),
        VaultEntry {
            protection: if cfg!(target_os = "windows") {
                "dpapi-user".to_string()
            } else {
                "unsupported".to_string()
            },
            ciphertext_b64: BASE64.encode(encrypted),
            updated_at: Utc::now().timestamp(),
        },
    );
    let json = serde_json::to_vec_pretty(&vault)
        .map_err(|e| format!("Failed to serialize vault: {e}"))?;
    atomic_write_bytes(path, &json)
}

pub fn read_secret_at(path: &Path, key: &str) -> Result<Option<String>, String> {
    let vault = read_vault_file(path)?;
    let Some(entry) = vault.entries.get(key.trim()) else {
        return Ok(None);
    };
    let cipher = BASE64
        .decode(entry.ciphertext_b64.as_bytes())
        .map_err(|e| format!("Invalid vault base64: {e}"))?;
    let plain = unprotect_bytes(&cipher)?;
    let text = String::from_utf8(plain).map_err(|e| format!("Invalid secret utf-8: {e}"))?;
    Ok(Some(text))
}

pub fn has_secret_at(path: &Path, key: &str) -> Result<bool, String> {
    let vault = read_vault_file(path)?;
    Ok(vault.entries.contains_key(key.trim()))
}

pub fn delete_secret_at(path: &Path, key: &str) -> Result<bool, String> {
    let mut vault = read_vault_file(path)?;
    let removed = vault.entries.remove(key.trim()).is_some();
    if removed {
        let json = serde_json::to_vec_pretty(&vault)
            .map_err(|e| format!("Failed to serialize vault: {e}"))?;
        atomic_write_bytes(path, &json)?;
    }
    Ok(removed)
}

/// Migrates specified plaintext fields from a JSON config file into the DPAPI vault FIRST,
/// and scrubs them from the source JSON ONLY after encryption succeeds.
pub fn migrate_plaintext_json_secrets(
    source_path: &Path,
    vault_path: &Path,
    key_prefix: &str,
    secret_keys: &[&str],
) -> Result<Vec<String>, String> {
    if !source_path.exists() {
        return Ok(Vec::new());
    }
    let raw = fs::read_to_string(source_path)
        .map_err(|e| format!("Failed to read {}: {e}", source_path.display()))?;
    let mut root: serde_json::Value = serde_json::from_str(&raw)
        .map_err(|e| format!("Malformed JSON in {}: {e}", source_path.display()))?;
    let obj = root
        .as_object_mut()
        .ok_or_else(|| "Source JSON root must be an object".to_string())?;

    let mut migrated = Vec::new();
    for field in secret_keys {
        let value_opt = obj
            .get(*field)
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
            .filter(|s| !s.trim().is_empty());
        if let Some(secret) = value_opt {
            let vault_key = format!("{key_prefix}:{field}");
            store_secret_at(vault_path, &vault_key, &secret)?;
            obj.remove(*field);
            migrated.push(vault_key);
        }
    }

    if !migrated.is_empty() {
        let cleaned = serde_json::to_vec_pretty(&root)
            .map_err(|e| format!("Failed to serialize migrated JSON: {e}"))?;
        atomic_write_bytes(source_path, &cleaned)?;
    }

    Ok(migrated)
}

/// Scans arbitrary files to verify a given synthetic secret never leaked in plaintext.
pub fn find_plaintext_secret_leaks(paths: &[PathBuf], secret_needle: &str) -> Vec<PathBuf> {
    if secret_needle.is_empty() {
        return Vec::new();
    }
    let mut leaked = Vec::new();
    for p in paths {
        if let Ok(content) = fs::read_to_string(p) {
            if content.contains(secret_needle) {
                leaked.push(p.clone());
            }
        }
    }
    leaked
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn consent_fails_closed_when_missing_or_corrupt_and_persists_explicit_choice() {
        let dir = tempdir().expect("tempdir");
        let path = dir.path().join("privacy_consent.json");

        // Missing file -> MUST block collection (fail-closed)
        let missing = read_consent_at(&path);
        assert!(!missing.basic_usage_stats_enabled);
        assert!(!missing.local_semantic_enabled);
        assert_eq!(missing.consent_state, "uninitialized");
        assert!(assert_collection_authorized_at(&path).is_err());

        // Corrupt JSON -> MUST block collection (fail-closed)
        fs::write(&path, "{not valid json").expect("write corrupt");
        let corrupt = read_consent_at(&path);
        assert!(!corrupt.basic_usage_stats_enabled);
        assert_eq!(corrupt.consent_state, "corrupt");
        assert!(assert_collection_authorized_at(&path).is_err());

        // Explicit opt-in -> allowed and persisted across reload
        let enabled = set_consent_at(&path, true, true).expect("enable consent");
        assert!(enabled.basic_usage_stats_enabled);
        assert!(enabled.local_semantic_enabled);
        assert!(enabled.resumed_at_ts.is_some());
        assert!(assert_collection_authorized_at(&path).is_ok());

        // Explicit pause -> blocked and persisted across reload
        let paused = set_consent_at(&path, false, false).expect("pause consent");
        assert!(!paused.basic_usage_stats_enabled);
        assert!(paused.paused_since_ts.is_some());
        assert!(assert_collection_authorized_at(&path).is_err());

        // Re-enable -> records resumed_at_ts so caller knows not to backfill paused gap
        let resumed = set_consent_at(&path, true, false).expect("resume basic only");
        assert!(resumed.basic_usage_stats_enabled);
        assert!(!resumed.local_semantic_enabled);
        assert!(resumed.paused_since_ts.is_none());
        assert!(resumed.resumed_at_ts.is_some());
    }

    #[test]
    fn atomic_write_keeps_backup_survives_directory_conflict_and_handles_concurrency() {
        let dir = tempdir().expect("tempdir");
        let target = dir.path().join("vault.json");
        atomic_write_bytes(&target, br#"{"version":1}"#).expect("write v1");
        atomic_write_bytes(&target, br#"{"version":2}"#).expect("write v2");

        assert_eq!(fs::read(&target).unwrap(), br#"{"version":2}"#);
        let bak = backup_path_for(&target);
        assert_eq!(fs::read(&bak).unwrap(), br#"{"version":1}"#);

        // Concurrent writes must always leave valid JSON.
        std::thread::scope(|scope| {
            for i in 0..8 {
                let p = target.clone();
                scope.spawn(move || {
                    let payload = format!(r#"{{"version":{}}}"#, i + 10);
                    atomic_write_bytes(&p, payload.as_bytes()).expect("concurrent write");
                });
            }
        });
        let final_json: serde_json::Value =
            serde_json::from_slice(&fs::read(&target).unwrap()).expect("valid json");
        assert!(final_json["version"].as_i64().unwrap() >= 10);

        // Directory collision cannot silently delete an existing file.
        let dir_target = dir.path().join("conflict.json");
        fs::create_dir_all(&dir_target).unwrap();
        assert!(atomic_write_bytes(&dir_target, br#"{"bad":true}"#).is_err());
        assert!(dir_target.is_dir());
    }

    #[test]
    fn vault_dirs_are_isolated_for_prod_and_dev() {
        let base = Path::new("/example/localappdata");
        assert_eq!(app_privacy_dir_for(base, false), base.join("privacy-cockpit"));
        assert_eq!(app_privacy_dir_for(base, true), base.join("privacy-cockpit-dev"));
        assert_ne!(app_privacy_dir_for(base, false), app_privacy_dir_for(base, true));
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn dpapi_vault_roundtrips_and_never_writes_plaintext() {
        let dir = tempdir().expect("tempdir");
        let vault = dir.path().join("privacy_dpapi_vault.json");
        let synthetic_secret = "SYNTHETIC_KEY_DPAPI_TEST_000011112222";

        store_secret_at(&vault, "codex:demo-account-1", synthetic_secret).expect("store dpapi");
        assert!(has_secret_at(&vault, "codex:demo-account-1").expect("has secret"));

        // Verify disk file does NOT contain plaintext secret bytes
        let leaks = find_plaintext_secret_leaks(&[vault.clone()], synthetic_secret);
        assert!(leaks.is_empty(), "plaintext leaked into {:?}", leaks);

        let recovered = read_secret_at(&vault, "codex:demo-account-1")
            .expect("read dpapi")
            .expect("secret exists");
        assert_eq!(recovered, synthetic_secret);

        assert!(delete_secret_at(&vault, "codex:demo-account-1").expect("delete dpapi"));
        assert!(!has_secret_at(&vault, "codex:demo-account-1").expect("has deleted"));
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn dpapi_migration_encrypts_and_scrubs_plaintext_and_rejects_corrupt_ciphertext() {
        let dir = tempdir().expect("tempdir");
        let source = dir.path().join("legacy_accounts.json");
        let vault = dir.path().join("privacy_dpapi_vault.json");
        let synthetic = "sk-MIGRATION_SYNTHETIC_000999";
        fs::write(
            &source,
            format!(r#"{{"name":"demo","apiKey":"{synthetic}"}}"#),
        )
        .expect("write legacy source");

        let migrated = migrate_plaintext_json_secrets(&source, &vault, "demo", &["apiKey"])
            .expect("migrate secrets");
        assert_eq!(migrated, vec!["demo:apiKey".to_string()]);

        // Zero plaintext remains in source OR vault
        let leaks = find_plaintext_secret_leaks(&[source.clone(), vault.clone()], synthetic);
        assert!(leaks.is_empty(), "plaintext leaked into {:?}", leaks);
        assert_eq!(
            read_secret_at(&vault, "demo:apiKey").unwrap().as_deref(),
            Some(synthetic)
        );

        // Corrupt ciphertext -> MUST return Err without falling back to plaintext
        let corrupted = fs::read_to_string(&vault)
            .unwrap()
            .replace("ciphertextB64", "ciphertextB64");
        let mut vjson: serde_json::Value = serde_json::from_str(&corrupted).unwrap();
        vjson["entries"]["demo:apiKey"]["ciphertextB64"] = serde_json::json!("AAAA_CORRUPT_BLOB");
        fs::write(&vault, serde_json::to_vec_pretty(&vjson).unwrap()).unwrap();
        assert!(read_secret_at(&vault, "demo:apiKey").is_err());
    }
}
