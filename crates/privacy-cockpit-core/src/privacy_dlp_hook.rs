//! Local DLP scanner, persisted 8-category policy & hash allowlist, and official
//! pre-send UserPromptSubmit Hook installer.
//!
//! Supported platforms:
//! - Claude Code: ~/.claude/settings.json -> hooks.UserPromptSubmit (supports `onFailure: "block"` in enhanced mode)
//! - Codex: ~/.codex/hooks.json -> hooks.UserPromptSubmit (requires user review/trust on install or change)
//!
//! Failure & action semantics:
//! - `block` / `confirm` -> exit 2 (BLOCK)
//! - `redact` / `info` -> warning on stderr + exit 0
//! - `off` -> skipped
//! - Allowlisted SHA-256 fingerprint -> skipped (raw secrets are NEVER persisted)
//! - Malformed JSON / runtime script error ->
//!   - `standard` mode: explicit warning on stderr + exit 1
//!   - `enhanced` mode: explicit fail-closed block on stderr + exit 2

use std::collections::BTreeMap;
use std::fs;
use std::io::{Read, Write};
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use chrono::Utc;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::privacy_vault::{atomic_write_bytes, sha256_hex};

pub const DLP_POLICY_FILE: &str = "dlp-policy.json";

pub const DLP_CATEGORY_DEFAULTS: &[(&str, &str)] = &[
    ("private_key", "block"),
    ("api_key_jwt", "block"),
    ("db_connection", "confirm"),
    ("env_secret", "confirm"),
    ("git_auth_url", "confirm"),
    ("personal_pii", "redact"),
    ("internal_net", "redact"),
    ("local_path_user", "info"),
];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DlpAllowlistEntry {
    pub fingerprint: String,
    pub category_id: String,
    pub label: String,
    pub added_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DlpPolicyConfig {
    pub version: u32,
    pub category_actions: BTreeMap<String, String>,
    pub allowlist: Vec<DlpAllowlistEntry>,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RustDlpMatch {
    pub category: String,
    pub severity: String, // critical | high | medium
    pub masked_preview: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HookInstallResult {
    pub hook_script_path: String,
    pub hook_script_sha256: String,
    pub mode: String,
    pub updated_configs: Vec<String>,
    pub backups_created: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HookSelfTestResult {
    pub blocked: bool,
    pub timed_out: bool,
    pub exit_code: Option<i32>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HookHealthReport {
    pub script_installed: bool,
    pub current_script_sha256: Option<String>,
    pub claude_hook_registered: bool,
    pub claude_fail_closed: bool,
    pub codex_hook_registered: bool,
    pub definition_changed: bool,
    /// Honest status: "missing" | "requires_user_review" | "registered_unverified"
    pub codex_trust_status: String,
    pub detail: String,
}

fn mask_snippet(raw: &str) -> String {
    let trimmed = raw.trim();
    let chars: Vec<char> = trimmed.chars().collect();
    if chars.len() <= 8 {
        return "****".to_string();
    }
    let head: String = chars.iter().take(4).collect();
    let tail: String = chars
        .iter()
        .rev()
        .take(4)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect();
    format!("{head}••••{tail}")
}

fn normalize_hook_mode(mode: &str) -> &'static str {
    if mode.trim().eq_ignore_ascii_case("enhanced") {
        "enhanced"
    } else {
        "standard"
    }
}

fn normalize_dlp_action(action: &str) -> &'static str {
    match action.trim().to_ascii_lowercase().as_str() {
        "block" => "block",
        "confirm" => "confirm",
        "redact" => "redact",
        "info" => "info",
        "off" => "off",
        _ => "confirm",
    }
}

fn normalize_category_id(category_id: &str) -> String {
    let trimmed = category_id.trim();
    if trimmed.eq_ignore_ascii_case("any") || trimmed.is_empty() {
        return "any".to_string();
    }
    for (known, _) in DLP_CATEGORY_DEFAULTS {
        if *known == trimmed {
            return (*known).to_string();
        }
    }
    "any".to_string()
}

pub fn default_dlp_policy() -> DlpPolicyConfig {
    let mut category_actions = BTreeMap::new();
    for (k, v) in DLP_CATEGORY_DEFAULTS {
        category_actions.insert((*k).to_string(), (*v).to_string());
    }
    DlpPolicyConfig {
        version: 1,
        category_actions,
        allowlist: Vec::new(),
        updated_at: Utc::now().timestamp(),
    }
}

/// Computes an irreversible SHA-256 prefix fingerprint for false-positive allowlisting.
pub fn compute_dlp_fingerprint(category_id: &str, raw_value: &str) -> String {
    let cat = normalize_category_id(category_id);
    let combined = format!("{cat}::{}", raw_value.trim());
    let hex = sha256_hex(combined.as_bytes());
    format!("sha256:{}", &hex[..24])
}

pub fn read_dlp_policy_at(path: &Path) -> DlpPolicyConfig {
    let mut base = default_dlp_policy();
    let Ok(raw) = fs::read_to_string(path) else {
        return base;
    };
    let Ok(parsed) = serde_json::from_str::<DlpPolicyConfig>(&raw) else {
        return base;
    };
    for (k, v) in parsed.category_actions {
        if DLP_CATEGORY_DEFAULTS.iter().any(|(known, _)| *known == k) {
            base.category_actions
                .insert(k, normalize_dlp_action(&v).to_string());
        }
    }
    base.allowlist = parsed.allowlist;
    base.version = 1;
    base.updated_at = parsed.updated_at;
    base
}

pub fn save_dlp_policy_at(path: &Path, mut policy: DlpPolicyConfig) -> Result<DlpPolicyConfig, String> {
    let mut normalized = BTreeMap::new();
    for (known, default_action) in DLP_CATEGORY_DEFAULTS {
        let act = policy
            .category_actions
            .get(*known)
            .map(|s| normalize_dlp_action(s))
            .unwrap_or(*default_action);
        normalized.insert((*known).to_string(), act.to_string());
    }
    policy.version = 1;
    policy.category_actions = normalized;
    policy.updated_at = Utc::now().timestamp();

    // Deduplicate allowlist entries by fingerprint while preserving order.
    let mut seen = std::collections::HashSet::new();
    policy.allowlist.retain(|e| {
        let fp = e.fingerprint.trim();
        !fp.is_empty() && seen.insert(fp.to_string())
    });

    let bytes = serde_json::to_vec_pretty(&policy)
        .map_err(|e| format!("Failed to serialize DLP policy: {e}"))?;
    atomic_write_bytes(path, &bytes)?;
    Ok(policy)
}

pub fn add_dlp_allowlist_entry_at(
    path: &Path,
    category_id: &str,
    sample_snippet: &str,
    note: Option<&str>,
) -> Result<DlpPolicyConfig, String> {
    let trimmed = sample_snippet.trim();
    if trimmed.is_empty() {
        return Err("请输入需要忽略的敏感片段或误报文本。".to_string());
    }
    let cat = normalize_category_id(category_id);
    let fingerprint = compute_dlp_fingerprint(&cat, trimmed);
    let label = note
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(48).collect::<String>())
        .unwrap_or_else(|| mask_snippet(trimmed));

    let mut policy = read_dlp_policy_at(path);
    if !policy.allowlist.iter().any(|e| e.fingerprint == fingerprint) {
        policy.allowlist.insert(
            0,
            DlpAllowlistEntry {
                fingerprint,
                category_id: cat,
                label,
                added_at: Utc::now().timestamp(),
            },
        );
    }
    save_dlp_policy_at(path, policy)
}

pub fn remove_dlp_allowlist_entry_at(
    path: &Path,
    fingerprint: &str,
) -> Result<DlpPolicyConfig, String> {
    let target = fingerprint.trim();
    let mut policy = read_dlp_policy_at(path);
    policy.allowlist.retain(|e| e.fingerprint != target);
    save_dlp_policy_at(path, policy)
}

pub fn clear_dlp_allowlist_at(path: &Path) -> Result<DlpPolicyConfig, String> {
    let mut policy = read_dlp_policy_at(path);
    policy.allowlist.clear();
    save_dlp_policy_at(path, policy)
}

/// Scans text for high-confidence secrets without storing or logging raw values.
pub fn scan_sensitive_content(input: &str) -> Vec<RustDlpMatch> {
    let patterns: &[(&str, &str, &str)] = &[
        (
            "private_key",
            "critical",
            r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----",
        ),
        (
            "api_key_jwt",
            "critical",
            r"\b(?:sk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{6,})\b",
        ),
        (
            "db_connection",
            "high",
            r"(?i)\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis)://[^\s]+",
        ),
        (
            "git_auth_url",
            "high",
            r"(?i)https?://[^/\s:@]+:[^/\s@]+@[^\s]+",
        ),
        (
            "env_secret",
            "high",
            r"(?i)\b(?:[A-Z0-9_]*(?:API_KEY|SECRET|ACCESS_TOKEN|AUTH_TOKEN|PASSWORD|PASSWD|PRIVATE_KEY)|DATABASE_URL)\s*=\s*\S{4,}",
        ),
    ];

    let mut out = Vec::new();
    for (category, severity, pattern) in patterns {
        if let Ok(re) = Regex::new(pattern) {
            for m in re.find_iter(input) {
                out.push(RustDlpMatch {
                    category: (*category).to_string(),
                    severity: (*severity).to_string(),
                    masked_preview: mask_snippet(m.as_str()),
                });
            }
        }
    }
    out
}

pub fn powershell_hook_script_content() -> &'static str {
    r#"param(
    [ValidateSet('standard', 'enhanced')]
    [string]$Mode = 'standard'
)
# Songsong Privacy Shield - Official UserPromptSubmit DLP Guard (Windows PowerShell)
# Reads JSON payload from stdin + optional sibling dlp-policy.json (8 categories + SHA-256 allowlist).
# Action semantics:
#   block / confirm -> exit 2 (BLOCK)
#   redact / info   -> warning on stderr + exit 0
#   off             -> skipped
#   standard error  -> warning on stderr + exit 1
#   enhanced error  -> fail-closed exit 2
# NEVER writes raw prompt text to disk or logs.
$ErrorActionPreference = 'Stop'

function Get-DlpFingerprint([string]$Category, [string]$Value) {
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        $text = "{0}::{1}" -f $Category.Trim(), $Value.Trim()
        $bytes = [System.Text.Encoding]::UTF8.GetBytes($text)
        $hash = $sha.ComputeHash($bytes)
        $hex = -join ($hash | ForEach-Object { $_.ToString('x2') })
        return "sha256:" + $hex.Substring(0, 24)
    } finally {
        $sha.Dispose()
    }
}

