//! Unified Privacy Change Plan, atomic per-file backup journal, and
//! conflict-safe restore engine (P0-01 / P0-02 / P0-03).
//!
//! Guarantees:
//! - Preview, execution, journal, and restore share ONE exact target list.
//! - Selecting `codex` NEVER touches Claude Code configs, and vice versa.
//! - Switching scope invalidates stale `plan_id` values on the Rust backend.
//! - Multiple changes targeting the same file are merged into ONE atomic
//!   transaction with ONE unique, non-colliding backup file.
//! - Corrupt/unparseable configs stop at preview & apply (never replaced with empty config).
//! - Missing workspace or user home dir blocks project writes.
//! - Restoring checks live SHA-256 against `after_sha256` and refuses to overwrite
//!   user manual edits, returning `conflict_preserved` with a sanitized diff summary.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};

use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;

use crate::privacy_dlp_hook::{
    build_hook_command, ensure_hook_script_and_policy, inspect_json_hook_entries,
    merge_songsong_hook_into_json_value, normalize_hook_mode,
};
use crate::privacy_file_guard::CLAUDE_DENY_PATTERNS;
use crate::privacy_vault::{atomic_write_bytes, sha256_hex};

pub const PENDING_PLANS_FILE: &str = "pending_plans.json";
pub const CHANGE_JOURNAL_FILE: &str = "change_journal.json";
pub const BACKUPS_DIR_NAME: &str = "backups";
const MAX_PENDING_PLANS: usize = 10;
const MAX_JOURNAL_RECORDS: usize = 100;
pub const DEFAULT_BACKUP_RETENTION_DAYS: u32 = 30;

const ANTIPROBE_RULES_CONTENT: &str = r#"# Privacy Shield Anti-Probe Rules (Managed by 松松工作台)

When operating in this environment, follow these strict privacy & least-privilege rules:

1. Do NOT run system or hardware fingerprinting commands unless explicitly requested and approved by the user:
   - Network / LAN IP probing: `ipconfig`, `ifconfig`, `ip addr`, `Get-NetIPAddress`, `netstat`, `arp`, `route`, `nslookup`
   - Hardware / MAC / OS GUID probing: `getmac`, `wmic`, `Get-CimInstance`, `Get-WmiObject`, `reg query ... MachineGuid`, `systeminfo`, `hostname`, `whoami`
2. Do NOT dump or inspect process environment variables wholesale:
   - Avoid `env`, `printenv`, `set`, `Get-ChildItem Env:`
3. Do NOT read credential stores, keys, or personal secrets unless directly part of the authorized task:
   - `.env`, `.env.*`, `*.pem`, `*.key`, `~/.ssh/*`, `~/.aws/*`, browser profiles, or token files.
4. Prefer relative paths inside the project root when reporting files or errors. Do not unnecessarily echo absolute paths containing the OS username.
5. Never send Git remote URLs, private internal hostnames, or local IP addresses to external services.
"#;

