//! Local DLP scanner, persisted 8-category policy & hash allowlist, and official
//! pre-send UserPromptSubmit Hook installer with non-destructive merge and
//! client-level verification separation.
//!
//! Supported platforms:
//! - Claude Code: ~/.claude/settings.json -> hooks.UserPromptSubmit (supports `onFailure: "block"` in enhanced mode)
//! - Codex: ~/.codex/hooks.json -> hooks.UserPromptSubmit (requires user review/trust on install or change)
//!
//! Unified 3-action semantics (matches script execution exactly):
//! - `block` (legacy `confirm` migrates here) -> exit 2 (BLOCK submission)
//! - `warn`  (legacy `redact`/`info` migrate here) -> stderr warning + exit 0 (raw text IS sent)
//! - `off`   -> skipped
//! - Allowlisted SHA-256 fingerprint (unexpired) -> skipped (raw secrets are NEVER persisted)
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
use uuid::Uuid;

use crate::privacy_vault::{atomic_write_bytes_no_bak, sha256_hex};

pub const DLP_POLICY_FILE: &str = "dlp-policy.json";
pub const HOOK_SCRIPT_NAME: &str = "dlp-pre-send-hook.ps1";
pub const HOOK_VERIFICATION_FILE: &str = "hook-verification.json";

pub const DLP_CATEGORY_DEFAULTS: &[(&str, &str)] = &[
    ("private_key", "block"),
    ("api_key_jwt", "block"),
    ("db_connection", "block"),
    ("env_secret", "block"),
    ("git_auth_url", "block"),
    ("personal_pii", "warn"),
    ("internal_net", "warn"),
    ("local_path_user", "warn"),
];