try {
    $raw = [Console]::In.ReadToEnd()
    if ([string]::IsNullOrWhiteSpace($raw)) { exit 0 }
    $payload = $raw | ConvertFrom-Json
    $prompt = ''
    $promptProp = $payload.PSObject.Properties['prompt']
    $userPromptProp = $payload.PSObject.Properties['user_prompt']
    if ($null -ne $promptProp -and $null -ne $promptProp.Value) {
        $prompt = [string]$promptProp.Value
    } elseif ($null -ne $userPromptProp -and $null -ne $userPromptProp.Value) {
        $prompt = [string]$userPromptProp.Value
    }
    if ([string]::IsNullOrWhiteSpace($prompt)) { exit 0 }

    $actions = @{
        private_key     = 'block'
        api_key_jwt     = 'block'
        db_connection   = 'confirm'
        env_secret      = 'confirm'
        git_auth_url    = 'confirm'
        personal_pii    = 'redact'
        internal_net    = 'redact'
        local_path_user = 'info'
    }
    $allowSet = New-Object 'System.Collections.Generic.HashSet[string]'

    $policyPath = Join-Path $PSScriptRoot 'dlp-policy.json'
    if (Test-Path -LiteralPath $policyPath) {
        $policy = Get-Content -LiteralPath $policyPath -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($null -ne $policy.categoryActions) {
            foreach ($prop in $policy.categoryActions.PSObject.Properties) {
                $k = [string]$prop.Name
                $v = ([string]$prop.Value).Trim().ToLowerInvariant()
                if ($actions.ContainsKey($k) -and @('block','confirm','redact','info','off') -contains $v) {
                    $actions[$k] = $v
                }
            }
        }
        if ($null -ne $policy.allowlist) {
            foreach ($entry in $policy.allowlist) {
                $fp = [string]$entry.fingerprint
                if (-not [string]::IsNullOrWhiteSpace($fp)) {
                    [void]$allowSet.Add($fp.Trim())
                }
            }
        }
    }

    $rules = @(
        @{ name = 'private_key';     pattern = '-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----' },
        @{ name = 'api_key_jwt';     pattern = '\b(?:sk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{6,})\b' },
        @{ name = 'db_connection';   pattern = '(?i)\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis)://[^\s"''`]+' },
        @{ name = 'git_auth_url';    pattern = '(?i)https?://[^/\s:@]+:[^/\s@]+@[^\s"''`]+' },
        @{ name = 'env_secret';      pattern = '(?i)\b(?:[A-Z0-9_]*(?:API_KEY|SECRET|ACCESS_TOKEN|AUTH_TOKEN|PASSWORD|PASSWD|PRIVATE_KEY)|DATABASE_URL)\s*=\s*["'']?[^\s"'']{4,}["'']?' },
        @{ name = 'personal_pii';    pattern = '(?<!\d)1[3-9]\d{9}(?!\d)|(?<!\d)\d{17}[\dXx](?!\d)|\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b' },
        @{ name = 'internal_net';    pattern = '\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*\.(?:corp|internal|local|lan))\b' },
        @{ name = 'local_path_user'; pattern = '(?:[A-Za-z]:\\Users\\[^\\/\s"''`]+\\?|\/(?:Users|home)\/[^/\s"''`]+\/?)' }
    )

    $warnings = @()
    foreach ($r in $rules) {
        $act = $actions[$r.name]
        if ($act -eq 'off') { continue }
        $matches = [regex]::Matches($prompt, $r.pattern)
        foreach ($m in $matches) {
            $token = $m.Value.Trim()
            if ([string]::IsNullOrWhiteSpace($token)) { continue }
            $fpCat = Get-DlpFingerprint $r.name $token
            $fpAny = Get-DlpFingerprint 'any' $token
            if ($allowSet.Contains($fpCat) -or $allowSet.Contains($fpAny)) {
                continue
            }
            if ($act -eq 'block' -or $act -eq 'confirm') {
                [Console]::Error.WriteLine("[Songsong DLP] Blocked prompt matching rule: $($r.name). Redact or allowlist in Privacy Shield before sending.")
                exit 2
            }
            if ($warnings -notcontains $r.name) {
                $warnings += $r.name
            }
        }
    }
    if ($warnings.Count -gt 0) {
        [Console]::Error.WriteLine("[Songsong DLP] Warning: matched rule(s): $($warnings -join ', ').")
    }
    exit 0
} catch {
    $errType = $_.Exception.GetType().Name
    if ($Mode -eq 'enhanced') {
        [Console]::Error.WriteLine("[Songsong DLP] Blocked (fail-closed): hook parse or runtime error ($errType).")
        exit 2
    }
    [Console]::Error.WriteLine("[Songsong DLP] Warning: hook parse or runtime error ($errType).")
    exit 1
}
"#
}