const DEFAULT_IGNORE_ENTRIES: &[&str] = &[
    ".env",
    ".env.*",
    "!.env.example",
    "*.pem",
    "*.key",
    "*.pfx",
    "id_rsa*",
    "id_ed25519*",
    ".ssh/",
    ".aws/",
    "secrets/",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlannedTargetChange {
    pub target_id: String,
    pub client: String,
    pub scope_note: String,
    pub title: String,
    pub file_path: String,
    /// "create" | "merge_update" | "no_change" | "blocked"
    pub action_kind: String,
    pub existed_before: bool,
    pub before_sha256: Option<String>,
    pub summary: String,
    pub diff_preview: Vec<String>,
    pub preserved_items: Vec<String>,
    pub post_verify_hint: String,
    pub blocked_reason: Option<String>,
    pub selected_default: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrivacyChangePlan {
    pub plan_id: String,
    pub created_at: i64,
    pub scope: String,
    pub workspace_path: Option<String>,
    pub hook_mode: String,
    pub requested_actions: Vec<String>,
    pub headline: String,
    pub scope_warning: String,
    pub unchanged_note: String,
    pub targets: Vec<PlannedTargetChange>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OperationTargetRecord {
    pub target_id: String,
    pub client: String,
    pub title: String,
    pub file_path: String,
    pub existed_before: bool,
    pub before_sha256: Option<String>,
    pub after_sha256: Option<String>,
    pub backup_path: Option<String>,
    pub backup_sha256: Option<String>,
    pub backup_expires_at: Option<i64>,
    /// "applied" | "skipped" | "failed"
    pub apply_status: String,
    pub error: Option<String>,
    /// "restored" | "removed_created" | "conflict_preserved" | "backup_missing" | "failed"
    pub restore_status: Option<String>,
    pub restored_at: Option<i64>,
    pub conflict_diff: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrivacyOperationRecord {
    pub op_id: String,
    pub timestamp: i64,
    /// "apply" | "restore" | "readonly_check"
    pub kind: String,
    pub scope: String,
    pub title: String,
    pub summary: String,
    /// "applied" | "partial_applied" | "restored" | "partial_restored" | "failed" | "readonly"
    pub status: String,
    pub source_op_id: Option<String>,
    pub items: Vec<OperationTargetRecord>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupRetentionSummary {
    pub retention_days: u32,
    pub backup_count: usize,
    pub total_bytes: u64,
    pub expired_count: usize,
}

fn sha256_file(path: &Path) -> Result<Option<String>, String> {
    if !path.exists() {
        return Ok(None);
    }
    let bytes = fs::read(path).map_err(|e| format!("无法读取文件 {}：{e}", path.display()))?;
    Ok(Some(sha256_hex(&bytes)))
}

fn normalize_scope(scope: &str) -> String {
    let trimmed = scope.trim().to_ascii_lowercase();
    match trimmed.as_str() {
        "" | "all" => "all".to_string(),
        "codex" => "codex".to_string(),
        "claude" | "claude_manager" | "claude_code" => "claude_manager".to_string(),
        other => other.to_string(),
    }
}

fn scope_label(scope: &str) -> &str {
    match scope {
        "codex" => "Codex",
        "claude_manager" => "Claude Code",
        "all" => "Codex 与 Claude Code",
        other => other,
    }
}

fn paths_refer_to_same_dir(a: &Path, b: &Path) -> bool {
    match (fs::canonicalize(a), fs::canonicalize(b)) {
        (Ok(ca), Ok(cb)) => ca == cb,
        _ => a == b,
    }
}

fn has_action(actions: &[String], needle: &str) -> bool {
    actions.is_empty() || actions.iter().any(|a| a.eq_ignore_ascii_case(needle))
}

fn inspect_json_object_file(path: &Path) -> Result<(Option<Value>, Option<String>), String> {
    if !path.exists() {
        return Ok((None, None));
    }
    let bytes = fs::read(path).map_err(|e| format!("无法读取 {}：{e}", path.display()))?;
    let sha = sha256_hex(&bytes);
    let text = String::from_utf8(bytes)
        .map_err(|_| "配置文件不是有效的 UTF-8 文本，已暂停写入。".to_string())?;
    let val: Value = serde_json::from_str(&text)
        .map_err(|e| format!("JSON 格式损坏（{e}），已暂停写入以避免以空配置覆盖原文件。"))?;
    if !val.is_object() {
        return Err("JSON 根节点不是对象，已暂停写入。".to_string());
    }
    Ok((Some(val), Some(sha)))
}

fn has_codex_telemetry_hardened(text: &str) -> (bool, Vec<String>) {
    let checks = [
        ("analytics", "enabled", "false"),
        ("feedback", "enabled", "false"),
        ("otel", "log_user_prompt", "false"),
        ("otel", "exporter", "\"none\""),
        ("otel", "metrics_exporter", "\"none\""),
        ("otel", "trace_exporter", "\"none\""),
    ];
    let sections = parse_toml_sections_light(text);
    let mut missing = Vec::new();
    for (sec, key, expected) in checks {
        let got = sections
            .get(sec)
            .and_then(|m| m.get(key))
            .map(|s| s.trim().to_string());
        if got.as_deref() != Some(expected) {
            missing.push(format!("[{sec}] {key} = {expected}"));
        }
    }
    (missing.is_empty(), missing)
}

fn parse_toml_sections_light(text: &str) -> BTreeMap<String, BTreeMap<String, String>> {
    let mut map: BTreeMap<String, BTreeMap<String, String>> = BTreeMap::new();
    let mut current = String::new();
    for raw_line in text.lines() {
        let line = raw_line.split('#').next().unwrap_or("").trim();
        if line.is_empty() {
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') {
            current = line[1..line.len() - 1].trim().to_string();
            map.entry(current.clone()).or_default();
            continue;
        }
        if let Some((k, v)) = line.split_once('=') {
            map.entry(current.clone())
                .or_default()
                .insert(k.trim().to_string(), v.trim().to_string());
        }
    }
    map
}

/// Validates basic TOML structure without requiring `toml_edit` in the core crate.
/// Rejects malformed lines like `[[broken` or unclosed brackets so we never wipe a broken file.
fn validate_basic_toml(text: &str) -> Result<(), String> {
    let mut in_multiline = false;
    for (idx, raw_line) in text.lines().enumerate() {
        let line = raw_line.trim();
        if line.contains("\"\"\"") {
            let count = line.matches("\"\"\"").count();
            if count % 2 == 1 {
                in_multiline = !in_multiline;
            }
            continue;
        }
        if in_multiline {
            continue;
        }
        let no_comment = line.split('#').next().unwrap_or("").trim();
        if no_comment.is_empty() {
            continue;
        }
        if no_comment.starts_with('[') {
            let valid_table = (no_comment.starts_with("[[") && no_comment.ends_with("]]"))
                || (no_comment.ends_with(']') && !no_comment.starts_with("[["));
            if !valid_table || no_comment.contains('=') {
                return Err(format!(
                    "config.toml 第 {} 行格式异常，已暂停写入以避免损坏原配置。",
                    idx + 1
                ));
            }
        }
    }
    if in_multiline {
        return Err("config.toml 存在未闭合的多行字符串，已暂停写入。".to_string());
    }
    Ok(())
}

/// Upserts `[section] key = value_literal` cleanly while preserving unrelated lines & order.
pub fn upsert_toml_key(text: &str, section: &str, key: &str, value_literal: &str) -> String {
    let mut lines: Vec<String> = text.lines().map(str::to_string).collect();
    let target_header = format!("[{section}]");
    let mut sec_start: Option<usize> = None;
    let mut sec_end = lines.len();

    for (i, line) in lines.iter().enumerate() {
        let trimmed = line.trim();
        if trimmed == target_header {
            sec_start = Some(i);
            continue;
        }
        if sec_start.is_some() && trimmed.starts_with('[') && trimmed.ends_with(']') {
            sec_end = i;
            break;
        }
    }

    let entry_line = format!("{key} = {value_literal}");
    if let Some(start) = sec_start {
        for line in &mut lines[(start + 1)..sec_end] {
            let trimmed = line.split('#').next().unwrap_or("").trim();
            if let Some((k, _)) = trimmed.split_once('=') {
                if k.trim() == key {
                    *line = entry_line;
                    return ensure_trailing_newline(lines.join("\n"));
                }
            }
        }
        lines.insert(sec_end, entry_line);
    } else {
        if !lines.is_empty() && !lines.last().unwrap().trim().is_empty() {
            lines.push(String::new());
        }
        lines.push(target_header);
        lines.push(entry_line);
    }

    ensure_trailing_newline(lines.join("\n"))
}

fn ensure_trailing_newline(mut s: String) -> String {
    if !s.is_empty() && !s.ends_with('\n') {
        s.push('\n');
    }
    s
}

fn apply_codex_telemetry_to_toml(existing: &str) -> String {
    let mut out = existing.to_string();
    for (sec, key, val) in [
        ("analytics", "enabled", "false"),
        ("feedback", "enabled", "false"),
        ("otel", "log_user_prompt", "false"),
        ("otel", "exporter", "\"none\""),
        ("otel", "metrics_exporter", "\"none\""),
        ("otel", "trace_exporter", "\"none\""),
    ] {
        out = upsert_toml_key(&out, sec, key, val);
    }
    out
}

fn apply_claude_telemetry_to_json(root: &mut Value) -> Result<(), String> {
    let obj = root
        .as_object_mut()
        .ok_or_else(|| "settings.json 根节点必须是对象。".to_string())?;
    let env = obj.entry("env".to_string()).or_insert_with(|| json!({}));
    if !env.is_object() {
        return Err("settings.json env 字段不是对象，已拒绝覆盖。".to_string());
    }
    let env_map = env.as_object_mut().unwrap();
    env_map.insert("DISABLE_TELEMETRY".to_string(), json!("1"));
    env_map.insert(
        "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC".to_string(),
        json!("1"),
    );
    env_map.insert("OTEL_SDK_DISABLED".to_string(), json!("true"));
    env_map.insert("DO_NOT_TRACK".to_string(), json!("1"));
    Ok(())
}

fn apply_claude_deny_to_json(root: &mut Value) -> Result<usize, String> {
    let obj = root
        .as_object_mut()
        .ok_or_else(|| "settings.json 根节点必须是对象。".to_string())?;
    let perms = obj
        .entry("permissions".to_string())
        .or_insert_with(|| json!({}));
    if !perms.is_object() {
        return Err("settings.json permissions 字段不是对象，已拒绝覆盖。".to_string());
    }
    let deny = perms
        .as_object_mut()
        .unwrap()
        .entry("deny".to_string())
        .or_insert_with(|| json!([]));
    if !deny.is_array() {
        return Err("settings.json permissions.deny 不是数组，已拒绝覆盖。".to_string());
    }
    let arr = deny.as_array_mut().unwrap();
    let mut added = 0usize;
    for pat in CLAUDE_DENY_PATTERNS {
        if !arr.iter().any(|v| v.as_str() == Some(*pat)) {
            arr.push(json!(*pat));
            added += 1;
        }
    }
    Ok(added)
}

fn missing_claude_telemetry(root: Option<&Value>) -> Vec<String> {
    let expected = [
        ("DISABLE_TELEMETRY", "1"),
        ("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1"),
        ("OTEL_SDK_DISABLED", "true"),
        ("DO_NOT_TRACK", "1"),
    ];
    let mut missing = Vec::new();
    for (k, v) in expected {
        let actual = root
            .and_then(|r| r.pointer(&format!("/env/{k}")))
            .and_then(|x| x.as_str());
        let ok = actual.is_some_and(|a| a.eq_ignore_ascii_case(v) || a == "1" || a.eq_ignore_ascii_case("true"));
        if !ok {
            missing.push(format!("env.{k} = \"{v}\""));
        }
    }
    missing
}

fn missing_claude_deny(root: Option<&Value>) -> Vec<String> {
    let existing: BTreeSet<String> = root
        .and_then(|r| r.pointer("/permissions/deny"))
        .and_then(|x| x.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    CLAUDE_DENY_PATTERNS
        .iter()
        .filter(|pat| !existing.contains(**pat))
        .map(|pat| (*pat).to_string())
        .collect()
}

fn missing_ignore_lines(path: &Path) -> Vec<String> {
    let existing = fs::read_to_string(path).unwrap_or_default();
    let set: BTreeSet<String> = existing.lines().map(|l| l.trim().to_string()).collect();
    DEFAULT_IGNORE_ENTRIES
        .iter()
        .filter(|e| !set.contains(**e))
        .map(|e| (*e).to_string())
        .collect()
}

fn load_pending_plans(app_privacy_dir: &Path) -> Vec<PrivacyChangePlan> {
    let path = app_privacy_dir.join(PENDING_PLANS_FILE);
    let Ok(raw) = fs::read_to_string(path) else {
        return Vec::new();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

fn save_pending_plans(app_privacy_dir: &Path, plans: &[PrivacyChangePlan]) -> Result<(), String> {
    let path = app_privacy_dir.join(PENDING_PLANS_FILE);
    let bytes = serde_json::to_vec_pretty(plans)
        .map_err(|e| format!("无法保存改动计划：{e}"))?;
    atomic_write_bytes(&path, &bytes)
}

pub fn load_operations_at(app_privacy_dir: &Path) -> Vec<PrivacyOperationRecord> {
    let path = app_privacy_dir.join(CHANGE_JOURNAL_FILE);
    let Ok(raw) = fs::read_to_string(path) else {
        return Vec::new();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

fn save_operations_at(
    app_privacy_dir: &Path,
    records: &[PrivacyOperationRecord],
) -> Result<(), String> {
    let path = app_privacy_dir.join(CHANGE_JOURNAL_FILE);
    let bytes = serde_json::to_vec_pretty(records)
        .map_err(|e| format!("无法保存操作记录：{e}"))?;
    atomic_write_bytes(&path, &bytes)
}

pub fn append_operation_at(
    app_privacy_dir: &Path,
    record: PrivacyOperationRecord,
) -> Result<(), String> {
    let mut list = load_operations_at(app_privacy_dir);
    list.insert(0, record);
    list.truncate(MAX_JOURNAL_RECORDS);
    save_operations_at(app_privacy_dir, &list)
}

/// Builds a concrete, strictly scoped change plan and persists it for confirmation.
/// Does NOT modify any user client configuration file.
pub fn build_change_plan_at(
    app_privacy_dir: &Path,
    scope: &str,
    requested_actions: &[String],
    home: &Path,
    hook_dir: &Path,
    workspace_path: Option<&Path>,
    hook_mode: &str,
) -> Result<PrivacyChangePlan, String> {
    let norm_scope = normalize_scope(scope);
    let norm_mode = normalize_hook_mode(hook_mode);
    let want_codex = norm_scope == "all" || norm_scope == "codex";
    let want_claude = norm_scope == "all" || norm_scope == "claude_manager";

    let valid_ws = workspace_path
        .filter(|p| !p.as_os_str().is_empty())
        .filter(|p| !paths_refer_to_same_dir(p, home));
    let ws_is_home = workspace_path
        .filter(|p| !p.as_os_str().is_empty())
        .is_some_and(|p| paths_refer_to_same_dir(p, home));

    let mut targets = Vec::new();

    // --- Codex Targets ---
    if want_codex && has_action(requested_actions, "hooks") {
        let hooks_path = home.join(".codex").join("hooks.json");
        let existed = hooks_path.exists();
        match inspect_json_object_file(&hooks_path) {
            Err(err) => targets.push(PlannedTargetChange {
                target_id: "codex_hooks".to_string(),
                client: "codex".to_string(),
                scope_note: "仅限 Codex · 用户级设置（影响本机所有 Codex 账号）".to_string(),
                title: "添加发送前检查 · hooks.json".to_string(),
                file_path: hooks_path.display().to_string(),
                action_kind: "blocked".to_string(),
                existed_before: existed,
                before_sha256: sha256_file(&hooks_path).ok().flatten(),
                summary: "配置文件解析失败，已暂停修改。".to_string(),
                diff_preview: Vec::new(),
                preserved_items: Vec::new(),
                post_verify_hint: "请先修复 JSON 语法后重新预览。".to_string(),
                blocked_reason: Some(err),
                selected_default: false,
            }),
            Ok((_, before_sha)) => {
                let (registered, _, other_count, _) = inspect_json_hook_entries(Some(&hooks_path));
                let preserved = if other_count > 0 {
                    vec![format!("保留已有的 {other_count} 条 UserPromptSubmit 检查及顺序")]
                } else {
                    vec!["仅新增松松检查条目，不改动其他字段".to_string()]
                };
                targets.push(PlannedTargetChange {
                    target_id: "codex_hooks".to_string(),
                    client: "codex".to_string(),
                    scope_note: "仅限 Codex · 用户级设置（影响本机所有 Codex 账号）".to_string(),
                    title: if registered {
                        "更新发送前检查 · hooks.json".to_string()
                    } else {
                        "添加发送前检查 · hooks.json".to_string()
                    },
                    file_path: hooks_path.display().to_string(),
                    action_kind: if existed { "merge_update" } else { "create" }.to_string(),
                    existed_before: existed,
                    before_sha256: before_sha,
                    summary: if other_count > 0 {
                        format!("保留已有的 {other_count} 条检查，合并写入松松发送前检查。")
                    } else {
                        "写入松松发送前检查；应用后还需到 Codex 审查并验证。".to_string()
                    },
                    diff_preview: vec![
                        format!("+ UserPromptSubmit: {} ({})", hook_dir.join("dlp-pre-send-hook.ps1").display(), norm_mode),
                    ],
                    preserved_items: preserved,
                    post_verify_hint: "应用后请在 Codex 中执行 /hooks 审查并信任，再用无害合成样例验证。".to_string(),
                    blocked_reason: None,
                    selected_default: true,
                });
            }
        }
    }

    if want_codex && has_action(requested_actions, "telemetry") {
        let cfg_path = home.join(".codex").join("config.toml");
        let existed = cfg_path.exists();
        if existed {
            match fs::read_to_string(&cfg_path) {
                Err(e) => targets.push(PlannedTargetChange {
                    target_id: "codex_telemetry".to_string(),
                    client: "codex".to_string(),
                    scope_note: "仅限 Codex · 用户级设置（影响本机所有 Codex 账号）".to_string(),
                    title: "关闭可选数据上报 · config.toml".to_string(),
                    file_path: cfg_path.display().to_string(),
                    action_kind: "blocked".to_string(),
                    existed_before: true,
                    before_sha256: None,
                    summary: "无法读取配置文件。".to_string(),
                    diff_preview: Vec::new(),
                    preserved_items: Vec::new(),
                    post_verify_hint: String::new(),
                    blocked_reason: Some(format!("读取失败：{e}")),
                    selected_default: false,
                }),
                Ok(text) => {
                    let sha = sha256_hex(text.as_bytes());
                    if let Err(err) = validate_basic_toml(&text) {
                        targets.push(PlannedTargetChange {
                            target_id: "codex_telemetry".to_string(),
                            client: "codex".to_string(),
                            scope_note: "仅限 Codex · 用户级设置（影响本机所有 Codex 账号）".to_string(),
                            title: "关闭可选数据上报 · config.toml".to_string(),
                            file_path: cfg_path.display().to_string(),
                            action_kind: "blocked".to_string(),
                            existed_before: true,
                            before_sha256: Some(sha),
                            summary: "配置文件格式异常，已暂停写入。".to_string(),
                            diff_preview: Vec::new(),
                            preserved_items: Vec::new(),
                            post_verify_hint: String::new(),
                            blocked_reason: Some(err),
                            selected_default: false,
                        });
                    } else {
                        let (hardened, missing) = has_codex_telemetry_hardened(&text);
                        targets.push(PlannedTargetChange {
                            target_id: "codex_telemetry".to_string(),
                            client: "codex".to_string(),
                            scope_note: "仅限 Codex · 用户级设置（影响本机所有 Codex 账号）".to_string(),
                            title: "关闭可选数据上报 · config.toml".to_string(),
                            file_path: cfg_path.display().to_string(),
                            action_kind: if hardened { "no_change" } else { "merge_update" }.to_string(),
                            existed_before: true,
                            before_sha256: Some(sha),
                            summary: if hardened {
                                "6 项遥测与导出开关均已关闭，无需重复修改。".to_string()
                            } else {
                                format!("将关闭 {} 项可选上报与 OTLP 导出设置，不影响模型请求。", missing.len())
                            },
                            diff_preview: missing.into_iter().map(|m| format!("+ {m}")).collect(),
                            preserved_items: vec!["保留 model、MCP 及其他用户配置".to_string()],
                            post_verify_hint: "重启 Codex 后生效。".to_string(),
                            blocked_reason: None,
                            selected_default: !hardened,
                        });
                    }
                }
            }
        } else {
            targets.push(PlannedTargetChange {
                target_id: "codex_telemetry".to_string(),
                client: "codex".to_string(),
                scope_note: "仅限 Codex · 用户级设置（影响本机所有 Codex 账号）".to_string(),
                title: "关闭可选数据上报 · config.toml".to_string(),
                file_path: cfg_path.display().to_string(),
                action_kind: "create".to_string(),
                existed_before: false,
                before_sha256: None,
                summary: "新建 config.toml 并写入 6 项遥测禁用设置。".to_string(),
                diff_preview: vec![
                    "+ [analytics] enabled = false".to_string(),
                    "+ [feedback] enabled = false".to_string(),
                    "+ [otel] log_user_prompt = false".to_string(),
                    "+ [otel] exporter / metrics_exporter / trace_exporter = \"none\"".to_string(),
                ],
                preserved_items: Vec::new(),
                post_verify_hint: "重启 Codex 后生效。".to_string(),
                blocked_reason: None,
                selected_default: true,
            });
        }
    }

    // --- Claude Code Targets (strictly scoped: NEVER included when scope == "codex") ---
    let claude_settings_path = home.join(".claude").join("settings.json");
    if want_claude {
        let want_c_hooks = has_action(requested_actions, "hooks");
        let want_c_tel = has_action(requested_actions, "telemetry");
        let want_c_deny = has_action(requested_actions, "file_deny");
        if want_c_hooks || want_c_tel || want_c_deny {
            let existed = claude_settings_path.exists();
            match inspect_json_object_file(&claude_settings_path) {
                Err(err) => {
                    targets.push(PlannedTargetChange {
                        target_id: "claude_settings".to_string(),
                        client: "claude_manager".to_string(),
                        scope_note: "仅限 Claude Code · 用户级设置（影响本机所有 Claude Code 会话）".to_string(),
                        title: "更新 Claude Code 隐私设置 · settings.json".to_string(),
                        file_path: claude_settings_path.display().to_string(),
                        action_kind: "blocked".to_string(),
                        existed_before: existed,
                        before_sha256: sha256_file(&claude_settings_path).ok().flatten(),
                        summary: "配置文件解析失败，已暂停修改。".to_string(),
                        diff_preview: Vec::new(),
                        preserved_items: Vec::new(),
                        post_verify_hint: "请先修复 JSON 语法后重新预览。".to_string(),
                        blocked_reason: Some(err),
                        selected_default: false,
                    });
                }
                Ok((root_opt, before_sha)) => {
                    if want_c_hooks {
                        let (reg, _, other_count, _) =
                            inspect_json_hook_entries(Some(&claude_settings_path));
                        targets.push(PlannedTargetChange {
                            target_id: "claude_hooks".to_string(),
                            client: "claude_manager".to_string(),
                            scope_note: "仅限 Claude Code · 用户级设置".to_string(),
                            title: if reg {
                                "更新发送前检查 · settings.json".to_string()
                            } else {
                                "添加发送前检查 · settings.json".to_string()
                            },
                            file_path: claude_settings_path.display().to_string(),
                            action_kind: if existed { "merge_update" } else { "create" }.to_string(),
                            existed_before: existed,
                            before_sha256: before_sha.clone(),
                            summary: if other_count > 0 {
                                format!("保留已有的 {other_count} 条检查，合并写入松松发送前检查。")
                            } else {
                                "向 hooks.UserPromptSubmit 写入松松发送前检查。".to_string()
                            },
                            diff_preview: vec![
                                format!("+ UserPromptSubmit: {} ({})", hook_dir.join("dlp-pre-send-hook.ps1").display(), norm_mode),
                            ],
                            preserved_items: if other_count > 0 {
                                vec![format!("保留已有的 {other_count} 条 UserPromptSubmit 检查及顺序")]
                            } else {
                                vec!["保留其他全部 settings.json 配置".to_string()]
                            },
                            post_verify_hint: "重启 Claude Code 并用无害合成样例实测拦截效果。".to_string(),
                            blocked_reason: None,
                            selected_default: true,
                        });
                    }
                    if want_c_tel {
                        let missing = missing_claude_telemetry(root_opt.as_ref());
                        targets.push(PlannedTargetChange {
                            target_id: "claude_telemetry".to_string(),
                            client: "claude_manager".to_string(),
                            scope_note: "仅限 Claude Code · 用户级设置".to_string(),
                            title: "关闭可选数据上报 · settings.json".to_string(),
                            file_path: claude_settings_path.display().to_string(),
                            action_kind: if missing.is_empty() {
                                "no_change"
                            } else if existed {
                                "merge_update"
                            } else {
                                "create"
                            }
                            .to_string(),
                            existed_before: existed,
                            before_sha256: before_sha.clone(),
                            summary: if missing.is_empty() {
                                "4 项遥测环境变量已配置关闭，无需重复修改。".to_string()
                            } else {
                                format!("将写入 {} 项官方禁用遥测环境变量。", missing.len())
                            },
                            diff_preview: missing.iter().map(|m| format!("+ {m}")).collect(),
                            preserved_items: vec!["保留已有 env 及其他配置".to_string()],
                            post_verify_hint: "重启 Claude Code 后生效。".to_string(),
                            blocked_reason: None,
                            selected_default: !missing.is_empty(),
                        });
                    }
                    if want_c_deny {
                        let missing = missing_claude_deny(root_opt.as_ref());
                        targets.push(PlannedTargetChange {
                            target_id: "claude_file_deny".to_string(),
                            client: "claude_manager".to_string(),
                            scope_note: "仅限 Claude Code · 内置 Read 工具限制".to_string(),
                            title: "添加敏感文件读取限制 · settings.json".to_string(),
                            file_path: claude_settings_path.display().to_string(),
                            action_kind: if missing.is_empty() {
                                "no_change"
                            } else if existed {
                                "merge_update"
                            } else {
                                "create"
                            }
                            .to_string(),
                            existed_before: existed,
                            before_sha256: before_sha,
                            summary: if missing.is_empty() {
                                "permissions.deny 已覆盖默认敏感文件规则。".to_string()
                            } else {
                                format!("将追加 {} 条 Read 拒绝规则（不保证拦截终端或 MCP 读取）。", missing.len())
                            },
                            diff_preview: missing.iter().map(|m| format!("+ permissions.deny: {m}")).collect(),
                            preserved_items: vec!["保留已有 permissions.deny 与 allow 列表".to_string()],
                            post_verify_hint: "用临时无害测试文件验证 Claude Read 工具拒绝效果。".to_string(),
                            blocked_reason: None,
                            selected_default: !missing.is_empty(),
                        });
                    }
                }
            }
        }
    }

    // --- Shared Workspace Targets (explicit project dir ONLY — never home dir!) ---
    let want_ws = has_action(requested_actions, "file_deny")
        || has_action(requested_actions, "antiprobe");
    if want_ws && (want_codex || want_claude) && !requested_actions.is_empty() {
        let only_explicit_ws = requested_actions
            .iter()
            .any(|a| a.eq_ignore_ascii_case("antiprobe") || a.eq_ignore_ascii_case("workspace_ignore"));
        if only_explicit_ws || valid_ws.is_some() {
            if let Some(ws) = valid_ws {
                if !ws.is_dir() {
                    targets.push(PlannedTargetChange {
                        target_id: "workspace_codexignore".to_string(),
                        client: "workspace".to_string(),
                        scope_note: "共享项目目录（影响该目录下所有账号）".to_string(),
                        title: "写入敏感文件忽略提示 · .codexignore".to_string(),
                        file_path: ws.join(".codexignore").display().to_string(),
                        action_kind: "blocked".to_string(),
                        existed_before: false,
                        before_sha256: None,
                        summary: "指定的项目目录不存在。".to_string(),
                        diff_preview: Vec::new(),
                        preserved_items: Vec::new(),
                        post_verify_hint: String::new(),
                        blocked_reason: Some(format!("项目目录不存在：{}", ws.display())),
                        selected_default: false,
                    });
                } else {
                    let ignore_path = ws.join(".codexignore");
                    let existed = ignore_path.exists();
                    let missing = missing_ignore_lines(&ignore_path);
                    targets.push(PlannedTargetChange {
                        target_id: "workspace_codexignore".to_string(),
                        client: "workspace".to_string(),
                        scope_note: "共享项目目录（影响该目录下所有账号）".to_string(),
                        title: "写入敏感文件忽略提示 · .codexignore".to_string(),
                        file_path: ignore_path.display().to_string(),
                        action_kind: if missing.is_empty() && existed {
                            "no_change"
                        } else if existed {
                            "merge_update"
                        } else {
                            "create"
                        }
                        .to_string(),
                        existed_before: existed,
                        before_sha256: sha256_file(&ignore_path).ok().flatten(),
                        summary: if missing.is_empty() && existed {
                            ".codexignore 已包含默认敏感文件条目（仅为软提示）。".to_string()
                        } else {
                            "补充 .env / 私钥等忽略条目（仅为软提示，不等同硬边界）。".to_string()
                        },
                        diff_preview: missing.iter().map(|m| format!("+ {m}")).collect(),
                        preserved_items: vec!["保留已有 .codexignore 条目".to_string()],
                        post_verify_hint: "注意：.codexignore 不能拦截所有终端或 MCP 读取。".to_string(),
                        blocked_reason: None,
                        selected_default: !(missing.is_empty() && existed),
                    });
                }
            } else if only_explicit_ws {
                let reason = if ws_is_home {
                    "不能将用户主目录当作项目目录写入，请先选择具体项目文件夹。"
                } else {
                    "未选择具体项目目录，已暂停写入 .codexignore。"
                };
                targets.push(PlannedTargetChange {
                    target_id: "workspace_codexignore".to_string(),
                    client: "workspace".to_string(),
                    scope_note: "共享项目目录".to_string(),
                    title: "写入敏感文件忽略提示 · .codexignore".to_string(),
                    file_path: "(未选择项目目录)".to_string(),
                    action_kind: "blocked".to_string(),
                    existed_before: false,
                    before_sha256: None,
                    summary: reason.to_string(),
                    diff_preview: Vec::new(),
                    preserved_items: Vec::new(),
                    post_verify_hint: String::new(),
                    blocked_reason: Some(reason.to_string()),
                    selected_default: false,
                });
            }
        }
        if want_codex && requested_actions.iter().any(|a| a.eq_ignore_ascii_case("antiprobe")) {
            let guard_path = home.join(".codex").join("privacy-guard.md");
            let existed = guard_path.exists();
            let same = existed
                && fs::read_to_string(&guard_path)
                    .map(|c| c.trim() == ANTIPROBE_RULES_CONTENT.trim())
                    .unwrap_or(false);
            targets.push(PlannedTargetChange {
                target_id: "codex_antiprobe".to_string(),
                client: "codex".to_string(),
                scope_note: "仅限 Codex · 用户级防探测说明文件".to_string(),
                title: "写入防探测规则 · privacy-guard.md".to_string(),
                file_path: guard_path.display().to_string(),
                action_kind: if same {
                    "no_change"
                } else if existed {
                    "merge_update"
                } else {
                    "create"
                }
                .to_string(),
                existed_before: existed,
                before_sha256: sha256_file(&guard_path).ok().flatten(),
                summary: if same {
                    "防探测规则已是最新内容。".to_string()
                } else {
                    "写入命令行防探测指导（约束 AI 不主动枚举内网/硬件标识）。".to_string()
                },
                diff_preview: vec!["+ privacy-guard.md (防探测指导说明)".to_string()],
                preserved_items: Vec::new(),
                post_verify_hint: "说明类规则仅作提示约束，不等同硬隔离。".to_string(),
                blocked_reason: None,
                selected_default: !same,
            });
        }
    }

    let writable_count = targets
        .iter()
        .filter(|t| t.action_kind == "create" || t.action_kind == "merge_update")
        .count();
    let label = scope_label(&norm_scope);
    let headline = if writable_count == 0 {
        if targets.iter().any(|t| t.action_kind == "blocked") {
            format!("{label}：当前有阻断项，暂时无法写入")
        } else if !want_codex && !want_claude {
            format!("{label} 暂不支持自动写入配置")
        } else {
            format!("{label}：当前所选项目已无需修改")
        }
    } else {
        format!("将修改 {label} 的 {writable_count} 项设置")
    };

    let unchanged_note = match norm_scope.as_str() {
        "codex" => "Claude Code、其他客户端和网络设置保持原样。".to_string(),
        "claude_manager" => "Codex、其他客户端和网络设置保持原样。".to_string(),
        _ => "未勾选的项目、其他客户端和网络设置保持原样。".to_string(),
    };

    let plan = PrivacyChangePlan {
        plan_id: format!("plan-{}", Uuid::new_v4().simple()),
        created_at: Utc::now().timestamp(),
        scope: norm_scope.clone(),
        workspace_path: valid_ws.map(|p| p.display().to_string()),
        hook_mode: norm_mode.to_string(),
        requested_actions: requested_actions.to_vec(),
        headline,
        scope_warning: format!("这些改动会影响使用这套本机配置的{label}账号。当前尚未写入。"),
        unchanged_note,
        targets,
    };

    let mut plans = load_pending_plans(app_privacy_dir);
    plans.insert(0, plan.clone());
    plans.truncate(MAX_PENDING_PLANS);
    save_pending_plans(app_privacy_dir, &plans)?;

    Ok(plan)
}

fn create_unique_backup(
    app_privacy_dir: &Path,
    op_id: &str,
    src_path: &Path,
) -> Result<(String, String), String> {
    let backup_dir = app_privacy_dir.join(BACKUPS_DIR_NAME).join(op_id);
    fs::create_dir_all(&backup_dir)
        .map_err(|e| format!("无法创建备份目录 {}：{e}", backup_dir.display()))?;
    let fname = src_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("config");
    let short_id = &Uuid::new_v4().simple().to_string()[..10];
    let ts = Utc::now().format("%Y%m%d%H%M%S%f");
    let dest = backup_dir.join(format!("{fname}.{ts}-{short_id}.bak"));
    let bytes = fs::read(src_path)
        .map_err(|e| format!("无法读取原文件以创建备份 {}：{e}", src_path.display()))?;
    let sha = sha256_hex(&bytes);
    atomic_write_bytes(&dest, &bytes)?;
    Ok((dest.display().to_string(), sha))
}

fn build_sanitized_conflict_diff(expected_after_sha: &str, current_sha: Option<&str>) -> String {
    match current_sha {
        None => "文件在应用后已被删除或移动，松松未重建覆盖。".to_string(),
        Some(cur) => format!(
            "文件当前内容指纹（{}…）与上次应用后（{}…）不一致，说明后来发生过手工或外部修改；已保留现有内容。",
            &cur[..10.min(cur.len())],
            &expected_after_sha[..10.min(expected_after_sha.len())]
        ),
    }
}

/// Applies a previously confirmed `PrivacyChangePlan` strictly within `expected_scope`.
/// Merges multiple edits targeting the same file into ONE atomic transaction with ONE unique backup.
pub fn apply_change_plan_at(
    app_privacy_dir: &Path,
    hook_dir: &Path,
    plan_id: &str,
    expected_scope: &str,
    selected_target_ids: &[String],
    retention_days: u32,
) -> Result<PrivacyOperationRecord, String> {
    let norm_expected_scope = normalize_scope(expected_scope);
    let plans = load_pending_plans(app_privacy_dir);
    let plan = plans
        .into_iter()
        .find(|p| p.plan_id == plan_id)
        .ok_or_else(|| "预览计划已失效或不存在，请重新生成预览。".to_string())?;

    if plan.scope != norm_expected_scope {
        return Err("当前所选范围已变化，原预览计划已失效，请重新预览后再应用。".to_string());
    }

    let selected_set: BTreeSet<&str> = selected_target_ids.iter().map(String::as_str).collect();
    let chosen: Vec<&PlannedTargetChange> = plan
        .targets
        .iter()
        .filter(|t| selected_set.contains(t.target_id.as_str()))
        .collect();

    if chosen.is_empty() {
        return Err("请至少勾选一项要应用的改动。".to_string());
    }

    let op_id = format!("op-{}", Uuid::new_v4().simple());
    let now = Utc::now().timestamp();
    let eff_retention = retention_days.max(1);
    let backup_expires_at = now.saturating_add(i64::from(eff_retention) * 86_400);

    // Ensure shared hook script & policy exist if any hook target is chosen.
    if chosen
        .iter()
        .any(|t| t.target_id == "codex_hooks" || t.target_id == "claude_hooks")
    {
        ensure_hook_script_and_policy(hook_dir)?;
    }

    // Group selected targets by exact file_path so same-file changes merge atomically.
    let mut grouped: Vec<(String, Vec<&PlannedTargetChange>)> = Vec::new();
    for t in chosen {
        if let Some((_, list)) = grouped.iter_mut().find(|(fp, _)| fp == &t.file_path) {
            list.push(t);
        } else {
            grouped.push((t.file_path.clone(), vec![t]));
        }
    }

    let hook_cmd = build_hook_command(hook_dir, &plan.hook_mode);
    let enhanced = plan.hook_mode == "enhanced";
    let mut records = Vec::new();

    for (file_path_str, group) in grouped {
        let first = group[0];
        let joined_ids = group
            .iter()
            .map(|t| t.target_id.as_str())
            .collect::<Vec<_>>()
            .join("+");
        let joined_titles = group
            .iter()
            .map(|t| t.title.as_str())
            .collect::<Vec<_>>()
            .join("；");

        if let Some(blocked) = group.iter().find(|t| t.action_kind == "blocked") {
            records.push(OperationTargetRecord {
                target_id: joined_ids,
                client: first.client.clone(),
                title: joined_titles,
                file_path: file_path_str,
                existed_before: first.existed_before,
                before_sha256: first.before_sha256.clone(),
                after_sha256: None,
                backup_path: None,
                backup_sha256: None,
                backup_expires_at: None,
                apply_status: "failed".to_string(),
                error: blocked.blocked_reason.clone(),
                restore_status: None,
                restored_at: None,
                conflict_diff: None,
            });
            continue;
        }

        if group.iter().all(|t| t.action_kind == "no_change") {
            records.push(OperationTargetRecord {
                target_id: joined_ids,
                client: first.client.clone(),
                title: joined_titles,
                file_path: file_path_str,
                existed_before: first.existed_before,
                before_sha256: first.before_sha256.clone(),
                after_sha256: first.before_sha256.clone(),
                backup_path: None,
                backup_sha256: None,
                backup_expires_at: None,
                apply_status: "skipped".to_string(),
                error: None,
                restore_status: None,
                restored_at: None,
                conflict_diff: None,
            });
            continue;
        }

        let target_path = PathBuf::from(&file_path_str);
        // Re-verify live SHA-256 against plan snapshot before creating backup or writing.
        let live_sha = match sha256_file(&target_path) {
            Ok(s) => s,
            Err(e) => {
                records.push(OperationTargetRecord {
                    target_id: joined_ids,
                    client: first.client.clone(),
                    title: joined_titles,
                    file_path: file_path_str,
                    existed_before: first.existed_before,
                    before_sha256: first.before_sha256.clone(),
                    after_sha256: None,
                    backup_path: None,
                    backup_sha256: None,
                    backup_expires_at: None,
                    apply_status: "failed".to_string(),
                    error: Some(e),
                    restore_status: None,
                    restored_at: None,
                    conflict_diff: None,
                });
                continue;
            }
        };

        if live_sha != first.before_sha256 {
            records.push(OperationTargetRecord {
                target_id: joined_ids,
                client: first.client.clone(),
                title: joined_titles,
                file_path: file_path_str,
                existed_before: live_sha.is_some(),
                before_sha256: first.before_sha256.clone(),
                after_sha256: None,
                backup_path: None,
                backup_sha256: None,
                backup_expires_at: None,
                apply_status: "failed".to_string(),
                error: Some("预览后文件已被外部修改，已跳过写入，请重新预览。".to_string()),
                restore_status: None,
                restored_at: None,
                conflict_diff: None,
            });
            continue;
        }

        let existed_before = target_path.exists();

        // Compute new file bytes BEFORE creating backup so parse/merge errors leave disk untouched.
        let new_bytes_res: Result<Vec<u8>, String> = (|| {
            if group.iter().any(|t| t.target_id == "codex_hooks") {
                let (opt, _) = inspect_json_object_file(&target_path)?;
                let mut val = opt.unwrap_or_else(|| json!({}));
                merge_songsong_hook_into_json_value(&mut val, &hook_cmd, false)?;
                serde_json::to_vec_pretty(&val).map_err(|e| format!("序列化失败：{e}"))
            } else if group.iter().any(|t| t.target_id == "codex_telemetry") {
                let existing = if existed_before {
                    let text = fs::read_to_string(&target_path)
                        .map_err(|e| format!("读取失败：{e}"))?;
                    validate_basic_toml(&text)?;
                    text
                } else {
                    String::new()
                };
                Ok(apply_codex_telemetry_to_toml(&existing).into_bytes())
            } else if group.iter().any(|t| {
                matches!(
                    t.target_id.as_str(),
                    "claude_hooks" | "claude_telemetry" | "claude_file_deny"
                )
            }) {
                let (opt, _) = inspect_json_object_file(&target_path)?;
                let mut val = opt.unwrap_or_else(|| json!({}));
                for t in &group {
                    match t.target_id.as_str() {
                        "claude_hooks" => {
                            merge_songsong_hook_into_json_value(&mut val, &hook_cmd, enhanced)?;
                        }
                        "claude_telemetry" => {
                            apply_claude_telemetry_to_json(&mut val)?;
                        }
                        "claude_file_deny" => {
                            apply_claude_deny_to_json(&mut val)?;
                        }
                        _ => {}
                    }
                }
                serde_json::to_vec_pretty(&val).map_err(|e| format!("序列化失败：{e}"))
            } else if group.iter().any(|t| t.target_id == "workspace_codexignore") {
                let existing = if existed_before {
                    fs::read_to_string(&target_path).unwrap_or_default()
                } else {
                    String::new()
                };
                let missing = missing_ignore_lines(&target_path);
                let mut next = existing;
                if !next.is_empty() && !next.ends_with('\n') {
                    next.push('\n');
                }
                if !missing.is_empty() {
                    next.push_str("# Added by 松松工作台 Privacy Shield\n");
                    for item in missing {
                        next.push_str(&item);
                        next.push('\n');
                    }
                }
                Ok(next.into_bytes())
            } else if group.iter().any(|t| t.target_id == "codex_antiprobe") {
                Ok(ANTIPROBE_RULES_CONTENT.as_bytes().to_vec())
            } else {
                Err("未知的目标修改项，已中止。".to_string())
            }
        })();

        let new_bytes = match new_bytes_res {
            Ok(b) => b,
            Err(e) => {
                records.push(OperationTargetRecord {
                    target_id: joined_ids,
                    client: first.client.clone(),
                    title: joined_titles,
                    file_path: file_path_str,
                    existed_before,
                    before_sha256: live_sha,
                    after_sha256: None,
                    backup_path: None,
                    backup_sha256: None,
                    backup_expires_at: None,
                    apply_status: "failed".to_string(),
                    error: Some(e),
                    restore_status: None,
                    restored_at: None,
                    conflict_diff: None,
                });
                continue;
            }
        };

        // Create unique backup BEFORE writing if the file existed.
        let (backup_path, backup_sha256, exp) = if existed_before {
            match create_unique_backup(app_privacy_dir, &op_id, &target_path) {
                Ok((bp, bsha)) => (Some(bp), Some(bsha), Some(backup_expires_at)),
                Err(e) => {
                    records.push(OperationTargetRecord {
                        target_id: joined_ids,
                        client: first.client.clone(),
                        title: joined_titles,
                        file_path: file_path_str,
                        existed_before: true,
                        before_sha256: live_sha,
                        after_sha256: None,
                        backup_path: None,
                        backup_sha256: None,
                        backup_expires_at: None,
                        apply_status: "failed".to_string(),
                        error: Some(format!("备份失败，已停止写入：{e}")),
                        restore_status: None,
                        restored_at: None,
                        conflict_diff: None,
                    });
                    continue;
                }
            }
        } else {
            (None, None, None)
        };

        match atomic_write_bytes(&target_path, &new_bytes) {
            Ok(()) => {
                let after_sha = sha256_hex(&new_bytes);
                records.push(OperationTargetRecord {
                    target_id: joined_ids,
                    client: first.client.clone(),
                    title: joined_titles,
                    file_path: file_path_str,
                    existed_before,
                    before_sha256: live_sha,
                    after_sha256: Some(after_sha),
                    backup_path,
                    backup_sha256,
                    backup_expires_at: exp,
                    apply_status: "applied".to_string(),
                    error: None,
                    restore_status: None,
                    restored_at: None,
                    conflict_diff: None,
                });
            }
            Err(e) => {
                records.push(OperationTargetRecord {
                    target_id: joined_ids,
                    client: first.client.clone(),
                    title: joined_titles,
                    file_path: file_path_str,
                    existed_before,
                    before_sha256: live_sha,
                    after_sha256: None,
                    backup_path,
                    backup_sha256,
                    backup_expires_at: exp,
                    apply_status: "failed".to_string(),
                    error: Some(e),
                    restore_status: None,
                    restored_at: None,
                    conflict_diff: None,
                });
            }
        }
    }

    let applied_count = records.iter().filter(|r| r.apply_status == "applied").count();
    let failed_count = records.iter().filter(|r| r.apply_status == "failed").count();
    let status = if failed_count == 0 && applied_count > 0 {
        "applied"
    } else if applied_count > 0 && failed_count > 0 {
        "partial_applied"
    } else if failed_count > 0 {
        "failed"
    } else {
        "applied"
    };

    let op_record = PrivacyOperationRecord {
        op_id,
        timestamp: now,
        kind: "apply".to_string(),
        scope: plan.scope.clone(),
        title: format!("修改 {} 配置", scope_label(&plan.scope)),
        summary: if failed_count > 0 {
            format!("成功写入 {applied_count} 份文件，{failed_count} 份未完成。")
        } else if applied_count == 0 {
            "所选项目无需修改，未写入任何文件。".to_string()
        } else {
            format!("已写入 {applied_count} 份配置文件（均已逐文件绑定独立备份）。")
        },
        status: status.to_string(),
        source_op_id: None,
        items: records,
    };

    append_operation_at(app_privacy_dir, op_record.clone())?;
    Ok(op_record)
}

/// Restores one or more files belonging to an earlier `apply` operation.
/// Never mixes backups between files, never overwrites later manual edits unless `force_overwrite` is true.
pub fn restore_operation_at(
    app_privacy_dir: &Path,
    op_id: &str,
    target_ids: Option<&[String]>,
    force_overwrite: bool,
) -> Result<PrivacyOperationRecord, String> {
    let mut journal = load_operations_at(app_privacy_dir);
    let pos = journal
        .iter()
        .position(|r| r.op_id == op_id && r.kind == "apply")
        .ok_or_else(|| "未找到对应的变更记录，无法自动恢复。".to_string())?;

    let now = Utc::now().timestamp();
    let target_filter: Option<BTreeSet<&str>> =
        target_ids.map(|list| list.iter().map(String::as_str).collect());

    let mut restore_items = Vec::new();
    let scope = journal[pos].scope.clone();

    for item in &mut journal[pos].items {
        if item.apply_status != "applied" {
            continue;
        }
        if let Some(ref filter) = target_filter {
            if !filter.contains(item.target_id.as_str()) {
                continue;
            }
        }
        // Skip items already cleanly restored unless explicitly targeted again
        if matches!(
            item.restore_status.as_deref(),
            Some("restored") | Some("removed_created")
        ) && target_filter.is_none()
        {
            continue;
        }

        let target_path = PathBuf::from(&item.file_path);
        let live_sha = sha256_file(&target_path).ok().flatten();
        let after_sha = item.after_sha256.as_deref().unwrap_or_default();

        // Conflict guard: if file content changed after our apply, DO NOT overwrite user edits!
        if !force_overwrite && live_sha.as_deref() != Some(after_sha) {
            let diff = build_sanitized_conflict_diff(after_sha, live_sha.as_deref());
            item.restore_status = Some("conflict_preserved".to_string());
            item.conflict_diff = Some(diff.clone());
            restore_items.push(OperationTargetRecord {
                target_id: item.target_id.clone(),
                client: item.client.clone(),
                title: item.title.clone(),
                file_path: item.file_path.clone(),
                existed_before: item.existed_before,
                before_sha256: item.before_sha256.clone(),
                after_sha256: live_sha,
                backup_path: item.backup_path.clone(),
                backup_sha256: item.backup_sha256.clone(),
                backup_expires_at: item.backup_expires_at,
                apply_status: "skipped".to_string(),
                error: None,
                restore_status: Some("conflict_preserved".to_string()),
                restored_at: None,
                conflict_diff: Some(diff),
            });
            continue;
        }

        if item.existed_before {
            let Some(ref bp_str) = item.backup_path else {
                item.restore_status = Some("backup_missing".to_string());
                restore_items.push(OperationTargetRecord {
                    target_id: item.target_id.clone(),
                    client: item.client.clone(),
                    title: item.title.clone(),
                    file_path: item.file_path.clone(),
                    existed_before: true,
                    before_sha256: item.before_sha256.clone(),
                    after_sha256: live_sha,
                    backup_path: None,
                    backup_sha256: None,
                    backup_expires_at: item.backup_expires_at,
                    apply_status: "failed".to_string(),
                    error: Some("未找到关联备份文件，已拒绝自动恢复。".to_string()),
                    restore_status: Some("backup_missing".to_string()),
                    restored_at: None,
                    conflict_diff: None,
                });
                continue;
            };
            let expired = item.backup_expires_at.is_some_and(|exp| exp < now);
            let backup_path = PathBuf::from(bp_str);
            if expired || !backup_path.is_file() {
                let msg = if expired {
                    "备份已超过保留期限，不可自动恢复。"
                } else {
                    "关联的备份文件已不存在或被移动。"
                };
                item.restore_status = Some("backup_missing".to_string());
                restore_items.push(OperationTargetRecord {
                    target_id: item.target_id.clone(),
                    client: item.client.clone(),
                    title: item.title.clone(),
                    file_path: item.file_path.clone(),
                    existed_before: true,
                    before_sha256: item.before_sha256.clone(),
                    after_sha256: live_sha,
                    backup_path: Some(bp_str.clone()),
                    backup_sha256: item.backup_sha256.clone(),
                    backup_expires_at: item.backup_expires_at,
                    apply_status: "failed".to_string(),
                    error: Some(msg.to_string()),
                    restore_status: Some("backup_missing".to_string()),
                    restored_at: None,
                    conflict_diff: None,
                });
                continue;
            }
            let backup_bytes = fs::read(&backup_path)
                .map_err(|e| format!("读取备份文件失败：{e}"))?;
            let actual_bsha = sha256_hex(&backup_bytes);
            if let Some(ref expected_bsha) = item.backup_sha256 {
                if &actual_bsha != expected_bsha {
                    item.restore_status = Some("backup_missing".to_string());
                    restore_items.push(OperationTargetRecord {
                        target_id: item.target_id.clone(),
                        client: item.client.clone(),
                        title: item.title.clone(),
                        file_path: item.file_path.clone(),
                        existed_before: true,
                        before_sha256: item.before_sha256.clone(),
                        after_sha256: live_sha,
                        backup_path: Some(bp_str.clone()),
                        backup_sha256: Some(actual_bsha),
                        backup_expires_at: item.backup_expires_at,
                        apply_status: "failed".to_string(),
                        error: Some("备份完整性校验失败，已拒绝恢复。".to_string()),
                        restore_status: Some("backup_missing".to_string()),
                        restored_at: None,
                        conflict_diff: None,
                    });
                    continue;
                }
            }
            atomic_write_bytes(&target_path, &backup_bytes)?;
            item.restore_status = Some("restored".to_string());
            item.restored_at = Some(now);
            item.conflict_diff = None;
            restore_items.push(OperationTargetRecord {
                target_id: item.target_id.clone(),
                client: item.client.clone(),
                title: item.title.clone(),
                file_path: item.file_path.clone(),
                existed_before: true,
                before_sha256: item.before_sha256.clone(),
                after_sha256: Some(actual_bsha),
                backup_path: Some(bp_str.clone()),
                backup_sha256: item.backup_sha256.clone(),
                backup_expires_at: item.backup_expires_at,
                apply_status: "applied".to_string(),
                error: None,
                restore_status: Some("restored".to_string()),
                restored_at: Some(now),
                conflict_diff: None,
            });
        } else {
            // File was newly created by this operation — remove cleanly (never apply another file's backup!).
            if target_path.exists() {
                fs::remove_file(&target_path)
                    .map_err(|e| format!("无法移除新建文件 {}：{e}", target_path.display()))?;
            }
            item.restore_status = Some("removed_created".to_string());
            item.restored_at = Some(now);
            item.conflict_diff = None;
            restore_items.push(OperationTargetRecord {
                target_id: item.target_id.clone(),
                client: item.client.clone(),
                title: item.title.clone(),
                file_path: item.file_path.clone(),
                existed_before: false,
                before_sha256: None,
                after_sha256: None,
                backup_path: None,
                backup_sha256: None,
                backup_expires_at: None,
                apply_status: "applied".to_string(),
                error: None,
                restore_status: Some("removed_created".to_string()),
                restored_at: Some(now),
                conflict_diff: None,
            });
        }
    }

    let ok_count = restore_items
        .iter()
        .filter(|r| matches!(r.restore_status.as_deref(), Some("restored") | Some("removed_created")))
        .count();
    let conflict_count = restore_items
        .iter()
        .filter(|r| r.restore_status.as_deref() == Some("conflict_preserved"))
        .count();
    let missing_count = restore_items
        .iter()
        .filter(|r| r.restore_status.as_deref() == Some("backup_missing"))
        .count();

    let status = if ok_count > 0 && (conflict_count > 0 || missing_count > 0) {
        "partial_restored"
    } else if ok_count > 0 {
        "restored"
    } else {
        "failed"
    };

    let summary = if conflict_count > 0 {
        format!("已恢复 {ok_count} 项，另 {conflict_count} 项后来被改过，松松保留了现有内容。")
    } else if missing_count > 0 {
        format!("已恢复 {ok_count} 项，{missing_count} 项备份不可用。")
    } else if ok_count > 0 {
        format!("已按文件完整恢复 {ok_count} 项改动。")
    } else {
        "没有需要恢复的文件。".to_string()
    };

    let restore_record = PrivacyOperationRecord {
        op_id: format!("rst-{}", Uuid::new_v4().simple()),
        timestamp: now,
        kind: "restore".to_string(),
        scope,
        title: "恢复上次配置".to_string(),
        summary,
        status: status.to_string(),
        source_op_id: Some(op_id.to_string()),
        items: restore_items,
    };

    journal.insert(0, restore_record.clone());
    journal.truncate(MAX_JOURNAL_RECORDS);
    save_operations_at(app_privacy_dir, &journal)?;

    Ok(restore_record)
}

pub fn get_backup_retention_summary_at(
    app_privacy_dir: &Path,
    retention_days: u32,
) -> BackupRetentionSummary {
    let journal = load_operations_at(app_privacy_dir);
    let now = Utc::now().timestamp();
    let mut seen = BTreeSet::new();
    let mut backup_count = 0usize;
    let mut total_bytes = 0u64;
    let mut expired_count = 0usize;

    for op in &journal {
        if op.kind != "apply" {
            continue;
        }
        for item in &op.items {
            if let Some(ref bp) = item.backup_path {
                if !seen.insert(bp.clone()) {
                    continue;
                }
                let p = Path::new(bp);
                if let Ok(meta) = fs::metadata(p) {
                    backup_count += 1;
                    total_bytes = total_bytes.saturating_add(meta.len());
                    if item.backup_expires_at.is_some_and(|exp| exp < now) {
                        expired_count += 1;
                    }
                }
            }
        }
    }

    BackupRetentionSummary {
        retention_days,
        backup_count,
        total_bytes,
        expired_count,
    }
}

pub fn cleanup_backups_at(app_privacy_dir: &Path, expired_only: bool) -> Result<usize, String> {
    let mut journal = load_operations_at(app_privacy_dir);
    let now = Utc::now().timestamp();
    let mut removed = 0usize;

    for op in &mut journal {
        if op.kind != "apply" {
            continue;
        }
        for item in &mut op.items {
            let should_remove = if expired_only {
                item.backup_expires_at.is_some_and(|exp| exp < now)
            } else {
                true
            };
            if !should_remove {
                continue;
            }
            if let Some(ref bp) = item.backup_path {
                let p = Path::new(bp);
                if p.is_file() && fs::remove_file(p).is_ok() {
                    removed += 1;
                }
            }
            if item.backup_path.is_some() {
                item.backup_path = None;
                item.backup_sha256 = None;
                if item.restore_status.is_none() {
                    item.restore_status = Some("backup_missing".to_string());
                }
            }
        }
    }

    save_operations_at(app_privacy_dir, &journal)?;
    Ok(removed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn codex_scope_never_touches_claude_and_rejects_stale_plan_scope() {
        let dir = tempdir().expect("tempdir");
        let app_dir = dir.path().join("app");
        let hook_dir = app_dir.join("hooks");
        let home = dir.path().join("home");
        fs::create_dir_all(home.join(".codex")).unwrap();
        fs::create_dir_all(home.join(".claude")).unwrap();
        let claude_cfg = home.join(".claude").join("settings.json");
        let claude_orig = r#"{"permissions":{"allow":["Read"]}}"#;
        fs::write(&claude_cfg, claude_orig).unwrap();

        let plan = build_change_plan_at(
            &app_dir,
            "codex",
            &["hooks".to_string(), "telemetry".to_string()],
            &home,
            &hook_dir,
            None,
            "standard",
        )
        .expect("build plan");

        assert!(plan.targets.iter().all(|t| t.client == "codex"));
        let ids: Vec<String> = plan.targets.iter().map(|t| t.target_id.clone()).collect();

        // Switching scope to claude_manager MUST reject the codex plan
        assert!(apply_change_plan_at(&app_dir, &hook_dir, &plan.plan_id, "claude_manager", &ids, 30).is_err());

        // Applying under codex scope leaves Claude Code untouched
        let op = apply_change_plan_at(&app_dir, &hook_dir, &plan.plan_id, "codex", &ids, 30)
            .expect("apply codex");
        assert_eq!(op.status, "applied");
        assert_eq!(fs::read_to_string(&claude_cfg).unwrap(), claude_orig);
        assert!(home.join(".codex").join("hooks.json").is_file());
        assert!(home.join(".codex").join("config.toml").is_file());
    }

    #[test]
    fn created_and_existing_files_restore_independently_and_preserve_manual_edits() {
        let dir = tempdir().expect("tempdir");
        let app_dir = dir.path().join("app");
        let hook_dir = app_dir.join("hooks");
        let home = dir.path().join("home");
        fs::create_dir_all(home.join(".codex")).unwrap();

        // File 1: hooks.json does NOT exist (created)
        // File 2: config.toml DOES exist (backed up)
        let cfg_path = home.join(".codex").join("config.toml");
        let original_toml = "model = \"gpt-5-codex\"\n";
        fs::write(&cfg_path, original_toml).unwrap();

        let plan = build_change_plan_at(
            &app_dir,
            "codex",
            &["hooks".to_string(), "telemetry".to_string()],
            &home,
            &hook_dir,
            None,
            "standard",
        )
        .unwrap();
        let ids: Vec<String> = plan.targets.iter().map(|t| t.target_id.clone()).collect();
        let op = apply_change_plan_at(&app_dir, &hook_dir, &plan.plan_id, "codex", &ids, 30).unwrap();
        assert_eq!(op.items.len(), 2);

        // Manually edit config.toml AFTER apply -> must be preserved during restore!
        let manual_toml = format!("{}# user edit\n", fs::read_to_string(&cfg_path).unwrap());
        fs::write(&cfg_path, &manual_toml).unwrap();

        let rst = restore_operation_at(&app_dir, &op.op_id, None, false).unwrap();
        assert_eq!(rst.status, "partial_restored");
        // Created hooks.json is removed cleanly (NOT overwritten with config.toml backup!)
        assert!(!home.join(".codex").join("hooks.json").exists());
        // Edited config.toml is preserved untouched!
        assert_eq!(fs::read_to_string(&cfg_path).unwrap(), manual_toml);

        // Second scenario: untouched file restores cleanly from its own backup
        let plan2 = build_change_plan_at(
            &app_dir,
            "codex",
            &["hooks".to_string(), "telemetry".to_string()],
            &home,
            &hook_dir,
            None,
            "standard",
        )
        .unwrap();
        let ids2: Vec<String> = plan2.targets.iter().map(|t| t.target_id.clone()).collect();
        let op2 = apply_change_plan_at(&app_dir, &hook_dir, &plan2.plan_id, "codex", &ids2, 30).unwrap();
        let rst2 = restore_operation_at(&app_dir, &op2.op_id, None, false).unwrap();
        assert_eq!(rst2.status, "restored");
        assert!(!home.join(".codex").join("hooks.json").exists());
        assert_eq!(fs::read_to_string(&cfg_path).unwrap(), manual_toml);
    }

    #[test]
    fn malformed_config_and_home_workspace_are_blocked() {
        let dir = tempdir().expect("tempdir");
        let app_dir = dir.path().join("app");
        let hook_dir = app_dir.join("hooks");
        let home = dir.path().join("home");
        fs::create_dir_all(home.join(".codex")).unwrap();
        let bad_cfg = home.join(".codex").join("config.toml");
        fs::write(&bad_cfg, "[[broken toml ===\n").unwrap();

        let plan = build_change_plan_at(
            &app_dir,
            "codex",
            &["telemetry".to_string(), "antiprobe".to_string()],
            &home,
            &hook_dir,
            Some(&home),
            "standard",
        )
        .unwrap();

        let tel = plan.targets.iter().find(|t| t.target_id == "codex_telemetry").unwrap();
        assert_eq!(tel.action_kind, "blocked");
        let ws = plan.targets.iter().find(|t| t.target_id == "workspace_codexignore").unwrap();
        assert_eq!(ws.action_kind, "blocked");
        assert_eq!(fs::read_to_string(&bad_cfg).unwrap(), "[[broken toml ===\n");
    }

    #[test]
    fn missing_backup_reports_backup_missing_and_never_fakes_restore() {
        let dir = tempdir().expect("tempdir");
        let app_dir = dir.path().join("app");
        let hook_dir = app_dir.join("hooks");
        let home = dir.path().join("home");
        fs::create_dir_all(home.join(".codex")).unwrap();
        let cfg = home.join(".codex").join("config.toml");
        fs::write(&cfg, "model = \"x\"\n").unwrap();

        let plan = build_change_plan_at(
            &app_dir,
            "codex",
            &["telemetry".to_string()],
            &home,
            &hook_dir,
            None,
            "standard",
        )
        .unwrap();
        let ids: Vec<String> = plan.targets.iter().map(|t| t.target_id.clone()).collect();
        let op = apply_change_plan_at(&app_dir, &hook_dir, &plan.plan_id, "codex", &ids, 30).unwrap();

        // Delete the backup file
        let bp = op.items[0].backup_path.as_ref().unwrap();
        fs::remove_file(bp).unwrap();

        let rst = restore_operation_at(&app_dir, &op.op_id, None, false).unwrap();
        assert_eq!(rst.status, "failed");
        assert_eq!(rst.items[0].restore_status.as_deref(), Some("backup_missing"));
    }

    #[test]
    fn same_second_consecutive_backups_do_not_collide() {
        let dir = tempdir().expect("tempdir");
        let app_dir = dir.path().join("app");
        let src = dir.path().join("sample.json");
        fs::write(&src, "{}").unwrap();
        let (b1, _) = create_unique_backup(&app_dir, "op1", &src).unwrap();
        let (b2, _) = create_unique_backup(&app_dir, "op1", &src).unwrap();
        assert_ne!(b1, b2);
        assert!(Path::new(&b1).is_file() && Path::new(&b2).is_file());
    }
}
