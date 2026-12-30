//! Sensitive file access restriction writer & real coverage verifier (P0-08).
//!
//! Explicitly distinguishes:
//! - Official hard deny policies (Claude Code `permissions.deny`)
//! - Soft ignore guidance (`.codexignore` / `.gitignore`)
//! - Exposed sensitive files

use std::fs;
use std::path::Path;

use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::privacy_vault::atomic_write_bytes;

pub const CLAUDE_DENY_PATTERNS: &[&str] = &[
    "Read(.env)",
    "Read(.env.*)",
    "Read(**/.env)",
    "Read(**/.env.*)",
    "Read(**/*.pem)",
    "Read(**/*.key)",
    "Read(**/id_rsa*)",
    "Read(**/id_ed25519*)",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileDenyApplyResult {
    pub updated_files: Vec<String>,
    pub backups_created: Vec<String>,
    pub rules_applied: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SensitiveFileCoverageItem {
    pub relative_path: String,
    pub protection_level: String, // "official_deny" | "soft_ignore_only" | "exposed"
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileProtectionVerifyReport {
    pub workspace_path: String,
    pub claude_deny_configured: bool,
    pub codex_ignore_present: bool,
    #[serde(default)]
    pub scanned_dir_count: usize,
    #[serde(default)]
    pub unreadable_entries: usize,
    #[serde(default)]
    pub truncated: bool,
    #[serde(default)]
    pub depth_limited: bool,
    /// Honest disclosure of built-in Read vs Bash/MCP tool access boundaries.
    pub tool_scope_note: String,
    pub files: Vec<SensitiveFileCoverageItem>,
}

fn backup_file_simple(path: &Path) -> Result<Option<String>, String> {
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

pub fn apply_claude_file_deny_rules(settings_path: &Path) -> Result<FileDenyApplyResult, String> {
    let backup = backup_file_simple(settings_path)?;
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
        .ok_or_else(|| "settings.json root must be a JSON object".to_string())?;
    let perms = obj.entry("permissions".to_string()).or_insert_with(|| json!({}));
    if !perms.is_object() {
        return Err("permissions field must be a JSON object".to_string());
    }
    let deny = perms
        .as_object_mut()
        .unwrap()
        .entry("deny".to_string())
        .or_insert_with(|| json!([]));
    if !deny.is_array() {
        return Err("permissions.deny must be a JSON array".to_string());
    }
    let arr = deny.as_array_mut().unwrap();
    let mut applied = Vec::new();
    for rule in CLAUDE_DENY_PATTERNS {
        if !arr.iter().any(|v| v.as_str() == Some(*rule)) {
            arr.push(json!(*rule));
        }
        applied.push((*rule).to_string());
    }

    let bytes = serde_json::to_vec_pretty(&root)
        .map_err(|e| format!("Failed to serialize settings.json: {e}"))?;
    atomic_write_bytes(settings_path, &bytes)?;

    Ok(FileDenyApplyResult {
        updated_files: vec![settings_path.display().to_string()],
        backups_created: backup.into_iter().collect(),
        rules_applied: applied,
    })
}

fn is_sensitive_filename(name: &str) -> bool {
    let lower = name.to_lowercase();
    lower == ".env"
        || lower.starts_with(".env.")
        || lower.ends_with(".pem")
        || lower.ends_with(".key")
        || lower.starts_with("id_rsa")
        || lower.starts_with("id_ed25519")
}

fn read_claude_deny_list(settings_path: Option<&Path>) -> Vec<String> {
    let Some(p) = settings_path else {
        return Vec::new();
    };
    let Ok(raw) = fs::read_to_string(p) else {
        return Vec::new();
    };
    let Ok(val) = serde_json::from_str::<Value>(&raw) else {
        return Vec::new();
    };
    val.pointer("/permissions/deny")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|x| x.as_str().map(|s| s.to_string()))
                .collect()
        })
        .unwrap_or_default()
}

fn covered_by_claude_deny(file_name: &str, rules: &[String]) -> bool {
    let lower = file_name.to_lowercase();
    rules.iter().any(|r| {
        if r == "Read(.env)" || r == "Read(**/.env)" {
            lower == ".env"
        } else if r == "Read(.env.*)" || r == "Read(**/.env.*)" {
            lower.starts_with(".env.")
        } else if r == "Read(**/*.pem)" {
            lower.ends_with(".pem")
        } else if r == "Read(**/*.key)" {
            lower.ends_with(".key")
        } else if r == "Read(**/id_rsa*)" {
            lower.starts_with("id_rsa")
        } else if r == "Read(**/id_ed25519*)" {
            lower.starts_with("id_ed25519")
        } else {
            false
        }
    })
}

/// Writes Codex `.codexignore` soft ignore file with backup (honestly documented as soft L2).
pub fn apply_codex_file_protection(workspace_dir: &Path) -> Result<FileDenyApplyResult, String> {
    if !workspace_dir.exists() || !workspace_dir.is_dir() {
        return Err(format!("工作区目录不存在：{}", workspace_dir.display()));
    }
    let ignore_path = workspace_dir.join(".codexignore");
    let backup = backup_file_simple(&ignore_path)?;
    let existing = fs::read_to_string(&ignore_path).unwrap_or_default();
    let required = [".env", ".env.*", "*.pem", "*.key", "id_rsa*", "id_ed25519*"];
    let mut lines: Vec<String> = existing.lines().map(|l| l.to_string()).collect();
    let mut applied = Vec::new();
    for pat in required {
        if !lines.iter().any(|l| l.trim() == pat) {
            lines.push(pat.to_string());
        }
        applied.push(pat.to_string());
    }
    let content = format!("{}\n", lines.join("\n").trim());
    atomic_write_bytes(&ignore_path, content.as_bytes())?;
    Ok(FileDenyApplyResult {
        updated_files: vec![ignore_path.display().to_string()],
        backups_created: backup.into_iter().collect(),
        rules_applied: applied,
    })
}

fn is_skipped_scan_dir(name: &str) -> bool {
    matches!(
        name,
        ".git" | "node_modules" | "target" | "dist" | "build" | ".venv" | "__pycache__" | ".next"
    )
}

fn covered_by_codexignore(rel_path: &str, file_name: &str, ignore_lines: &[String]) -> bool {
    let rel_lower = rel_path.replace('\\', "/").to_lowercase();
    let name_lower = file_name.to_lowercase();
    for raw in ignore_lines {
        let pat = raw.trim();
        if pat.is_empty() || pat.starts_with('#') || pat.starts_with('!') {
            continue;
        }
        let pat_lower = pat.replace('\\', "/").to_lowercase();
        let pat_norm = pat_lower.strip_prefix("**/").unwrap_or(&pat_lower);
        let pat_norm = pat_norm.trim_start_matches('/');
        if pat_norm.ends_with('/') {
            let dir_prefix = pat_norm.trim_end_matches('/');
            if rel_lower.starts_with(&format!("{dir_prefix}/"))
                || rel_lower.contains(&format!("/{dir_prefix}/"))
            {
                return true;
            }
            continue;
        }
        if pat_norm == rel_lower || pat_norm == name_lower {
            return true;
        }
        if let Some(prefix) = pat_norm.strip_suffix('*') {
            if !pat_norm.starts_with('*') && (name_lower.starts_with(prefix) || rel_lower.starts_with(prefix)) {
                return true;
            }
        }
        if let Some(suffix) = pat_norm.strip_prefix('*') {
            if !suffix.contains('*') && (name_lower.ends_with(suffix) || rel_lower.ends_with(suffix)) {
                return true;
            }
        }
    }
    false
}

fn collect_sensitive_files_recursive(
    root: &Path,
    dir: &Path,
    depth: usize,
    max_depth: usize,
    scanned_dirs: &mut usize,
    unreadable_entries: &mut usize,
    truncated: &mut bool,
    depth_limited: &mut bool,
    out: &mut Vec<(String, String)>,
) {
    if depth > max_depth {
        *depth_limited = true;
        return;
    }
    if out.len() >= 120 {
        *truncated = true;
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        *unreadable_entries += 1;
        return;
    };
    *scanned_dirs += 1;
    for entry_res in entries {
        let Ok(entry) = entry_res else {
            *unreadable_entries += 1;
            continue;
        };
        let p = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if p.is_dir() {
            if is_skipped_scan_dir(&name) {
                continue;
            }
            if depth < max_depth {
                collect_sensitive_files_recursive(
                    root,
                    &p,
                    depth + 1,
                    max_depth,
                    scanned_dirs,
                    unreadable_entries,
                    truncated,
                    depth_limited,
                    out,
                );
            } else {
                *depth_limited = true;
            }
            continue;
        }
        if !p.is_file() || !is_sensitive_filename(&name) {
            continue;
        }
        let rel = p
            .strip_prefix(root)
            .map(|r| r.display().to_string().replace('\\', "/"))
            .unwrap_or_else(|_| name.clone());
        out.push((rel, name));
        if out.len() >= 120 {
            *truncated = true;
            break;
        }
    }
}

pub fn verify_sensitive_file_access_policy(
    workspace_dir: &Path,
    claude_settings_path: Option<&Path>,
) -> Result<FileProtectionVerifyReport, String> {
    if !workspace_dir.exists() || !workspace_dir.is_dir() {
        return Err(format!("工作区目录不可访问或不存在：{}", workspace_dir.display()));
    }

    let deny_rules = read_claude_deny_list(claude_settings_path);
    let claude_deny_configured = !deny_rules.is_empty();
    let codex_ignore_present = workspace_dir.join(".codexignore").exists();
    let ignore_lines: Vec<String> = fs::read_to_string(workspace_dir.join(".codexignore"))
        .unwrap_or_default()
        .lines()
        .map(str::to_string)
        .collect();

    let mut found_files = Vec::new();
    let mut scanned_dir_count = 0usize;
    let mut unreadable_entries = 0usize;
    let mut truncated = false;
    let mut depth_limited = false;
    collect_sensitive_files_recursive(
        workspace_dir,
        workspace_dir,
        0,
        3,
        &mut scanned_dir_count,
        &mut unreadable_entries,
        &mut truncated,
        &mut depth_limited,
        &mut found_files,
    );
    found_files.sort_by(|a, b| a.0.cmp(&b.0));

    let mut files = Vec::new();
    for (rel_path, name) in found_files {
        let in_claude_deny = covered_by_claude_deny(&name, &deny_rules);
        let in_soft_ignore =
            codex_ignore_present && covered_by_codexignore(&rel_path, &name, &ignore_lines);

        let (protection_level, detail) = if in_claude_deny {
            (
                "official_deny".to_string(),
                "已被 Claude Code permissions.deny 规则覆盖（仍建议配合系统权限）。".to_string(),
            )
        } else if in_soft_ignore {
            (
                "soft_ignore_only".to_string(),
                "仅被 .codexignore 软忽略规则精确匹配，不等同硬访问边界。".to_string(),
            )
        } else {
            (
                "exposed".to_string(),
                "未被官方拒绝策略覆盖，存在被 Agent 工具读取风险。".to_string(),
            )
        };

        files.push(SensitiveFileCoverageItem {
            relative_path: rel_path,
            protection_level,
            detail,
        });
    }

    Ok(FileProtectionVerifyReport {
        workspace_path: workspace_dir.display().to_string(),
        claude_deny_configured,
        codex_ignore_present,
        scanned_dir_count,
        unreadable_entries,
        truncated,
        depth_limited,
        tool_scope_note: "Claude Code permissions.deny 仅保证内置 Read 工具拒绝；部分 Bash 命令与 MCP 工具仍可能读取文件，高敏感项目需配合操作系统权限或沙箱。".to_string(),
        files,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn sensitive_file_verifier_distinguishes_exposed_vs_official_deny() {
        let dir = tempdir().expect("tempdir");
        let ws = dir.path().join("proj");
        fs::create_dir_all(&ws).expect("create ws");
        fs::write(ws.join(".env.production"), "DB_PASS=SYNTHETIC_FAKE").expect("write env");
        fs::create_dir_all(ws.join("nested")).expect("nested");
        fs::write(ws.join("nested").join("server.key"), "FAKE KEY").expect("write key");
        let claude_cfg = dir.path().join("settings.json");

        // Before applying deny rules -> both exposed (root + nested)
        let before = verify_sensitive_file_access_policy(&ws, Some(&claude_cfg)).expect("verify before");
        assert_eq!(before.files.len(), 2);
        assert!(before.files.iter().any(|f| f.relative_path == "nested/server.key"));
        assert!(before.files.iter().all(|f| f.protection_level == "exposed"));

        // Apply official deny rules -> both covered
        apply_claude_file_deny_rules(&claude_cfg).expect("apply deny");
        let after = verify_sensitive_file_access_policy(&ws, Some(&claude_cfg)).expect("verify after");
        assert!(after.claude_deny_configured);
        assert!(after.files.iter().all(|f| f.protection_level == "official_deny"));
    }

    #[test]
    fn codexignore_matches_per_file_patterns_not_substrings() {
        let dir = tempdir().expect("tempdir");
        let ws = dir.path().join("proj");
        fs::create_dir_all(&ws).expect("create ws");
        fs::write(ws.join(".env"), "KEY=1").expect("env");
        fs::write(ws.join("server.key"), "FAKE").expect("key");
        fs::write(ws.join(".codexignore"), ".env\n").expect("ignore");

        let report = verify_sensitive_file_access_policy(&ws, None).expect("verify");
        let env_item = report.files.iter().find(|f| f.relative_path == ".env").unwrap();
        let key_item = report.files.iter().find(|f| f.relative_path == "server.key").unwrap();
        assert_eq!(env_item.protection_level, "soft_ignore_only");
        assert_eq!(key_item.protection_level, "exposed");
    }

    #[test]
    fn verify_returns_clean_error_on_missing_workspace() {
        let missing = Path::new("Z:\\__songsong_nonexistent_workspace__");
        assert!(verify_sensitive_file_access_policy(missing, None).is_err());
    }
}