fn backup_if_exists(path: &Path) -> Result<Option<String>, String> {
    if !path.exists() {
        return Ok(None);
    }
    let ts = Utc::now().format("%Y%m%d%H%M%S");
    let fname = path.file_name().and_then(|n| n.to_str()).unwrap_or("config");
    let backup = path.with_file_name(format!("{fname}.privacy-backup-{ts}"));
    fs::copy(path, &backup)
        .map_err(|e| format!("Failed to backup {}: {e}", path.display()))?;
    Ok(Some(backup.display().to_string()))
}

fn install_hook_into_json_settings(
    settings_path: &Path,
    hook_command: &str,
    include_on_failure_block: bool,
) -> Result<Option<String>, String> {
    let backup = backup_if_exists(settings_path)?;
    let mut root: Value = if settings_path.exists() {
        let raw = fs::read_to_string(settings_path)
            .map_err(|e| format!("Failed to read {}: {e}", settings_path.display()))?;
        serde_json::from_str(&raw)
            .map_err(|e| format!("Malformed JSON in {}: {e}", settings_path.display()))?
    } else {
        json!({})
    };

    let obj = root
        .as_object_mut()
        .ok_or_else(|| format!("{} root must be a JSON object", settings_path.display()))?;
    let hooks = obj.entry("hooks".to_string()).or_insert_with(|| json!({}));
    if !hooks.is_object() {
        return Err(format!("{} hooks field is not an object", settings_path.display()));
    }
    let mut hook_entry = json!({
        "type": "command",
        "command": hook_command,
        "timeout": 5
    });
    if include_on_failure_block {
        hook_entry["onFailure"] = json!("block");
    }

    hooks.as_object_mut().unwrap().insert(
        "UserPromptSubmit".to_string(),
        json!([{ "hooks": [hook_entry] }]),
    );

    let serialized = serde_json::to_vec_pretty(&root)
        .map_err(|e| format!("Failed to serialize hook settings: {e}"))?;
    atomic_write_bytes(settings_path, &serialized)?;
    Ok(backup)
}

