//! Local DLP scanner & official pre-send UserPromptSubmit Hook installer (P0-07).
//!
//! Supported platforms:
//! - Claude Code: ~/.claude/settings.json -> hooks.UserPromptSubmit (supports `onFailure: "block"` in enhanced mode)
//! - Codex: ~/.codex/hooks.json -> hooks.UserPromptSubmit (requires user review/trust on install or change)
//!
//! Protection mode failure semantics:
//! - High-confidence secret match -> exit 2 (BLOCK) in BOTH `standard` and `enhanced` modes.
//! - Malformed JSON / runtime script error ->
//!   - `standard` mode: explicit warning on stderr + exit 1 (non-blocking warning by default in Claude Code).
//!   - `enhanced` mode: explicit fail-closed block on stderr + exit 2 (and `onFailure: "block"` for Claude Code).

use std::fs;
use std::io::{Read, Write};
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use chrono::Utc;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::privacy_vault::{atomic_write_bytes, sha256_hex};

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
    let tail: String = chars.iter().rev().take(4).collect::<Vec<_>>().into_iter().rev().collect();
    format!("{head}••••{tail}")
}

fn normalize_hook_mode(mode: &str) -> &'static str {
    if mode.trim().eq_ignore_ascii_case("enhanced") {
        "enhanced"
    } else {
        "standard"
    }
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
# Reads JSON payload from stdin, blocks high-confidence secrets via exit code 2.
# Mode semantics:
#   standard -> malformed JSON / runtime errors emit explicit warning + exit 1
#   enhanced -> malformed JSON / runtime errors FAIL CLOSED (exit 2)
# NEVER writes raw prompt text to disk or logs.
$ErrorActionPreference = 'Stop'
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

    $rules = @(
        @{ name = 'private_key'; pattern = '-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----' },
        @{ name = 'api_key_jwt'; pattern = '\b(?:sk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,})\b' },
        @{ name = 'db_connection'; pattern = '(?i)\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis)://[^\s]+' },
        @{ name = 'git_auth_url'; pattern = '(?i)https?://[^/\s:@]+:[^/\s@]+@[^\s]+' }
    )
    foreach ($r in $rules) {
        if ($prompt -match $r.pattern) {
            [Console]::Error.WriteLine("[Songsong DLP] Blocked prompt matching rule: $($r.name). Please redact before sending.")
            exit 2
        }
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
                if h.get("command").and_then(|c| c.as_str()).is_some_and(|s| s.contains("dlp-pre-send-hook.ps1")) {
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
                    Some(0) => "未命中高置信度敏感规则，允许发送。".to_string(),
                    Some(2) => {
                        if stderr_trimmed.is_empty() {
                            "Hook 成功阻断请求（exit code 2）。".to_string()
                        } else {
                            format!("Hook 成功阻断请求（exit code 2）：{stderr_trimmed}")
                        }
                    }
                    other => {
                        if stderr_trimmed.is_empty() {
                            format!("Hook 异常退出（exit code {other:?}，标准模式下仅警告）。")
                        } else {
                            format!("Hook 异常退出（exit code {other:?}，标准模式下仅警告）：{stderr_trimmed}")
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
                        message: format!("Hook 执行超过 {timeout_ms}ms，已强制终止。"),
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
    fn hook_selftest_handles_timeout_gracefully() {
        let dir = tempdir().expect("tempdir");
        let slow = dir.path().join("slow.ps1");
        fs::write(&slow, "Start-Sleep -Seconds 5; exit 0").expect("write slow script");
        let res = execute_hook_selftest(&slow, "enhanced", "{}", 250).expect("timeout test");
        assert!(res.timed_out && !res.blocked);
    }
}
