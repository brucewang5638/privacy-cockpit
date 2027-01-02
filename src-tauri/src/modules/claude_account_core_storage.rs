// Claude 账号模块：Claude account models, storage paths, indexing and deduplication。
// 通过 include! 保持原 modules::claude_account 作用域和私有调用关系。
use crate::models::claude::{
    ClaudeAccount, ClaudeAccountIndex, ClaudeAuthMode, ClaudeDesktopGatewayModel,
    ClaudeDesktopGatewayModelMapping, ClaudeDesktopGatewayModelsResult,
    ClaudeQuota, ClaudeQuotaErrorInfo,
};
use crate::modules::{account, atomic_write, logger};
#[cfg(target_os = "macos")]
use aes::Aes128;
#[cfg(target_os = "windows")]
use aes_gcm::aead::generic_array::GenericArray as AesGcmGenericArray;
#[cfg(target_os = "windows")]
use aes_gcm::aead::Aead as AesGcmAead;
#[cfg(target_os = "windows")]
use aes_gcm::{Aes256Gcm, KeyInit as AesGcmKeyInit, Nonce as AesGcmNonce};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
#[cfg(target_os = "macos")]
use cbc::cipher::block_padding::Pkcs7;
#[cfg(target_os = "macos")]
use cbc::cipher::{BlockDecryptMut, KeyIvInit};
#[cfg(target_os = "macos")]
use pbkdf2::pbkdf2_hmac;
use rand::RngCore;
use regex::Regex;
use reqwest::header::{HeaderMap, HeaderValue, ACCEPT, AUTHORIZATION, CONTENT_TYPE, USER_AGENT};
use rusqlite::{params, Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
#[cfg(target_os = "macos")]
use sha1::Sha1;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use url::{form_urlencoded, Url};
#[cfg(target_os = "windows")]
use windows::Win32::Foundation::{LocalFree, HLOCAL};
#[cfg(target_os = "windows")]
use windows::Win32::Security::Cryptography::{CryptUnprotectData, CRYPT_INTEGER_BLOB};

const ACCOUNTS_INDEX_FILE: &str = "claude_accounts.json";
const ACCOUNTS_DIR: &str = "claude_accounts";
const CLAUDE_OAUTH_TOKEN_URL: &str = "https://platform.claude.com/v1/oauth/token";
const CLAUDE_OAUTH_USAGE_URL: &str = "https://api.anthropic.com/api/oauth/usage";
const CLAUDE_OAUTH_CLIENT_ID: &str = "9d1c250a-e61b-44d9-88ed-5944d1962f5e";
const CLAUDE_OAUTH_BETA_HEADER: &str = "oauth-2025-04-20";
const CLAUDE_TOKEN_EXPIRY_BUFFER_MS: i64 = 5 * 60 * 1000;
const CLAUDE_CODE_CREDENTIALS_FILE: &str = ".credentials.json";
const CLAUDE_CODE_CONFIG_FILE: &str = ".config.json";
const CLAUDE_CODE_GLOBAL_CONFIG_FILE: &str = ".claude.json";
const CLAUDE_CODE_SETTINGS_FILE: &str = "settings.json";
const CLAUDE_CODE_SETTINGS_MANAGED_ENV_KEYS_FILE: &str =
    "claude_cli_settings_managed_env_keys.json";
#[cfg(target_os = "macos")]
const CLAUDE_CODE_KEYCHAIN_SERVICE_PREFIX: &str = "Claude Code";
#[cfg(target_os = "macos")]
const CLAUDE_CODE_KEYCHAIN_CREDENTIALS_SUFFIX: &str = "-credentials";
const CLAUDE_CODE_API_ENV_KEYS: &[&str] = &[
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_AUTH_TOKEN",
    "ANTHROPIC_BASE_URL",
    "ANTHROPIC_MODEL",
    "ANTHROPIC_DEFAULT_HAIKU_MODEL",
    "ANTHROPIC_DEFAULT_SONNET_MODEL",
    "ANTHROPIC_DEFAULT_OPUS_MODEL",
    "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC",
    "CLAUDE_CODE_ATTRIBUTION_HEADER",
];

const CLAUDE_DESKTOP_LOGIN_STATE_FILE: &str = "claude_desktop_login_pending.json";
pub(crate) const CLAUDE_DESKTOP_PROFILES_DIR: &str = "claude_desktop_profiles";
const CLAUDE_DESKTOP_LOGIN_DIR: &str = "claude_desktop_login";
const CLAUDE_DESKTOP_CONFIG_FILE_NAME: &str = "claude_desktop_config.json";
const CLAUDE_DESKTOP_CONFIG_LIBRARY_DIR: &str = "configLibrary";
const CLAUDE_DESKTOP_THREEP_DIR_NAME: &str = "Claude-3p";
const CLAUDE_DESKTOP_AUTH_HELPER_SCRIPT: &str = "scripts/claude-desktop-auth-helper.cjs";
const CLAUDE_DESKTOP_AUTH_STATUS_FILE: &str = "claude_desktop_auth_status.json";
const CLAUDE_DESKTOP_AUTH_EXPORT_FILE: &str = "claude_desktop_auth_export.json";
const CLAUDE_DESKTOP_COOKIE_EXPORT_FILE: &str = "claude_desktop_cookie_probe_cookies.json";
const CLAUDE_DESKTOP_LOGIN_PROGRESS_EVENT: &str = "claude:desktop-login-progress";
const CLAUDE_DESKTOP_ELECTRON_RUNTIME_DIR: &str = "electron_runtime";
const CLAUDE_DESKTOP_ELECTRON_VERSION: &str = "42.4.0";
#[cfg(target_os = "macos")]
const CLAUDE_DESKTOP_BUNDLE_ID_MACOS: &str = "com.anthropic.claudefordesktop";
const CLAUDE_DESKTOP_LOGIN_TIMEOUT_SECONDS: i64 = 30 * 60;
const CLAUDE_DESKTOP_AUTH_EXPORT_WAIT_SECONDS: u64 = 8;
const CLAUDE_DESKTOP_HIDDEN_PROBE_COOLDOWN_SECONDS: u64 = 10 * 60;
const CLAUDE_DESKTOP_HIDDEN_PROBE_FAILURE_COOLDOWN_SECONDS: u64 = 30;
const CLAUDE_DESKTOP_REQUIRED_COOKIE_NAMES: &[&str] = &["sessionKey", "lastActiveOrg"];
const CHROMIUM_EPOCH_OFFSET_MS: i64 = 11_644_473_600_000;
const CLAUDE_DESKTOP_LOCAL_PROFILE_MAX_FILES: usize = 600;
const CLAUDE_DESKTOP_LOCAL_PROFILE_MAX_FILE_BYTES: u64 = 5 * 1024 * 1024;
const CLAUDE_DESKTOP_LOCAL_PROFILE_SCAN_DIRS: &[&str] = &[
    "IndexedDB",
    "Local Storage",
    "Session Storage",
    "Cache/Cache_Data",
];
const CLAUDE_DESKTOP_PROFILE_ITEMS: &[&str] = &[
    "Local State",
    "Preferences",
    "Cookies",
    "Cookies-journal",
    "Cookies-wal",
    "Cookies-shm",
    #[cfg(target_os = "windows")]
    "Default/Cookies",
    #[cfg(target_os = "windows")]
    "Default/Cookies-journal",
    #[cfg(target_os = "windows")]
    "Default/Cookies-wal",
    #[cfg(target_os = "windows")]
    "Default/Cookies-shm",
    #[cfg(target_os = "windows")]
    "Default/Network/Cookies",
    #[cfg(target_os = "windows")]
    "Default/Network/Cookies-journal",
    #[cfg(target_os = "windows")]
    "Default/Network/Cookies-wal",
    #[cfg(target_os = "windows")]
    "Default/Network/Cookies-shm",
    "Network",
    "DIPS",
    "DIPS-wal",
    "SharedStorage",
    "SharedStorage-wal",
    "WebStorage",
    "Local Storage",
    "IndexedDB",
    "Session Storage",
    "Service Worker",
    "ant-did",
    "config.json",
    "config.json.bak",
    CLAUDE_DESKTOP_CONFIG_FILE_NAME,
];
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub(crate) static CLAUDE_DESKTOP_SWITCH_LOCK: Mutex<()> = Mutex::new(());
static CLAUDE_DESKTOP_ELECTRON_RUNTIME_LOCK: std::sync::LazyLock<Mutex<()>> =
    std::sync::LazyLock::new(|| Mutex::new(()));
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct DesktopHiddenProbeAttempt {
    attempted_at: Instant,
    cooldown: Duration,
}

static CLAUDE_DESKTOP_HIDDEN_PROBE_ATTEMPTS: std::sync::LazyLock<
    Mutex<HashMap<String, DesktopHiddenProbeAttempt>>,
> = std::sync::LazyLock::new(|| Mutex::new(HashMap::new()));
static EMAIL_RE: std::sync::LazyLock<Regex> = std::sync::LazyLock::new(|| {
    Regex::new(r"(?i)[a-z0-9._%+\-]{1,64}@[a-z0-9.\-]{2,253}\.[a-z]{2,24}")
        .expect("valid email regex")
});
static UUID_RE: std::sync::LazyLock<Regex> = std::sync::LazyLock::new(|| {
    Regex::new(r"(?i)[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
        .expect("valid uuid regex")
});
#[cfg(target_os = "macos")]
type Aes128CbcDec = cbc::Decryptor<Aes128>;

#[derive(Debug, Clone, Serialize, Deserialize)]
struct ClaudeDesktopAuthCookieExport {
    cookies: Vec<ClaudeDesktopAuthCookie>,
    #[serde(default, rename = "webProfile")]
    web_profile: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct ClaudeDesktopAuthCookie {
    name: String,
    value: String,
    domain: String,
    #[serde(default)]
    path: String,
    #[serde(default)]
    secure: bool,
    #[serde(default, rename = "httpOnly")]
    http_only: bool,
    #[serde(default, rename = "expirationDate")]
    expiration_date: Option<f64>,
    #[serde(default, rename = "sameSite")]
    same_site: Option<String>,
}

#[derive(Debug, Clone)]
struct ClaudeDesktopProfileMetadata {
    source: String,
    has_session_key: bool,
    has_last_active_org: bool,
    last_active_org: Option<String>,
    session_expires_at: Option<i64>,
    cookie_names: Vec<String>,
    web_profile: Option<Value>,
}

#[derive(Debug, Clone, Default)]
struct ClaudeDesktopLocalProfile {
    email: Option<String>,
    account_uuid: Option<String>,
    full_name: Option<String>,
    display_name: Option<String>,
    organization_uuid: Option<String>,
    organization_name: Option<String>,
    source: Option<String>,
}

impl ClaudeDesktopLocalProfile {
    fn score(&self) -> i32 {
        let mut score = 0;
        if self.email.is_some() {
            score += 100;
        }
        if self.account_uuid.is_some() {
            score += 20;
        }
        if self.organization_uuid.is_some() {
            score += 10;
        }
        if self.organization_name.is_some() {
            score += 5;
        }
        if self.display_name.is_some() || self.full_name.is_some() {
            score += 3;
        }
        score
    }

    fn has_identity(&self) -> bool {
        self.email.is_some()
            || self.account_uuid.is_some()
            || self.organization_uuid.is_some()
            || self.organization_name.is_some()
    }
}

fn now_ts() -> i64 {
    chrono::Utc::now().timestamp()
}

fn now_ts_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

fn normalize_non_empty(value: Option<&str>) -> Option<String> {
    value.and_then(|raw| {
        let trimmed = raw.trim();
        (!trimmed.is_empty()).then_some(trimmed.to_string())
    })
}

fn generate_random_url_token(byte_len: usize) -> String {
    let mut bytes = vec![0u8; byte_len.max(16)];
    rand::thread_rng().fill_bytes(&mut bytes);
    URL_SAFE_NO_PAD.encode(bytes)
}

fn hex_encode(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push(HEX[(byte >> 4) as usize] as char);
        out.push(HEX[(byte & 0x0f) as usize] as char);
    }
    out
}

fn read_string_path(value: &Value, path: &[&str]) -> Option<String> {
    let mut current = value;
    for key in path {
        current = current.get(*key)?;
    }
    normalize_non_empty(current.as_str())
}

fn read_i64_value(value: Option<&Value>) -> Option<i64> {
    match value {
        Some(Value::Number(number)) => number
            .as_i64()
            .or_else(|| number.as_f64().map(|v| v as i64)),
        Some(Value::String(text)) => text.trim().parse::<i64>().ok(),
        _ => None,
    }
}

fn read_f64_value(value: Option<&Value>) -> Option<f64> {
    match value {
        Some(Value::Number(number)) => number.as_f64(),
        Some(Value::String(text)) => text.trim().parse::<f64>().ok(),
        _ => None,
    }
}

fn read_bool_value(value: Option<&Value>) -> Option<bool> {
    match value {
        Some(Value::Bool(value)) => Some(*value),
        Some(Value::String(text)) => match text.trim().to_ascii_lowercase().as_str() {
            "true" | "1" | "yes" => Some(true),
            "false" | "0" | "no" => Some(false),
            _ => None,
        },
        _ => None,
    }
}

fn parse_reset_seconds(value: Option<&Value>) -> Option<i64> {
    match value {
        Some(Value::Number(number)) => {
            let raw = number
                .as_i64()
                .or_else(|| number.as_f64().map(|v| v as i64))?;
            if raw <= 0 {
                None
            } else if raw > 10_000_000_000 {
                Some(raw / 1000)
            } else {
                Some(raw)
            }
        }
        Some(Value::String(text)) => {
            let trimmed = text.trim();
            if trimmed.is_empty() {
                return None;
            }
            if let Ok(raw) = trimmed.parse::<i64>() {
                return if raw > 10_000_000_000 {
                    Some(raw / 1000)
                } else {
                    Some(raw)
                };
            }
            chrono::DateTime::parse_from_rfc3339(trimmed)
                .ok()
                .map(|dt| dt.timestamp())
        }
        _ => None,
    }
}

fn clamp_percentage(value: Option<f64>) -> i32 {
    let raw = value.unwrap_or(0.0);
    if !raw.is_finite() {
        return 0;
    }
    raw.round().clamp(0.0, 100.0) as i32
}

fn get_data_dir() -> Result<PathBuf, String> {
    account::get_data_dir()
}

fn get_desktop_profiles_dir() -> Result<PathBuf, String> {
    let dir = get_data_dir()?.join(CLAUDE_DESKTOP_PROFILES_DIR);
    fs::create_dir_all(&dir).map_err(|e| format!("创建 Claude 账号快照目录失败: {}", e))?;
    Ok(dir)
}

fn desktop_profile_has_valid_cookies(profile_dir: &Path) -> bool {
    if !profile_dir.exists() {
        return false;
    }
    desktop_cookie_path_candidates(profile_dir)
        .into_iter()
        .any(|cookies_path| {
            cookies_path.exists()
                && matches!(
                    cookies_db_has_required_desktop_session(&cookies_path),
                    Ok(true)
                )
        })
}

fn desktop_profile_snapshot_id_from_path(path: &Path) -> Option<String> {
    let components = path
        .components()
        .map(|component| component.as_os_str().to_string_lossy().to_string())
        .collect::<Vec<_>>();
    components
        .windows(2)
        .rev()
        .find_map(|pair| {
            pair.first()
                .filter(|name| name.eq_ignore_ascii_case(CLAUDE_DESKTOP_PROFILES_DIR))
                .and_then(|_| pair.get(1))
                .and_then(|snapshot| normalize_non_empty(Some(snapshot.as_str())))
        })
        .or_else(|| {
            path.file_name()
                .and_then(|value| value.to_str())
                .and_then(|value| normalize_non_empty(Some(value)))
                .filter(|value| value.starts_with("claude_desktop_"))
        })
        .or_else(|| {
            let parts = path
                .to_string_lossy()
                .split(['/', '\\'])
                .map(str::to_string)
                .collect::<Vec<_>>();
            parts.windows(2).rev().find_map(|pair| {
                pair.first()
                    .filter(|name| name.eq_ignore_ascii_case(CLAUDE_DESKTOP_PROFILES_DIR))
                    .and_then(|_| pair.get(1))
                    .and_then(|snapshot| normalize_non_empty(Some(snapshot.as_str())))
            })
        })
}

fn desktop_profile_repair_candidates(account: &ClaudeAccount) -> Result<Vec<PathBuf>, String> {
    let profiles_dir = get_desktop_profiles_dir()?;
    let mut candidates = Vec::new();
    if let Some(raw_path) = account
        .desktop_profile_dir
        .as_deref()
        .and_then(|value| normalize_non_empty(Some(value)))
    {
        let original = PathBuf::from(raw_path);
        candidates.push(original.clone());
        if let Some(snapshot_id) = desktop_profile_snapshot_id_from_path(&original) {
            candidates.push(profiles_dir.join(snapshot_id));
        }
    }
    candidates.push(profiles_dir.join(&account.id));

    let mut seen = HashSet::new();
    candidates.retain(|candidate| seen.insert(candidate.to_string_lossy().to_string()));
    Ok(candidates)
}

fn repair_desktop_profile_dir(account: &mut ClaudeAccount) -> Result<bool, String> {
    if account.auth_mode != ClaudeAuthMode::DesktopOAuth {
        return Ok(false);
    }
    let current = account
        .desktop_profile_dir
        .as_deref()
        .and_then(|value| normalize_non_empty(Some(value)))
        .map(PathBuf::from);
    if current
        .as_ref()
        .map(|path| desktop_profile_has_valid_cookies(path))
        .unwrap_or(false)
    {
        return Ok(false);
    }

    for candidate in desktop_profile_repair_candidates(account)? {
        if !desktop_profile_has_valid_cookies(&candidate) {
            continue;
        }
        let repaired = candidate.to_string_lossy().to_string();
        if account.desktop_profile_dir.as_deref() != Some(repaired.as_str()) {
            logger::log_info(&format!(
                "[Claude] 已修复 Desktop profile 路径: account_id={}, path={}",
                account.id,
                candidate.display()
            ));
            account.desktop_profile_dir = Some(repaired);
            return Ok(true);
        }
        return Ok(false);
    }
    Ok(false)
}

fn resolve_valid_desktop_profile_dir(account: &mut ClaudeAccount) -> Result<PathBuf, String> {
    let _ = repair_desktop_profile_dir(account)?;
    let profile_dir = account
        .desktop_profile_dir
        .as_deref()
        .and_then(|value| normalize_non_empty(Some(value)))
        .map(PathBuf::from)
        .ok_or_else(|| "Claude 账号缺少 profile 快照，请重新登录或重新导入。".to_string())?;
    if desktop_profile_has_valid_cookies(&profile_dir) {
        return Ok(profile_dir);
    }
    Err(format!(
        "Claude profile 快照不可用，请重新登录或重新导入: {}",
        profile_dir.display()
    ))
}

fn get_desktop_login_root_dir() -> Result<PathBuf, String> {
    let dir = get_data_dir()?.join(CLAUDE_DESKTOP_LOGIN_DIR);
    fs::create_dir_all(&dir).map_err(|e| format!("创建 Claude 登录工作目录失败: {}", e))?;
    Ok(dir)
}

pub fn get_default_claude_desktop_user_data_dir() -> Result<PathBuf, String> {
    if let Ok(value) = std::env::var("CLAUDE_DESKTOP_USER_DATA_DIR") {
        let trimmed = value.trim();
        if !trimmed.is_empty() {
            return Ok(PathBuf::from(trimmed));
        }
    }

    #[cfg(target_os = "windows")]
    if let Some(profile) = crate::modules::claude_instance::windows_store_desktop_profile_dir() {
        return Ok(profile);
    }

    let data_dir = dirs::data_dir().ok_or_else(|| "无法获取系统应用数据目录".to_string())?;
    let standard_dir = data_dir.join("Claude");
    if standard_dir.exists() {
        return Ok(standard_dir);
    }

    #[cfg(target_os = "windows")]
    {
        if let Some(store_dir) = find_windows_store_claude_desktop_user_data_dir() {
            return Ok(store_dir);
        }
    }

    Ok(standard_dir)
}

fn candidate_default_claude_desktop_user_data_dirs(exclude_dir: Option<&Path>) -> Vec<PathBuf> {
    let mut raw_candidates = Vec::new();
    if let Ok(value) = std::env::var("CLAUDE_DESKTOP_USER_DATA_DIR") {
        let trimmed = value.trim();
        if !trimmed.is_empty() {
            raw_candidates.push(PathBuf::from(trimmed));
        }
    } else {
        if let Ok(default_dir) = get_default_claude_desktop_user_data_dir() {
            raw_candidates.push(default_dir);
        }
        #[cfg(target_os = "windows")]
        {
            if let Some(store_profile) =
                crate::modules::claude_instance::windows_store_desktop_profile_dir()
            {
                raw_candidates.push(store_profile);
            }
            if let Some(data_dir) = dirs::data_dir() {
                raw_candidates.push(data_dir.join("Claude"));
            }
            if let Some(store_dir) = find_windows_store_claude_desktop_user_data_dir() {
                raw_candidates.push(store_dir);
            }
            if let Some(local_data_dir) = dirs::data_local_dir() {
                let claude_data = local_data_dir.join("Claude-Data");
                if let Ok(entries) = fs::read_dir(&claude_data) {
                    let mut store_dirs = entries
                        .flatten()
                        .map(|entry| entry.path())
                        .filter(|path| {
                            path.is_dir()
                                && path
                                    .file_name()
                                    .and_then(|name| name.to_str())
                                    .is_some_and(|name| name.starts_with("claude_"))
                        })
                        .collect::<Vec<_>>();
                    store_dirs.sort();
                    raw_candidates.extend(store_dirs);
                }
            }
        }
    }

    let excluded_canonical = exclude_dir.and_then(|path| fs::canonicalize(path).ok());
    let mut seen_keys = HashSet::new();
    let mut results = Vec::new();
    for dir in raw_candidates {
        if !dir.is_dir() {
            continue;
        }
        if let Some(excluded) = exclude_dir {
            if dir == excluded {
                continue;
            }
            if let (Some(left), Ok(right)) = (excluded_canonical.as_ref(), fs::canonicalize(&dir)) {
                if left == &right {
                    continue;
                }
            }
        }
        let dedupe_key = fs::canonicalize(&dir)
            .unwrap_or_else(|_| dir.clone())
            .to_string_lossy()
            .to_string();
        #[cfg(target_os = "windows")]
        let dedupe_key = dedupe_key.to_ascii_lowercase();
        if seen_keys.insert(dedupe_key) {
            results.push(dir);
        }
    }
    results
}

#[derive(Debug, Clone)]
struct ClaudeDesktopGatewayConfigPaths {
    normal_config_path: PathBuf,
    threep_config_path: PathBuf,
    config_library_dir: PathBuf,
}

impl ClaudeDesktopGatewayConfigPaths {
    fn config_library_meta_path(&self) -> PathBuf {
        self.config_library_dir.join("_meta.json")
    }
}

fn get_default_claude_desktop_threep_user_data_dir(normal_dir: &Path) -> Result<PathBuf, String> {
    if let Ok(value) = std::env::var("CLAUDE_DESKTOP_THREEP_USER_DATA_DIR") {
        let trimmed = value.trim();
        if !trimmed.is_empty() {
            return Ok(PathBuf::from(trimmed));
        }
    }

    #[cfg(target_os = "windows")]
    {
        let _ = normal_dir;
        let local_data_dir =
            dirs::data_local_dir().ok_or_else(|| "无法获取系统本地应用数据目录".to_string())?;
        return Ok(local_data_dir.join(CLAUDE_DESKTOP_THREEP_DIR_NAME));
    }

    #[cfg(not(target_os = "windows"))]
    {
        if normal_dir
            .file_name()
            .and_then(|value| value.to_str())
            .map(|name| name.eq_ignore_ascii_case("Claude"))
            .unwrap_or(false)
        {
            if let Some(parent) = normal_dir.parent() {
                return Ok(parent.join(CLAUDE_DESKTOP_THREEP_DIR_NAME));
            }
        }

        let data_dir = dirs::data_dir().ok_or_else(|| "无法获取系统应用数据目录".to_string())?;
        Ok(data_dir.join(CLAUDE_DESKTOP_THREEP_DIR_NAME))
    }
}

fn desktop_gateway_config_paths_from_dirs(
    normal_dir: &Path,
    threep_dir: &Path,
) -> ClaudeDesktopGatewayConfigPaths {
    ClaudeDesktopGatewayConfigPaths {
        normal_config_path: normal_dir.join(CLAUDE_DESKTOP_CONFIG_FILE_NAME),
        threep_config_path: threep_dir.join(CLAUDE_DESKTOP_CONFIG_FILE_NAME),
        config_library_dir: threep_dir.join(CLAUDE_DESKTOP_CONFIG_LIBRARY_DIR),
    }
}

pub(crate) fn relay_gateway_paths() -> Result<Vec<PathBuf>, String> {
    let mut dirs = vec![get_default_claude_desktop_gateway_config_paths()?.config_library_dir];
    for instance in crate::modules::claude_instance::load_instance_store()?.instances {
        let dir = PathBuf::from(instance.user_data_dir);
        if dir.is_absolute() { dirs.push(dir.join(CLAUDE_DESKTOP_CONFIG_LIBRARY_DIR)); }
    }
    let mut paths = Vec::new();
    for id in desktop_gateway_managed_config_ids()? {
        if uuid::Uuid::parse_str(&id).is_ok() {
            paths.extend(dirs.iter().map(|dir| dir.join(format!("{id}.json"))));
        }
    }
    Ok(paths)
}

fn get_default_claude_desktop_gateway_config_paths(
) -> Result<ClaudeDesktopGatewayConfigPaths, String> {
    let normal_dir = get_default_claude_desktop_user_data_dir()?;
    let threep_dir = get_default_claude_desktop_threep_user_data_dir(&normal_dir)?;
    Ok(desktop_gateway_config_paths_from_dirs(
        &normal_dir,
        &threep_dir,
    ))
}

fn validate_desktop_deployment_mode(config_path: &Path, expected_mode: &str) -> Result<(), String> {
    let config = read_config_file(config_path)?
        .ok_or_else(|| format!("Claude Desktop 配置未写入: {}", config_path.display()))?;
    let actual_mode = config
        .get("deploymentMode")
        .and_then(Value::as_str)
        .unwrap_or("");
    if actual_mode.eq_ignore_ascii_case(expected_mode) {
        return Ok(());
    }
    Err(format!(
        "Claude Desktop deploymentMode 校验失败: path={}, expected={}, actual={}",
        config_path.display(),
        expected_mode,
        actual_mode
    ))
}

fn validate_desktop_gateway_meta(meta_path: &Path, expected_config_id: &str) -> Result<(), String> {
    let meta = read_config_file(meta_path)?
        .ok_or_else(|| format!("Claude Gateway _meta.json 未写入: {}", meta_path.display()))?;
    let applied_id = meta.get("appliedId").and_then(Value::as_str).unwrap_or("");
    if applied_id != expected_config_id {
        return Err(format!(
            "Claude Gateway appliedId 校验失败: path={}, expected={}, actual={}",
            meta_path.display(),
            expected_config_id,
            applied_id
        ));
    }
    let has_entry = meta
        .get("entries")
        .and_then(Value::as_array)
        .map(|entries| {
            entries.iter().any(|entry| {
                entry
                    .get("id")
                    .and_then(Value::as_str)
                    .map(|id| id == expected_config_id)
                    .unwrap_or(false)
            })
        })
        .unwrap_or(false);
    if has_entry {
        return Ok(());
    }
    Err(format!(
        "Claude Gateway entries 校验失败: path={}, missing_id={}",
        meta_path.display(),
        expected_config_id
    ))
}

#[cfg(target_os = "windows")]
fn find_windows_store_claude_desktop_user_data_dir() -> Option<PathBuf> {
    let packages_dir = dirs::data_local_dir()?.join("Packages");
    let entries = fs::read_dir(packages_dir).ok()?;
    let mut candidates = Vec::new();

    for entry in entries.flatten() {
        let package_name = entry.file_name().to_string_lossy().to_ascii_lowercase();
        if !package_name.starts_with("claude_") && !package_name.contains("anthropic") {
            continue;
        }
        let profile_dir = entry
            .path()
            .join("LocalCache")
            .join("Roaming")
            .join("Claude");
        if !profile_dir.exists() {
            continue;
        }
        let has_cookies = desktop_cookies_path(&profile_dir).exists();
        let modified_at = fs::metadata(&profile_dir)
            .and_then(|metadata| metadata.modified())
            .ok();
        candidates.push((has_cookies, modified_at, profile_dir));
    }

    candidates.sort_by(|left, right| right.0.cmp(&left.0).then_with(|| right.1.cmp(&left.1)));
    candidates.into_iter().map(|(_, _, path)| path).next()
}

pub fn get_default_claude_code_config_dir() -> Result<PathBuf, String> {
    let home = dirs::home_dir().ok_or_else(|| "无法获取用户主目录".to_string())?;
    Ok(home.join(".claude"))
}

fn get_effective_claude_code_config_dir(config_dir: Option<&Path>) -> Result<PathBuf, String> {
    match config_dir {
        Some(path) => Ok(path.to_path_buf()),
        None => get_default_claude_code_config_dir(),
    }
}

fn get_claude_code_credentials_path(config_dir: &Path) -> PathBuf {
    config_dir.join(CLAUDE_CODE_CREDENTIALS_FILE)
}

fn get_claude_code_settings_path(config_dir: &Path) -> PathBuf {
    config_dir.join(CLAUDE_CODE_SETTINGS_FILE)
}

fn get_claude_code_settings_managed_env_keys_path() -> Result<PathBuf, String> {
    Ok(get_data_dir()?.join(CLAUDE_CODE_SETTINGS_MANAGED_ENV_KEYS_FILE))
}

pub(super) fn get_claude_code_global_config_path(config_dir: &Path) -> Result<PathBuf, String> {
    let config_json = config_dir.join(CLAUDE_CODE_CONFIG_FILE);
    if config_json.exists() {
        return Ok(config_json);
    }
    if config_dir != get_default_claude_code_config_dir()?.as_path() {
        return Ok(config_dir.join(CLAUDE_CODE_GLOBAL_CONFIG_FILE));
    }
    let home = dirs::home_dir().ok_or_else(|| "无法获取用户主目录".to_string())?;
    Ok(home.join(CLAUDE_CODE_GLOBAL_CONFIG_FILE))
}