pub fn install_prompt_hooks_to(
    hook_dir: &Path,
    mode: &str,
    claude_settings_path: Option<&Path>,
    codex_hooks_path: Option<&Path>,
) -> Result<HookInstallResult, String> {
    let norm_mode = normalize_hook_mode(mode);
    let enhanced = norm_mode == "enhanced";

    fs::create_dir_all(hook_dir)
        .map_err(|e| format!("Failed to create hook dir {}: {e}", hook_dir.display()))?;
    let script_path = hook_dir.join("dlp-pre-send-hook.ps1");
    let script_bytes = powershell_hook_script_content().as_bytes();
    atomic_write_bytes(&script_path, script_bytes)?;
    let hook_script_sha256 = sha256_hex(script_bytes);

    let policy_path = hook_dir.join(DLP_POLICY_FILE);
    if !policy_path.exists() {
        let _ = save_dlp_policy_at(&policy_path, default_dlp_policy())?;
    }

    let cmd = format!(
        "powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File \"{}\" -Mode {}",
        script_path.display(),
        norm_mode
    );

    let mut updated_configs = Vec::new();
    let mut backups_created = Vec::new();

    if let Some(p) = claude_settings_path {
        if let Some(b) = install_hook_into_json_settings(p, &cmd, enhanced)? {
            backups_created.push(b);
        }
        updated_configs.push(p.display().to_string());
    }

    if let Some(p) = codex_hooks_path {
        if let Some(b) = install_hook_into_json_settings(p, &cmd, false)? {
            backups_created.push(b);
        }
        updated_configs.push(p.display().to_string());
    }

    Ok(HookInstallResult {
        hook_script_path: script_path.display().to_string(),
        hook_script_sha256,
        mode: norm_mode.to_string(),
        updated_configs,
        backups_created,
    })
}

