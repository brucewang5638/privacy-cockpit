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

use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};

use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use toml_edit::{value as toml_value, Document, Item, Table};
use uuid::Uuid;

use crate::privacy_dlp_hook::{
    build_hook_command, default_dlp_policy, inspect_json_hook_entries,
    merge_songsong_hook_into_json_value, normalize_hook_mode, powershell_hook_script_bytes,
    remove_songsong_hook_from_json_value, DLP_POLICY_FILE, HOOK_SCRIPT_NAME,
};
use crate::privacy_file_guard::CLAUDE_DENY_PATTERNS;
use crate::privacy_fingerprint::{
    compute_fingerprint_file_bytes, fingerprint_target_display_name, make_account_key,
    mark_profile_applied_at, normalize_fingerprint_target, resolve_fingerprint_target_path,
    try_list_profiles_at, FINGERPRINT_PROFILES_FILE,
};
use crate::privacy_vault::{atomic_write_bytes_no_bak, sha256_hex};

pub const PENDING_PLANS_FILE: &str = "pending_plans.json";
pub const CHANGE_JOURNAL_FILE: &str = "change_journal.json";
pub const BACKUP_MANIFEST_FILE: &str = "backup_manifest.json";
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
    #[serde(default)]
    pub account_id: Option<String>,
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

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManagedBackupRecord {
    pub backup_path: String,
    pub op_id: String,
    pub target_id: String,
    pub source_file_path: String,
    pub sha256: String,
    pub created_at: i64,
    pub expires_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupCleanupResult {
    pub removed_count: usize,
    pub failed_count: usize,
    pub failed_paths: Vec<String>,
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

fn parse_toml_document_strict(text: &str) -> Result<Document, String> {
    text.parse::<Document>()
        .map_err(|e| format!("config.toml 语法解析失败（{e}），已暂停写入以避免损坏原配置。"))
}

fn has_codex_telemetry_hardened(text: &str) -> (bool, Vec<String>) {
    let Ok(doc) = text.parse::<Document>() else {
        return (
            false,
            vec!["config.toml 无法解析".to_string()],
        );
    };
    let bool_checks = [
        ("analytics", "enabled", false),
        ("feedback", "enabled", false),
        ("otel", "log_user_prompt", false),
    ];
    let str_checks = [
        ("otel", "exporter", "none"),
        ("otel", "metrics_exporter", "none"),
        ("otel", "trace_exporter", "none"),
    ];
    let mut missing = Vec::new();
    for (sec, key, expected) in bool_checks {
        let got = doc
            .get(sec)
            .and_then(|i| i.as_table())
            .and_then(|t| t.get(key))
            .and_then(|i| i.as_bool());
        if got != Some(expected) {
            missing.push(format!("[{sec}] {key} = {expected}"));
        }
    }
    for (sec, key, expected) in str_checks {
        let got = doc
            .get(sec)
            .and_then(|i| i.as_table())
            .and_then(|t| t.get(key))
            .and_then(|i| i.as_str());
        if got != Some(expected) {
            missing.push(format!("[{sec}] {key} = \"{expected}\""));
        }
    }
    (missing.is_empty(), missing)
}

/// Validates TOML strictly via `toml_edit::Document` so invalid syntax always fails closed.
fn validate_strict_toml(text: &str) -> Result<(), String> {
    parse_toml_document_strict(text).map(|_| ())
}

/// Upserts `[section] key = value_literal` using `toml_edit` while preserving comments & formatting.
pub fn upsert_toml_key(text: &str, section: &str, key: &str, value_literal: &str) -> String {
    let mut doc = text.parse::<Document>().unwrap_or_else(|_| Document::new());
    if !doc.contains_key(section) {
        doc.insert(section, Item::Table(Table::new()));
    }
    if let Some(tbl) = doc.get_mut(section).and_then(|i| i.as_table_mut()) {
        if value_literal == "false" {
            tbl.insert(key, toml_value(false));
        } else if value_literal == "true" {
            tbl.insert(key, toml_value(true));
        } else {
            let trimmed = value_literal.trim().trim_matches('"');
            tbl.insert(key, toml_value(trimmed));
        }
    }
    doc.to_string()
}

fn apply_codex_telemetry_to_toml(existing: &str) -> Result<String, String> {
    let mut doc = if existing.trim().is_empty() {
        Document::new()
    } else {
        parse_toml_document_strict(existing)?
    };
    for (sec, key, val) in [
        ("analytics", "enabled", false),
        ("feedback", "enabled", false),
        ("otel", "log_user_prompt", false),
    ] {
        if !doc.contains_key(sec) {
            doc.insert(sec, Item::Table(Table::new()));
        }
        let tbl = doc
            .get_mut(sec)
            .and_then(|i| i.as_table_mut())
            .ok_or_else(|| format!("config.toml [{sec}] 不是表结构，已拒绝覆盖。"))?;
        tbl.insert(key, toml_value(val));
    }
    if !doc.contains_key("otel") {
        doc.insert("otel", Item::Table(Table::new()));
    }
    let otel_tbl = doc
        .get_mut("otel")
        .and_then(|i| i.as_table_mut())
        .ok_or_else(|| "config.toml [otel] 不是表结构，已拒绝覆盖。".to_string())?;
    otel_tbl.insert("exporter", toml_value("none"));
    otel_tbl.insert("metrics_exporter", toml_value("none"));
    otel_tbl.insert("trace_exporter", toml_value("none"));
    Ok(doc.to_string())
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

fn normalize_opt_str(v: Option<&str>) -> Option<String> {
    v.map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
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
    atomic_write_bytes_no_bak(&path, &bytes)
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
    atomic_write_bytes_no_bak(&path, &bytes)
}

pub fn load_backup_manifest_at(app_privacy_dir: &Path) -> Vec<ManagedBackupRecord> {
    let path = app_privacy_dir.join(BACKUP_MANIFEST_FILE);
    let Ok(raw) = fs::read_to_string(path) else {
        return Vec::new();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

fn save_backup_manifest_at(
    app_privacy_dir: &Path,
    entries: &[ManagedBackupRecord],
) -> Result<(), String> {
    let path = app_privacy_dir.join(BACKUP_MANIFEST_FILE);
    let bytes = serde_json::to_vec_pretty(entries)
        .map_err(|e| format!("无法保存备份清单：{e}"))?;
    atomic_write_bytes_no_bak(&path, &bytes)
}

fn register_managed_backup(
    app_privacy_dir: &Path,
    rec: ManagedBackupRecord,
) -> Result<(), String> {
    let mut entries = load_backup_manifest_at(app_privacy_dir);
    entries.retain(|e| e.backup_path != rec.backup_path);
    entries.insert(0, rec);
    save_backup_manifest_at(app_privacy_dir, &entries)
}

fn is_under_app_backups_dir(app_privacy_dir: &Path, candidate: &Path) -> bool {
    let backups_root = app_privacy_dir.join(BACKUPS_DIR_NAME);
    match (fs::canonicalize(&backups_root), fs::canonicalize(candidate)) {
        (Ok(root), Ok(cand)) => cand.starts_with(&root),
        _ => candidate.starts_with(&backups_root),
    }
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
    build_change_plan_with_account_at(
        app_privacy_dir,
        scope,
        None,
        requested_actions,
        home,
        hook_dir,
        workspace_path,
        hook_mode,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn build_change_plan_with_account_at(
    app_privacy_dir: &Path,
    scope: &str,
    account_id: Option<&str>,
    requested_actions: &[String],
    home: &Path,
    hook_dir: &Path,
    workspace_path: Option<&Path>,
    hook_mode: &str,
) -> Result<PrivacyChangePlan, String> {
    build_change_plan_full_at(
        app_privacy_dir,
        scope,
        account_id,
        requested_actions,
        home,
        dirs::config_dir().as_deref(),
        hook_dir,
        workspace_path,
        hook_mode,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn build_change_plan_full_at(
    app_privacy_dir: &Path,
    scope: &str,
    account_id: Option<&str>,
    requested_actions: &[String],
    home: &Path,
    config_dir: Option<&Path>,
    hook_dir: &Path,
    workspace_path: Option<&Path>,
    hook_mode: &str,
) -> Result<PrivacyChangePlan, String> {
    let norm_scope = normalize_scope(scope);
    let norm_account = normalize_opt_str(account_id);
    let norm_mode = normalize_hook_mode(hook_mode);
    let want_codex = norm_scope == "all" || norm_scope == "codex";
    let want_claude = norm_scope == "all" || norm_scope == "claude_manager";
    let managed_script_path = hook_dir.join(HOOK_SCRIPT_NAME);
    let policy_path = hook_dir.join(DLP_POLICY_FILE);

    let want_uninstall_hooks = requested_actions
        .iter()
        .any(|a| a.eq_ignore_ascii_case("uninstall_hooks"));
    let want_fingerprint = requested_actions
        .iter()
        .any(|a| a.eq_ignore_ascii_case("fingerprint"));

    let valid_ws = workspace_path
        .filter(|p| !p.as_os_str().is_empty())
        .filter(|p| !paths_refer_to_same_dir(p, home));
    let ws_is_home = workspace_path
        .filter(|p| !p.as_os_str().is_empty())
        .is_some_and(|p| paths_refer_to_same_dir(p, home));

    let mut targets = Vec::new();

    // --- Single-client Per-Account Software Device Fingerprint (never broadcasts!) ---
    if want_fingerprint {
        match normalize_fingerprint_target(&norm_scope) {
            None => {
                targets.push(PlannedTargetChange {
                    target_id: "fingerprint_unsupported".to_string(),
                    client: norm_scope.clone(),
                    scope_note: "应用层软件标识（仅支持单个受支持客户端）".to_string(),
                    title: "应用账号专属软件指纹".to_string(),
                    file_path: "(不支持当前所选范围)".to_string(),
                    action_kind: "blocked".to_string(),
                    existed_before: false,
                    before_sha256: None,
                    summary: "当前所选客户端不支持应用层软件指纹写入。".to_string(),
                    diff_preview: Vec::new(),
                    preserved_items: Vec::new(),
                    post_verify_hint: String::new(),
                    blocked_reason: Some(
                        "当前所选客户端不支持应用层软件指纹写入（请选择具体支持的单个客户端，或改用 Windows Sandbox 沙盒）。".to_string(),
                    ),
                    selected_default: false,
                });
            }
            Some(norm_target) => {
                let display_name = fingerprint_target_display_name(norm_target);
                let profiles_path = app_privacy_dir.join(FINGERPRINT_PROFILES_FILE);
                let profile_res = try_list_profiles_at(&profiles_path).map(|profiles| {
                    norm_account.as_deref().and_then(|acc_id| {
                        let exact_key = make_account_key(&norm_scope, acc_id);
                        let norm_key = make_account_key(norm_target, acc_id);
                        profiles.into_iter().find(|p| {
                            p.account_key == exact_key
                                || p.account_key == norm_key
                                || (p.account_id == acc_id
                                    && normalize_fingerprint_target(&p.platform_id) == Some(norm_target))
                        })
                    })
                });
                let (profile_opt, profile_read_failed) = match profile_res {
                    Ok(opt) => (opt, false),
                    Err(err) => {
                        targets.push(PlannedTargetChange {
                            target_id: format!("fingerprint_{norm_target}"),
                            client: norm_target.to_string(),
                            scope_note: format!("仅限 {display_name} · 账号专属软件标识"),
                            title: format!("应用 {display_name} 专属软件指纹"),
                            file_path: profiles_path.display().to_string(),
                            action_kind: "blocked".to_string(),
                            existed_before: true,
                            before_sha256: None,
                            summary: "设备编号档案读取失败，已阻止写入。".to_string(),
                            diff_preview: Vec::new(),
                            preserved_items: vec!["已保留原有设备编号档案，未做任何修改".to_string()],
                            post_verify_hint: String::new(),
                            blocked_reason: Some(err.to_string()),
                            selected_default: false,
                        });
                        (None, true)
                    }
                };
                if let Some(profile) = profile_opt {
                    match resolve_fingerprint_target_path(norm_target, home, config_dir) {
                        Err(err) => {
                            targets.push(PlannedTargetChange {
                                target_id: format!("fingerprint_{norm_target}"),
                                client: norm_target.to_string(),
                                scope_note: format!("仅限 {display_name} · 账号专属软件标识"),
                                title: format!("应用 {display_name} 专属软件指纹"),
                                file_path: "(未检测到配置文件)".to_string(),
                                action_kind: "blocked".to_string(),
                                existed_before: false,
                                before_sha256: None,
                                summary: "未检测到可写入的客户端配置。".to_string(),
                                diff_preview: Vec::new(),
                                preserved_items: Vec::new(),
                                post_verify_hint: String::new(),
                                blocked_reason: Some(err),
                                selected_default: false,
                            });
                        }
                        Ok((_, target_path)) => {
                            let existed = target_path.exists();
                            let before_bytes = fs::read(&target_path).ok();
                            let before_sha = before_bytes.as_deref().map(sha256_hex);
                            let file_name = target_path
                                .file_name()
                                .and_then(|n| n.to_str())
                                .unwrap_or("config");
                            match compute_fingerprint_file_bytes(&profile, norm_target, &target_path) {
                                Err(err) => {
                                    targets.push(PlannedTargetChange {
                                        target_id: format!("fingerprint_{norm_target}"),
                                        client: norm_target.to_string(),
                                        scope_note: format!("仅限 {display_name} · 账号专属软件标识"),
                                        title: format!("应用账号专属软件指纹 · {file_name}"),
                                        file_path: target_path.display().to_string(),
                                        action_kind: "blocked".to_string(),
                                        existed_before: existed,
                                        before_sha256: before_sha,
                                        summary: "配置文件解析失败，已暂停写入。".to_string(),
                                        diff_preview: Vec::new(),
                                        preserved_items: Vec::new(),
                                        post_verify_hint: "请先修复文件语法后重新预览。".to_string(),
                                        blocked_reason: Some(err),
                                        selected_default: false,
                                    });
                                }
                                Ok((next_bytes, diff_preview, preserved_items)) => {
                                    let already_same = before_bytes.as_deref() == Some(next_bytes.as_slice());
                                    targets.push(PlannedTargetChange {
                                        target_id: format!("fingerprint_{norm_target}"),
                                        client: norm_target.to_string(),
                                        scope_note: format!(
                                            "仅限 {display_name} · 账号专属软件标识（不修改系统 MachineGuid 或物理网卡 MAC）"
                                        ),
                                        title: format!("应用账号专属软件指纹 · {file_name}"),
                                        file_path: target_path.display().to_string(),
                                        action_kind: if already_same {
                                            "no_change"
                                        } else if existed {
                                            "merge_update"
                                        } else {
                                            "create"
                                        }
                                        .to_string(),
                                        existed_before: existed,
                                        before_sha256: before_sha,
                                        summary: if already_same {
                                            format!("{display_name} 当前已使用该账号的专属软件指纹，无需重复写入。")
                                        } else {
                                            format!("将把账号「{}」的固定软件指纹写入 {display_name}，不影响其他客户端。", profile.account_label)
                                        },
                                        diff_preview,
                                        preserved_items,
                                        post_verify_hint: "若该客户端正在运行，必须完全关闭并重启后新指纹才会生效。".to_string(),
                                        blocked_reason: None,
                                        selected_default: !already_same,
                                    });
                                }
                            }
                        }
                    }
                } else if !profile_read_failed {
                    targets.push(PlannedTargetChange {
                        target_id: format!("fingerprint_{norm_target}"),
                        client: norm_target.to_string(),
                        scope_note: format!("仅限 {display_name} · 账号专属软件标识"),
                        title: format!("应用 {display_name} 专属软件指纹"),
                        file_path: "(尚未生成指纹)".to_string(),
                        action_kind: "blocked".to_string(),
                        existed_before: false,
                        before_sha256: None,
                        summary: "请先为该账号生成专属软件指纹。".to_string(),
                        diff_preview: Vec::new(),
                        preserved_items: Vec::new(),
                        post_verify_hint: String::new(),
                        blocked_reason: Some("请先为该账号生成专属软件指纹，再预览并应用。".to_string()),
                        selected_default: false,
                    });
                }
            }
        }
    }

    // --- Uninstall Hooks via Change Plan (preserves user same-named scripts & backs up!) ---
    if want_uninstall_hooks {
        if want_codex {
            let hooks_path = home.join(".codex").join("hooks.json");
            let existed = hooks_path.exists();
            match inspect_json_object_file(&hooks_path) {
                Err(err) => targets.push(PlannedTargetChange {
                    target_id: "codex_hooks_uninstall".to_string(),
                    client: "codex".to_string(),
                    scope_note: "仅限 Codex · 用户级设置".to_string(),
                    title: "移除松松发送前检查 · hooks.json".to_string(),
                    file_path: hooks_path.display().to_string(),
                    action_kind: "blocked".to_string(),
                    existed_before: existed,
                    before_sha256: sha256_file(&hooks_path).ok().flatten(),
                    summary: "配置文件解析失败，已暂停卸载。".to_string(),
                    diff_preview: Vec::new(),
                    preserved_items: Vec::new(),
                    post_verify_hint: "请先修复 JSON 语法后重试。".to_string(),
                    blocked_reason: Some(err),
                    selected_default: false,
                }),
                Ok((_, before_sha)) => {
                    let (registered, _, other_count, _) =
                        inspect_json_hook_entries(Some(&hooks_path), &managed_script_path);
                    targets.push(PlannedTargetChange {
                        target_id: "codex_hooks_uninstall".to_string(),
                        client: "codex".to_string(),
                        scope_note: "仅限 Codex · 用户级设置".to_string(),
                        title: "移除松松发送前检查 · hooks.json".to_string(),
                        file_path: hooks_path.display().to_string(),
                        action_kind: if registered { "merge_update" } else { "no_change" }.to_string(),
                        existed_before: existed,
                        before_sha256: before_sha,
                        summary: if registered {
                            "仅移除指向松松受管脚本的检查条目，卸载后可从「操作与恢复」还原。".to_string()
                        } else {
                            "未检测到松松受管检查条目，无需改动。".to_string()
                        },
                        diff_preview: if registered {
                            vec![format!("- UserPromptSubmit: {}", managed_script_path.display())]
                        } else {
                            Vec::new()
                        },
                        preserved_items: if other_count > 0 {
                            vec![format!("保留已有的 {other_count} 条用户检查（含同名自建脚本）及顺序")]
                        } else {
                            vec!["保留其他 hooks.json 字段".to_string()]
                        },
                        post_verify_hint: "移除后 Codex 不再执行松松发送前检查，建议重新运行 /hooks 确认。".to_string(),
                        blocked_reason: None,
                        selected_default: registered,
                    });
                }
            }
        }
        if want_claude {
            let claude_path = home.join(".claude").join("settings.json");
            let existed = claude_path.exists();
            match inspect_json_object_file(&claude_path) {
                Err(err) => targets.push(PlannedTargetChange {
                    target_id: "claude_hooks_uninstall".to_string(),
                    client: "claude_manager".to_string(),
                    scope_note: "仅限 Claude Code · 用户级设置".to_string(),
                    title: "移除松松发送前检查 · settings.json".to_string(),
                    file_path: claude_path.display().to_string(),
                    action_kind: "blocked".to_string(),
                    existed_before: existed,
                    before_sha256: sha256_file(&claude_path).ok().flatten(),
                    summary: "配置文件解析失败，已暂停卸载。".to_string(),
                    diff_preview: Vec::new(),
                    preserved_items: Vec::new(),
                    post_verify_hint: "请先修复 JSON 语法后重试。".to_string(),
                    blocked_reason: Some(err),
                    selected_default: false,
                }),
                Ok((_, before_sha)) => {
                    let (registered, _, other_count, _) =
                        inspect_json_hook_entries(Some(&claude_path), &managed_script_path);
                    targets.push(PlannedTargetChange {
                        target_id: "claude_hooks_uninstall".to_string(),
                        client: "claude_manager".to_string(),
                        scope_note: "仅限 Claude Code · 用户级设置".to_string(),
                        title: "移除松松发送前检查 · settings.json".to_string(),
                        file_path: claude_path.display().to_string(),
                        action_kind: if registered { "merge_update" } else { "no_change" }.to_string(),
                        existed_before: existed,
                        before_sha256: before_sha,
                        summary: if registered {
                            "仅移除指向松松受管脚本的检查条目，卸载后可从「操作与恢复」还原。".to_string()
                        } else {
                            "未检测到松松受管检查条目，无需改动。".to_string()
                        },
                        diff_preview: if registered {
                            vec![format!("- UserPromptSubmit: {}", managed_script_path.display())]
                        } else {
                            Vec::new()
                        },
                        preserved_items: if other_count > 0 {
                            vec![format!("保留已有的 {other_count} 条用户检查（含同名自建脚本）及顺序")]
                        } else {
                            vec!["保留其他 settings.json 字段".to_string()]
                        },
                        post_verify_hint: "移除后 Claude Code 不再执行松松发送前检查。".to_string(),
                        blocked_reason: None,
                        selected_default: registered,
                    });
                }
            }
        }
    }

    // --- Shared hook script & default policy (explicitly included in preview when changing!) ---
    let want_install_hooks = !want_uninstall_hooks
        && (want_codex || want_claude)
        && has_action(requested_actions, "hooks");
    if want_install_hooks {
        let script_bytes = powershell_hook_script_bytes();
        let script_exists = managed_script_path.exists();
        let existing_script_bytes = fs::read(&managed_script_path).ok();
        let script_same = existing_script_bytes.as_deref() == Some(script_bytes.as_slice());
        if !script_same {
            let shared_scope_note =
                "共享组件 · Codex 与 Claude Code 共用此脚本（任一客户端引用时都会受影响）"
                    .to_string();
            targets.push(PlannedTargetChange {
                target_id: "shared_hook_script".to_string(),
                client: "shared".to_string(),
                scope_note: shared_scope_note,
                title: if script_exists {
                    "更新共享检查脚本 · dlp-pre-send-hook.ps1".to_string()
                } else {
                    "安装共享检查脚本 · dlp-pre-send-hook.ps1".to_string()
                },
                file_path: managed_script_path.display().to_string(),
                action_kind: if script_exists { "merge_update" } else { "create" }.to_string(),
                existed_before: script_exists,
                before_sha256: existing_script_bytes.as_deref().map(sha256_hex),
                summary: if script_exists {
                    "脚本内容有更新；更新后所有引用此脚本的客户端都需要重新验证。".to_string()
                } else {
                    "在松松受控目录安装本地 DLP 拦截脚本（不写入系统目录）。".to_string()
                },
                diff_preview: vec![format!("+ {}", managed_script_path.display())],
                preserved_items: vec!["不修改用户项目中的同名脚本".to_string()],
                post_verify_hint: "共享脚本更新后，已记录的人工验证会自动标记为需重验。".to_string(),
                blocked_reason: None,
                selected_default: true,
            });
        }
        if !policy_path.exists() {
            targets.push(PlannedTargetChange {
                target_id: "shared_dlp_policy".to_string(),
                client: "shared".to_string(),
                scope_note: "共享组件 · 8 类规则与白名单配置".to_string(),
                title: "初始化默认防泄密规则 · dlp-policy.json".to_string(),
                file_path: policy_path.display().to_string(),
                action_kind: "create".to_string(),
                existed_before: false,
                before_sha256: None,
                summary: "首次安装时创建默认 8 类规则配置（仅存 SHA-256 指纹，不存明文例外）。".to_string(),
                diff_preview: vec![format!("+ {}", policy_path.display())],
                preserved_items: Vec::new(),
                post_verify_hint: "可在「防泄密规则」页调整每条规则为阻止、提示并放行或关闭。".to_string(),
                blocked_reason: None,
                selected_default: true,
            });
        }
    }

    // --- Codex Targets ---
    if want_codex && !want_uninstall_hooks && has_action(requested_actions, "hooks") {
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
                let (registered, _, other_count, _) =
                    inspect_json_hook_entries(Some(&hooks_path), &managed_script_path);
                let preserved = if other_count > 0 {
                    vec![format!("保留已有的 {other_count} 条 UserPromptSubmit 检查（含同名自建脚本）及顺序")]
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
                        format!("+ UserPromptSubmit: {} ({})", managed_script_path.display(), norm_mode),
                    ],
                    preserved_items: preserved,
                    post_verify_hint: "应用后请在 Codex 中执行 /hooks 审查并信任，再用无害合成样例验证。".to_string(),
                    blocked_reason: None,
                    selected_default: true,
                });
            }
        }
    }

    if want_codex && !want_uninstall_hooks && has_action(requested_actions, "telemetry") {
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
                    if let Err(err) = validate_strict_toml(&text) {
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
    if want_claude && !want_uninstall_hooks {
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
                            inspect_json_hook_entries(Some(&claude_settings_path), &managed_script_path);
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
                                format!("+ UserPromptSubmit: {} ({})", managed_script_path.display(), norm_mode),
                            ],
                            preserved_items: if other_count > 0 {
                                vec![format!("保留已有的 {other_count} 条 UserPromptSubmit 检查（含同名自建脚本）及顺序")]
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
    let want_ws = !want_uninstall_hooks
        && (has_action(requested_actions, "file_deny")
            || has_action(requested_actions, "antiprobe"));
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
        account_id: norm_account,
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
    atomic_write_bytes_no_bak(&dest, &bytes)?;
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
/// Pre-flight validates ALL selected targets BEFORE writing any file (including shared script).
pub fn apply_change_plan_at(
    app_privacy_dir: &Path,
    hook_dir: &Path,
    plan_id: &str,
    expected_scope: &str,
    selected_target_ids: &[String],
    retention_days: u32,
) -> Result<PrivacyOperationRecord, String> {
    apply_change_plan_with_context_at(
        app_privacy_dir,
        hook_dir,
        plan_id,
        expected_scope,
        None,
        None,
        selected_target_ids,
        retention_days,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn apply_change_plan_with_context_at(
    app_privacy_dir: &Path,
    hook_dir: &Path,
    plan_id: &str,
    expected_scope: &str,
    expected_account_id: Option<&str>,
    expected_workspace_path: Option<&str>,
    selected_target_ids: &[String],
    retention_days: u32,
) -> Result<PrivacyOperationRecord, String> {
    apply_change_plan_full_at(
        app_privacy_dir,
        hook_dir,
        plan_id,
        expected_scope,
        expected_account_id,
        expected_workspace_path,
        selected_target_ids,
        retention_days,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn apply_change_plan_full_at(
    app_privacy_dir: &Path,
    hook_dir: &Path,
    plan_id: &str,
    expected_scope: &str,
    expected_account_id: Option<&str>,
    expected_workspace_path: Option<&str>,
    selected_target_ids: &[String],
    retention_days: u32,
) -> Result<PrivacyOperationRecord, String> {
    let norm_expected_scope = normalize_scope(expected_scope);
    let mut all_plans = load_pending_plans(app_privacy_dir);
    let pos = all_plans
        .iter()
        .position(|p| p.plan_id == plan_id)
        .ok_or_else(|| "预览计划已失效或已使用过，请重新生成预览。".to_string())?;
    let plan = all_plans[pos].clone();

    if plan.scope != norm_expected_scope {
        return Err("当前所选范围已变化，原预览计划已失效，请重新预览后再应用。".to_string());
    }
    if let Some(exp_acc) = normalize_opt_str(expected_account_id) {
        if plan.account_id.as_deref() != Some(exp_acc.as_str()) {
            return Err("当前所选账号已变化，原预览计划已失效，请重新预览后再应用。".to_string());
        }
    }
    if expected_workspace_path.is_some() {
        let exp_ws = normalize_opt_str(expected_workspace_path);
        if plan.workspace_path != exp_ws {
            return Err("当前项目目录已变化，原预览计划已失效，请重新预览后再应用。".to_string());
        }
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

    // Consume the plan immediately so it is strictly single-use (even on replay after restart).
    all_plans.remove(pos);
    save_pending_plans(app_privacy_dir, &all_plans)?;

    let op_id = format!("op-{}", Uuid::new_v4().simple());
    let now = Utc::now().timestamp();
    let eff_retention = retention_days.max(1);
    let backup_expires_at = now.saturating_add(i64::from(eff_retention) * 86_400);
    let managed_script_path = hook_dir.join(HOOK_SCRIPT_NAME);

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

    struct PreparedGroup<'a> {
        file_path_str: String,
        target_path: PathBuf,
        joined_ids: String,
        client: String,
        joined_titles: String,
        existed_before: bool,
        live_sha: Option<String>,
        new_bytes: Option<Vec<u8>>,
        skip: bool,
        error: Option<String>,
        _marker: std::marker::PhantomData<&'a ()>,
    }

    // Phase 1: PRE-FLIGHT validate & compute ALL target bytes BEFORE writing anything to disk!
    let mut prepared: Vec<PreparedGroup<'_>> = Vec::new();
    let mut any_preflight_failed = false;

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
            any_preflight_failed = true;
            prepared.push(PreparedGroup {
                file_path_str,
                target_path: PathBuf::new(),
                joined_ids,
                client: first.client.clone(),
                joined_titles,
                existed_before: first.existed_before,
                live_sha: first.before_sha256.clone(),
                new_bytes: None,
                skip: false,
                error: blocked.blocked_reason.clone(),
                _marker: std::marker::PhantomData,
            });
            continue;
        }

        if group.iter().all(|t| t.action_kind == "no_change") {
            prepared.push(PreparedGroup {
                file_path_str,
                target_path: PathBuf::new(),
                joined_ids,
                client: first.client.clone(),
                joined_titles,
                existed_before: first.existed_before,
                live_sha: first.before_sha256.clone(),
                new_bytes: None,
                skip: true,
                error: None,
                _marker: std::marker::PhantomData,
            });
            continue;
        }

        let target_path = PathBuf::from(&file_path_str);
        let live_sha = match sha256_file(&target_path) {
            Ok(s) => s,
            Err(e) => {
                any_preflight_failed = true;
                prepared.push(PreparedGroup {
                    file_path_str,
                    target_path,
                    joined_ids,
                    client: first.client.clone(),
                    joined_titles,
                    existed_before: first.existed_before,
                    live_sha: first.before_sha256.clone(),
                    new_bytes: None,
                    skip: false,
                    error: Some(e),
                    _marker: std::marker::PhantomData,
                });
                continue;
            }
        };

        if live_sha != first.before_sha256 {
            any_preflight_failed = true;
            prepared.push(PreparedGroup {
                file_path_str,
                target_path,
                joined_ids,
                client: first.client.clone(),
                joined_titles,
                existed_before: live_sha.is_some(),
                live_sha,
                new_bytes: None,
                skip: false,
                error: Some("预览后文件已被外部修改，已中止整批写入，请重新预览。".to_string()),
                _marker: std::marker::PhantomData,
            });
            continue;
        }

        let existed_before = target_path.exists();
        let new_bytes_res: Result<Vec<u8>, String> = (|| {
            if group.iter().any(|t| t.target_id == "shared_hook_script") {
                Ok(powershell_hook_script_bytes())
            } else if group.iter().any(|t| t.target_id == "shared_dlp_policy") {
                serde_json::to_vec_pretty(&default_dlp_policy())
                    .map_err(|e| format!("序列化默认规则失败：{e}"))
            } else if group
                .iter()
                .any(|t| t.target_id == "codex_hooks_uninstall" || t.target_id == "claude_hooks_uninstall")
            {
                let (opt, _) = inspect_json_object_file(&target_path)?;
                let mut val = opt.ok_or_else(|| "配置文件不存在，无法卸载。".to_string())?;
                remove_songsong_hook_from_json_value(&mut val, &managed_script_path)?;
                serde_json::to_vec_pretty(&val).map_err(|e| format!("序列化失败：{e}"))
            } else if group.iter().any(|t| t.target_id == "codex_hooks") {
                let (opt, _) = inspect_json_object_file(&target_path)?;
                let mut val = opt.unwrap_or_else(|| json!({}));
                merge_songsong_hook_into_json_value(&mut val, &managed_script_path, &hook_cmd, false)?;
                serde_json::to_vec_pretty(&val).map_err(|e| format!("序列化失败：{e}"))
            } else if group.iter().any(|t| t.target_id == "codex_telemetry") {
                let existing = if existed_before {
                    fs::read_to_string(&target_path).map_err(|e| format!("读取失败：{e}"))?
                } else {
                    String::new()
                };
                Ok(apply_codex_telemetry_to_toml(&existing)?.into_bytes())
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
                            merge_songsong_hook_into_json_value(
                                &mut val,
                                &managed_script_path,
                                &hook_cmd,
                                enhanced,
                            )?;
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
            } else if let Some(fp_target) = group.iter().find(|t| t.target_id.starts_with("fingerprint_")) {
                let norm_target = fp_target
                    .target_id
                    .strip_prefix("fingerprint_")
                    .unwrap_or_default();
                let acc_id = plan
                    .account_id
                    .as_deref()
                    .ok_or_else(|| "缺少账号标识，无法应用专属软件指纹。".to_string())?;
                let profiles_path = app_privacy_dir.join(FINGERPRINT_PROFILES_FILE);
                let exact_key = make_account_key(&plan.scope, acc_id);
                let norm_key = make_account_key(norm_target, acc_id);
                let profile = try_list_profiles_at(&profiles_path)
                    .map_err(|e| e.to_string())?
                    .into_iter()
                    .find(|p| {
                        p.account_key == exact_key
                            || p.account_key == norm_key
                            || (p.account_id == acc_id
                                && normalize_fingerprint_target(&p.platform_id) == Some(norm_target))
                    })
                    .ok_or_else(|| "未找到该账号的专属软件指纹档案，请先重新生成。".to_string())?;
                let (bytes, _, _) = compute_fingerprint_file_bytes(&profile, norm_target, &target_path)?;
                Ok(bytes)
            } else {
                Err("未知的目标修改项，已中止。".to_string())
            }
        })();

        match new_bytes_res {
            Ok(b) => prepared.push(PreparedGroup {
                file_path_str,
                target_path,
                joined_ids,
                client: first.client.clone(),
                joined_titles,
                existed_before,
                live_sha,
                new_bytes: Some(b),
                skip: false,
                error: None,
                _marker: std::marker::PhantomData,
            }),
            Err(e) => {
                any_preflight_failed = true;
                prepared.push(PreparedGroup {
                    file_path_str,
                    target_path,
                    joined_ids,
                    client: first.client.clone(),
                    joined_titles,
                    existed_before,
                    live_sha,
                    new_bytes: None,
                    skip: false,
                    error: Some(e),
                    _marker: std::marker::PhantomData,
                });
            }
        }
    }

    // If ANY dependent target failed pre-flight (e.g., drifted client config or corrupt file),
    // abort BEFORE writing shared scripts or any other target — zero side effects!
    let mut records = Vec::new();
    if any_preflight_failed {
        for p in prepared {
            records.push(OperationTargetRecord {
                target_id: p.joined_ids,
                client: p.client,
                title: p.joined_titles,
                file_path: p.file_path_str,
                existed_before: p.existed_before,
                before_sha256: p.live_sha,
                after_sha256: None,
                backup_path: None,
                backup_sha256: None,
                backup_expires_at: None,
                apply_status: if p.error.is_some() { "failed" } else { "skipped" }.to_string(),
                error: p.error.or_else(|| Some("同批存在失败项，已中止写入以保持一致。".to_string())),
                restore_status: None,
                restored_at: None,
                conflict_diff: None,
            });
        }
        let op_record = PrivacyOperationRecord {
            op_id,
            timestamp: now,
            kind: "apply".to_string(),
            scope: plan.scope.clone(),
            title: format!("修改 {} 配置（已中止）", scope_label(&plan.scope)),
            summary: "预检发现冲突或异常，已中止整批写入，未改动任何文件（含共享脚本）。".to_string(),
            status: "failed".to_string(),
            source_op_id: None,
            items: records,
        };
        append_operation_at(app_privacy_dir, op_record.clone())?;
        return Ok(op_record);
    }

    // Phase 2: All targets validated -> create app-managed backups & atomically write (NO sidecar .bak).
    for p in prepared {
        if p.skip {
            records.push(OperationTargetRecord {
                target_id: p.joined_ids,
                client: p.client,
                title: p.joined_titles,
                file_path: p.file_path_str,
                existed_before: p.existed_before,
                before_sha256: p.live_sha.clone(),
                after_sha256: p.live_sha,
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
        let new_bytes = p.new_bytes.expect("validated bytes present");
        let (backup_path, backup_sha256, exp) = if p.existed_before {
            // 预检后原件仍可能变化；只有内容一致且登记成功才可覆盖。
            let managed = create_unique_backup(app_privacy_dir, &op_id, &p.target_path)
                .and_then(|(bp, bsha)| {
                    if p.live_sha.as_ref() != Some(&bsha) {
                        return Err("预览后文件已变化，请重新检查。".into());
                    }
                    register_managed_backup(
                        app_privacy_dir,
                        ManagedBackupRecord {
                            backup_path: bp.clone(),
                            op_id: op_id.clone(),
                            target_id: p.joined_ids.clone(),
                            source_file_path: p.file_path_str.clone(),
                            sha256: bsha.clone(),
                            created_at: now,
                            expires_at: backup_expires_at,
                        },
                    )?;
                    Ok((bp, bsha))
                });
            match managed {
                Ok((bp, bsha)) => (Some(bp), Some(bsha), Some(backup_expires_at)),
                Err(e) => {
                    records.push(OperationTargetRecord {
                        target_id: p.joined_ids,
                        client: p.client,
                        title: p.joined_titles,
                        file_path: p.file_path_str,
                        existed_before: true,
                        before_sha256: p.live_sha,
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

        if let Some(parent) = p.target_path.parent() {
            let _ = fs::create_dir_all(parent);
        }

        match atomic_write_bytes_no_bak(&p.target_path, &new_bytes) {
            Ok(()) => {
                let after_sha = sha256_hex(&new_bytes);
                records.push(OperationTargetRecord {
                    target_id: p.joined_ids,
                    client: p.client,
                    title: p.joined_titles,
                    file_path: p.file_path_str,
                    existed_before: p.existed_before,
                    before_sha256: p.live_sha,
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
                    target_id: p.joined_ids,
                    client: p.client,
                    title: p.joined_titles,
                    file_path: p.file_path_str,
                    existed_before: p.existed_before,
                    before_sha256: p.live_sha,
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

    // Record applied fingerprint target paths back onto the profile when succeeded.
    let fp_applied_files: Vec<String> = records
        .iter()
        .filter(|r| r.apply_status == "applied" && r.target_id.starts_with("fingerprint_"))
        .map(|r| r.file_path.clone())
        .collect();

    let mut summary = if failed_count > 0 {
        format!("成功写入 {applied_count} 份文件，{failed_count} 份未完成。")
    } else if applied_count == 0 {
        "所选项目无需修改，未写入任何文件。".to_string()
    } else {
        format!("已写入 {applied_count} 份配置文件（均已在应用受控目录逐文件备份）。")
    };

    if !fp_applied_files.is_empty() {
        if let Some(ref acc_id) = plan.account_id {
            let profiles_path = app_privacy_dir.join(FINGERPRINT_PROFILES_FILE);
            let exact_key = make_account_key(&plan.scope, acc_id);
            let norm_opt = normalize_fingerprint_target(&plan.scope);
            match try_list_profiles_at(&profiles_path) {
                Ok(list) => {
                    let matched_key = list
                        .into_iter()
                        .find(|p| {
                            p.account_key == exact_key
                                || (p.account_id == *acc_id
                                    && norm_opt.is_some()
                                    && normalize_fingerprint_target(&p.platform_id) == norm_opt)
                        })
                        .map(|p| p.account_key);
                    if let Some(key) = matched_key {
                        if let Err(err) =
                            mark_profile_applied_at(&profiles_path, &key, &fp_applied_files)
                        {
                            summary.push_str(&format!("（但更新档案记录失败：{err}）"));
                        }
                    }
                }
                Err(err) => {
                    summary.push_str(&format!("（但读取设备编号档案失败：{err}）"));
                }
            }
        }
    }

    let op_record = PrivacyOperationRecord {
        op_id,
        timestamp: now,
        kind: "apply".to_string(),
        scope: plan.scope.clone(),
        title: format!("修改 {} 配置", scope_label(&plan.scope)),
        summary,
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
    let managed = load_backup_manifest_at(app_privacy_dir);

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
            // 强制覆盖仅解决目标冲突。备份仍须归属本次操作、对应原路径且未过期。
            let trusted = is_under_app_backups_dir(app_privacy_dir, &backup_path)
                && managed.iter().any(|rec| {
                    rec.op_id == op_id && rec.target_id == item.target_id
                        && rec.source_file_path == item.file_path && rec.backup_path == *bp_str
                        && rec.expires_at >= now && Some(&rec.sha256) == item.backup_sha256.as_ref()
                        && Some(&rec.sha256) == item.before_sha256.as_ref()
                });
            if expired || !trusted || !backup_path.is_file() {
                let msg = if expired {
                    "备份已超过保留期限，不可自动恢复。"
                } else if !trusted {
                    "备份登记与原文件不一致或无法核实，已保留当前文件。"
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
            if item.backup_sha256.as_ref() != Some(&actual_bsha) {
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
            atomic_write_bytes_no_bak(&target_path, &backup_bytes)?;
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

    let summary = if conflict_count > 0 && missing_count > 0 {
        format!("已恢复 {ok_count} 项，另 {conflict_count} 项后来被改过已保留，{missing_count} 项备份不可用。")
    } else if conflict_count > 0 {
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
    let manifest = load_backup_manifest_at(app_privacy_dir);
    let journal = load_operations_at(app_privacy_dir);
    let now = Utc::now().timestamp();
    let mut seen = BTreeSet::new();
    let mut backup_count = 0usize;
    let mut total_bytes = 0u64;
    let mut expired_count = 0usize;

    for rec in &manifest {
        if !seen.insert(rec.backup_path.clone()) {
            continue;
        }
        let p = Path::new(&rec.backup_path);
        if is_under_app_backups_dir(app_privacy_dir, p) {
            if let Ok(meta) = fs::metadata(p) {
                backup_count += 1;
                total_bytes = total_bytes.saturating_add(meta.len());
                if rec.expires_at < now {
                    expired_count += 1;
                }
            }
        }
    }

    // Legacy fallback: count journal-tracked backups not yet recorded in manifest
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
                if is_under_app_backups_dir(app_privacy_dir, p) {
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
    }

    BackupRetentionSummary {
        retention_days,
        backup_count,
        total_bytes,
        expired_count,
    }
}

pub fn cleanup_backups_at(
    app_privacy_dir: &Path,
    expired_only: bool,
) -> Result<BackupCleanupResult, String> {
    let mut manifest = load_backup_manifest_at(app_privacy_dir);
    let mut journal = load_operations_at(app_privacy_dir);
    let now = Utc::now().timestamp();
    let mut removed_count = 0usize;
    let mut failed_paths: Vec<String> = Vec::new();
    let mut removed_set: BTreeSet<String> = BTreeSet::new();

    // Only remove files strictly owned by our manifest AND located inside app_privacy_dir/backups/.
    let mut kept_manifest = Vec::new();
    for rec in manifest.drain(..) {
        let should_remove = if expired_only { rec.expires_at < now } else { true };
        if !should_remove {
            kept_manifest.push(rec);
            continue;
        }
        let p = Path::new(&rec.backup_path);
        if !is_under_app_backups_dir(app_privacy_dir, p) {
            failed_paths.push(rec.backup_path.clone());
            kept_manifest.push(rec);
            continue;
        }
        if !p.exists() {
            removed_set.insert(rec.backup_path);
            continue;
        }
        match fs::remove_file(p) {
            Ok(()) => {
                removed_count += 1;
                removed_set.insert(rec.backup_path);
            }
            Err(_) => {
                failed_paths.push(rec.backup_path.clone());
                // Preserve manifest reference so user can retry cleanup later!
                kept_manifest.push(rec);
            }
        }
    }
    save_backup_manifest_at(app_privacy_dir, &kept_manifest)?;

    // Also update matching journal entries only when the physical file was actually removed.
    for op in &mut journal {
        if op.kind != "apply" {
            continue;
        }
        for item in &mut op.items {
            if let Some(ref bp) = item.backup_path {
                if removed_set.contains(bp) {
                    item.backup_path = None;
                    item.backup_sha256 = None;
                    if item.restore_status.is_none() {
                        item.restore_status = Some("backup_missing".to_string());
                    }
                }
            }
        }
    }
    save_operations_at(app_privacy_dir, &journal)?;

    Ok(BackupCleanupResult {
        removed_count,
        failed_count: failed_paths.len(),
        failed_paths,
    })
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

        // Shared hook script & default policy are explicitly shown as "shared"; Claude Code is NEVER included.
        assert!(plan.targets.iter().all(|t| t.client == "codex" || t.client == "shared"));
        assert!(!plan.targets.iter().any(|t| t.client == "claude_manager"));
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
        // Plus shared_hook_script + shared_dlp_policy (created)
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
        assert!(ids.contains(&"shared_hook_script".to_string()));
        let op = apply_change_plan_at(&app_dir, &hook_dir, &plan.plan_id, "codex", &ids, 30).unwrap();
        assert!(op.items.iter().any(|i| i.target_id == "codex_hooks"));
        assert!(op.items.iter().any(|i| i.target_id == "codex_telemetry"));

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
    fn user_sidecar_bak_untouched_and_cleanup_only_removes_manifest_backups() {
        let dir = tempdir().expect("tempdir");
        let app_dir = dir.path().join("app");
        let hook_dir = app_dir.join("hooks");
        let home = dir.path().join("home");
        fs::create_dir_all(home.join(".codex")).unwrap();
        let cfg = home.join(".codex").join("config.toml");
        let user_bak = home.join(".codex").join("config.toml.bak");
        fs::write(&cfg, "model = \"orig\"\n").unwrap();
        fs::write(&user_bak, "USER-OWNED-BACKUP-DO-NOT-TOUCH").unwrap();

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
        let _op = apply_change_plan_at(&app_dir, &hook_dir, &plan.plan_id, "codex", &ids, 30).unwrap();

        // Pre-existing user .bak MUST be byte-for-byte identical
        assert_eq!(fs::read_to_string(&user_bak).unwrap(), "USER-OWNED-BACKUP-DO-NOT-TOUCH");
        let summary = get_backup_retention_summary_at(&app_dir, 30);
        assert_eq!(summary.backup_count, 1);

        let cleaned = cleanup_backups_at(&app_dir, false).unwrap();
        assert_eq!(cleaned.removed_count, 1);
        assert_eq!(cleaned.failed_count, 0);
        assert_eq!(fs::read_to_string(&user_bak).unwrap(), "USER-OWNED-BACKUP-DO-NOT-TOUCH");
    }

    #[test]
    fn manifest_tracks_backups_beyond_100_journal_cap() {
        let dir = tempdir().expect("tempdir");
        let app_dir = dir.path().join("app");
        let src = dir.path().join("cfg.toml");
        fs::write(&src, "model = \"x\"\n").unwrap();
        let (bp, sha) = create_unique_backup(&app_dir, "old-op", &src).unwrap();
        let now = Utc::now().timestamp();
        register_managed_backup(
            &app_dir,
            ManagedBackupRecord {
                backup_path: bp.clone(),
                op_id: "old-op".to_string(),
                target_id: "codex_telemetry".to_string(),
                source_file_path: src.display().to_string(),
                sha256: sha,
                created_at: now - 1000,
                expires_at: now + 86_400,
            },
        )
        .unwrap();
        // Push 105 dummy journal entries to evict "old-op" from the 100-entry journal
        for i in 0..105 {
            append_operation_at(
                &app_dir,
                PrivacyOperationRecord {
                    op_id: format!("dummy-{i}"),
                    timestamp: now + i,
                    kind: "readonly_check".to_string(),
                    scope: "codex".to_string(),
                    title: "check".to_string(),
                    summary: "ok".to_string(),
                    status: "readonly".to_string(),
                    source_op_id: None,
                    items: Vec::new(),
                },
            )
            .unwrap();
        }
        assert_eq!(load_operations_at(&app_dir).len(), 100);
        let summary = get_backup_retention_summary_at(&app_dir, 30);
        assert_eq!(summary.backup_count, 1);
        let res = cleanup_backups_at(&app_dir, false).unwrap();
        assert_eq!(res.removed_count, 1);
        assert!(!Path::new(&bp).exists());
    }

    #[test]
    fn single_use_plan_context_binding_and_preflight_abort_protect_shared_script() {
        let dir = tempdir().expect("tempdir");
        let app_dir = dir.path().join("app");
        let hook_dir = app_dir.join("hooks");
        let home = dir.path().join("home");
        fs::create_dir_all(home.join(".codex")).unwrap();
        let hooks_path = home.join(".codex").join("hooks.json");
        fs::write(&hooks_path, "{}").unwrap();

        let plan = build_change_plan_with_account_at(
            &app_dir,
            "codex",
            Some("acc-1"),
            &["hooks".to_string()],
            &home,
            &hook_dir,
            None,
            "standard",
        )
        .unwrap();
        let ids: Vec<String> = plan.targets.iter().map(|t| t.target_id.clone()).collect();

        // Account mismatch rejected
        assert!(apply_change_plan_with_context_at(
            &app_dir,
            &hook_dir,
            &plan.plan_id,
            "codex",
            Some("acc-2"),
            None,
            &ids,
            30
        )
        .is_err());

        // Drift client hooks.json after preview -> preflight aborts AND shared script is NOT created!
        fs::write(&hooks_path, r#"{"hooks":{}}"#).unwrap();
        let op = apply_change_plan_with_context_at(
            &app_dir,
            &hook_dir,
            &plan.plan_id,
            "codex",
            Some("acc-1"),
            None,
            &ids,
            30,
        )
        .unwrap();
        assert_eq!(op.status, "failed");
        assert!(!hook_dir.join(HOOK_SCRIPT_NAME).exists());

        // Replay of consumed plan_id MUST fail (single-use)
        assert!(apply_change_plan_with_context_at(
            &app_dir,
            &hook_dir,
            &plan.plan_id,
            "codex",
            Some("acc-1"),
            None,
            &ids,
            30
        )
        .is_err());
    }

    #[test]
    fn uninstall_via_plan_preserves_user_same_named_script_and_restores() {
        let dir = tempdir().expect("tempdir");
        let app_dir = dir.path().join("app");
        let hook_dir = app_dir.join("hooks");
        let home = dir.path().join("home");
        fs::create_dir_all(home.join(".codex")).unwrap();
        let hooks_path = home.join(".codex").join("hooks.json");
        let user_script = r"C:\my-tools\dlp-pre-send-hook.ps1";
        fs::write(
            &hooks_path,
            serde_json::to_string_pretty(&json!({
                "hooks": {
                    "UserPromptSubmit": [{
                        "hooks": [{ "type": "command", "command": user_script }]
                    }]
                }
            }))
            .unwrap(),
        )
        .unwrap();

        // Install Songsong hook alongside user's same-named script
        let install_plan = build_change_plan_at(
            &app_dir,
            "codex",
            &["hooks".to_string()],
            &home,
            &hook_dir,
            None,
            "standard",
        )
        .unwrap();
        let inst_ids: Vec<String> = install_plan.targets.iter().map(|t| t.target_id.clone()).collect();
        apply_change_plan_at(&app_dir, &hook_dir, &install_plan.plan_id, "codex", &inst_ids, 30).unwrap();

        // Uninstall via plan
        let un_plan = build_change_plan_at(
            &app_dir,
            "codex",
            &["uninstall_hooks".to_string()],
            &home,
            &hook_dir,
            None,
            "standard",
        )
        .unwrap();
        let un_ids: Vec<String> = un_plan.targets.iter().map(|t| t.target_id.clone()).collect();
        let un_op = apply_change_plan_at(&app_dir, &hook_dir, &un_plan.plan_id, "codex", &un_ids, 30).unwrap();
        assert_eq!(un_op.status, "applied");

        let after_uninstall = fs::read_to_string(&hooks_path).unwrap();
        assert!(after_uninstall.contains("my-tools"), "user same-named script must stay!");
        assert!(!after_uninstall.contains(&hook_dir.display().to_string()));

        // Restore the uninstall op -> Songsong hook returns cleanly!
        let rst = restore_operation_at(&app_dir, &un_op.op_id, None, false).unwrap();
        assert_eq!(rst.status, "restored");
        let after_restore = fs::read_to_string(&hooks_path).unwrap();
        assert!(after_restore.contains(HOOK_SCRIPT_NAME));
        assert!(after_restore.contains("my-tools"));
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
    fn restore_requires_original_digest_and_managed_path_even_when_forced() {
        let dir = tempdir().unwrap();
        let app = dir.path().join("app");
        let hooks = app.join("hooks");
        let home = dir.path().join("home");
        let config = home.join(".codex/config.toml");
        fs::create_dir_all(config.parent().unwrap()).unwrap();
        fs::write(&config, "model = \"x\"\n").unwrap();
        let plan = build_change_plan_at(&app, "codex", &["telemetry".into()], &home, &hooks,
            None, "standard").unwrap();
        let ids: Vec<_> = plan.targets.iter().map(|t| t.target_id.clone()).collect();
        let op = apply_change_plan_at(&app, &hooks, &plan.plan_id, "codex", &ids, 30).unwrap();
        let applied = fs::read(&config).unwrap();
        let backup = op.items[0].backup_path.as_ref().unwrap();
        let external = dir.path().join("unmanaged.bak");
        fs::copy(backup, &external).unwrap();
        // 强制覆盖只能解除当前文件冲突，不能跳过备份来源与原始内容的校验。
        for case in 0..3 {
            let mut changed = op.clone();
            match case {
                0 => changed.items[0].backup_path = Some(external.display().to_string()),
                1 => changed.items[0].backup_sha256 = None,
                _ => changed.items[0].before_sha256 = Some(sha256_hex(b"other")),
            }
            save_operations_at(&app, &[changed]).unwrap();
            let result = restore_operation_at(&app, &op.op_id, None, true).unwrap();
            assert_eq!(result.status, "failed", "case {case}");
            assert_eq!(fs::read(&config).unwrap(), applied);
        }
        save_operations_at(&app, &[op.clone()]).unwrap();
        let restored = restore_operation_at(&app, &op.op_id, None, false).unwrap();
        assert_eq!(restored.items[0].restore_status.as_deref(), Some("restored"));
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

    #[test]
    fn fingerprint_plan_only_touches_selected_client_and_restores_cleanly() {
        use crate::privacy_fingerprint::upsert_generated_profile_at;

        let dir = tempdir().expect("tempdir");
        let app_dir = dir.path().join("app");
        let hook_dir = app_dir.join("hooks");
        let home = dir.path().join("home");
        let cfg = dir.path().join("cfg");
        fs::create_dir_all(home.join(".codex")).unwrap();
        let codex_id = home.join(".codex").join("installation_id");
        fs::write(&codex_id, "orig-codex-id").unwrap();

        let cursor_storage = cfg
            .join("Cursor")
            .join("User")
            .join("globalStorage")
            .join("storage.json");
        fs::create_dir_all(cursor_storage.parent().unwrap()).unwrap();
        let orig_cursor = r#"{"theme":"dark","telemetry.machineId":"host-orig"}"#;
        fs::write(&cursor_storage, orig_cursor).unwrap();

        fs::create_dir_all(&app_dir).unwrap();
        let profile = upsert_generated_profile_at(
            &app_dir.join(FINGERPRINT_PROFILES_FILE),
            "cursor",
            "acc-c1",
            "Cursor User 1",
        )
        .unwrap();

        let plan = build_change_plan_full_at(
            &app_dir,
            "cursor",
            Some("acc-c1"),
            &["fingerprint".to_string()],
            &home,
            Some(&cfg),
            &hook_dir,
            None,
            "standard",
        )
        .unwrap();
        assert_eq!(plan.targets.len(), 1);
        assert_eq!(plan.targets[0].target_id, "fingerprint_cursor");
        assert_eq!(plan.targets[0].action_kind, "merge_update");

        let ids: Vec<String> = plan.targets.iter().map(|t| t.target_id.clone()).collect();
        let op = apply_change_plan_full_at(&app_dir, &hook_dir, &plan.plan_id, "cursor", Some("acc-c1"), None, &ids, 30).unwrap();
        assert_eq!(op.status, "applied");

        // Codex untouched & NO sidecar .bak beside Cursor storage.json!
        assert_eq!(fs::read_to_string(&codex_id).unwrap(), "orig-codex-id");
        assert!(!cursor_storage.with_file_name("storage.json.bak").exists());
        let updated: Value = serde_json::from_str(&fs::read_to_string(&cursor_storage).unwrap()).unwrap();
        assert_eq!(updated["telemetry.machineId"], profile.machine_id);
        assert_eq!(updated["theme"], "dark");

        // Restore restores original Cursor storage.json byte-for-byte
        let rst = restore_operation_at(&app_dir, &op.op_id, None, false).unwrap();
        assert_eq!(rst.status, "restored");
        assert_eq!(fs::read_to_string(&cursor_storage).unwrap(), orig_cursor);
    }

    #[test]
    fn fingerprint_plan_blocks_corrupt_storage_json_and_all_scope() {
        use crate::privacy_fingerprint::upsert_generated_profile_at;

        let dir = tempdir().expect("tempdir");
        let app_dir = dir.path().join("app");
        let hook_dir = app_dir.join("hooks");
        let home = dir.path().join("home");
        let cfg = dir.path().join("cfg");
        fs::create_dir_all(&app_dir).unwrap();

        // Scope "all" MUST be blocked (no broadcasting across all clients!)
        let all_plan = build_change_plan_full_at(
            &app_dir,
            "all",
            Some("acc-1"),
            &["fingerprint".to_string()],
            &home,
            Some(&cfg),
            &hook_dir,
            None,
            "standard",
        )
        .unwrap();
        assert_eq!(all_plan.targets[0].action_kind, "blocked");

        // Corrupt JSON MUST be blocked and preserved untouched
        let cursor_storage = cfg
            .join("Cursor")
            .join("User")
            .join("globalStorage")
            .join("storage.json");
        fs::create_dir_all(cursor_storage.parent().unwrap()).unwrap();
        fs::write(&cursor_storage, "{broken json").unwrap();
        upsert_generated_profile_at(
            &app_dir.join(FINGERPRINT_PROFILES_FILE),
            "cursor",
            "acc-c1",
            "Cursor User 1",
        )
        .unwrap();
        let bad_plan = build_change_plan_full_at(
            &app_dir,
            "cursor",
            Some("acc-c1"),
            &["fingerprint".to_string()],
            &home,
            Some(&cfg),
            &hook_dir,
            None,
            "standard",
        )
        .unwrap();
        assert_eq!(bad_plan.targets[0].action_kind, "blocked");
        assert_eq!(fs::read_to_string(&cursor_storage).unwrap(), "{broken json");
    }
}
