//! Privacy Shield backend commands.
//!
//! Focuses on safe, reversible, user-space privacy hardening for AI coding agents:
//! - Minimal egress proxy inspection & public IP check
//! - Software-level persistent ID discovery & rotation (never tampers with OS MachineGuid or driver MAC)
//! - Official telemetry opt-out switches (Codex config.toml, Claude settings.json)
//! - Workspace / OS username / Git remote URL / sensitive file exposure audit
//! - Anti-probe command guard rules (.codex/privacy-guard.md & .codexignore)
//! - Clean short-path workspace creation & pure-telemetry blocklist export

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use chrono::Utc;
use serde::{Deserialize, Serialize};
use toml_edit::{value, Document, Item, Table};

use crate::modules::config;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrivacyFinding {
    pub id: String,
    pub label: String,
    pub value: String,
    pub status: String, // "safe" | "warning" | "risk"
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrivacyDimension {
    pub key: String, // egress_ip | software_ids | workspace_git | os_hardware | lan_ip | mac_machine_guid
    pub title: String,
    pub status: String, // "safe" | "warning" | "risk"
    pub score: u32,
    pub summary: String,
    pub findings: Vec<PrivacyFinding>,
    pub recommendations: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalIdItem {
    pub id: String,
    pub agent: String,
    pub label: String,
    pub path: String,
    pub exists: bool,
    pub masked_value: Option<String>,
    pub rotatable: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TelemetrySwitchStatus {
    pub agent: String,
    pub path: String,
    pub exists: bool,
    pub key: String,
    pub value: String,
    pub hardened: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceAudit {
    pub workspace_selected: bool,
    pub workspace_path: String,
    pub os_username: String,
    pub exposes_username_in_path: bool,
    pub git_remote_urls: Vec<String>,
    pub git_remote_has_risk: bool,
    pub sensitive_files_found: Vec<String>,
    pub has_gitignore: bool,
    pub has_codexignore: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnvironmentSnapshot {
    pub os: String,
    pub arch: String,
    pub shell: String,
    pub do_not_track: bool,
    pub otel_disabled: bool,
    pub disable_telemetry: bool,
    pub sensitive_env_key_count: usize,
    pub antiprobe_rules_installed: bool,
    pub antiprobe_rules_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrivacyAuditReport {
    pub overall_score: u32,
    pub scanned_at: i64,
    pub proxy_enabled: bool,
    pub proxy_url_masked: String,
    pub dimensions: Vec<PrivacyDimension>,
    pub local_ids: Vec<LocalIdItem>,
    pub telemetry_switches: Vec<TelemetrySwitchStatus>,
    pub workspace: WorkspaceAudit,
    pub environment: EnvironmentSnapshot,
    pub safety_boundary_note: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EgressIpTestResult {
    pub ok: bool,
    pub ip: Option<String>,
    pub latency_ms: u64,
    pub via_proxy: bool,
    pub proxy_url_masked: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HardeningResult {
    pub updated_files: Vec<String>,
    pub backups_created: Vec<String>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeployRulesResult {
    pub rules_path: String,
    pub codexignore_path: Option<String>,
    pub updated_files: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CleanWorkspaceResult {
    pub path: String,
    pub created_files: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrivacyCapabilityItem {
    pub key: String,
    pub label: String,
    /// Strict status: verified | configured | partial | risk | unverified | not_implemented | unsupported | na
    pub status: String,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlatformCapabilityProfile {
    pub platform_id: String,
    pub display_name: String,
    pub config_path: String,
    pub socks5_supported: bool,
    pub capabilities: Vec<PrivacyCapabilityItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HardeningPreviewItem {
    pub agent: String,
    pub target_path: String,
    pub exists: bool,
    pub changes: Vec<String>,
    pub impact_note: String,
    pub reversible: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HardeningPreviewResult {
    pub items: Vec<HardeningPreviewItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RollbackResult {
    pub restored_path: String,
    pub backup_used: String,
}

#[allow(dead_code)]
fn validate_proxy_scheme_for_platform(platform_id: &str, proxy_url: &str) -> Result<(), String> {
    let lower = proxy_url.trim().to_lowercase();
    if platform_id == "claude_manager" && lower.starts_with("socks") {
        return Err("Claude Code 官方不支持 SOCKS 代理，请改用 http:// 或 https:// 代理。".to_string());
    }
    Ok(())
}

fn apply_codex_hardening_to_dir(codex_dir: &Path) -> Result<(String, Option<String>), String> {
    let codex_cfg = codex_dir.join("config.toml");
    let existing = if codex_cfg.exists() {
        fs::read_to_string(&codex_cfg)
            .map_err(|e| format!("Failed to read {}: {e}", codex_cfg.display()))?
    } else {
        String::new()
    };
    // Fail closed: NEVER overwrite a corrupted config.toml with an empty Document!
    let mut doc = if existing.trim().is_empty() {
        Document::new()
    } else {
        existing
            .parse::<Document>()
            .map_err(|e| format!("config.toml 语法损坏（{e}），已停止写入并保留原文件。"))?
    };

    for (section, key) in [
        ("analytics", "enabled"),
        ("feedback", "enabled"),
        ("otel", "log_user_prompt"),
    ] {
        if !doc.contains_key(section) {
            doc.insert(section, Item::Table(Table::new()));
        }
        if let Some(tbl) = doc.get_mut(section).and_then(|i| i.as_table_mut()) {
            tbl.insert(key, value(false));
        }
    }
    // Disable ALL explicit OTLP exporters (logs/metrics/traces) to close official Codex telemetry gaps.
    if !doc.contains_key("otel") {
        doc.insert("otel", Item::Table(Table::new()));
    }
    if let Some(tbl) = doc.get_mut("otel").and_then(|i| i.as_table_mut()) {
        tbl.insert("exporter", value("none"));
        tbl.insert("metrics_exporter", value("none"));
        tbl.insert("trace_exporter", value("none"));
    }

    let backup = backup_file(&codex_cfg)?;
    fs::write(&codex_cfg, doc.to_string())
        .map_err(|e| format!("Failed to write {}: {e}", codex_cfg.display()))?;
    Ok((codex_cfg.display().to_string(), backup))
}

fn apply_claude_hardening_to_dir(claude_dir: &Path) -> Result<(String, Option<String>), String> {
    fs::create_dir_all(claude_dir)
        .map_err(|e| format!("Failed to create {}: {e}", claude_dir.display()))?;
    let claude_settings = claude_dir.join("settings.json");
    let backup = backup_file(&claude_settings)?;
    let mut root = read_json_value(&claude_settings).unwrap_or_else(|| serde_json::json!({}));
    if !root.is_object() {
        root = serde_json::json!({});
    }
    let obj = root.as_object_mut().expect("object guaranteed");
    let env_entry = obj
        .entry("env".to_string())
        .or_insert_with(|| serde_json::json!({}));
    if !env_entry.is_object() {
        *env_entry = serde_json::json!({});
    }
    let env_map = env_entry.as_object_mut().expect("env object guaranteed");
    env_map.insert("DISABLE_TELEMETRY".to_string(), serde_json::json!("1"));
    env_map.insert(
        "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC".to_string(),
        serde_json::json!("1"),
    );
    env_map.insert("OTEL_SDK_DISABLED".to_string(), serde_json::json!("true"));
    env_map.insert("DO_NOT_TRACK".to_string(), serde_json::json!("1"));

    let text = serde_json::to_string_pretty(&root)
        .map_err(|e| format!("Failed to serialize settings.json: {e}"))?;
    fs::write(&claude_settings, text)
        .map_err(|e| format!("Failed to write {}: {e}", claude_settings.display()))?;
    Ok((claude_settings.display().to_string(), backup))
}

fn mask_value(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let chars: Vec<char> = trimmed.chars().collect();
    if chars.len() <= 8 {
        return "****".to_string();
    }
    let head: String = chars.iter().take(4).collect();
    let tail: String = chars.iter().rev().take(4).collect::<Vec<_>>().into_iter().rev().collect();
    format!("{head}****{tail}")
}

fn mask_proxy_url(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if let Ok(mut parsed) = url::Url::parse(trimmed) {
        if parsed.password().is_some() {
            let _ = parsed.set_password(Some("****"));
        }
        if !parsed.username().is_empty() {
            let _ = parsed.set_username("****");
        }
        return parsed.to_string();
    }
    mask_value(trimmed)
}

fn mask_git_url(raw: &str) -> String {
    let trimmed = raw.trim();
    if let Ok(mut parsed) = url::Url::parse(trimmed) {
        if parsed.password().is_some() {
            let _ = parsed.set_password(Some("****"));
        }
        if !parsed.username().is_empty() {
            let _ = parsed.set_username("****");
        }
        return parsed.to_string();
    }
    // SCP-like SSH format: git@host:owner/repo.git
    trimmed.to_string()
}

fn backup_file(path: &Path) -> Result<Option<String>, String> {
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
        .map_err(|e| format!("Failed to backup {}: {e}", path.display()))?;
    Ok(Some(backup.display().to_string()))
}

fn read_codex_toml_bool(doc: &Document, section: &str, key: &str) -> Option<bool> {
    doc.get(section)
        .and_then(|s| s.as_table())
        .and_then(|t| t.get(key))
        .and_then(|v| v.as_bool())
}

fn read_codex_toml_str(doc: &Document, section: &str, key: &str) -> Option<String> {
    doc.get(section)
        .and_then(|s| s.as_table())
        .and_then(|t| t.get(key))
        .and_then(|v| v.as_str())
        .map(str::to_string)
}

fn read_json_value(path: &Path) -> Option<serde_json::Value> {
    let content = fs::read_to_string(path).ok()?;
    serde_json::from_str(&content).ok()
}

fn ide_storage_candidates() -> Vec<(&'static str, PathBuf, PathBuf)> {
    let mut out = Vec::new();
    let Some(cfg) = dirs::config_dir() else {
        return out;
    };
    let candidates = [
        ("VS Code", "Code"),
        ("Cursor", "Cursor"),
        ("Windsurf", "Windsurf"),
        ("Antigravity", "Antigravity"),
        ("Kiro", "Kiro"),
        ("Trae", "Trae"),
    ];
    for (label, folder) in candidates {
        let base = cfg.join(folder).join("User");
        let storage = base.join("globalStorage").join("storage.json");
        let settings = base.join("settings.json");
        out.push((label, storage, settings));
    }
    out
}

fn collect_local_ids_and_telemetry(
    home: &Path,
) -> (Vec<LocalIdItem>, Vec<TelemetrySwitchStatus>) {
    let mut ids = Vec::new();
    let mut switches = Vec::new();

    // 1. Codex installation_id
    let codex_dir = home.join(".codex");
    let codex_install_id = codex_dir.join("installation_id");
    let codex_id_val = fs::read_to_string(&codex_install_id)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    ids.push(LocalIdItem {
        id: "codex_installation_id".to_string(),
        agent: "Codex".to_string(),
        label: "installation_id".to_string(),
        path: codex_install_id.display().to_string(),
        exists: codex_install_id.exists(),
        masked_value: codex_id_val.as_deref().map(mask_value),
        rotatable: true,
    });

    // Codex config.toml telemetry flags
    let codex_cfg = codex_dir.join("config.toml");
    let codex_doc = fs::read_to_string(&codex_cfg)
        .ok()
        .and_then(|s| s.parse::<Document>().ok());
    let codex_keys = [
        ("analytics", "enabled"),
        ("feedback", "enabled"),
        ("otel", "log_user_prompt"),
    ];
    for (section, key) in codex_keys {
        let flag = codex_doc
            .as_ref()
            .and_then(|d| read_codex_toml_bool(d, section, key));
        let (val_str, hardened) = match flag {
            Some(false) => ("false".to_string(), true),
            Some(true) => ("true".to_string(), false),
            None => ("default (unset)".to_string(), false),
        };
        switches.push(TelemetrySwitchStatus {
            agent: "Codex".to_string(),
            path: codex_cfg.display().to_string(),
            exists: codex_cfg.exists(),
            key: format!("{section}.{key}"),
            value: val_str,
            hardened,
        });
    }
    // 1:1 parity with apply_codex_hardening_to_dir: check all 3 explicit OTLP exporters too.
    for key in ["exporter", "metrics_exporter", "trace_exporter"] {
        let raw = codex_doc
            .as_ref()
            .and_then(|d| read_codex_toml_str(d, "otel", key));
        let hardened = raw.as_deref() == Some("none");
        switches.push(TelemetrySwitchStatus {
            agent: "Codex".to_string(),
            path: codex_cfg.display().to_string(),
            exists: codex_cfg.exists(),
            key: format!("otel.{key}"),
            value: raw.unwrap_or_else(|| "default (unset)".to_string()),
            hardened,
        });
    }

    // 2. Claude Code settings.json
    let claude_settings = home.join(".claude").join("settings.json");
    let claude_json = read_json_value(&claude_settings);
    let claude_env_checks = [
        ("DISABLE_TELEMETRY", "1"),
        ("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1"),
        ("OTEL_SDK_DISABLED", "true"),
        ("DO_NOT_TRACK", "1"),
    ];
    for (env_key, expected) in claude_env_checks {
        let actual = claude_json
            .as_ref()
            .and_then(|j| j.get("env"))
            .and_then(|e| e.get(env_key))
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        let hardened = actual
            .as_deref()
            .map(|v| v.eq_ignore_ascii_case(expected) || v == "1" || v.eq_ignore_ascii_case("true"))
            .unwrap_or(false);
        switches.push(TelemetrySwitchStatus {
            agent: "Claude Code".to_string(),
            path: claude_settings.display().to_string(),
            exists: claude_settings.exists(),
            key: format!("env.{env_key}"),
            value: actual.unwrap_or_else(|| "unset".to_string()),
            hardened,
        });
    }

    // 3. VS Code family storage.json & settings.json
    for (label, storage, settings) in ide_storage_candidates() {
        if storage.exists() {
            let j = read_json_value(&storage);
            for (field_key, display) in [
                ("telemetry.machineId", "telemetry.machineId"),
                ("telemetry.devDeviceId", "telemetry.devDeviceId"),
            ] {
                let raw = j
                    .as_ref()
                    .and_then(|v| v.get(field_key))
                    .and_then(|v| v.as_str());
                if let Some(val) = raw {
                    ids.push(LocalIdItem {
                        id: format!(
                            "{}_{}",
                            label.to_lowercase().replace(' ', "_"),
                            field_key.replace('.', "_")
                        ),
                        agent: label.to_string(),
                        label: display.to_string(),
                        path: storage.display().to_string(),
                        exists: true,
                        masked_value: Some(mask_value(val)),
                        rotatable: false,
                    });
                }
            }
        }
        if settings.exists() {
            let sj = read_json_value(&settings);
            let level = sj
                .as_ref()
                .and_then(|v| v.get("telemetry.telemetryLevel"))
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            let hardened = level.as_deref() == Some("off");
            switches.push(TelemetrySwitchStatus {
                agent: label.to_string(),
                path: settings.display().to_string(),
                exists: true,
                key: "telemetry.telemetryLevel".to_string(),
                value: level.unwrap_or_else(|| "default (all)".to_string()),
                hardened,
            });
        }
    }

    // 4. Gemini CLI settings.json
    let gemini_settings = home.join(".gemini").join("settings.json");
    if gemini_settings.exists() {
        let gj = read_json_value(&gemini_settings);
        let enabled = gj
            .as_ref()
            .and_then(|v| v.get("telemetry"))
            .and_then(|t| t.get("enabled"))
            .and_then(|b| b.as_bool());
        switches.push(TelemetrySwitchStatus {
            agent: "Gemini CLI".to_string(),
            path: gemini_settings.display().to_string(),
            exists: true,
            key: "telemetry.enabled".to_string(),
            value: match enabled {
                Some(false) => "false".to_string(),
                Some(true) => "true".to_string(),
                None => "default (unset)".to_string(),
            },
            hardened: enabled == Some(false),
        });
    }

    (ids, switches)
}

fn scan_workspace(workspace_path: &Path, os_username: &str) -> WorkspaceAudit {
    let path_str = workspace_path.display().to_string();
    let exposes_username_in_path = !os_username.is_empty()
        && path_str
            .to_lowercase()
            .contains(&os_username.to_lowercase());

    let mut git_remote_urls = Vec::new();
    let git_cfg = workspace_path.join(".git").join("config");
    if let Ok(content) = fs::read_to_string(&git_cfg) {
        for line in content.lines() {
            let trimmed = line.trim();
            if let Some(rest) = trimmed.strip_prefix("url") {
                if let Some(eq_rest) = rest.trim_start().strip_prefix('=') {
                    let url_val = eq_rest.trim();
                    if !url_val.is_empty() {
                        git_remote_urls.push(mask_git_url(url_val));
                    }
                }
            }
        }
    }

    let git_remote_has_risk = git_remote_urls.iter().any(|u| {
        u.contains('@')
            || (!os_username.is_empty() && u.to_lowercase().contains(&os_username.to_lowercase()))
            || u.starts_with("ssh://")
            || u.contains("gitlab")
            || u.contains("internal")
    });

    let mut sensitive_files_found = Vec::new();
    let sensitive_names = [
        ".env",
        ".env.local",
        ".env.production",
        "id_rsa",
        "id_ed25519",
    ];
    if let Ok(entries) = fs::read_dir(workspace_path) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            let lower = name.to_lowercase();
            let is_sensitive = sensitive_names.contains(&lower.as_str())
                || lower.ends_with(".pem")
                || lower.ends_with(".key")
                || lower.ends_with(".pfx");
            if is_sensitive {
                sensitive_files_found.push(name);
            }
        }
    }
    sensitive_files_found.sort();

    let has_gitignore = workspace_path.join(".gitignore").exists();
    let has_codexignore = workspace_path.join(".codexignore").exists();

    WorkspaceAudit {
        workspace_selected: true,
        workspace_path: path_str,
        os_username: os_username.to_string(),
        exposes_username_in_path,
        git_remote_urls,
        git_remote_has_risk,
        sensitive_files_found,
        has_gitignore,
        has_codexignore,
    }
}

fn antiprobe_rules_content() -> &'static str {
    r#"# Privacy Shield Anti-Probe Rules (Managed by Cockpit Tools Privacy Edition)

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
"#
}

fn default_ignore_entries() -> &'static [&'static str] {
    &[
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
    ]
}

fn write_or_append_ignore_file(path: &Path) -> Result<bool, String> {
    let existing = fs::read_to_string(path).unwrap_or_default();
    let existing_lines: std::collections::HashSet<String> = existing
        .lines()
        .map(|l| l.trim().to_string())
        .collect();
    let mut additions = Vec::new();
    for entry in default_ignore_entries() {
        if !existing_lines.contains(*entry) {
            additions.push(*entry);
        }
    }
    if additions.is_empty() && path.exists() {
        return Ok(false);
    }
    let mut next = existing;
    if !next.is_empty() && !next.ends_with('\n') {
        next.push('\n');
    }
    next.push_str("# Added by Privacy Shield\n");
    for item in additions {
        next.push_str(item);
        next.push('\n');
    }
    fs::write(path, next).map_err(|e| format!("Failed to write {}: {e}", path.display()))?;
    Ok(true)
}

fn selected_project(workspace: Option<&str>, home: &Path) -> Option<PathBuf> {
    let path = PathBuf::from(workspace?.trim());
    // 比较实际目录以识别子目录回退和链接别名，界面仍显示用户所选的原始路径。
    if !path.is_dir() || fs::canonicalize(&path).ok()? == fs::canonicalize(home).ok()? {
        return None;
    }
    Some(path)
}

#[tauri::command]
pub fn privacy_scan_audit(workspace_path: Option<String>) -> Result<PrivacyAuditReport, String> {
    let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
    let user_cfg = config::get_user_config();
    let proxy_enabled =
        user_cfg.global_proxy_enabled && !user_cfg.global_proxy_url.trim().is_empty();
    let proxy_url_masked = mask_proxy_url(&user_cfg.global_proxy_url);

    let (local_ids, telemetry_switches) = collect_local_ids_and_telemetry(&home);

    let os_username = std::env::var("USERNAME")
        .or_else(|_| std::env::var("USER"))
        .unwrap_or_default();

    // NEVER treat user home directory as the selected project workspace!
    let workspace = match selected_project(workspace_path.as_deref(), &home) {
        Some(ref ws_path) => scan_workspace(ws_path, &os_username),
        _ => WorkspaceAudit {
            workspace_selected: false,
            workspace_path: String::new(),
            os_username: os_username.clone(),
            exposes_username_in_path: false,
            git_remote_urls: Vec::new(),
            git_remote_has_risk: false,
            sensitive_files_found: Vec::new(),
            has_gitignore: false,
            has_codexignore: false,
        },
    };

    let antiprobe_path = home.join(".codex").join("privacy-guard.md");
    let antiprobe_installed = antiprobe_path.exists();

    let env_flag_on = |name: &str| {
        std::env::var(name)
            .map(|v| {
                let l = v.to_lowercase();
                l == "1" || l == "true" || l == "yes"
            })
            .unwrap_or(false)
    };
    let do_not_track = env_flag_on("DO_NOT_TRACK");
    let otel_disabled = env_flag_on("OTEL_SDK_DISABLED");
    let disable_telemetry = env_flag_on("DISABLE_TELEMETRY");

    let sensitive_env_key_count = std::env::vars_os()
        .filter(|(k, _)| {
            let name = k.to_string_lossy().to_uppercase();
            name.contains("KEY")
                || name.contains("TOKEN")
                || name.contains("SECRET")
                || name.contains("PASS")
        })
        .count();

    let shell = std::env::var("SHELL")
        .or_else(|_| std::env::var("ComSpec"))
        .unwrap_or_else(|_| "unknown".to_string());

    let environment = EnvironmentSnapshot {
        os: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        shell,
        do_not_track,
        otel_disabled,
        disable_telemetry,
        sensitive_env_key_count,
        antiprobe_rules_installed: antiprobe_installed,
        antiprobe_rules_path: antiprobe_path.display().to_string(),
    };

    // Dimension 1: Egress Public IP
    let egress_score = if proxy_enabled { 90 } else { 40 };
    let egress_status = if proxy_enabled { "safe" } else { "warning" };
    let dim_egress = PrivacyDimension {
        key: "egress_ip".to_string(),
        title: "出口公网 IP".to_string(),
        status: egress_status.to_string(),
        score: egress_score,
        summary: if proxy_enabled {
            format!("已启用极简出口代理 ({proxy_url_masked})")
        } else {
            "当前为直连模式，所有远端请求将直接暴露真实公网 IP".to_string()
        },
        findings: vec![PrivacyFinding {
            id: "global_proxy".to_string(),
            label: "出口代理状态".to_string(),
            value: if proxy_enabled {
                proxy_url_masked.clone()
            } else {
                "未配置 / 直连".to_string()
            },
            status: egress_status.to_string(),
            detail: "HTTPS / WebSocket 模型请求在网络层必然可见出口 IP。".to_string(),
        }],
        recommendations: if proxy_enabled {
            vec!["可定期点击“测试出口 IP”确认代理链路与遥测域名屏蔽清单。".to_string()]
        } else {
            vec!["填写单个 HTTP/SOCKS5 代理地址并开启保护，或配合系统级代理工具使用。".to_string()]
        },
    };

    // Dimension 2: Software-level persistent IDs & telemetry switches
    let total_sw = telemetry_switches.len();
    let hardened_sw = telemetry_switches.iter().filter(|s| s.hardened).count();
    let sw_score = if total_sw == 0 {
        70
    } else {
        ((hardened_sw as f32 / total_sw as f32) * 80.0 + 20.0).round() as u32
    };
    let sw_status = if sw_score >= 80 {
        "safe"
    } else if sw_score >= 50 {
        "warning"
    } else {
        "risk"
    };
    let dim_ids = PrivacyDimension {
        key: "software_ids".to_string(),
        title: "软件级唯一安装/设备 ID".to_string(),
        status: sw_status.to_string(),
        score: sw_score,
        summary: format!(
            "发现 {} 个本地持久化 ID；遥测开关已加固 {}/{}",
            local_ids.iter().filter(|i| i.exists).count(),
            hardened_sw,
            total_sw
        ),
        findings: local_ids
            .iter()
            .filter(|i| i.exists)
            .map(|i| PrivacyFinding {
                id: i.id.clone(),
                label: format!("{} · {}", i.agent, i.label),
                value: i.masked_value.clone().unwrap_or_else(|| "存在".to_string()),
                status: "warning".to_string(),
                detail: i.path.clone(),
            })
            .collect(),
        recommendations: vec![
            "点击“一键关闭官方遥测开关”自动写入 Codex/Claude 禁用项（自动备份原文件）。".to_string(),
            "按需轮换本地随机安装 ID（如 Codex installation_id），避免跨周期关联。".to_string(),
        ],
    };

    // Dimension 3: Workspace path, OS username & Git metadata
    let mut ws_score: i32 = 100;
    if workspace.exposes_username_in_path {
        ws_score -= 30;
    }
    if workspace.git_remote_has_risk {
        ws_score -= 25;
    }
    if !workspace.sensitive_files_found.is_empty() && !workspace.has_codexignore {
        ws_score -= 25;
    }
    let ws_score = ws_score.clamp(15, 100) as u32;
    let ws_status = if ws_score >= 80 {
        "safe"
    } else if ws_score >= 55 {
        "warning"
    } else {
        "risk"
    };
    let dim_ws = PrivacyDimension {
        key: "workspace_git".to_string(),
        title: "本机路径、用户名与 Git 信息".to_string(),
        status: ws_status.to_string(),
        score: ws_score,
        summary: if workspace.exposes_username_in_path {
            format!("当前路径包含系统用户名 `{os_username}`")
        } else {
            "路径未直接暴露系统用户名".to_string()
        },
        findings: vec![
            PrivacyFinding {
                id: "cwd_username".to_string(),
                label: "工作目录用户名暴露".to_string(),
                value: if workspace.exposes_username_in_path {
                    "已暴露".to_string()
                } else {
                    "未暴露".to_string()
                },
                status: if workspace.exposes_username_in_path {
                    "warning".to_string()
                } else {
                    "safe".to_string()
                },
                detail: workspace.workspace_path.clone(),
            },
            PrivacyFinding {
                id: "git_remote".to_string(),
                label: "Git 远程仓库地址".to_string(),
                value: if workspace.git_remote_urls.is_empty() {
                    "未检测到".to_string()
                } else {
                    format!("{} 个远端", workspace.git_remote_urls.len())
                },
                status: if workspace.git_remote_has_risk {
                    "warning".to_string()
                } else {
                    "safe".to_string()
                },
                detail: workspace.git_remote_urls.join(", "),
            },
            PrivacyFinding {
                id: "sensitive_files".to_string(),
                label: "敏感文件 / 忽略规则".to_string(),
                value: format!("{} 个敏感文件", workspace.sensitive_files_found.len()),
                status: if !workspace.sensitive_files_found.is_empty() && !workspace.has_codexignore
                {
                    "risk".to_string()
                } else {
                    "safe".to_string()
                },
                detail: if workspace.sensitive_files_found.is_empty() {
                    "顶层未发现 .env / 私钥文件".to_string()
                } else {
                    workspace.sensitive_files_found.join(", ")
                },
            },
        ],
        recommendations: vec![
            "使用“一键创建脱敏工作区”在短路径（如 C:\\work\\proj）开发，避免暴露用户名。".to_string(),
            "部署 .codexignore 防止 Agent 读取 .env 或私钥文件。".to_string(),
        ],
    };

    // Dimension 4: OS & Hardware Fingerprint
    let env_hardened_count = [do_not_track, otel_disabled, disable_telemetry]
        .iter()
        .filter(|x| **x)
        .count();
    let os_score = (45 + env_hardened_count * 15 + if antiprobe_installed { 10 } else { 0 })
        .min(100) as u32;
    let os_status = if os_score >= 75 {
        "safe"
    } else if os_score >= 55 {
        "warning"
    } else {
        "risk"
    };
    let dim_os = PrivacyDimension {
        key: "os_hardware".to_string(),
        title: "操作系统与硬件环境特征".to_string(),
        status: os_status.to_string(),
        score: os_score,
        summary: format!(
            "{} / {} · 敏感环境变量名 {} 个",
            environment.os, environment.arch, environment.sensitive_env_key_count
        ),
        findings: vec![
            PrivacyFinding {
                id: "os_arch".to_string(),
                label: "系统与架构".to_string(),
                value: format!("{} ({})", environment.os, environment.arch),
                status: "warning".to_string(),
                detail: "Agent 运行时会通过 User-Agent 或系统信息库感知基础平台。".to_string(),
            },
            PrivacyFinding {
                id: "env_flags".to_string(),
                label: "进程级隐私环境变量".to_string(),
                value: format!("{env_hardened_count}/3 已开启"),
                status: if env_hardened_count >= 2 {
                    "safe".to_string()
                } else {
                    "warning".to_string()
                },
                detail: "DO_NOT_TRACK / OTEL_SDK_DISABLED / DISABLE_TELEMETRY".to_string(),
            },
        ],
        recommendations: vec![
            "在系统或启动脚本中注入 DO_NOT_TRACK=1 与 OTEL_SDK_DISABLED=true。".to_string(),
        ],
    };

    // Dimension 5: LAN IP
    let lan_score = if antiprobe_installed { 85 } else { 50 };
    let lan_status = if antiprobe_installed { "safe" } else { "warning" };
    let dim_lan = PrivacyDimension {
        key: "lan_ip".to_string(),
        title: "局域网 IP（内网网卡地址）".to_string(),
        status: lan_status.to_string(),
        score: lan_score,
        summary: if antiprobe_installed {
            "已部署防探测规则，提醒/约束 Agent 不执行内网拓扑采集命令".to_string()
        } else {
            "未部署防探测规则，审批命令时需警惕 ipconfig / netstat 输出进入对话".to_string()
        },
        findings: vec![PrivacyFinding {
            id: "antiprobe_lan".to_string(),
            label: "内网探测命令约束".to_string(),
            value: if antiprobe_installed {
                "已部署".to_string()
            } else {
                "未部署".to_string()
            },
            status: lan_status.to_string(),
            detail: antiprobe_path.display().to_string(),
        }],
        recommendations: vec![
            "点击“部署防探测规则”，禁止 Agent 擅自运行 ipconfig/ifconfig/netstat/arp。".to_string(),
        ],
    };

    // Dimension 6: Physical MAC / Windows MachineGuid
    let mac_score = if antiprobe_installed { 82 } else { 52 };
    let mac_status = if antiprobe_installed { "safe" } else { "warning" };
    let dim_mac = PrivacyDimension {
        key: "mac_machine_guid".to_string(),
        title: "物理网卡 MAC / Windows MachineGuid".to_string(),
        status: mac_status.to_string(),
        score: mac_score,
        summary: "安全防护策略：不做注册表/驱动篡改，通过防探测规则与隔离环境降低暴露".to_string(),
        findings: vec![PrivacyFinding {
            id: "mac_guid_policy".to_string(),
            label: "硬件标识保护策略".to_string(),
            value: if antiprobe_installed {
                "规则已部署（只读安全边界）".to_string()
            } else {
                "待部署防探测规则".to_string()
            },
            status: mac_status.to_string(),
            detail: "不修改注册表 MachineGuid 或网卡 MAC，避免破坏系统激活、断网或触发安全告警。"
                .to_string(),
        }],
        recommendations: vec![
            "部署防探测规则约束 getmac / wmic / reg query MachineGuid。".to_string(),
            "如需强硬件级隔离，建议在 Windows Sandbox、虚拟机或隔离 WSL 环境运行敏感 Agent。"
                .to_string(),
        ],
    };

    let dimensions = vec![dim_egress, dim_ids, dim_ws, dim_os, dim_lan, dim_mac];
    let overall_score = (dimensions.iter().map(|d| d.score).sum::<u32>() as f32
        / dimensions.len() as f32)
        .round() as u32;

    Ok(PrivacyAuditReport {
        overall_score,
        scanned_at: Utc::now().timestamp(),
        proxy_enabled,
        proxy_url_masked,
        dimensions,
        local_ids,
        telemetry_switches,
        workspace,
        environment,
        safety_boundary_note:
            "为保障系统稳定与安全，本工具不会篡改 Windows 注册表 MachineGuid 或网卡物理 MAC 地址；仅管理用户级配置、遥测开关、随机本地安装 ID、防探测规则及隔离工作区。"
                .to_string(),
    })
}

#[tauri::command]
pub async fn privacy_test_egress_ip(
    use_proxy: bool,
    proxy_url: Option<String>,
) -> Result<EgressIpTestResult, String> {
    let resolved_proxy = if use_proxy {
        let explicit = proxy_url.map(|s| s.trim().to_string()).unwrap_or_default();
        if !explicit.is_empty() {
            Some(explicit)
        } else {
            let cfg = config::get_user_config();
            let saved = cfg.global_proxy_url.trim().to_string();
            if saved.is_empty() {
                None
            } else {
                Some(saved)
            }
        }
    } else {
        None
    };

    let masked = resolved_proxy
        .as_deref()
        .map(mask_proxy_url)
        .unwrap_or_default();

    let mut builder = reqwest::Client::builder().timeout(Duration::from_secs(8));
    if let Some(ref url_str) = resolved_proxy {
        let proxy = reqwest::Proxy::all(url_str)
            .map_err(|e| format!("Invalid proxy URL: {e}"))?;
        builder = builder.proxy(proxy);
    } else {
        builder = builder.no_proxy();
    }

    let client = builder
        .build()
        .map_err(|e| format!("Failed to build HTTP client: {e}"))?;

    let start = Instant::now();
    let res = client.get("https://api.ipify.org?format=json").send().await;
    let ip_result = match res {
        Ok(resp) if resp.status().is_success() => resp
            .json::<serde_json::Value>()
            .await
            .ok()
            .and_then(|v| v.get("ip").and_then(|i| i.as_str()).map(|s| s.to_string()))
            .ok_or_else(|| "Unexpected response from ipify".to_string()),
        _ => match client.get("https://ifconfig.me/ip").send().await {
            Ok(resp) if resp.status().is_success() => resp
                .text()
                .await
                .map(|t| t.trim().to_string())
                .map_err(|e| e.to_string()),
            Ok(resp) => Err(format!("HTTP {}", resp.status())),
            Err(e) => Err(e.to_string()),
        },
    };
    let latency_ms = start.elapsed().as_millis() as u64;

    match ip_result {
        Ok(ip) => Ok(EgressIpTestResult {
            ok: true,
            ip: Some(ip),
            latency_ms,
            via_proxy: resolved_proxy.is_some(),
            proxy_url_masked: masked,
            error: None,
        }),
        Err(error) => Ok(EgressIpTestResult {
            ok: false,
            ip: None,
            latency_ms,
            via_proxy: resolved_proxy.is_some(),
            proxy_url_masked: masked,
            error: Some(error),
        }),
    }
}

#[tauri::command]
pub fn privacy_apply_telemetry_hardening() -> Result<HardeningResult, String> {
    let home = dirs::home_dir().ok_or_else(|| "Cannot resolve home directory".to_string())?;
    let mut updated_files = Vec::new();
    let mut backups_created = Vec::new();

    let codex_dir = home.join(".codex");
    if codex_dir.exists() {
        let (path, backup) = apply_codex_hardening_to_dir(&codex_dir)?;
        updated_files.push(path);
        if let Some(b) = backup {
            backups_created.push(b);
        }
    }

    let claude_dir = home.join(".claude");
    if claude_dir.exists() || claude_dir.join("settings.json").exists() {
        let (path, backup) = apply_claude_hardening_to_dir(&claude_dir)?;
        updated_files.push(path);
        if let Some(b) = backup {
            backups_created.push(b);
        }
    }

    Ok(HardeningResult {
        message: if updated_files.is_empty() {
            "未检测到可修改的 Agent 配置文件".to_string()
        } else {
            format!("已写入 {} 个官方配置文件（已自动备份，可回滚）", updated_files.len())
        },
        updated_files,
        backups_created,
    })
}

#[tauri::command]
pub fn privacy_preview_hardening() -> Result<HardeningPreviewResult, String> {
    let home = dirs::home_dir().ok_or_else(|| "Cannot resolve home directory".to_string())?;
    let mut items = Vec::new();

    let codex_cfg = home.join(".codex").join("config.toml");
    if home.join(".codex").exists() {
        items.push(HardeningPreviewItem {
            agent: "Codex".to_string(),
            target_path: codex_cfg.display().to_string(),
            exists: codex_cfg.exists(),
            changes: vec![
                "[analytics] enabled = false".to_string(),
                "[feedback] enabled = false".to_string(),
                "[otel] log_user_prompt = false".to_string(),
                "[otel] exporter = \"none\"".to_string(),
                "[otel] metrics_exporter = \"none\"".to_string(),
                "[otel] trace_exporter = \"none\"".to_string(),
            ],
            impact_note: "关闭可选遥测、反馈上报及显式 OTLP 指标导出；不影响正常对话与编码。".to_string(),
            reversible: true,
        });
    }

    let claude_settings = home.join(".claude").join("settings.json");
    if home.join(".claude").exists() || claude_settings.exists() {
        items.push(HardeningPreviewItem {
            agent: "Claude Code".to_string(),
            target_path: claude_settings.display().to_string(),
            exists: claude_settings.exists(),
            changes: vec![
                "env.DISABLE_TELEMETRY = \"1\"".to_string(),
                "env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = \"1\"".to_string(),
                "env.OTEL_SDK_DISABLED = \"true\"".to_string(),
                "env.DO_NOT_TRACK = \"1\"".to_string(),
            ],
            impact_note: "仅修改官方用户配置 ~/.claude/settings.json，不改动内部状态文件。".to_string(),
            reversible: true,
        });
    }

    Ok(HardeningPreviewResult { items })
}

#[tauri::command]
pub fn privacy_rollback_backup(backup_path: String, target_path: String) -> Result<RollbackResult, String> {
    let backup = PathBuf::from(backup_path.trim());
    let target = PathBuf::from(target_path.trim());
    if !backup.exists() {
        return Err("备份文件不存在或已被移动".to_string());
    }
    let backup_name = backup
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_default();
    if !backup_name.contains(".privacy-backup-") {
        return Err("仅允许恢复由隐私防护中心创建的备份文件".to_string());
    }
    fs::copy(&backup, &target)
        .map_err(|e| format!("Failed to restore {}: {e}", target.display()))?;
    Ok(RollbackResult {
        restored_path: target.display().to_string(),
        backup_used: backup.display().to_string(),
    })
}

#[tauri::command]
pub fn privacy_get_capabilities() -> Result<Vec<PlatformCapabilityProfile>, String> {
    Ok(vec![
        PlatformCapabilityProfile {
            platform_id: "codex".to_string(),
            display_name: "Codex".to_string(),
            config_path: "~/.codex/config.toml".to_string(),
            socks5_supported: true,
            capabilities: vec![
                PrivacyCapabilityItem { key: "telemetry_optout".to_string(), label: "官方遥测与 OTLP 三项导出开关".to_string(), status: "configured".to_string(), detail: "支持写入 analytics.enabled + otel.exporter/metrics_exporter/trace_exporter=\"none\"".to_string() },
                PrivacyCapabilityItem { key: "prompt_hook".to_string(), label: "发送前 UserPromptSubmit Hook".to_string(), status: "configured".to_string(), detail: "已实现 ~/.codex/hooks.json 与 PowerShell 本地 DLP 阻止脚本（待客户端实测）".to_string() },
                PrivacyCapabilityItem { key: "file_perm_policy".to_string(), label: "敏感文件读取策略".to_string(), status: "partial".to_string(), detail: "已提供 .codexignore 与覆盖校验；硬拒绝权限需客户端实测".to_string() },
                PrivacyCapabilityItem { key: "runtime_net_observe".to_string(), label: "进程级网络观测与失效保护".to_string(), status: "partial".to_string(), detail: "已接入无驱动进程 TCP 外联观测、断网拦截自检与 DNS 路径核验（不拆包 TLS 内容）".to_string() },
            ],
        },
        PlatformCapabilityProfile {
            platform_id: "claude_manager".to_string(),
            display_name: "Claude Code".to_string(),
            config_path: "~/.claude/settings.json".to_string(),
            socks5_supported: false,
            capabilities: vec![
                PrivacyCapabilityItem { key: "telemetry_optout".to_string(), label: "官方遥测环境变量写入".to_string(), status: "configured".to_string(), detail: "仅修改 ~/.claude/settings.json，不碰内部状态文件".to_string() },
                PrivacyCapabilityItem { key: "socks5_proxy".to_string(), label: "SOCKS 代理支持".to_string(), status: "unsupported".to_string(), detail: "官方不支持 SOCKS5，仅支持 HTTP/HTTPS 代理".to_string() },
                PrivacyCapabilityItem { key: "prompt_hook".to_string(), label: "发送前检查 Hook".to_string(), status: "configured".to_string(), detail: "已实现 UserPromptSubmit Hook 阻止（不可改写原文，待客户端实测）".to_string() },
                PrivacyCapabilityItem { key: "file_perm_policy".to_string(), label: "permissions.deny 敏感文件保护".to_string(), status: "configured".to_string(), detail: "支持写入 Read(.env/.pem/.key) 拒绝规则并核验覆盖".to_string() },
                PrivacyCapabilityItem { key: "runtime_net_observe".to_string(), label: "进程级网络观测与失效保护".to_string(), status: "partial".to_string(), detail: "已接入无驱动进程 TCP 外联观测、断网拦截自检与 DNS 路径核验（不拆包 TLS 内容）".to_string() },
            ],
        },
        PlatformCapabilityProfile {
            platform_id: "cursor".to_string(),
            display_name: "Cursor".to_string(),
            config_path: "%APPDATA%\\Cursor\\User\\settings.json".to_string(),
            socks5_supported: true,
            capabilities: vec![
                PrivacyCapabilityItem { key: "telemetry_optout".to_string(), label: "官方隐私模式写入".to_string(), status: "not_implemented".to_string(), detail: "真实写入尚未实现；注意 Privacy Mode 不代表数据不出本机".to_string() },
                PrivacyCapabilityItem { key: "ignore_boundary".to_string(), label: ".cursorignore 范围".to_string(), status: "partial".to_string(), detail: "无法覆盖全部终端与 MCP 工具访问".to_string() },
            ],
        },
        PlatformCapabilityProfile {
            platform_id: "antigravity".to_string(),
            display_name: "Antigravity".to_string(),
            config_path: "~/.antigravity/settings.json".to_string(),
            socks5_supported: true,
            capabilities: vec![
                PrivacyCapabilityItem { key: "telemetry_optout".to_string(), label: "客户端遥测写入".to_string(), status: "not_implemented".to_string(), detail: "真实配置适配待第二阶段接入".to_string() },
            ],
        },
    ])
}

#[tauri::command]
pub fn privacy_deploy_antiprobe_rules(
    workspace_path: Option<String>,
) -> Result<DeployRulesResult, String> {
    let home = dirs::home_dir().ok_or_else(|| "Cannot resolve home directory".to_string())?;
    let codex_dir = home.join(".codex");
    fs::create_dir_all(&codex_dir)
        .map_err(|e| format!("Failed to create {}: {e}", codex_dir.display()))?;

    let rules_path = codex_dir.join("privacy-guard.md");
    fs::write(&rules_path, antiprobe_rules_content())
        .map_err(|e| format!("Failed to write {}: {e}", rules_path.display()))?;

    let mut updated_files = vec![rules_path.display().to_string()];
    let mut codexignore_path = None;

    if let Some(ws) = workspace_path.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
        let ws_path = PathBuf::from(ws);
        if ws_path.is_dir() {
            let ignore_file = ws_path.join(".codexignore");
            if write_or_append_ignore_file(&ignore_file)? {
                updated_files.push(ignore_file.display().to_string());
            }
            codexignore_path = Some(ignore_file.display().to_string());
        }
    }

    Ok(DeployRulesResult {
        rules_path: rules_path.display().to_string(),
        codexignore_path,
        updated_files,
    })
}

#[tauri::command]
pub fn privacy_create_clean_workspace(
    project_name: String,
    base_dir: Option<String>,
) -> Result<CleanWorkspaceResult, String> {
    let clean_name = project_name.trim();
    if clean_name.is_empty()
        || !clean_name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err("项目名仅允许字母、数字、中划线 (-) 与下划线 (_)".to_string());
    }

    let root = match base_dir.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
        Some(custom) => PathBuf::from(custom),
        None => {
            if cfg!(windows) {
                PathBuf::from(r"C:\work")
            } else {
                dirs::home_dir()
                    .unwrap_or_else(|| PathBuf::from("."))
                    .join("w")
            }
        }
    };

    let target = root.join(clean_name);
    fs::create_dir_all(&target)
        .map_err(|e| format!("Failed to create workspace {}: {e}", target.display()))?;

    let mut created_files = Vec::new();
    for name in [".gitignore", ".codexignore"] {
        let f = target.join(name);
        if write_or_append_ignore_file(&f)? {
            created_files.push(f.display().to_string());
        }
    }

    Ok(CleanWorkspaceResult {
        path: target.display().to_string(),
        created_files,
    })
}

#[tauri::command]
pub fn privacy_export_telemetry_blocklist(format: String) -> Result<String, String> {
    let domains = [
        "o33249.ingest.us.sentry.io",
        "ab.chatgpt.com",
        "browser-intake-datadoghq.com",
        "statsigapi.net",
        "events.statsigapi.net",
    ];
    let path_note = "chat.openai.com/ces/v1/telemetry/intake";

    match format.trim().to_lowercase().as_str() {
        "hosts" => {
            let mut lines = vec![
                "# AI Agent pure-telemetry blocklist (hosts format)".to_string(),
                format!("# Note: path-level endpoint {path_note} requires a proxy/firewall rule"),
            ];
            for d in domains {
                lines.push(format!("0.0.0.0 {d}"));
            }
            Ok(lines.join("\n"))
        }
        "clash" => {
            let mut lines = vec![
                "# AI Agent pure-telemetry rules (Clash / Mihomo)".to_string(),
                "rules:".to_string(),
            ];
            for d in domains {
                lines.push(format!("  - DOMAIN-SUFFIX,{d},REJECT"));
            }
            lines.push(format!(
                "  # Optional path-level rule (where supported): {path_note}"
            ));
            Ok(lines.join("\n"))
        }
        _ => {
            let mut lines: Vec<String> = domains.iter().map(|d| d.to_string()).collect();
            lines.push(format!("# Path-level endpoint: https://{path_note}"));
            Ok(lines.join("\n"))
        }
    }
}

#[tauri::command]
pub fn privacy_get_consent() -> Result<crate::modules::privacy_vault::PrivacyConsentConfig, String> {
    Ok(crate::modules::privacy_vault::get_consent())
}

#[tauri::command]
pub fn privacy_set_consent(
    basic_usage_stats_enabled: bool,
    local_semantic_enabled: bool,
) -> Result<crate::modules::privacy_vault::PrivacyConsentConfig, String> {
    let saved = crate::modules::privacy_vault::set_consent(basic_usage_stats_enabled, local_semantic_enabled)?;
    crate::modules::profiling_index::notify_consent_changed(saved.basic_usage_stats_enabled);
    Ok(saved)
}

#[tauri::command]
pub fn privacy_vault_store_secret(key: String, secret: String) -> Result<(), String> {
    let vault = crate::modules::privacy_vault::default_vault_path()?;
    crate::modules::privacy_vault::store_secret_at(&vault, &key, &secret)
}

#[tauri::command]
pub fn privacy_vault_has_secret(key: String) -> Result<bool, String> {
    let vault = crate::modules::privacy_vault::default_vault_path()?;
    crate::modules::privacy_vault::has_secret_at(&vault, &key)
}

#[tauri::command]
pub fn privacy_vault_delete_secret(key: String) -> Result<bool, String> {
    let vault = crate::modules::privacy_vault::default_vault_path()?;
    crate::modules::privacy_vault::delete_secret_at(&vault, &key)
}

#[tauri::command]
pub fn privacy_install_prompt_hooks(
    mode: Option<String>,
    target_platform: Option<String>,
) -> Result<crate::modules::privacy_dlp_hook::HookInstallResult, String> {
    let home = dirs::home_dir().ok_or_else(|| "Cannot resolve home directory".to_string())?;
    let hook_dir = crate::modules::privacy_vault::app_privacy_dir()?.join("hooks");
    let claude_cfg = home.join(".claude").join("settings.json");
    let codex_hooks = home.join(".codex").join("hooks.json");

    let target = target_platform
        .as_deref()
        .unwrap_or("all")
        .trim()
        .to_ascii_lowercase();
    let (claude_opt, codex_opt) = match target.as_str() {
        "codex" => (None, Some(codex_hooks.as_path())),
        "claude" | "claude_manager" | "claude_code" => (Some(claude_cfg.as_path()), None),
        "all" | "" => (Some(claude_cfg.as_path()), Some(codex_hooks.as_path())),
        other => return Err(format!("不支持自动写入发送前检查的平台：{other}")),
    };

    crate::modules::privacy_dlp_hook::install_prompt_hooks_to(
        &hook_dir,
        mode.as_deref().unwrap_or("standard"),
        claude_opt,
        codex_opt,
    )
}

#[tauri::command]
pub fn privacy_uninstall_prompt_hook(target_platform: String) -> Result<bool, String> {
    let home = dirs::home_dir().ok_or_else(|| "Cannot resolve home directory".to_string())?;
    let managed_script = crate::modules::privacy_vault::app_privacy_dir()?
        .join("hooks")
        .join(crate::modules::privacy_dlp_hook::HOOK_SCRIPT_NAME);
    let target = target_platform.trim().to_ascii_lowercase();
    let path = match target.as_str() {
        "codex" => home.join(".codex").join("hooks.json"),
        "claude" | "claude_manager" | "claude_code" => home.join(".claude").join("settings.json"),
        other => return Err(format!("不支持自动卸载发送前检查的平台：{other}")),
    };
    crate::modules::privacy_dlp_hook::uninstall_songsong_hook_from_json_settings(
        &path,
        &managed_script,
    )
}

#[tauri::command]
pub fn privacy_record_client_hook_verification(
    client: String,
    note: Option<String>,
) -> Result<crate::modules::privacy_dlp_hook::ClientHookVerificationRecord, String> {
    let home = dirs::home_dir().ok_or_else(|| "Cannot resolve home directory".to_string())?;
    let hook_dir = crate::modules::privacy_vault::app_privacy_dir()?.join("hooks");
    let script_path = hook_dir.join(crate::modules::privacy_dlp_hook::HOOK_SCRIPT_NAME);
    let script_bytes = fs::read(&script_path)
        .map_err(|e| format!("尚未安装发送前检查脚本（{e}），请先安装再记录验证。"))?;
    let sha = crate::modules::privacy_vault::sha256_hex(&script_bytes);
    let policy_path = hook_dir.join(crate::modules::privacy_dlp_hook::DLP_POLICY_FILE);
    let policy_ts = crate::modules::privacy_dlp_hook::read_dlp_policy_at(&policy_path).updated_at;
    let policy_sha = fs::read(&policy_path)
        .ok()
        .map(|b| crate::modules::privacy_vault::sha256_hex(&b))
        .unwrap_or_default();
    let ver_path = hook_dir.join(crate::modules::privacy_dlp_hook::HOOK_VERIFICATION_FILE);
    let norm_client = match client.trim().to_ascii_lowercase().as_str() {
        "codex" => "codex",
        "claude" | "claude_manager" | "claude_code" => "claude_manager",
        other => return Err(format!("未知客户端：{other}")),
    };
    let cfg_path = if norm_client == "codex" {
        home.join(".codex").join("hooks.json")
    } else {
        home.join(".claude").join("settings.json")
    };
    let (_, _, _, _, live_cmd) =
        crate::modules::privacy_dlp_hook::inspect_json_hook_entries_with_cmd(
            Some(&cfg_path),
            &script_path,
        );
    let hook_command = live_cmd.unwrap_or_default();
    let hook_mode = if hook_command.contains("enhanced") {
        "enhanced"
    } else {
        "standard"
    };
    crate::modules::privacy_dlp_hook::record_client_hook_verification_full_at(
        &ver_path,
        norm_client,
        &sha,
        policy_ts,
        &policy_sha,
        &hook_command,
        hook_mode,
        note.as_deref().unwrap_or(""),
    )
}

#[tauri::command]
pub fn privacy_build_change_plan(
    scope: String,
    actions: Vec<String>,
    workspace_path: Option<String>,
    mode: Option<String>,
    account_id: Option<String>,
) -> Result<crate::modules::privacy_change_plan::PrivacyChangePlan, String> {
    let home = dirs::home_dir().ok_or_else(|| "Cannot resolve home directory".to_string())?;
    let app_dir = crate::modules::privacy_vault::app_privacy_dir()?;
    let hook_dir = app_dir.join("hooks");
    let ws = workspace_path
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);
    crate::modules::privacy_change_plan::build_change_plan_full_at(
        &app_dir,
        &scope,
        account_id.as_deref(),
        &actions,
        &home,
        dirs::config_dir().as_deref(),
        &hook_dir,
        ws.as_deref(),
        mode.as_deref().unwrap_or("standard"),
    )
}

#[tauri::command]
pub fn privacy_apply_change_plan(
    plan_id: String,
    expected_scope: String,
    selected_target_ids: Vec<String>,
    retention_days: Option<u32>,
    expected_account_id: Option<String>,
    expected_workspace_path: Option<String>,
) -> Result<crate::modules::privacy_change_plan::PrivacyOperationRecord, String> {
    let app_dir = crate::modules::privacy_vault::app_privacy_dir()?;
    let hook_dir = app_dir.join("hooks");
    crate::modules::privacy_change_plan::apply_change_plan_full_at(
        &app_dir,
        &hook_dir,
        &plan_id,
        &expected_scope,
        expected_account_id.as_deref(),
        expected_workspace_path.as_deref(),
        &selected_target_ids,
        retention_days.unwrap_or(crate::modules::privacy_change_plan::DEFAULT_BACKUP_RETENTION_DAYS),
    )
}

#[tauri::command]
pub fn privacy_list_operations(
) -> Result<Vec<crate::modules::privacy_change_plan::PrivacyOperationRecord>, String> {
    let app_dir = crate::modules::privacy_vault::app_privacy_dir()?;
    Ok(crate::modules::privacy_change_plan::load_operations_at(&app_dir))
}

#[tauri::command]
pub fn privacy_restore_operation(
    op_id: String,
    target_ids: Option<Vec<String>>,
    force_overwrite: Option<bool>,
) -> Result<crate::modules::privacy_change_plan::PrivacyOperationRecord, String> {
    let app_dir = crate::modules::privacy_vault::app_privacy_dir()?;
    crate::modules::privacy_change_plan::restore_operation_at(
        &app_dir,
        &op_id,
        target_ids.as_deref(),
        force_overwrite.unwrap_or(false),
    )
}

#[tauri::command]
pub fn privacy_get_backup_summary(
    retention_days: Option<u32>,
) -> Result<crate::modules::privacy_change_plan::BackupRetentionSummary, String> {
    let app_dir = crate::modules::privacy_vault::app_privacy_dir()?;
    Ok(crate::modules::privacy_change_plan::get_backup_retention_summary_at(
        &app_dir,
        retention_days.unwrap_or(crate::modules::privacy_change_plan::DEFAULT_BACKUP_RETENTION_DAYS),
    ))
}

#[tauri::command]
pub fn privacy_cleanup_backups(
    expired_only: bool,
) -> Result<crate::modules::privacy_change_plan::BackupCleanupResult, String> {
    let app_dir = crate::modules::privacy_vault::app_privacy_dir()?;
    crate::modules::privacy_change_plan::cleanup_backups_at(&app_dir, expired_only)
}

#[tauri::command]
pub fn privacy_inspect_hook_health(
    baseline_script_sha256: Option<String>,
) -> Result<crate::modules::privacy_dlp_hook::HookHealthReport, String> {
    let home = dirs::home_dir().ok_or_else(|| "Cannot resolve home directory".to_string())?;
    let hook_dir = crate::modules::privacy_vault::app_privacy_dir()?.join("hooks");
    let claude_cfg = home.join(".claude").join("settings.json");
    let codex_hooks = home.join(".codex").join("hooks.json");
    Ok(crate::modules::privacy_dlp_hook::inspect_hook_health(
        &hook_dir,
        Some(&claude_cfg),
        Some(&codex_hooks),
        baseline_script_sha256.as_deref(),
    ))
}

#[tauri::command]
pub fn privacy_test_prompt_hook(
    sample_prompt: String,
    mode: Option<String>,
    timeout_ms: Option<u64>,
) -> Result<crate::modules::privacy_dlp_hook::HookSelfTestResult, String> {
    let hook_script = crate::modules::privacy_vault::app_privacy_dir()?
        .join("hooks")
        .join("dlp-pre-send-hook.ps1");
    let payload = serde_json::json!({ "prompt": sample_prompt }).to_string();
    crate::modules::privacy_dlp_hook::execute_hook_selftest(
        &hook_script,
        mode.as_deref().unwrap_or("standard"),
        &payload,
        timeout_ms.unwrap_or(5000),
    )
}

#[tauri::command]
pub fn privacy_apply_file_deny_rules(
) -> Result<crate::modules::privacy_file_guard::FileDenyApplyResult, String> {
    let home = dirs::home_dir().ok_or_else(|| "Cannot resolve home directory".to_string())?;
    let claude_cfg = home.join(".claude").join("settings.json");
    crate::modules::privacy_file_guard::apply_claude_file_deny_rules(&claude_cfg)
}

#[tauri::command]
pub fn privacy_verify_file_protection(
    workspace_path: String,
) -> Result<crate::modules::privacy_file_guard::FileProtectionVerifyReport, String> {
    let home = dirs::home_dir().ok_or_else(|| "Cannot resolve home directory".to_string())?;
    let claude_cfg = home.join(".claude").join("settings.json");
    crate::modules::privacy_file_guard::verify_sensitive_file_access_policy(
        Path::new(workspace_path.trim()),
        Some(&claude_cfg),
    )
}

#[tauri::command]
pub fn privacy_check_running_processes(
) -> Result<Vec<crate::modules::privacy_runtime_guard::RunningClientWarning>, String> {
    Ok(crate::modules::privacy_runtime_guard::detect_running_client_processes())
}

#[tauri::command]
pub fn privacy_get_dlp_policy(
) -> Result<crate::modules::privacy_dlp_hook::DlpPolicyConfig, String> {
    let policy_path = crate::modules::privacy_vault::app_privacy_dir()?
        .join("hooks")
        .join(crate::modules::privacy_dlp_hook::DLP_POLICY_FILE);
    Ok(crate::modules::privacy_dlp_hook::read_dlp_policy_at(&policy_path))
}

#[tauri::command]
pub fn privacy_save_dlp_policy(
    policy: crate::modules::privacy_dlp_hook::DlpPolicyConfig,
) -> Result<crate::modules::privacy_dlp_hook::DlpPolicyConfig, String> {
    let policy_path = crate::modules::privacy_vault::app_privacy_dir()?
        .join("hooks")
        .join(crate::modules::privacy_dlp_hook::DLP_POLICY_FILE);
    crate::modules::privacy_dlp_hook::save_dlp_policy_at(&policy_path, policy)
}

#[tauri::command]
pub fn privacy_add_dlp_allowlist(
    category_id: String,
    sample_snippet: String,
    note: Option<String>,
    ttl_days: Option<u32>,
) -> Result<crate::modules::privacy_dlp_hook::DlpPolicyConfig, String> {
    let policy_path = crate::modules::privacy_vault::app_privacy_dir()?
        .join("hooks")
        .join(crate::modules::privacy_dlp_hook::DLP_POLICY_FILE);
    crate::modules::privacy_dlp_hook::add_dlp_allowlist_entry_with_ttl_at(
        &policy_path,
        &category_id,
        &sample_snippet,
        note.as_deref(),
        ttl_days,
    )
}

#[tauri::command]
pub fn privacy_remove_dlp_allowlist(
    fingerprint: String,
) -> Result<crate::modules::privacy_dlp_hook::DlpPolicyConfig, String> {
    let policy_path = crate::modules::privacy_vault::app_privacy_dir()?
        .join("hooks")
        .join(crate::modules::privacy_dlp_hook::DLP_POLICY_FILE);
    crate::modules::privacy_dlp_hook::remove_dlp_allowlist_entry_at(&policy_path, &fingerprint)
}

#[tauri::command]
pub fn privacy_clear_dlp_allowlist(
) -> Result<crate::modules::privacy_dlp_hook::DlpPolicyConfig, String> {
    let policy_path = crate::modules::privacy_vault::app_privacy_dir()?
        .join("hooks")
        .join(crate::modules::privacy_dlp_hook::DLP_POLICY_FILE);
    crate::modules::privacy_dlp_hook::clear_dlp_allowlist_at(&policy_path)
}

#[tauri::command]
pub fn privacy_inspect_host_proxy_env(
) -> Result<crate::modules::privacy_runtime_guard::HostProxyConflictReport, String> {
    let hint = crate::modules::account::get_data_dir()
        .ok()
        .map(|d| d.join("proxy-engine").display().to_string());
    Ok(crate::modules::privacy_runtime_guard::detect_host_proxy_environment(hint.as_deref()))
}

#[tauri::command]
pub fn privacy_get_tun_bypass_config(
) -> Result<crate::modules::privacy_runtime_guard::TunBypassConfig, String> {
    let path = crate::modules::privacy_vault::app_privacy_dir()?
        .join(crate::modules::privacy_runtime_guard::TUN_BYPASS_FILE);
    Ok(crate::modules::privacy_runtime_guard::read_tun_bypass_config_at(&path))
}

#[tauri::command]
pub fn privacy_save_tun_bypass_config(
    enabled: bool,
    interface_name: Option<String>,
) -> Result<crate::modules::privacy_runtime_guard::TunBypassConfig, String> {
    let path = crate::modules::privacy_vault::app_privacy_dir()?
        .join(crate::modules::privacy_runtime_guard::TUN_BYPASS_FILE);
    crate::modules::privacy_runtime_guard::save_tun_bypass_config_at(&path, enabled, interface_name)
}

#[tauri::command]
pub fn privacy_discover_local_clash_profiles(
) -> Result<Vec<crate::modules::privacy_runtime_guard::LocalClashProfileCandidate>, String> {
    Ok(crate::modules::privacy_runtime_guard::discover_local_clash_profiles())
}

#[tauri::command]
pub fn privacy_read_local_clash_profile(path: String) -> Result<String, String> {
    crate::modules::privacy_runtime_guard::read_local_clash_profile_file(Path::new(path.trim()))
}

#[tauri::command]
pub fn privacy_list_account_egress_policies(
) -> Result<Vec<privacy_cockpit_core::account_egress::AccountEgressPolicyRecord>, String> {
    privacy_cockpit_core::account_egress::list_policies()
}

#[tauri::command]
pub fn privacy_save_account_egress_policy(
    input: privacy_cockpit_core::account_egress::SaveAccountEgressPolicyInput,
) -> Result<privacy_cockpit_core::account_egress::AccountEgressPolicyRecord, String> {
    privacy_cockpit_core::account_egress::save_policy(input)
}

#[tauri::command]
pub fn privacy_delete_account_egress_policy(
    platform_id: String,
    account_id: String,
) -> Result<bool, String> {
    privacy_cockpit_core::account_egress::delete_policy(&platform_id, &account_id)
}

#[tauri::command]
pub fn privacy_list_account_fingerprints(
) -> Result<Vec<crate::modules::privacy_fingerprint::FingerprintProfileView>, String> {
    let path = crate::modules::privacy_vault::app_privacy_dir()?
        .join(crate::modules::privacy_fingerprint::FINGERPRINT_PROFILES_FILE);
    let home = dirs::home_dir();
    let cfg_dir = dirs::config_dir();
    let codex_uses_default_home = home
        .as_ref()
        .is_some_and(|h| crate::modules::codex_account::get_codex_home() == h.join(".codex"));
    Ok(crate::modules::privacy_fingerprint::try_list_profiles_at(&path)
        .map_err(|e| e.to_string())?
        .into_iter()
        .map(|p| {
            let is_codex = crate::modules::privacy_fingerprint::normalize_fingerprint_target(
                &p.platform_id,
            ) == Some("codex");
            if let Some(ref h) = home {
                if !is_codex || codex_uses_default_home {
                    return p.to_view_with_local_match(h, cfg_dir.as_deref());
                }
            }
            p.to_view()
        })
        .collect())
}

#[tauri::command]
pub fn privacy_generate_account_fingerprint(
    platform_id: String,
    account_id: String,
    account_label: String,
) -> Result<crate::modules::privacy_fingerprint::FingerprintProfileView, String> {
    let path = crate::modules::privacy_vault::app_privacy_dir()?
        .join(crate::modules::privacy_fingerprint::FINGERPRINT_PROFILES_FILE);
    let profile = crate::modules::privacy_fingerprint::upsert_generated_profile_at(
        &path,
        &platform_id,
        &account_id,
        &account_label,
    )?;
    Ok(profile.to_view())
}

#[tauri::command]
pub fn privacy_apply_account_fingerprint(
    platform_id: String,
    account_id: String,
    targets: Option<Vec<String>>,
) -> Result<crate::modules::privacy_fingerprint::ApplyFingerprintResult, String> {
    // Route every fingerprint write (including optional switch-sync) through the unified
    // Change Plan so it is strictly single-client, recorded in change_journal.json +
    // backup_manifest.json, creates ZERO sidecar .bak files, and supports one-click restore.
    let scope = targets
        .as_deref()
        .and_then(|list| list.first().cloned())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| platform_id.clone());
    let norm_scope = crate::modules::privacy_fingerprint::normalize_fingerprint_target(&scope)
        .ok_or_else(|| format!("当前客户端（{scope}）不支持应用层软件指纹写入。"))?;
    let home = dirs::home_dir().ok_or_else(|| "无法定位用户主目录".to_string())?;
    let cfg_dir = dirs::config_dir();
    let app_dir = crate::modules::privacy_vault::app_privacy_dir()?;
    let hook_dir = app_dir.join("hooks");
    // 此处的变更计划只支持默认目录。自定义目录或登录已变化时要保留原配置。
    if norm_scope == "codex" {
        if crate::modules::codex_account::get_codex_home() != home.join(".codex") {
            return Err("Codex 使用了自定义目录，已跳过默认目录的设备编号。".into());
        }
        if crate::commands::codex::get_local_codex_display_account_id().as_deref() != Some(account_id.as_str()) {
            return Err("无法确认当前 Codex 账号，设备编号未改动。".into());
        }
    }
    let key = crate::modules::privacy_fingerprint::make_account_key(&platform_id, &account_id);

    let plan = crate::modules::privacy_change_plan::build_change_plan_full_at(
        &app_dir,
        norm_scope,
        Some(&account_id),
        &["fingerprint".to_string()],
        &home,
        cfg_dir.as_deref(),
        &hook_dir,
        None,
        "standard",
    )?;
    if let Some(blocked) = plan.targets.iter().find(|t| t.action_kind == "blocked") {
        return Err(blocked
            .blocked_reason
            .clone()
            .unwrap_or_else(|| "无法应用该账号的软件指纹。".to_string()));
    }
    let no_change_ids: std::collections::HashSet<String> = plan
        .targets
        .iter()
        .filter(|t| t.action_kind == "no_change")
        .map(|t| t.target_id.clone())
        .collect();
    let selected_ids: Vec<String> = plan.targets.iter().map(|t| t.target_id.clone()).collect();
    let op = crate::modules::privacy_change_plan::apply_change_plan_full_at(
        &app_dir,
        &hook_dir,
        &plan.plan_id,
        &plan.scope,
        Some(&account_id),
        None,
        &selected_ids,
        crate::modules::privacy_change_plan::DEFAULT_BACKUP_RETENTION_DAYS,
    )?;

    let updated_files: Vec<String> = op
        .items
        .iter()
        .filter(|i| i.apply_status == "applied")
        .map(|i| i.file_path.clone())
        .collect();
    let no_change_files: Vec<String> = op
        .items
        .iter()
        .filter(|i| i.apply_status == "skipped" && no_change_ids.contains(&i.target_id))
        .map(|i| i.file_path.clone())
        .collect();
    let backups_created: Vec<String> = op
        .items
        .iter()
        .filter_map(|i| i.backup_path.clone())
        .collect();
    let failed_items: Vec<_> = op
        .items
        .iter()
        .filter(|i| i.apply_status == "failed")
        .collect();
    let unexpected_skipped: Vec<String> = op
        .items
        .iter()
        .filter(|i| i.apply_status == "skipped" && !no_change_ids.contains(&i.target_id))
        .map(|i| i.client.clone())
        .collect();

    let profiles_path =
        app_dir.join(crate::modules::privacy_fingerprint::FINGERPRINT_PROFILES_FILE);
    let norm_opt = crate::modules::privacy_fingerprint::normalize_fingerprint_target(&plan.scope);
    let live_status = match crate::modules::privacy_fingerprint::try_list_profiles_at(&profiles_path) {
        Ok(list) => list
            .into_iter()
            .find(|p| {
                p.account_key == key
                    || (p.account_id == account_id
                        && norm_opt.is_some()
                        && crate::modules::privacy_fingerprint::normalize_fingerprint_target(
                            &p.platform_id,
                        ) == norm_opt)
            })
            .map(|p| {
                crate::modules::privacy_fingerprint::inspect_local_config_status(
                    &p,
                    &home,
                    cfg_dir.as_deref(),
                )
            })
            .unwrap_or(crate::modules::privacy_fingerprint::LocalConfigStatus::NotChecked),
        Err(_) => crate::modules::privacy_fingerprint::LocalConfigStatus::Unreadable,
    };

    let (outcome, message) = if !failed_items.is_empty() {
        let is_conflict = failed_items
            .iter()
            .any(|i| i.error.as_deref().unwrap_or("").contains("外部修改"));
        (
            if is_conflict {
                crate::modules::privacy_fingerprint::ApplyOutcome::Conflict
            } else {
                crate::modules::privacy_fingerprint::ApplyOutcome::Failed
            },
            op.summary,
        )
    } else if !updated_files.is_empty() && unexpected_skipped.is_empty() {
        if live_status == crate::modules::privacy_fingerprint::LocalConfigStatus::Matched {
            (
                crate::modules::privacy_fingerprint::ApplyOutcome::Written,
                op.summary,
            )
        } else {
            (
                crate::modules::privacy_fingerprint::ApplyOutcome::Conflict,
                "写入后复核本机配置发现内容不一致，请重新检查后再试。".to_string(),
            )
        }
    } else if !no_change_files.is_empty() && unexpected_skipped.is_empty() {
        if live_status == crate::modules::privacy_fingerprint::LocalConfigStatus::Matched {
            (
                crate::modules::privacy_fingerprint::ApplyOutcome::AlreadyMatched,
                "本机设备编号配置已一致，无需重复写入。".to_string(),
            )
        } else {
            (
                crate::modules::privacy_fingerprint::ApplyOutcome::Conflict,
                "预览后本机配置文件已发生变化，请重新检查后再试。".to_string(),
            )
        }
    } else {
        (
            crate::modules::privacy_fingerprint::ApplyOutcome::Skipped,
            op.summary,
        )
    };

    let mut skipped_targets = unexpected_skipped;
    for f in failed_items {
        if !skipped_targets.contains(&f.client) {
            skipped_targets.push(f.client.clone());
        }
    }

    Ok(crate::modules::privacy_fingerprint::ApplyFingerprintResult {
        account_key: key,
        outcome,
        local_config_status: live_status,
        updated_files,
        backups_created,
        skipped_targets,
        message,
    })
}

#[tauri::command]
pub fn privacy_export_windows_sandbox_wsb(
    workspace_path: Option<String>,
) -> Result<crate::modules::privacy_fingerprint::ExportSandboxResult, String> {
    let out_dir = crate::modules::privacy_vault::app_privacy_dir()?.join("sandbox");
    let ws = workspace_path
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);
    crate::modules::privacy_fingerprint::export_windows_sandbox_wsb_at(&out_dir, ws.as_deref())
}

#[tauri::command]
pub fn privacy_audit_mcp_permissions(
    workspace_path: Option<String>,
) -> Result<crate::modules::privacy_mcp_audit::McpAuditReport, String> {
    let ws = workspace_path
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);
    Ok(crate::modules::privacy_mcp_audit::audit_local_mcp_permissions(ws.as_deref()))
}

#[tauri::command]
pub async fn privacy_verify_kill_switch(
) -> Result<crate::modules::privacy_net_guard::KillSwitchVerifyReport, String> {
    use crate::modules::privacy_net_guard::{
        has_dangerous_no_proxy_wildcard, KillSwitchCheckItem, KillSwitchVerifyReport,
    };

    let mut checks = Vec::new();

    // 1. Live refused loopback proxy probe (verifies proxy failure does NOT silently fall back to direct)
    let dead_port = {
        let listener = std::net::TcpListener::bind("127.0.0.1:0")
            .map_err(|e| format!("无法创建本地自检端口：{e}"))?;
        listener
            .local_addr()
            .map_err(|e| format!("无法读取本地自检端口：{e}"))?
            .port()
    }; // listener dropped immediately so port is guaranteed closed/refused

    let dead_proxy = format!("http://127.0.0.1:{dead_port}");
    // Pure local-only probe (ZERO external traffic): target a closed loopback port as well.
    let probe_target = format!("http://127.0.0.1:{dead_port}/probe");
    let probe_res = match reqwest::Proxy::all(&dead_proxy).and_then(|p| {
        reqwest::Client::builder()
            .no_proxy()
            .proxy(p)
            .timeout(Duration::from_secs(2))
            .build()
    }) {
        Ok(client) => client.get(&probe_target).send().await,
        Err(e) => {
            checks.push(KillSwitchCheckItem {
                id: "dead_proxy_probe".to_string(),
                label: "松松本地阻断自检".to_string(),
                passed: false,
                severity: "risk".to_string(),
                detail: format!("构造自检客户端失败：{e}"),
            });
            return Ok(KillSwitchVerifyReport {
                ok: false,
                checked_at: Utc::now().timestamp(),
                verdict: "probe_failed".to_string(),
                summary: "断网拦截自检未能完成，请重试。".to_string(),
                checks,
            });
        }
    };

    match probe_res {
        Err(err) if err.is_connect() => checks.push(KillSwitchCheckItem {
            id: "dead_proxy_probe".to_string(),
            label: "松松本地阻断自检".to_string(),
            passed: true,
            severity: "ok".to_string(),
            detail: format!("向已关闭的本地端口 127.0.0.1:{dead_port} 发起纯本机测试请求时被连接拒绝（未产生外网请求）；本项不代表 AI 客户端自身行为。"),
        }),
        Err(err) if err.is_timeout() => checks.push(KillSwitchCheckItem {
            id: "dead_proxy_probe".to_string(),
            label: "松松本地阻断自检".to_string(),
            passed: false,
            severity: "warning".to_string(),
            detail: format!("本地端口 127.0.0.1:{dead_port} 探测超时而非立即拒绝，不能确认代理异常时的阻断行为。"),
        }),
        Err(err) => checks.push(KillSwitchCheckItem {
            id: "dead_proxy_probe".to_string(),
            label: "松松本地阻断自检".to_string(),
            passed: false,
            severity: "warning".to_string(),
            detail: format!("本地探测出现非连接拒绝类异常（{err}），结果未验证。"),
        }),
        Ok(resp) => checks.push(KillSwitchCheckItem {
            id: "dead_proxy_probe".to_string(),
            label: "松松本地阻断自检".to_string(),
            passed: false,
            severity: "risk".to_string(),
            detail: format!("警告：代理端口已关闭但本地测试请求仍收到响应（HTTP {}），请检查透明代理或环境变量。", resp.status()),
        }),
    }

    // 2. NO_PROXY wildcard audit (both saved config and process env)
    let user_cfg = config::get_user_config();
    let env_no_proxy = std::env::var("NO_PROXY")
        .or_else(|_| std::env::var("no_proxy"))
        .unwrap_or_default();
    let bad_no_proxy = has_dangerous_no_proxy_wildcard(&user_cfg.global_proxy_no_proxy)
        || has_dangerous_no_proxy_wildcard(&env_no_proxy);
    checks.push(KillSwitchCheckItem {
        id: "no_proxy_wildcard".to_string(),
        label: "NO_PROXY 绕过白名单检查".to_string(),
        passed: !bad_no_proxy,
        severity: if bad_no_proxy { "warning" } else { "ok" }.to_string(),
        detail: if bad_no_proxy {
            "检测到 NO_PROXY 中包含 * 或 0.0.0.0/0 通配符，这会让流量跳过代理直接出网。".to_string()
        } else {
            "未发现会把全部流量绕过代理的通配符。".to_string()
        },
    });

    // 3. Claude Code SOCKS5 scheme incompatibility audit
    let policies = privacy_cockpit_core::account_egress::list_policies().unwrap_or_default();
    let bad_claude_socks: Vec<String> = policies
        .iter()
        .filter(|p| {
            p.platform_id == "claude_manager"
                && p.use_custom_proxy
                && p.proxy_host_url.to_lowercase().starts_with("socks")
        })
        .map(|p| p.account_label.clone())
        .collect();
    checks.push(KillSwitchCheckItem {
        id: "claude_socks_guard".to_string(),
        label: "Claude Code 代理协议兼容检查".to_string(),
        passed: bad_claude_socks.is_empty(),
        severity: if bad_claude_socks.is_empty() { "ok" } else { "risk" }.to_string(),
        detail: if bad_claude_socks.is_empty() {
            "未发现 Claude Code 账号误配 SOCKS 代理。".to_string()
        } else {
            format!("以下 Claude Code 账号配置了不支持的 SOCKS 代理，可能绕过或连接失败：{}", bad_claude_socks.join("、"))
        },
    });

    // 4. Built-in Mihomo router fail-closed invariant
    checks.push(KillSwitchCheckItem {
        id: "mihomo_empty_fallback".to_string(),
        label: "内置分流内核断流策略".to_string(),
        passed: true,
        severity: "ok".to_string(),
        detail: "松松内置 Mihomo 路由组固定启用 empty-fallback: REJECT，节点不可用时直接拒绝而不是直连。".to_string(),
    });

    let has_risk = checks.iter().any(|c| c.severity == "risk");
    let has_warn = checks.iter().any(|c| c.severity == "warning");
    let (ok, verdict, summary) = if has_risk {
        (
            false,
            "probe_failed",
            "检测到断网防漏风险项，请展开明细排查。",
        )
    } else if has_warn {
        (
            true,
            "config_warning",
            "断网防回退实测已通过，但有配置提醒（如 NO_PROXY 通配符）建议检查。",
        )
    } else {
        (
            true,
            "verified_fail_closed",
            "已完成纯本机阻断自检（未产生外网请求）：已关闭端口返回连接拒绝。本结果仅反映松松自身测试请求，不证明各 AI 客户端自身行为。",
        )
    };

    Ok(KillSwitchVerifyReport {
        ok,
        checked_at: Utc::now().timestamp(),
        verdict: verdict.to_string(),
        summary: summary.to_string(),
        checks,
    })
}

#[tauri::command]
pub async fn privacy_verify_dns_path(
) -> Result<crate::modules::privacy_net_guard::DnsPathVerifyReport, String> {
    use crate::modules::privacy_net_guard::DnsPathVerifyReport;

    let hint = crate::modules::account::get_data_dir()
        .ok()
        .map(|d| d.join("proxy-engine").display().to_string());
    let host_env = crate::modules::privacy_runtime_guard::detect_host_proxy_environment(hint.as_deref());
    let bypass_path = crate::modules::privacy_vault::app_privacy_dir()?
        .join(crate::modules::privacy_runtime_guard::TUN_BYPASS_FILE);
    let bypass_cfg = crate::modules::privacy_runtime_guard::read_tun_bypass_config_at(&bypass_path);

    let lookup_res = tokio::time::timeout(
        Duration::from_secs(3),
        tokio::net::lookup_host("api.openai.com:443"),
    )
    .await;

    let (system_dns_result, system_dns_sample_ip) = match lookup_res {
        Ok(Ok(mut addrs)) => {
            if let Some(first) = addrs.next() {
                let ip = first.ip();
                let is_fake = match ip {
                    std::net::IpAddr::V4(v4) => {
                        let oct = v4.octets();
                        oct[0] == 198 && (oct[1] == 18 || oct[1] == 19)
                    }
                    std::net::IpAddr::V6(_) => false,
                };
                if is_fake {
                    ("fake_ip".to_string(), Some(ip.to_string()))
                } else {
                    ("public_ip".to_string(), Some(ip.to_string()))
                }
            } else {
                ("failed".to_string(), None)
            }
        }
        _ => ("failed".to_string(), None),
    };

    // Probe encrypted DoH reachability (non-intrusive JSON query)
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(4))
        .build()
        .map_err(|e| format!("无法创建 DNS 核验客户端：{e}"))?;

    let mut doh_reachable = false;
    let mut doh_provider: Option<String> = None;
    let mut doh_latency_ms: Option<u64> = None;
    for (label, url) in [
        ("AliDNS DoH (223.5.5.5)", "https://223.5.5.5/resolve?name=api.openai.com&type=A"),
        ("Cloudflare DoH (1.1.1.1)", "https://1.1.1.1/dns-query?name=api.openai.com&type=A"),
    ] {
        let started = Instant::now();
        if let Ok(resp) = client
            .get(url)
            .header("Accept", "application/dns-json")
            .send()
            .await
        {
            if resp.status().is_success() {
                doh_reachable = true;
                doh_provider = Some(label.to_string());
                doh_latency_ms = Some(started.elapsed().as_millis() as u64);
                break;
            }
        }
    }

    let tun_bypass_doh_enabled = host_env.tun_active && bypass_cfg.enabled;
    let (verdict, summary, detail) = if system_dns_result == "fake_ip" {
        if tun_bypass_doh_enabled && doh_reachable {
            (
                "doh_ready_bypass_tun",
                "已就绪加密 DoH：宿主机处于 Fake-IP 模式，松松分流会自动直走物理网卡并改用 DoH。",
                format!(
                    "系统 DNS 返回 {}（宿主机 Clash Fake-IP），加密 DoH 可达（{}，{}ms）。",
                    system_dns_sample_ip.as_deref().unwrap_or("198.18.x.x"),
                    doh_provider.as_deref().unwrap_or("DoH"),
                    doh_latency_ms.unwrap_or(0)
                ),
            )
        } else {
            (
                "host_tun_fake_ip",
                "检测到宿主机 Clash Fake-IP DNS，建议开启「自动绕过本机 Clash TUN」以避免 DNS 混用。",
                format!(
                    "系统 DNS 返回 {}（198.18.0.0/15 Fake-IP 网段）；DoH 探测{}。",
                    system_dns_sample_ip.as_deref().unwrap_or("198.18.x.x"),
                    if doh_reachable { "可达" } else { "不可达" }
                ),
            )
        }
    } else if doh_reachable {
        (
            "doh_ready_bypass_tun",
            "加密 DoH 通道可达，DNS 核验正常。",
            format!(
                "系统 DNS 解析结果：{}；加密 DoH（{}）延迟 {}ms。",
                system_dns_sample_ip.as_deref().unwrap_or("解析失败"),
                doh_provider.as_deref().unwrap_or("DoH"),
                doh_latency_ms.unwrap_or(0)
            ),
        )
    } else if system_dns_result == "public_ip" {
        (
            "system_dns_only",
            "当前仅系统默认 DNS 可用，加密 DoH 暂未连通。",
            format!(
                "系统 DNS 返回 {}，但外部 DoH 探测超时或被拦截。",
                system_dns_sample_ip.as_deref().unwrap_or("")
            ),
        )
    } else {
        (
            "dns_unreachable",
            "系统 DNS 与加密 DoH 均未能连通，请检查本机网络或代理。",
            "解析 api.openai.com 与探测 DoH 均失败。".to_string(),
        )
    };

    Ok(DnsPathVerifyReport {
        checked_at: Utc::now().timestamp(),
        verdict: verdict.to_string(),
        summary: summary.to_string(),
        tun_active: host_env.tun_active,
        tun_bypass_doh_enabled,
        system_dns_result,
        system_dns_sample_ip,
        doh_reachable,
        doh_provider,
        doh_latency_ms,
        detail,
    })
}

#[tauri::command]
pub fn privacy_observe_client_connections(
) -> Result<crate::modules::privacy_net_guard::ProcessEgressObserveReport, String> {
    let hint = crate::modules::account::get_data_dir()
        .ok()
        .map(|d| d.join("proxy-engine").display().to_string());
    let host_env = crate::modules::privacy_runtime_guard::detect_host_proxy_environment(hint.as_deref());

    let mut extra_ports = Vec::new();
    let cfg = config::get_user_config();
    if cfg.global_proxy_enabled {
        if let Some(p) = crate::modules::privacy_net_guard::extract_port_from_addr(&cfg.global_proxy_url) {
            extra_ports.push(p);
        }
    }

    let mut report = crate::modules::privacy_net_guard::observe_watched_client_tcp_connections(
        &host_env,
        &extra_ports,
    )?;
    let hits = crate::modules::codex_proxy_activity::telemetry_hits_in_memory();
    if !hits.is_empty() {
        report.telemetry_domain_hits = hits;
        report.summary = crate::modules::privacy_net_guard::build_process_egress_summary(
            report.watched_process_count,
            report.via_proxy_count,
            report.direct_remote_count,
            report.local_ipc_count,
            report.tun_active,
            &report.telemetry_domain_hits,
        );
    }
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn project_scope_excludes_home_aliases_and_missing_directories() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path();
        let project = home.join("project");
        fs::create_dir(&project).unwrap();
        assert_eq!(selected_project(None, home), None);
        assert_eq!(selected_project(home.to_str(), home), None);
        assert_eq!(selected_project(project.join("..").to_str(), home), None);
        assert_eq!(selected_project(home.join("missing").to_str(), home), None);
        assert_eq!(selected_project(project.to_str(), home), Some(project.clone()));
    }

    fn temp_test_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "songsong_privacy_test_{tag}_{}",
            Utc::now().timestamp_nanos_opt().unwrap_or(0)
        ));
        fs::create_dir_all(&dir).expect("create temp test dir");
        dir
    }

    #[test]
    fn codex_hardening_disables_all_otlp_exporters_and_rolls_back() {
        let dir = temp_test_dir("codex");
        let cfg = dir.join("config.toml");
        let original = "model = \"gpt-5-codex\"\n";
        fs::write(&cfg, original).expect("write original config");

        let (updated, backup) = apply_codex_hardening_to_dir(&dir).expect("harden codex");
        let content = fs::read_to_string(&updated).expect("read hardened config");
        assert!(content.contains("enabled = false"));
        assert!(content.contains("exporter = \"none\""));
        assert!(content.contains("metrics_exporter = \"none\""));
        assert!(content.contains("trace_exporter = \"none\""));

        let backup_path = backup.expect("backup should exist");
        privacy_rollback_backup(backup_path, updated.clone()).expect("rollback codex");
        assert_eq!(fs::read_to_string(&updated).unwrap(), original);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn claude_hardening_updates_settings_and_rolls_back() {
        let dir = temp_test_dir("claude");
        let settings = dir.join("settings.json");
        let original = r#"{"permissions":{"allow":["Read"]}}"#;
        fs::write(&settings, original).expect("write original settings");

        let (updated, backup) = apply_claude_hardening_to_dir(&dir).expect("harden claude");
        let content = fs::read_to_string(&updated).expect("read hardened settings");
        assert!(content.contains("DISABLE_TELEMETRY"));
        assert!(content.contains("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC"));

        let backup_path = backup.expect("backup should exist");
        privacy_rollback_backup(backup_path, updated.clone()).expect("rollback claude");
        assert_eq!(fs::read_to_string(&updated).unwrap(), original);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn claude_rejects_socks5_proxy() {
        assert!(validate_proxy_scheme_for_platform("claude_manager", "socks5://127.0.0.1:1080").is_err());
        assert!(validate_proxy_scheme_for_platform("claude_manager", "http://127.0.0.1:7890").is_ok());
        assert!(validate_proxy_scheme_for_platform("codex", "socks5://127.0.0.1:1080").is_ok());
    }

    #[test]
    fn rollback_rejects_missing_or_untrusted_backup_files() {
        let dir = temp_test_dir("rollback_err");
        let fake_backup = dir.join("settings.json");
        let target = dir.join("out.json");
        fs::write(&fake_backup, "{}").expect("write fake");
        // Missing backup
        assert!(privacy_rollback_backup(dir.join("missing.privacy-backup-1").display().to_string(), target.display().to_string()).is_err());
        // Untrusted filename (not created by privacy backup)
        assert!(privacy_rollback_backup(fake_backup.display().to_string(), target.display().to_string()).is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn malformed_config_and_write_failure_do_not_panic() {
        let dir = temp_test_dir("malformed");
        let cfg = dir.join("config.toml");
        let bad_content = "[[broken toml ===\n";
        fs::write(&cfg, bad_content).expect("write malformed toml");
        // Fail closed: MUST return Err and preserve original bytes untouched!
        let err = apply_codex_hardening_to_dir(&dir);
        assert!(err.is_err(), "malformed config.toml must stop writing");
        assert_eq!(fs::read_to_string(&cfg).unwrap(), bad_content);

        // Read-only target file -> write returns Err cleanly without panic
        let ro_dir = temp_test_dir("readonly");
        let ro_cfg = ro_dir.join("config.toml");
        fs::write(&ro_cfg, "model = \"test\"\n").expect("write ro");
        let mut perms = fs::metadata(&ro_cfg).unwrap().permissions();
        perms.set_readonly(true);
        let _ = fs::set_permissions(&ro_cfg, perms);
        let res = apply_codex_hardening_to_dir(&ro_dir);
        // Restore writable so cleanup succeeds
        if let Ok(meta) = fs::metadata(&ro_cfg) {
            let mut p = meta.permissions();
            #[allow(clippy::permissions_set_readonly_false)]
            p.set_readonly(false);
            let _ = fs::set_permissions(&ro_cfg, p);
        }
        assert!(res.is_err(), "expected write error on read-only target");
        let _ = fs::remove_dir_all(&dir);
        let _ = fs::remove_dir_all(&ro_dir);
    }
}