fn json_has_user_prompt_submit_hook(path: Option<&Path>) -> (bool, bool) {
    let Some(p) = path else { return (false, false) };
    let Ok(raw) = fs::read_to_string(p) else { return (false, false) };
    let Ok(val) = serde_json::from_str::<Value>(&raw) else { return (false, false) };
    let Some(arr) = val.pointer("/hooks/UserPromptSubmit").and_then(|v| v.as_array()) else {
        return (false, false);
    };
    let mut found = false;
    let mut fail_closed = false;
    for group in arr {
        if let Some(inner) = group.get("hooks").and_then(|v| v.as_array()) {
            for h in inner {
                if h.get("command")
                    .and_then(|c| c.as_str())
                    .is_some_and(|s| s.contains("dlp-pre-send-hook.ps1"))
                {
                    found = true;
                    if h.get("onFailure").and_then(|v| v.as_str()) == Some("block") {
                        fail_closed = true;
                    }
                }
            }
        }
    }
    (found, fail_closed)
}

/// Honest health check separating script existence, registration, drift, and Codex trust requirement.
pub fn inspect_hook_health(
    hook_dir: &Path,
    claude_settings_path: Option<&Path>,
    codex_hooks_path: Option<&Path>,
    baseline_script_sha256: Option<&str>,
) -> HookHealthReport {
    let script_path = hook_dir.join("dlp-pre-send-hook.ps1");
    let script_installed = script_path.exists();
    let current_script_sha256 = fs::read(&script_path).ok().map(|b| sha256_hex(&b));
    let definition_changed = match (baseline_script_sha256, current_script_sha256.as_deref()) {
        (Some(base), Some(cur)) if !base.is_empty() => base != cur,
        _ => false,
    };
    let (claude_hook_registered, claude_fail_closed) =
        json_has_user_prompt_submit_hook(claude_settings_path);
    let (codex_hook_registered, _) = json_has_user_prompt_submit_hook(codex_hooks_path);

    let (codex_trust_status, detail) = if !script_installed || !codex_hook_registered {
        (
            "missing".to_string(),
            "尚未完成 Codex Hook 安装，当前不具备发送前拦截能力。".to_string(),
        )
    } else if definition_changed || baseline_script_sha256.is_none() {
        (
            "requires_user_review".to_string(),
            "Codex 非托管 Hook 在首次安装或定义变化后必须由用户审查并信任；信任前可能被跳过。".to_string(),
        )
    } else {
        (
            "registered_unverified".to_string(),
            "配置未变更，但尚未在真实 Codex 客户端提交中观测到拦截事件。".to_string(),
        )
    };

    HookHealthReport {
        script_installed,
        current_script_sha256,
        claude_hook_registered,
        claude_fail_closed,
        codex_hook_registered,
        definition_changed,
        codex_trust_status,
        detail,
    }
}