fn default_allowlist_scope() -> String {
    "global".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DlpAllowlistEntry {
    pub fingerprint: String,
    pub category_id: String,
    pub label: String,
    pub added_at: i64,
    #[serde(default)]
    pub expires_at: Option<i64>,
    #[serde(default = "default_allowlist_scope")]
    pub scope: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DlpPolicyConfig {
    pub version: u32,
    pub category_actions: BTreeMap<String, String>,
    pub allowlist: Vec<DlpAllowlistEntry>,
    pub updated_at: i64,
    #[serde(default)]
    pub migrated_from_redact: bool,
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
pub struct ClientHookVerificationRecord {
    pub client: String,
    pub verified_at: i64,
    pub script_sha256: String,
    pub policy_updated_at: i64,
    #[serde(default)]
    pub policy_sha256: String,
    #[serde(default)]
    pub hook_command: String,
    #[serde(default)]
    pub hook_mode: String,
    #[serde(default)]
    pub note: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HookHealthReport {
    pub script_installed: bool,
    pub current_script_sha256: Option<String>,
    pub claude_hook_registered: bool,
    pub claude_fail_closed: bool,
    pub claude_other_hooks_count: usize,
    pub claude_parse_error: bool,
    pub claude_client_verified_at: Option<i64>,
    pub claude_verification_stale: bool,
    pub codex_hook_registered: bool,
    pub codex_other_hooks_count: usize,
    pub codex_parse_error: bool,
    pub codex_client_verified_at: Option<i64>,
    pub codex_verification_stale: bool,
    pub definition_changed: bool,
    /// Honest status: "missing" | "requires_user_review" | "registered_unverified" | "client_verified"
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

pub fn normalize_hook_mode(mode: &str) -> &'static str {
    if mode.trim().eq_ignore_ascii_case("enhanced") {
        "enhanced"
    } else {
        "standard"
    }
}

/// Normalizes DLP actions to the 3 real enforced behaviors: `block` | `warn` | `off`.
/// Returns `(normalized_action, was_legacy_redact)`.
pub fn normalize_dlp_action(action: &str) -> (&'static str, bool) {
    match action.trim().to_ascii_lowercase().as_str() {
        "block" | "confirm" => ("block", false),
        "warn" | "info" => ("warn", false),
        "redact" => ("warn", true),
        "off" => ("off", false),
        _ => ("block", false),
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
        version: 2,
        category_actions,
        allowlist: Vec::new(),
        updated_at: Utc::now().timestamp(),
        migrated_from_redact: false,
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
    let mut saw_legacy_redact = parsed.migrated_from_redact;
    for (k, v) in parsed.category_actions {
        if DLP_CATEGORY_DEFAULTS.iter().any(|(known, _)| *known == k) {
            let (norm, was_redact) = normalize_dlp_action(&v);
            if was_redact {
                saw_legacy_redact = true;
            }
            base.category_actions.insert(k, norm.to_string());
        }
    }
    base.allowlist = parsed
        .allowlist
        .into_iter()
        .map(|mut entry| {
            if entry.scope.trim().is_empty() {
                entry.scope = default_allowlist_scope();
            }
            entry
        })
        .collect();
    base.version = 2;
    base.updated_at = parsed.updated_at;
    base.migrated_from_redact = saw_legacy_redact;
    base
}

pub fn save_dlp_policy_at(
    path: &Path,
    mut policy: DlpPolicyConfig,
) -> Result<DlpPolicyConfig, String> {
    let mut normalized = BTreeMap::new();
    for (known, default_action) in DLP_CATEGORY_DEFAULTS {
        let act = policy
            .category_actions
            .get(*known)
            .map(|s| normalize_dlp_action(s).0)
            .unwrap_or(*default_action);
        normalized.insert((*known).to_string(), act.to_string());
    }
    policy.version = 2;
    policy.category_actions = normalized;
    policy.updated_at = Utc::now().timestamp();
    // Explicit user save acknowledges any legacy redact migration banner.
    policy.migrated_from_redact = false;

    let mut seen = std::collections::HashSet::new();
    policy.allowlist.retain(|e| {
        let fp = e.fingerprint.trim();
        !fp.is_empty() && seen.insert(fp.to_string())
    });

    let bytes = serde_json::to_vec_pretty(&policy)
        .map_err(|e| format!("Failed to serialize DLP policy: {e}"))?;
    atomic_write_bytes_no_bak(path, &bytes)?;
    Ok(policy)
}

pub fn add_dlp_allowlist_entry_with_ttl_at(
    path: &Path,
    category_id: &str,
    sample_snippet: &str,
    note: Option<&str>,
    ttl_days: Option<u32>,
) -> Result<DlpPolicyConfig, String> {
    let trimmed = sample_snippet.trim();
    if trimmed.is_empty() {
        return Err("请输入需要忽略的误报片段或测试文本。".to_string());
    }
    let cat = normalize_category_id(category_id);
    let fingerprint = compute_dlp_fingerprint(&cat, trimmed);
    let label = note
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(48).collect::<String>())
        // 备注会持久化，不能复用界面预览里保留首尾字符的掩码。
        .unwrap_or_else(|| format!("例外 {}", &Uuid::new_v4().simple().to_string()[..8]));
    let now = Utc::now().timestamp();
    let expires_at = ttl_days
        .filter(|d| *d > 0)
        .map(|days| now.saturating_add(i64::from(days) * 86_400));

    let mut policy = read_dlp_policy_at(path);
    policy.allowlist.retain(|e| e.fingerprint != fingerprint);
    policy.allowlist.insert(
        0,
        DlpAllowlistEntry {
            fingerprint,
            category_id: cat,
            label,
            added_at: now,
            expires_at,
            scope: default_allowlist_scope(),
        },
    );
    save_dlp_policy_at(path, policy)
}

pub fn add_dlp_allowlist_entry_at(
    path: &Path,
    category_id: &str,
    sample_snippet: &str,
    note: Option<&str>,
) -> Result<DlpPolicyConfig, String> {
    add_dlp_allowlist_entry_with_ttl_at(path, category_id, sample_snippet, note, None)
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
            r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----",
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

/// Returns the canonical UTF-8 with BOM bytes written to `dlp-pre-send-hook.ps1`.
/// Windows PowerShell 5.1 treats BOM-less scripts containing non-ASCII text using
/// the legacy ANSI code page (e.g. Windows-1252 on en-US CI runners), which can
/// corrupt UTF-8 Chinese bytes into smart quotes and cause parser failures (exit 1).
pub fn powershell_hook_script_bytes() -> Vec<u8> {
    const UTF8_BOM: [u8; 3] = [0xEF, 0xBB, 0xBF];
    let content = powershell_hook_script_content().as_bytes();
    let mut bytes = Vec::with_capacity(UTF8_BOM.len() + content.len());
    bytes.extend_from_slice(&UTF8_BOM);
    bytes.extend_from_slice(content);
    bytes
}

pub fn powershell_hook_script_content() -> &'static str {
    r#"param(
    [ValidateSet('standard', 'enhanced')]
    [string]$Mode = 'standard'
)
# Songsong Privacy Shield - Official UserPromptSubmit DLP Guard (Windows PowerShell)
# Reads JSON payload from stdin + optional sibling dlp-policy.json (8 categories + SHA-256 allowlist).
# Enforced action semantics (exactly 3 behaviors):
#   block (legacy confirm) -> exit 2 (BLOCK submission)
#   warn  (legacy redact/info) -> systemMessage + local diagnostic + exit 0 (unchanged prompt)
#   off -> skipped
#   standard error -> warning on stderr + exit 1
#   enhanced error -> fail-closed exit 2
# NEVER writes raw prompt text to disk or logs.
$ErrorActionPreference = 'Stop'
$utf8NoBom = [System.Text.UTF8Encoding]::new($false)
try {
    [Console]::InputEncoding = $utf8NoBom
    [Console]::OutputEncoding = $utf8NoBom
} catch {
    # Non-console / redirected CI runners may not expose mutable console code pages.
}
$stderrWriter = $null
try {
    $stderrWriter = [System.IO.StreamWriter]::new([Console]::OpenStandardError(), $utf8NoBom)
    $stderrWriter.AutoFlush = $true
} catch {
    $stderrWriter = $null
}

function Write-Utf8Stderr([string]$Line) {
    if ($null -ne $stderrWriter) {
        $stderrWriter.WriteLine($Line)
    } else {
        [Console]::Error.WriteLine($Line)
    }
}

function Stop-DlpSubmission {
    # Claude Code 默认在拦截提示末尾附上原文。只请求隐藏这段回显，不能据此推断客户端没有本地记录。
    # 无论客户端能否解析提示或标准输出能否写入，都必须保留退出码 2 的阻断语义。
    try {
        [Console]::Out.WriteLine('{"hookSpecificOutput":{"hookEventName":"UserPromptSubmit","suppressOriginalPrompt":true}}')
    } finally {
        exit 2
    }
}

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

function Get-LineNumber([string]$Text, [int]$Index) {
    if ($Index -le 0) { return 1 }
    $limit = [Math]::Min($Index, $Text.Length)
    $line = 1
    for ($i = 0; $i -lt $limit; $i++) {
        if ($Text[$i] -eq [char]10) { $line++ }
    }
    return $line
}

function Get-SafeKeyHint([string]$RuleName, [string]$Matched) {
    if ($RuleName -eq 'env_secret') {
        $eqIdx = $Matched.IndexOf('=')
        if ($eqIdx -gt 0) {
            return $Matched.Substring(0, $eqIdx).Trim()
        }
        return ''
    }
    if ($RuleName -eq 'db_connection') {
        $colonIdx = $Matched.IndexOf('://')
        if ($colonIdx -gt 0) {
            return $Matched.Substring(0, $colonIdx + 3).ToLowerInvariant()
        }
        return ''
    }
    return ''
}

function Get-RuleGuidance([string]$RuleName, [string]$KeyHint) {
    switch ($RuleName) {
        'private_key' {
            return @{ desc = '私钥内容'; step = '请删掉私钥内容这一段后再发送。' }
        }
        'api_key_jwt' {
            return @{ desc = 'API 密钥或登录令牌'; step = '请删掉或替换这一行的密钥后再发送。' }
        }
        'db_connection' {
            return @{ desc = '带密码的数据库连接地址'; step = '请删掉这一行的数据库密码部分后再发送。' }
        }
        'env_secret' {
            if (-not [string]::IsNullOrWhiteSpace($KeyHint)) {
                return @{
                    desc = "敏感配置（${KeyHint}）"
                    step = "请删掉 ${KeyHint} 这一行（或替换密码值）后再发送。"
                }
            }
            return @{ desc = '敏感环境变量'; step = '请删掉这一行的密码变量后再发送。' }
        }
        'git_auth_url' {
            return @{ desc = '带凭据的 Git 地址'; step = '请删掉链接中的用户名和密码后再发送。' }
        }
        'personal_pii' {
            return @{ desc = '个人信息（手机号/邮箱/证件号）'; step = '请先隐去这一行的个人信息后再发送。' }
        }
        'internal_net' {
            return @{ desc = '内网地址'; step = '如无需暴露内网地址，请替换后再发送。' }
        }
        'local_path_user' {
            return @{ desc = '本机用户名路径'; step = '如需隐去用户名，请替换路径后再发送。' }
        }
        default {
            return @{ desc = '可能的敏感信息'; step = '请删掉或替换这一行的敏感内容后再发送。' }
        }
    }
}

try {
    $stdinReader = [System.IO.StreamReader]::new([Console]::OpenStandardInput(), $utf8NoBom)
    try {
        $raw = $stdinReader.ReadToEnd()
    } finally {
        $stdinReader.Dispose()
    }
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
        db_connection   = 'block'
        env_secret      = 'block'
        git_auth_url    = 'block'
        personal_pii    = 'warn'
        internal_net    = 'warn'
        local_path_user = 'warn'
    }
    $allowSet = New-Object 'System.Collections.Generic.HashSet[string]'
    $nowUnix = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()

    $policyPath = Join-Path $PSScriptRoot 'dlp-policy.json'
    if (Test-Path -LiteralPath $policyPath) {
        $policyRaw = $null
        for ($attempt = 0; $attempt -lt 4; $attempt++) {
            try {
                $share = [System.IO.FileShare]::ReadWrite -bor [System.IO.FileShare]::Delete
                $fs = [System.IO.FileStream]::new($policyPath, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, $share)
                try {
                    $sr = [System.IO.StreamReader]::new($fs, [System.Text.Encoding]::UTF8, $true)
                    try {
                        $policyRaw = $sr.ReadToEnd()
                    } finally {
                        $sr.Dispose()
                    }
                } finally {
                    $fs.Dispose()
                }
                break
            } catch [System.IO.FileNotFoundException] {
                $policyRaw = $null
                break
            } catch [System.IO.IOException], [System.UnauthorizedAccessException] {
                if ($attempt -eq 3) { throw }
                Start-Sleep -Milliseconds 15
            }
        }
        if (-not [string]::IsNullOrWhiteSpace($policyRaw)) {
            $policy = $policyRaw | ConvertFrom-Json
            if ($null -ne $policy.categoryActions) {
                foreach ($prop in $policy.categoryActions.PSObject.Properties) {
                    $k = [string]$prop.Name
                    $v = ([string]$prop.Value).Trim().ToLowerInvariant()
                    if ($actions.ContainsKey($k)) {
                        if ($v -eq 'block' -or $v -eq 'confirm') { $actions[$k] = 'block' }
                        elseif ($v -eq 'warn' -or $v -eq 'redact' -or $v -eq 'info') { $actions[$k] = 'warn' }
                        elseif ($v -eq 'off') { $actions[$k] = 'off' }
                    }
                }
            }
            if ($null -ne $policy.allowlist) {
                foreach ($entry in $policy.allowlist) {
                    $expProp = $entry.PSObject.Properties['expiresAt']
                    if ($null -ne $expProp -and $null -ne $expProp.Value) {
                        $exp = [int64]$expProp.Value
                        if ($exp -gt 0 -and $exp -lt $nowUnix) { continue }
                    }
                    $fp = [string]$entry.fingerprint
                    if (-not [string]::IsNullOrWhiteSpace($fp)) {
                        [void]$allowSet.Add($fp.Trim())
                    }
                }
            }
        }
    }

    $rules = @(
        @{ name = 'private_key';     pattern = '-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----' },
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
            if ($act -eq 'block') {
                $lineNum = Get-LineNumber $prompt $m.Index
                $keyHint = Get-SafeKeyHint $r.name $token
                $guidance = Get-RuleGuidance $r.name $keyHint
                Write-Utf8Stderr "[Songsong DLP] 本次检查已要求客户端阻止发送（规则 $($r.name)）"
                Write-Utf8Stderr "第 $lineNum 行可能包含$($guidance.desc)。"
                Write-Utf8Stderr $guidance.step
                Write-Utf8Stderr "保留错误码和出错位置，AI 仍然能帮你排查问题。"
                if ($null -ne $stderrWriter) { $stderrWriter.Dispose() }
                Stop-DlpSubmission
            }
            $warnLine = Get-LineNumber $prompt $m.Index
            # 只返回行号和类别，不回显命中内容或断言客户端已经送达。
            $warnDesc = (Get-RuleGuidance $r.name '').desc
            $warnTag = "第 $warnLine 行可能包含$warnDesc（$($r.name)(第${warnLine}行)）"
            if ($warnings -notcontains $warnTag) {
                $warnings += $warnTag
            }
        }
    }
    if ($warnings.Count -gt 0) {
        # 客户端在成功退出时可能忽略标准错误。systemMessage 只给用户提示，不向模型追加上下文。
        $notice = "[Songsong DLP] 仅提醒，已放行，未修改原文。$($warnings -join '，')。建议替换敏感内容后再提问。"
        Write-Utf8Stderr $notice
        [Console]::Out.WriteLine((@{ systemMessage = $notice } | ConvertTo-Json -Compress))
    }
    if ($null -ne $stderrWriter) { $stderrWriter.Dispose() }
    exit 0
} catch {
    $errType = $_.Exception.GetType().Name
    if ($Mode -eq 'enhanced') {
        Write-Utf8Stderr "[Songsong DLP] Blocked (fail-closed): hook parse or runtime error ($errType)."
        if ($null -ne $stderrWriter) { $stderrWriter.Dispose() }
        Stop-DlpSubmission
    }
    Write-Utf8Stderr "[Songsong DLP] Warning: hook parse or runtime error ($errType)."
    if ($null -ne $stderrWriter) { $stderrWriter.Dispose() }
    exit 1
}
"#
}

fn normalize_path_for_match(raw: &str) -> String {
    let unified = raw.trim().replace('/', "\\");
    if cfg!(windows) {
        unified.to_ascii_lowercase()
    } else {
        raw.trim().replace('\\', "/")
    }
}

/// Strictly verifies a hook command invokes Songsong's managed script path
/// rather than a user-created script that happens to share the filename.
pub fn is_managed_songsong_hook_obj(hook: &Value, managed_script_path: &Path) -> bool {
    let Some(cmd) = hook.get("command").and_then(|c| c.as_str()) else {
        return false;
    };
    // 用户命令可能只把受管路径作为日志参数，或调用同名前缀的脚本。
    // 只接管本应用生成的完整调用。用户添加的额外命令和其他 Hook 类型必须保留。
    if hook.get("type").is_some_and(|kind| kind != "command") {
        return false;
    }
    let Some(dir) = managed_script_path.parent() else {
        return false;
    };
    if managed_script_path.file_name() != Some(HOOK_SCRIPT_NAME.as_ref()) {
        return false;
    }
    let actual = normalize_path_for_match(cmd);
    ["standard", "enhanced"].iter().any(|mode| {
        actual == normalize_path_for_match(&build_hook_command(dir, mode))
    })
}

/// Non-destructively merges Songsong's UserPromptSubmit hook into a JSON value,
/// preserving ALL user-defined hooks (including any user script sharing the same
/// filename in another directory) and their exact order, deduplicating prior
/// Songsong entries so repeated installs leave at most 1 Songsong entry.
pub fn merge_songsong_hook_into_json_value(
    root: &mut Value,
    managed_script_path: &Path,
    hook_command: &str,
    include_on_failure_block: bool,
) -> Result<(usize, bool), String> {
    let obj = root
        .as_object_mut()
        .ok_or_else(|| "配置根节点必须是 JSON 对象。".to_string())?;
    let hooks = obj.entry("hooks".to_string()).or_insert_with(|| json!({}));
    if !hooks.is_object() {
        return Err("hooks 字段不是 JSON 对象，已拒绝覆盖。".to_string());
    }

    let mut song_entry = json!({
        "type": "command",
        "command": hook_command,
        "timeout": 10
    });
    if include_on_failure_block {
        song_entry["onFailure"] = json!("block");
    }

    let hooks_map = hooks.as_object_mut().unwrap();
    let existing_opt = hooks_map.get_mut("UserPromptSubmit");
    if let Some(existing_val) = existing_opt {
        let Some(arr) = existing_val.as_array_mut() else {
            return Err("hooks.UserPromptSubmit 不是数组，已拒绝覆盖。".to_string());
        };
        let mut next_groups: Vec<Value> = Vec::new();
        let mut other_count = 0usize;
        let mut replaced_in_place = false;

        for group in arr.drain(..) {
            let Some(group_obj) = group.as_object() else {
                next_groups.push(group);
                other_count += 1;
                continue;
            };
            if let Some(inner) = group_obj.get("hooks").and_then(|v| v.as_array()) {
                let mut next_inner = Vec::new();
                for h in inner {
                    if is_managed_songsong_hook_obj(h, managed_script_path) {
                        if !replaced_in_place {
                            next_inner.push(song_entry.clone());
                            replaced_in_place = true;
                        }
                    } else {
                        next_inner.push(h.clone());
                        other_count += 1;
                    }
                }
                // 空分组可能带有用户自定义的 matcher，除非本次移除了最后一项，否则保留。
                if inner.is_empty() || !next_inner.is_empty() {
                    let mut cloned = group_obj.clone();
                    cloned.insert("hooks".to_string(), Value::Array(next_inner));
                    next_groups.push(Value::Object(cloned));
                }
            } else if is_managed_songsong_hook_obj(&group, managed_script_path) {
                if !replaced_in_place {
                    next_groups.push(json!({ "hooks": [song_entry.clone()] }));
                    replaced_in_place = true;
                }
            } else {
                next_groups.push(group);
                other_count += 1;
            }
        }

        if !replaced_in_place {
            next_groups.push(json!({ "hooks": [song_entry] }));
        }
        *arr = next_groups;
        Ok((other_count, replaced_in_place))
    } else {
        hooks_map.insert(
            "UserPromptSubmit".to_string(),
            json!([{ "hooks": [song_entry] }]),
        );
        Ok((0, false))
    }
}

/// Removes ONLY Songsong's managed hook entry from `hooks.UserPromptSubmit`,
/// preserving all user-defined hooks (including same-named user scripts) and their order.
pub fn remove_songsong_hook_from_json_value(
    root: &mut Value,
    managed_script_path: &Path,
) -> Result<bool, String> {
    let Some(obj) = root.as_object_mut() else {
        return Err("配置根节点必须是 JSON 对象。".to_string());
    };
    let Some(hooks) = obj.get_mut("hooks").and_then(|v| v.as_object_mut()) else {
        return Ok(false);
    };
    let Some(arr) = hooks.get_mut("UserPromptSubmit").and_then(|v| v.as_array_mut()) else {
        return Ok(false);
    };

    let mut changed = false;
    let mut next_groups: Vec<Value> = Vec::new();
    for group in arr.drain(..) {
        if let Some(group_obj) = group.as_object() {
            if let Some(inner) = group_obj.get("hooks").and_then(|v| v.as_array()) {
                let kept: Vec<Value> = inner
                    .iter()
                    .filter(|h| {
                        if is_managed_songsong_hook_obj(h, managed_script_path) {
                            changed = true;
                            false
                        } else {
                            true
                        }
                    })
                    .cloned()
                    .collect();
                if inner.is_empty() || !kept.is_empty() {
                    let mut cloned = group_obj.clone();
                    cloned.insert("hooks".to_string(), Value::Array(kept));
                    next_groups.push(Value::Object(cloned));
                }
                continue;
            }
            if is_managed_songsong_hook_obj(&group, managed_script_path) {
                changed = true;
                continue;
            }
        }
        next_groups.push(group);
    }

    if changed {
        if next_groups.is_empty() {
            hooks.remove("UserPromptSubmit");
        } else {
            *arr = next_groups;
        }
    } else {
        *arr = next_groups;
    }
    Ok(changed)
}

pub fn uninstall_songsong_hook_from_json_settings(
    settings_path: &Path,
    managed_script_path: &Path,
) -> Result<bool, String> {
    if !settings_path.is_file() {
        return Ok(false);
    }
    let raw = fs::read_to_string(settings_path)
        .map_err(|e| format!("Failed to read {}: {e}", settings_path.display()))?;
    let mut root: Value = serde_json::from_str(&raw)
        .map_err(|e| format!("Malformed JSON in {}: {e}", settings_path.display()))?;
    if !remove_songsong_hook_from_json_value(&mut root, managed_script_path)? {
        return Ok(false);
    }
    let serialized = serde_json::to_vec_pretty(&root)
        .map_err(|e| format!("Failed to serialize hook settings: {e}"))?;
    atomic_write_bytes_no_bak(settings_path, &serialized)?;
    Ok(true)
}

pub fn build_hook_command(hook_dir: &Path, mode: &str) -> String {
    let norm_mode = normalize_hook_mode(mode);
    let script_path = hook_dir.join(HOOK_SCRIPT_NAME);
    format!(
        "powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File \"{}\" -Mode {}",
        script_path.display(),
        norm_mode
    )
}

pub fn ensure_hook_script_and_policy(hook_dir: &Path) -> Result<(String, String), String> {
    fs::create_dir_all(hook_dir)
        .map_err(|e| format!("Failed to create hook dir {}: {e}", hook_dir.display()))?;
    let script_path = hook_dir.join(HOOK_SCRIPT_NAME);
    let script_bytes = powershell_hook_script_bytes();
    let unchanged = fs::read(&script_path).ok().as_deref() == Some(script_bytes.as_slice());
    if !unchanged {
        atomic_write_bytes_no_bak(&script_path, &script_bytes)?;
    }
    let hook_script_sha256 = sha256_hex(&script_bytes);

    let policy_path = hook_dir.join(DLP_POLICY_FILE);
    if !policy_path.exists() {
        let _ = save_dlp_policy_at(&policy_path, default_dlp_policy())?;
    }
    Ok((script_path.display().to_string(), hook_script_sha256))
}

fn backup_if_exists(path: &Path) -> Result<Option<String>, String> {
    if !path.exists() {
        return Ok(None);
    }
    let bytes = fs::read(path)
        .map_err(|e| format!("Failed to read {} for backup: {e}", path.display()))?;
    let ts = Utc::now().format("%Y%m%d%H%M%S");
    let short_id = &Uuid::new_v4().simple().to_string()[..8];
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("config");
    let backup_path = path.with_file_name(format!("{name}.privacy-backup-{ts}-{short_id}"));
    atomic_write_bytes_no_bak(&backup_path, &bytes)?;
    Ok(Some(backup_path.display().to_string()))
}

fn install_hook_into_json_settings(
    settings_path: &Path,
    managed_script_path: &Path,
    hook_command: &str,
    include_on_failure_block: bool,
) -> Result<Option<String>, String> {
    let mut root: Value = if settings_path.exists() {
        let raw = fs::read_to_string(settings_path)
            .map_err(|e| format!("Failed to read {}: {e}", settings_path.display()))?;
        serde_json::from_str(&raw)
            .map_err(|e| format!("Malformed JSON in {}: {e}", settings_path.display()))?
    } else {
        json!({})
    };

    // Merge first so malformed JSON/hooks structure stops BEFORE creating a bogus backup.
    merge_songsong_hook_into_json_value(
        &mut root,
        managed_script_path,
        hook_command,
        include_on_failure_block,
    )?;
    let backup = backup_if_exists(settings_path)?;

    let serialized = serde_json::to_vec_pretty(&root)
        .map_err(|e| format!("Failed to serialize hook settings: {e}"))?;
    atomic_write_bytes_no_bak(settings_path, &serialized)?;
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

    let (hook_script_path, hook_script_sha256) = ensure_hook_script_and_policy(hook_dir)?;
    let managed_script = hook_dir.join(HOOK_SCRIPT_NAME);
    let cmd = build_hook_command(hook_dir, norm_mode);

    let mut updated_configs = Vec::new();
    let mut backups_created = Vec::new();

    if let Some(p) = claude_settings_path {
        if let Some(b) = install_hook_into_json_settings(p, &managed_script, &cmd, enhanced)? {
            backups_created.push(b);
        }
        updated_configs.push(p.display().to_string());
    }

    if let Some(p) = codex_hooks_path {
        if let Some(b) = install_hook_into_json_settings(p, &managed_script, &cmd, false)? {
            backups_created.push(b);
        }
        updated_configs.push(p.display().to_string());
    }

    Ok(HookInstallResult {
        hook_script_path,
        hook_script_sha256,
        mode: norm_mode.to_string(),
        updated_configs,
        backups_created,
    })
}

/// Returns `(songsong_registered, fail_closed, other_hooks_count, parse_error, registered_command)`.
pub fn inspect_json_hook_entries_with_cmd(
    path: Option<&Path>,
    managed_script_path: &Path,
) -> (bool, bool, usize, bool, Option<String>) {
    let Some(p) = path else {
        return (false, false, 0, false, None);
    };
    if !p.exists() {
        return (false, false, 0, false, None);
    }
    let Ok(raw) = fs::read_to_string(p) else {
        return (false, false, 0, true, None);
    };
    let Ok(val) = serde_json::from_str::<Value>(&raw) else {
        return (false, false, 0, true, None);
    };
    let Some(arr) = val.pointer("/hooks/UserPromptSubmit").and_then(|v| v.as_array()) else {
        return (false, false, 0, false, None);
    };
    let mut found = false;
    let mut fail_closed = false;
    let mut other_count = 0usize;
    let mut cmd_found: Option<String> = None;
    for group in arr {
        if let Some(inner) = group.get("hooks").and_then(|v| v.as_array()) {
            for h in inner {
                if is_managed_songsong_hook_obj(h, managed_script_path) {
                    found = true;
                    cmd_found = h.get("command").and_then(|c| c.as_str()).map(str::to_string);
                    if h.get("onFailure").and_then(|v| v.as_str()) == Some("block") {
                        fail_closed = true;
                    }
                } else {
                    other_count += 1;
                }
            }
        } else if is_managed_songsong_hook_obj(group, managed_script_path) {
            found = true;
            cmd_found = group.get("command").and_then(|c| c.as_str()).map(str::to_string);
        } else {
            other_count += 1;
        }
    }
    (found, fail_closed, other_count, false, cmd_found)
}

/// Convenience wrapper returning `(songsong_registered, fail_closed, other_hooks_count, parse_error)`.
pub fn inspect_json_hook_entries(
    path: Option<&Path>,
    managed_script_path: &Path,
) -> (bool, bool, usize, bool) {
    let (found, fail_closed, other_count, parse_err, _) =
        inspect_json_hook_entries_with_cmd(path, managed_script_path);
    (found, fail_closed, other_count, parse_err)
}

pub fn read_client_hook_verifications_at(
    path: &Path,
) -> BTreeMap<String, ClientHookVerificationRecord> {
    let Ok(raw) = fs::read_to_string(path) else {
        return BTreeMap::new();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

pub fn record_client_hook_verification_full_at(
    path: &Path,
    client: &str,
    script_sha256: &str,
    policy_updated_at: i64,
    policy_sha256: &str,
    hook_command: &str,
    hook_mode: &str,
    note: &str,
) -> Result<ClientHookVerificationRecord, String> {
    let mut map = read_client_hook_verifications_at(path);
    let rec = ClientHookVerificationRecord {
        client: client.trim().to_string(),
        verified_at: Utc::now().timestamp(),
        script_sha256: script_sha256.trim().to_string(),
        policy_updated_at,
        policy_sha256: policy_sha256.trim().to_string(),
        hook_command: hook_command.trim().to_string(),
        hook_mode: hook_mode.trim().to_string(),
        note: note.trim().chars().take(120).collect(),
    };
    map.insert(rec.client.clone(), rec.clone());
    let bytes = serde_json::to_vec_pretty(&map)
        .map_err(|e| format!("Failed to serialize hook verifications: {e}"))?;
    atomic_write_bytes_no_bak(path, &bytes)?;
    Ok(rec)
}

pub fn record_client_hook_verification_at(
    path: &Path,
    client: &str,
    script_sha256: &str,
    policy_updated_at: i64,
    note: &str,
) -> Result<ClientHookVerificationRecord, String> {
    record_client_hook_verification_full_at(
        path,
        client,
        script_sha256,
        policy_updated_at,
        "",
        "",
        "standard",
        note,
    )
}

fn verification_state(
    rec: Option<&ClientHookVerificationRecord>,
    registered: bool,
    current_sha: Option<&str>,
    current_policy_ts: i64,
    current_policy_sha: Option<&str>,
    current_cmd: Option<&str>,
) -> (Option<i64>, bool) {
    let Some(r) = rec else {
        return (None, false);
    };
    if !registered {
        return (Some(r.verified_at), true);
    }
    let stale_script = match current_sha {
        Some(sha) => r.script_sha256 != sha,
        None => true,
    };
    let stale_policy = r.policy_updated_at < current_policy_ts
        || (!r.policy_sha256.is_empty()
            && current_policy_sha.is_some_and(|p| p != r.policy_sha256));
    let stale_cmd = !r.hook_command.is_empty()
        && current_cmd.is_some_and(|c| c.trim() != r.hook_command.trim());
    (Some(r.verified_at), stale_script || stale_policy || stale_cmd)
}

/// Honest health check separating script existence, registration, existing hooks,
/// script drift, policy/command staleness, and explicit user-recorded confirmation.
pub fn inspect_hook_health(
    hook_dir: &Path,
    claude_settings_path: Option<&Path>,
    codex_hooks_path: Option<&Path>,
    baseline_script_sha256: Option<&str>,
) -> HookHealthReport {
    let script_path = hook_dir.join(HOOK_SCRIPT_NAME);
    let script_installed = script_path.exists();
    let current_script_sha256 = fs::read(&script_path).ok().map(|b| sha256_hex(&b));
    let definition_changed = match (baseline_script_sha256, current_script_sha256.as_deref()) {
        (Some(base), Some(cur)) if !base.is_empty() => base != cur,
        _ => false,
    };

    let (
        claude_hook_registered,
        claude_fail_closed,
        claude_other_hooks_count,
        claude_parse_error,
        claude_cmd,
    ) = inspect_json_hook_entries_with_cmd(claude_settings_path, &script_path);
    let (codex_hook_registered, _, codex_other_hooks_count, codex_parse_error, codex_cmd) =
        inspect_json_hook_entries_with_cmd(codex_hooks_path, &script_path);

    let policy_path = hook_dir.join(DLP_POLICY_FILE);
    let policy_ts = read_dlp_policy_at(&policy_path).updated_at;
    let policy_sha = fs::read(&policy_path).ok().map(|b| sha256_hex(&b));
    let verifications = read_client_hook_verifications_at(&hook_dir.join(HOOK_VERIFICATION_FILE));

    let (claude_client_verified_at, claude_verification_stale) = verification_state(
        verifications.get("claude_manager"),
        claude_hook_registered,
        current_script_sha256.as_deref(),
        policy_ts,
        policy_sha.as_deref(),
        claude_cmd.as_deref(),
    );
    let (codex_client_verified_at, codex_verification_stale) = verification_state(
        verifications.get("codex"),
        codex_hook_registered,
        current_script_sha256.as_deref(),
        policy_ts,
        policy_sha.as_deref(),
        codex_cmd.as_deref(),
    );

    let (codex_trust_status, detail) = if !script_installed || !codex_hook_registered {
        (
            "missing".to_string(),
            "尚未完成 Codex Hook 安装，当前不具备发送前拦截能力。".to_string(),
        )
    } else if codex_parse_error {
        (
            "missing".to_string(),
            "Codex hooks.json 格式无法解析，检查不全。".to_string(),
        )
    } else if let Some(_) = codex_client_verified_at {
        if codex_verification_stale || definition_changed {
            (
                "requires_user_review".to_string(),
                "规则或脚本已更新，先前的 Codex 客户端验证已过期，请重新审查并验证。".to_string(),
            )
        } else {
            (
                "client_verified".to_string(),
                "已登记脚本并记录 Codex 客户端验证结果。".to_string(),
            )
        }
    } else if definition_changed || baseline_script_sha256.is_none() {
        (
            "requires_user_review".to_string(),
            "Codex 非托管 Hook 在首次安装或变更后必须由用户审查并信任（可通过 /hooks 审查）；信任前可能被跳过。".to_string(),
        )
    } else {
        (
            "registered_unverified".to_string(),
            "配置未变更，但尚未在真实 Codex 客户端提交中观测或确认拦截事件。".to_string(),
        )
    };

    HookHealthReport {
        script_installed,
        current_script_sha256,
        claude_hook_registered,
        claude_fail_closed,
        claude_other_hooks_count,
        claude_parse_error,
        claude_client_verified_at,
        claude_verification_stale,
        codex_hook_registered,
        codex_other_hooks_count,
        codex_parse_error,
        codex_client_verified_at,
        codex_verification_stale,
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
    let mut cmd = Command::new("powershell.exe");
    cmd.args([
        "-NoLogo",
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
    .stdout(Stdio::null())
    .stderr(Stdio::piped());

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to spawn hook process: {e}"))?;

    let deadline = Instant::now() + Duration::from_millis(timeout_ms.max(200));

    // Drain stderr and write stdin on dedicated threads so neither a full stderr
    // pipe nor a child that ignores a large stdin payload can bypass the timeout.
    let stderr_handle = child.stderr.take().map(|mut err_pipe| {
        std::thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = err_pipe.read_to_end(&mut buf);
            String::from_utf8_lossy(&buf).into_owned()
        })
    });
    let stdin_bytes = payload_json.as_bytes().to_vec();
    let stdin_handle = child.stdin.take().map(|mut stdin| {
        std::thread::spawn(move || {
            let _ = stdin.write_all(&stdin_bytes);
            // Explicitly drop stdin so the child sees EOF when it reads.
            drop(stdin);
        })
    });

    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                let code = status.code();
                if let Some(h) = stdin_handle {
                    let _ = h.join();
                }
                let stderr_text = stderr_handle
                    .and_then(|h| h.join().ok())
                    .unwrap_or_default();
                let stderr_trimmed = stderr_text.trim();
                let message = match code {
                    Some(0) => {
                        if stderr_trimmed.is_empty() {
                            "本地脚本未命中阻断规则，允许发送。".to_string()
                        } else {
                            format!("本地脚本提示并放行（原文未修改）：{stderr_trimmed}")
                        }
                    }
                    Some(2) => {
                        if stderr_trimmed.is_empty() {
                            "本地脚本已拦截该合成样例（exit code 2）。".to_string()
                        } else {
                            format!("本地脚本已拦截该合成样例（exit code 2）：{stderr_trimmed}")
                        }
                    }
                    other => {
                        if stderr_trimmed.is_empty() {
                            format!("本地脚本异常退出（exit code {other:?}，标准模式下仅警告）。")
                        } else {
                            format!("本地脚本异常退出（exit code {other:?}，标准模式下仅警告）：{stderr_trimmed}")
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
                    if let Some(h) = stdin_handle {
                        let _ = h.join();
                    }
                    if let Some(h) = stderr_handle {
                        let _ = h.join();
                    }
                    return Ok(HookSelfTestResult {
                        blocked: false,
                        timed_out: true,
                        exit_code: None,
                        message: format!("本地脚本执行超过 {timeout_ms}ms，已强制终止。"),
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

    // Serialize real powershell.exe launches inside unit tests so low-core CI
    // runners do not hit .NET Framework cold-start contention and time out.
    #[cfg(target_os = "windows")]
    static PS_TEST_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    #[test]
    fn managed_hook_requires_our_entire_invocation_not_a_path_fragment() {
        let dir = tempdir().unwrap();
        let path = dir.path().join(HOOK_SCRIPT_NAME);
        let command = build_hook_command(dir.path(), "standard");
        for mode in ["standard", "enhanced"] {
            let generated = build_hook_command(dir.path(), mode);
            assert!(is_managed_songsong_hook_obj(
                &json!({"type":"command","command":generated}),
                &path
            ));
        }
        for user in [
            command.replace(".ps1\"", ".ps1.backup\""),
            format!("echo \"{}\"", path.display()),
            format!("{} && echo custom", command),
            format!("powershell.exe -File other.ps1 -Log \"{}\"", path.display()),
        ] {
            assert!(!is_managed_songsong_hook_obj(
                &json!({"type":"command","command":user}),
                &path
            ));
        }
        assert!(!is_managed_songsong_hook_obj(
            &json!({"type":"other","command":command}),
            &path
        ));
    }

    #[test]
    fn hook_install_update_remove_preserve_empty_and_user_owned_groups() {
        let dir = tempdir().unwrap();
        let path = dir.path().join(HOOK_SCRIPT_NAME);
        let user = json!({"hooks":{"UserPromptSubmit":[
            {"matcher":"unchanged","hooks":[]},
            {"hooks":[{"type":"command","command":format!("echo \"{}\"", path.display())}]},
            {"hooks":[{"type":"command","command":"echo after"}]}
        ]},"language":"english"});
        // 单纯引用脚本路径不等于接入成功，健康检查和安装/移除要遵守相同的归属边界。
        let file = dir.path().join("hooks.json");
        fs::write(&file, serde_json::to_vec(&user).unwrap()).unwrap();
        assert_eq!(
            inspect_json_hook_entries(Some(&file), &path),
            (false, false, 2, false)
        );
        let mut config = user.clone();
        assert!(!remove_songsong_hook_from_json_value(&mut config, &path).unwrap());
        assert_eq!(config, user);
        for mode in ["standard", "enhanced", "standard"] {
            let command = build_hook_command(dir.path(), mode);
            merge_songsong_hook_into_json_value(&mut config, &path, &command, mode == "enhanced")
                .unwrap();
            let groups = config["hooks"]["UserPromptSubmit"].as_array().unwrap();
            assert_eq!(groups.len(), 4);
            assert_eq!(groups[3]["hooks"][0]["command"], command);
            fs::write(&file, serde_json::to_vec(&config).unwrap()).unwrap();
            assert_eq!(
                inspect_json_hook_entries(Some(&file), &path),
                (true, mode == "enhanced", 2, false)
            );
        }
        assert!(remove_songsong_hook_from_json_value(&mut config, &path).unwrap());
        assert_eq!(config, user);
    }

    #[test]
    fn dlp_scanner_detects_and_masks_synthetic_secrets() {
        let sample = "OPENAI_API_KEY=sk-SYNTHETIC0000000000TESTONLY9999\npostgres://demo:pass@db.internal:5432/dev";
        let matches = scan_sensitive_content(sample);
        assert!(matches.iter().any(|m| m.category == "api_key_jwt"));
        assert!(matches.iter().any(|m| m.category == "db_connection"));
        assert!(matches.iter().all(|m| !m.masked_preview.contains("TESTONLY9999")));
    }

    #[test]
    fn unnamed_exception_must_not_persist_even_partial_samples() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("policy.json");
        for note in [None, Some("  ")] {
            let saved = add_dlp_allowlist_entry_at(
                &path, "api_key_jwt", "HEAD-example-only-TAIL", note,
            ).unwrap();
            assert_eq!(saved.allowlist.len(), 1);
            assert!(!saved.allowlist[0].label.trim().is_empty());
            let disk = fs::read_to_string(&path).unwrap();
            assert!(!disk.contains("HEAD") && !disk.contains("TAIL"));
        }
    }

    #[test]
    fn dlp_policy_migrates_legacy_actions_and_never_stores_plaintext() {
        let dir = tempdir().expect("tempdir");
        let policy_path = dir.path().join(DLP_POLICY_FILE);

        // Write legacy v1 policy with confirm / redact / info
        fs::write(
            &policy_path,
            r#"{
  "version": 1,
  "categoryActions": {
    "private_key": "block",
    "db_connection": "confirm",
    "personal_pii": "redact",
    "local_path_user": "info"
  },
  "allowlist": [],
  "updatedAt": 1
}"#,
        )
        .expect("write legacy");

        let loaded = read_dlp_policy_at(&policy_path);
        assert!(loaded.migrated_from_redact);
        assert_eq!(loaded.category_actions["db_connection"], "block");
        assert_eq!(loaded.category_actions["personal_pii"], "warn");
        assert_eq!(loaded.category_actions["local_path_user"], "warn");

        let secret = "sk-ALLOWLIST_SYNTHETIC_999988887777";
        let saved = add_dlp_allowlist_entry_with_ttl_at(
            &policy_path,
            "api_key_jwt",
            secret,
            Some("测试假密钥"),
            Some(7),
        )
        .expect("add allowlist");
        assert_eq!(saved.allowlist.len(), 1);
        assert!(!saved.migrated_from_redact);
        assert!(saved.allowlist[0].expires_at.is_some());
        assert_eq!(saved.allowlist[0].scope, "global");

        let disk_text = fs::read_to_string(&policy_path).expect("read policy");
        assert!(!disk_text.contains(secret), "plaintext secret leaked into policy file");

        let fp = saved.allowlist[0].fingerprint.clone();
        let after_rm = remove_dlp_allowlist_entry_at(&policy_path, &fp).expect("remove allowlist");
        assert!(after_rm.allowlist.is_empty());

        let _ = add_dlp_allowlist_entry_at(&policy_path, "any", secret, None).expect("re-add");
        let after_clear = clear_dlp_allowlist_at(&policy_path).expect("clear allowlist");
        assert!(after_clear.allowlist.is_empty());
    }

    #[test]
    fn hook_merge_preserves_user_hooks_order_deduplicates_and_uninstalls_cleanly() {
        let dir = tempdir().expect("tempdir");
        let cfg = dir.path().join("hooks.json");
        // Add a user-owned hook with the SAME filename in a different directory!
        let user_same_name = r"C:\my-tools\dlp-pre-send-hook.ps1";
        let initial = json!({
            "hooks": {
                "UserPromptSubmit": [
                    { "hooks": [{ "type": "command", "command": "echo user-hook-1" }] },
                    { "hooks": [{ "type": "command", "command": format!("powershell -File \"{user_same_name}\"") }] }
                ]
            }
        });
        fs::write(&cfg, serde_json::to_string_pretty(&initial).unwrap()).expect("write initial");

        // Install once
        install_prompt_hooks_to(dir.path(), "standard", None, Some(&cfg)).expect("install 1");
        // Install twice (must deduplicate, keeping at most 1 Songsong entry)
        install_prompt_hooks_to(dir.path(), "standard", None, Some(&cfg)).expect("install 2");

        let managed_script = dir.path().join(HOOK_SCRIPT_NAME);
        let after_install: Value =
            serde_json::from_str(&fs::read_to_string(&cfg).unwrap()).expect("parse");
        let arr = after_install.pointer("/hooks/UserPromptSubmit").unwrap().as_array().unwrap();
        assert_eq!(arr.len(), 3, "expected 2 user hooks (incl. same-named script) + 1 songsong hook");
        assert_eq!(arr[0]["hooks"][0]["command"], "echo user-hook-1");
        assert!(arr[1]["hooks"][0]["command"].as_str().unwrap().contains(user_same_name));
        assert!(is_managed_songsong_hook_obj(&arr[2]["hooks"][0], &managed_script));

        let (found, _, other_count, parse_err) = inspect_json_hook_entries(Some(&cfg), &managed_script);
        assert!(found && !parse_err && other_count == 2);

        // Uninstall ONLY Songsong entry; original 2 hooks (incl. same-named script) & order remain
        let removed = uninstall_songsong_hook_from_json_settings(&cfg, &managed_script).expect("uninstall");
        assert!(removed);
        let after_uninstall: Value =
            serde_json::from_str(&fs::read_to_string(&cfg).unwrap()).expect("parse");
        let arr2 = after_uninstall.pointer("/hooks/UserPromptSubmit").unwrap().as_array().unwrap();
        assert_eq!(arr2.len(), 2);
        assert_eq!(arr2[0]["hooks"][0]["command"], "echo user-hook-1");
        assert!(arr2[1]["hooks"][0]["command"].as_str().unwrap().contains(user_same_name));
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn powershell_hook_respects_standard_vs_enhanced_fail_closed_and_health() {
        let _guard = PS_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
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

        let health = inspect_hook_health(dir.path(), Some(&claude_cfg), Some(&codex_hooks), None);
        assert!(health.claude_hook_registered && health.claude_fail_closed);
        assert!(health.codex_hook_registered);
        assert_eq!(health.codex_trust_status, "requires_user_review");

        let drifted = inspect_hook_health(dir.path(), Some(&claude_cfg), Some(&codex_hooks), Some("stale-hash"));
        assert!(drifted.definition_changed);
        assert_eq!(drifted.codex_trust_status, "requires_user_review");

        let clean = execute_hook_selftest(&script, "enhanced", r#"{"prompt":"hello"}"#, 10000).unwrap();
        assert!(!clean.blocked && clean.exit_code == Some(0), "clean={clean:?}");

        let sec_std = execute_hook_selftest(&script, "standard", r#"{"prompt":"sk-SYNTHETIC0000000000TESTONLY9999"}"#, 10000).unwrap();
        assert!(sec_std.blocked && sec_std.exit_code == Some(2), "sec_std={sec_std:?}");

        let bad_std = execute_hook_selftest(&script, "standard", "{not-valid-json", 10000).unwrap();
        assert!(!bad_std.blocked && bad_std.exit_code == Some(1), "bad_std={bad_std:?}");
        let bad_enh = execute_hook_selftest(&script, "enhanced", "{not-valid-json", 10000).unwrap();
        assert!(bad_enh.blocked && bad_enh.exit_code == Some(2), "bad_enh={bad_enh:?}");
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn powershell_hook_honors_category_off_and_allowlist_expiry() {
        let _guard = PS_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let dir = tempdir().expect("tempdir");
        let res = install_prompt_hooks_to(dir.path(), "standard", None, None).expect("install");
        let script = PathBuf::from(&res.hook_script_path);
        let policy_path = dir.path().join(DLP_POLICY_FILE);

        let allowed_secret = "sk-ALLOWLIST0000000000TESTONLY1111";
        let expired_secret = "sk-EXPIRED000000000000TESTONLY3333";

        let mut policy = read_dlp_policy_at(&policy_path);
        policy.allowlist.push(DlpAllowlistEntry {
            fingerprint: compute_dlp_fingerprint("api_key_jwt", allowed_secret),
            category_id: "api_key_jwt".to_string(),
            label: "valid".to_string(),
            added_at: 1,
            expires_at: None,
            scope: "global".to_string(),
        });
        policy.allowlist.push(DlpAllowlistEntry {
            fingerprint: compute_dlp_fingerprint("api_key_jwt", expired_secret),
            category_id: "api_key_jwt".to_string(),
            label: "expired".to_string(),
            added_at: 1,
            expires_at: Some(100), // long expired
            scope: "global".to_string(),
        });
        save_dlp_policy_at(&policy_path, policy).unwrap();

        let after_allow = execute_hook_selftest(
            &script,
            "standard",
            &format!(r#"{{"prompt":"{allowed_secret}"}}"#),
            10000,
        )
        .unwrap();
        assert!(!after_allow.blocked && after_allow.exit_code == Some(0), "after_allow={after_allow:?}");

        let after_expired = execute_hook_selftest(
            &script,
            "standard",
            &format!(r#"{{"prompt":"{expired_secret}"}}"#),
            10000,
        )
        .unwrap();
        assert!(after_expired.blocked, "expired allowlist entry must NOT bypass block");
    }

    #[test]
    fn powershell_hook_script_has_utf8_bom_and_consistent_sha256() {
        let bytes = powershell_hook_script_bytes();
        assert_eq!(&bytes[..3], &[0xEF, 0xBB, 0xBF], "PowerShell 5.1 script must start with UTF-8 BOM");
        let body = std::str::from_utf8(&bytes[3..]).expect("script body must be valid UTF-8");
        assert_eq!(body, powershell_hook_script_content());
        assert!(body.contains("[System.Text.UTF8Encoding]::new($false)"));
        assert!(body.contains("StreamReader"));

        let dir = tempdir().expect("tempdir");
        let (path, sha) = ensure_hook_script_and_policy(dir.path()).expect("ensure hook");
        let on_disk = fs::read(&path).expect("read installed hook script");
        assert_eq!(on_disk, bytes);
        assert_eq!(sha, sha256_hex(&on_disk));
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn powershell_hook_reports_line_number_and_safe_key_without_leaking_secret() {
        let _guard = PS_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let dir = tempdir().expect("tempdir");
        let res = install_prompt_hooks_to(dir.path(), "standard", None, None).expect("install");
        let script = PathBuf::from(&res.hook_script_path);
        let sample = "Error: ECONNREFUSED 127.0.0.1:5432\nConnecting with local config:\nDB_PASSWORD=SYNTHETIC_SECRET_VALUE_88421\nat connectDatabase (src/db.ts:42:11)";
        let payload = serde_json::json!({ "prompt": sample }).to_string();
        let out = execute_hook_selftest(&script, "standard", &payload, 10000).expect("run hook");
        assert!(out.blocked && out.exit_code == Some(2), "out={out:?}");
        assert!(out.message.contains("第 3 行"), "missing line number: {}", out.message);
        assert!(out.message.contains("DB_PASSWORD"), "missing safe key hint: {}", out.message);
        assert!(out.message.contains("保留错误码和出错位置"), "missing keep-safe hint: {}", out.message);
        assert!(
            !out.message.contains("SYNTHETIC_SECRET_VALUE_88421"),
            "raw secret leaked into stderr: {}",
            out.message
        );
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn powershell_hook_warning_gives_line_and_action_without_claiming_delivery() {
        let _guard = PS_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let dir = tempdir().unwrap();
        let installed = install_prompt_hooks_to(dir.path(), "standard", None, None).unwrap();
        let script = PathBuf::from(installed.hook_script_path);
        let sample = serde_json::json!({"prompt": "Error 502\ncontact demo@example.com"}).to_string();
        let result = execute_hook_selftest(&script, "standard", &sample, 10000).unwrap();
        assert_eq!(result.exit_code, Some(0));
        assert!(!result.blocked);
        assert!(result.message.contains("第 2 行"), "{result:?}");
        assert!(result.message.contains("未修改原文"));
        assert!(result.message.contains("替换"));
        assert!(!result.message.contains("prompt sent"));
        assert!(!result.message.contains("demo@example.com"));
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn powershell_hook_handles_concurrent_multi_client_invocations_and_policy_updates() {
        use std::sync::{Arc, Barrier};

        let _guard = PS_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let dir = tempdir().expect("tempdir");
        let res = install_prompt_hooks_to(dir.path(), "enhanced", None, None).expect("install");
        let script = Arc::new(PathBuf::from(&res.hook_script_path));
        let policy_path = Arc::new(dir.path().join(DLP_POLICY_FILE));

        let cases: Vec<(&'static str, bool, Option<i32>, &'static str)> = vec![
            (
                r#"{"prompt":"OPENAI_API_KEY=sk-SYNTHETIC0000000000TESTONLY9999"}"#,
                true,
                Some(2),
                "api_key_jwt",
            ),
            (
                r#"{"prompt":"line1\n内网请求 192.168.1.25:8080 超时"}"#,
                false,
                Some(0),
                "internal_net(第2行)",
            ),
            (
                r#"{"prompt":"-----BEGIN PGP PRIVATE KEY BLOCK-----\nMIIEowIBAAKCAQEA"}"#,
                true,
                Some(2),
                "private_key",
            ),
            (
                r#"{"prompt":"正常中文多客户端并发提示词，不含任何凭据"}"#,
                false,
                Some(0),
                "未命中阻断规则",
            ),
        ];

        let barrier = Arc::new(Barrier::new(cases.len() + 1));
        let writer_barrier = Arc::clone(&barrier);
        let writer_policy = Arc::clone(&policy_path);
        let writer_handle = std::thread::spawn(move || {
            writer_barrier.wait();
            for _ in 0..8 {
                let p = read_dlp_policy_at(&writer_policy);
                save_dlp_policy_at(&writer_policy, p).expect("concurrent policy atomic save");
                std::thread::sleep(Duration::from_millis(20));
            }
        });

        let handles: Vec<_> = cases
            .into_iter()
            .map(|(payload, expect_blocked, expect_code, expect_substr)| {
                let b = Arc::clone(&barrier);
                let s = Arc::clone(&script);
                std::thread::spawn(move || {
                    b.wait();
                    let out = execute_hook_selftest(&s, "enhanced", payload, 12_000)
                        .expect("concurrent hook execution");
                    assert_eq!(out.blocked, expect_blocked, "out={out:?}");
                    assert_eq!(out.exit_code, expect_code, "out={out:?}");
                    assert!(
                        out.message.contains(expect_substr),
                        "expected '{}' in '{}'",
                        expect_substr,
                        out.message
                    );
                })
            })
            .collect();

        writer_handle.join().expect("policy writer thread panicked");
        for h in handles {
            h.join().expect("concurrent hook worker panicked");
        }
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn hook_selftest_handles_timeout_gracefully() {
        let _guard = PS_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let dir = tempdir().expect("tempdir");
        let slow = dir.path().join("slow.ps1");
        fs::write(&slow, "Start-Sleep -Seconds 5; exit 0").expect("write slow script");
        let res = execute_hook_selftest(&slow, "enhanced", "{}", 250).expect("timeout test");
        assert!(res.timed_out && !res.blocked);
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn execute_hook_selftest_times_out_even_when_child_blocks_large_stdin() {
        let _guard = PS_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let dir = tempdir().expect("tempdir");
        let slow = dir.path().join("ignore-stdin.ps1");
        fs::write(&slow, "Start-Sleep -Seconds 15; exit 0").expect("write ignore-stdin script");
        let large_payload = format!(r#"{{"prompt":"{}"}}"#, "A".repeat(256 * 1024));
        let started = Instant::now();
        let res = execute_hook_selftest(&slow, "enhanced", &large_payload, 400)
            .expect("large stdin timeout test");
        assert!(res.timed_out, "expected timeout, got {res:?}");
        assert!(!res.blocked, "timeout must not report blocked");
        assert!(
            started.elapsed() < Duration::from_secs(6),
            "timeout took too long: {:?}",
            started.elapsed()
        );
    }
}