/// Runs the real PowerShell hook script with stdin JSON, mode flag, and a strict timeout guard.
pub fn execute_hook_selftest(
    script_path: &Path,
    mode: &str,
    payload_json: &str,
    timeout_ms: u64,
) -> Result<HookSelfTestResult, String> {
    if !script_path.exists() {
        return Err(format!("Hook script not found: {}", script_path.display()));
    }
    let norm_mode = normalize_hook_mode(mode);
    let mut child = Command::new("powershell.exe")
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            &script_path.display().to_string(),
            "-Mode",
            norm_mode,
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Failed to spawn hook process: {e}"))?;

    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(payload_json.as_bytes());
    }

    let deadline = Instant::now() + Duration::from_millis(timeout_ms.max(200));
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                let code = status.code();
                let mut stderr_text = String::new();
                if let Some(mut err_pipe) = child.stderr.take() {
                    let _ = err_pipe.read_to_string(&mut stderr_text);
                }
                let stderr_trimmed = stderr_text.trim();
                let message = match code {
                    Some(0) => {
                        if stderr_trimmed.is_empty() {
                            "未命中阻断规则，允许发送。".to_string()
                        } else {
                            format!("允许发送（提示）：{stderr_trimmed}")
                        }
                    }
                    Some(2) => {
                        if stderr_trimmed.is_empty() {
                            "门卫已成功拦截请求（exit code 2）。".to_string()
                        } else {
                            format!("门卫已成功拦截请求（exit code 2）：{stderr_trimmed}")
                        }
                    }
                    other => {
                        if stderr_trimmed.is_empty() {
                            format!("门卫异常退出（exit code {other:?}，标准模式下仅警告）。")
                        } else {
                            format!("门卫异常退出（exit code {other:?}，标准模式下仅警告）：{stderr_trimmed}")
                        }
                    }
                };
                return Ok(HookSelfTestResult {
                    blocked: code == Some(2),
                    timed_out: false,
                    exit_code: code,
                    message,
                });
            }
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Ok(HookSelfTestResult {
                        blocked: false,
                        timed_out: true,
                        exit_code: None,
                        message: format!("门卫执行超过 {timeout_ms}ms，已强制终止。"),
                    });
                }
                std::thread::sleep(Duration::from_millis(25));
            }
            Err(e) => return Err(format!("Failed while waiting for hook: {e}")),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use tempfile::tempdir;

    #[test]
    fn dlp_scanner_detects_and_masks_synthetic_secrets() {
        let sample = "OPENAI_API_KEY=sk-SYNTHETIC0000000000TESTONLY9999\npostgres://demo:pass@db.internal:5432/dev";
        let matches = scan_sensitive_content(sample);
        assert!(matches.iter().any(|m| m.category == "api_key_jwt"));
        assert!(matches.iter().any(|m| m.category == "db_connection"));
        assert!(matches.iter().all(|m| !m.masked_preview.contains("TESTONLY9999")));
    }

    #[test]
    fn dlp_policy_roundtrip_and_allowlist_never_stores_plaintext() {
        let dir = tempdir().expect("tempdir");
        let policy_path = dir.path().join(DLP_POLICY_FILE);
        let secret = "sk-ALLOWLIST_SYNTHETIC_999988887777";

        let saved = add_dlp_allowlist_entry_at(&policy_path, "api_key_jwt", secret, Some("测试假密钥"))
            .expect("add allowlist");
        assert_eq!(saved.allowlist.len(), 1);
        assert_eq!(saved.allowlist[0].label, "测试假密钥");

        let disk_text = fs::read_to_string(&policy_path).expect("read policy");
        assert!(!disk_text.contains(secret), "plaintext secret leaked into policy file");

        let fp = saved.allowlist[0].fingerprint.clone();
        let after_rm = remove_dlp_allowlist_entry_at(&policy_path, &fp).expect("remove allowlist");
        assert!(after_rm.allowlist.is_empty());

        let _ = add_dlp_allowlist_entry_at(&policy_path, "any", secret, None).expect("re-add");
        let after_clear = clear_dlp_allowlist_at(&policy_path).expect("clear allowlist");
        assert!(after_clear.allowlist.is_empty());
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn powershell_hook_respects_standard_vs_enhanced_fail_closed_and_health() {
        let dir = tempdir().expect("tempdir");
        let claude_cfg = dir.path().join("claude_settings.json");
        let codex_hooks = dir.path().join("codex_hooks.json");

        let res = install_prompt_hooks_to(
            dir.path(),
            "enhanced",
            Some(&claude_cfg),
            Some(&codex_hooks),
        )
        .expect("install enhanced hooks");
        let script = PathBuf::from(&res.hook_script_path);

        // Health check: Claude has onFailure=block, Codex requires user review on first install
        let health = inspect_hook_health(dir.path(), Some(&claude_cfg), Some(&codex_hooks), None);
        assert!(health.claude_hook_registered && health.claude_fail_closed);
        assert!(health.codex_hook_registered);
        assert_eq!(health.codex_trust_status, "requires_user_review");

        // Drift detection: changing script hash flags definition_changed
        let drifted = inspect_hook_health(dir.path(), Some(&claude_cfg), Some(&codex_hooks), Some("stale-hash"));
        assert!(drifted.definition_changed);
        assert_eq!(drifted.codex_trust_status, "requires_user_review");

        // 1. Clean prompt -> exit 0
        let clean = execute_hook_selftest(&script, "enhanced", r#"{"prompt":"hello"}"#, 10000).unwrap();
        assert!(!clean.blocked && clean.exit_code == Some(0), "clean={clean:?}");

        // 2. Secret prompt -> exit 2 in both modes
        let sec_std = execute_hook_selftest(&script, "standard", r#"{"prompt":"sk-SYNTHETIC0000000000TESTONLY9999"}"#, 10000).unwrap();
        assert!(sec_std.blocked && sec_std.exit_code == Some(2), "sec_std={sec_std:?}");

        // 3. Malformed JSON -> standard warns (exit 1), enhanced FAILS CLOSED (exit 2)!
        let bad_std = execute_hook_selftest(&script, "standard", "{not-valid-json", 10000).unwrap();
        assert!(!bad_std.blocked && bad_std.exit_code == Some(1), "bad_std={bad_std:?}");
        let bad_enh = execute_hook_selftest(&script, "enhanced", "{not-valid-json", 10000).unwrap();
        assert!(bad_enh.blocked && bad_enh.exit_code == Some(2), "bad_enh={bad_enh:?}");
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn powershell_hook_honors_category_off_and_allowlist_fingerprints() {
        let dir = tempdir().expect("tempdir");
        let res = install_prompt_hooks_to(dir.path(), "standard", None, None).expect("install");
        let script = PathBuf::from(&res.hook_script_path);
        let policy_path = dir.path().join(DLP_POLICY_FILE);

        let allowed_secret = "sk-ALLOWLIST0000000000TESTONLY1111";
        let other_secret = "sk-BLOCKED000000000000TESTONLY2222";

        // Default blocks allowed_secret
        let before = execute_hook_selftest(
            &script,
            "standard",
            &format!(r#"{{"prompt":"{allowed_secret}"}}"#),
            10000,
        )
        .unwrap();
        assert!(before.blocked, "before={before:?}");

        // Adding allowed_secret fingerprint allows it, while other_secret is still blocked
        add_dlp_allowlist_entry_at(&policy_path, "api_key_jwt", allowed_secret, Some("demo")).unwrap();
        let after_allow = execute_hook_selftest(
            &script,
            "standard",
            &format!(r#"{{"prompt":"{allowed_secret}"}}"#),
            10000,
        )
        .unwrap();
        assert!(!after_allow.blocked && after_allow.exit_code == Some(0), "after_allow={after_allow:?}");

        let still_blocked = execute_hook_selftest(
            &script,
            "standard",
            &format!(r#"{{"prompt":"{other_secret}"}}"#),
            10000,
        )
        .unwrap();
        assert!(still_blocked.blocked, "still_blocked={still_blocked:?}");

        // Turning api_key_jwt off permits other_secret too
        let mut policy = read_dlp_policy_at(&policy_path);
        policy.category_actions.insert("api_key_jwt".to_string(), "off".to_string());
        save_dlp_policy_at(&policy_path, policy).unwrap();
        let after_off = execute_hook_selftest(
            &script,
            "standard",
            &format!(r#"{{"prompt":"{other_secret}"}}"#),
            10000,
        )
        .unwrap();
        assert!(!after_off.blocked && after_off.exit_code == Some(0), "after_off={after_off:?}");
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn hook_selftest_handles_timeout_gracefully() {
        let dir = tempdir().expect("tempdir");
        let slow = dir.path().join("slow.ps1");
        fs::write(&slow, "Start-Sleep -Seconds 5; exit 0").expect("write slow script");
        let res = execute_hook_selftest(&slow, "enhanced", "{}", 250).expect("timeout test");
        assert!(res.timed_out && !res.blocked);
    }
}
