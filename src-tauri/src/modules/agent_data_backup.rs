//! Portable, checksummed backup export/preview/import for AI Agent sessions and configs.
//!
//! Security guarantees:
//! 1. Root tokenization (`$HOME`, `$APPDATA`, `$LOCALAPPDATA`) enables safe cross-machine restore.
//! 2. Zip Slip protection rejects `..`, absolute paths, drive prefixes, and symlinks.
//! 3. 普通迁移包排除缓存和日志，删除前快照必须包含本次选中的全部文件。
//! 4. Credentials (`auth.json`, DPAPI vault, etc.) are excluded by default (`include_credentials = false`)
//!    and only restored when the user explicitly opts in (`allow_credentials = true`).
//! 5. SHA-256 verification runs on preview and import; any mismatch aborts cleanly.
//! 6. Overwrite imports ALWAYS create a `pre-import-<ts>.zip` safety snapshot before modifying disk.

use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

use crate::modules::agent_data_manager::{
    self, append_audit_log, is_protected_filename, resolve_default_dirs, DataManagerAuditEntry,
};
use crate::modules::atomic_write;

const BACKUP_FORMAT_VERSION: u32 = 1;
const MANIFEST_FILENAME: &str = "manifest.json";
const MAX_BACKUP_FILES: usize = 10_000;
const MAX_SINGLE_FILE_BYTES: u64 = 256 * 1024 * 1024; // 256 MB safety cap

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupManifestEntry {
    pub agent_id: String,
    pub agent_name: String,
    pub kind: String, // "session" | "config" | "credential"
    pub root_token: String,
    pub relative_path: String,
    pub archive_path: String,
    pub size_bytes: u64,
    pub sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupManifest {
    pub format_version: u32,
    pub app: String,
    pub created_at_ms: u64,
    pub source_os: String,
    pub include_credentials: bool,
    pub entries: Vec<BackupManifestEntry>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportBackupRequest {
    #[serde(default)]
    pub agent_ids: Vec<String>,
    #[serde(default)]
    pub session_paths: Vec<String>,
    #[serde(default = "default_true")]
    pub include_sessions: bool,
    #[serde(default = "default_true")]
    pub include_configs: bool,
    #[serde(default)]
    pub include_credentials: bool,
    pub destination_path: Option<String>,
    #[serde(default = "default_true")]
    pub save_local_snapshot: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportBackupReport {
    pub archive_path: String,
    pub local_snapshot_path: Option<String>,
    pub file_count: usize,
    pub total_bytes: u64,
    pub include_credentials: bool,
    pub skipped_count: usize,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupAgentPreview {
    pub agent_id: String,
    pub agent_name: String,
    pub total_files: usize,
    pub new_files: usize,
    pub conflict_files: usize,
    pub credential_files: usize,
    pub total_bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupImportPreview {
    pub preview_id: String,
    pub archive_path: String,
    pub created_at_ms: u64,
    pub source_os: String,
    pub contains_credentials: bool,
    pub total_files: usize,
    pub total_bytes: u64,
    pub checksum_valid: bool,
    pub warnings: Vec<String>,
    pub agents: Vec<BackupAgentPreview>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportBackupRequest {
    #[serde(default)]
    pub preview_id: String,
    pub archive_path: String,
    #[serde(default = "default_conflict_policy")]
    pub conflict_policy: String, // "skip" | "overwrite_with_backup"
    #[serde(default)]
    pub allow_credentials: bool,
    #[serde(default)]
    pub agent_ids: Vec<String>,
}

fn default_conflict_policy() -> String {
    "skip".to_string()
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportBackupReport {
    pub imported_files: usize,
    pub skipped_existing: usize,
    pub overwritten_files: usize,
    pub skipped_credentials: usize,
    pub backup_path: Option<String>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalBackupSnapshot {
    pub name: String,
    pub path: String,
    pub kind: String, // "manual" | "pre_delete" | "pre_import"
    pub size_bytes: u64,
    pub modified_ms: u64,
    pub file_count: Option<usize>,
    pub contains_credentials: bool,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub(crate) fn backups_dir() -> Result<PathBuf, String> {
    let dir = crate::modules::account::get_data_dir()?.join("backups");
    fs::create_dir_all(&dir).map_err(|e| format!("创建备份目录失败: {e}"))?;
    Ok(dir)
}

fn sha256_bytes(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hasher
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<String>()
}

fn normalize_rel_path(rel: &Path) -> Result<String, String> {
    let mut parts = Vec::new();
    for comp in rel.components() {
        match comp {
            Component::Normal(s) => {
                let text = s.to_string_lossy();
                if text.is_empty() || text == "." || text == ".." || text.contains('\\') || text.contains('/') {
                    return Err(format!("非法相对路径片段: {text}"));
                }
                parts.push(text.to_string());
            }
            Component::CurDir => {}
            _ => return Err(format!("检测到不安全路径组件: {}", rel.display())),
        }
    }
    if parts.is_empty() {
        return Err("相对路径不能为空".to_string());
    }
    Ok(parts.join("/"))
}

fn validate_safe_relative(raw: &str) -> Result<PathBuf, String> {
    if raw.is_empty() || raw.starts_with('/') || raw.starts_with('\\') || raw.contains(':') {
        return Err(format!("拒绝绝对或带盘符路径: {raw}"));
    }
    let mut out = PathBuf::new();
    for seg in raw.split('/') {
        if seg.is_empty() || seg == "." || seg == ".." || seg.contains('\\') {
            return Err(format!("拒绝不安全归档路径: {raw}"));
        }
        out.push(seg);
    }
    if out.as_os_str().is_empty() {
        return Err(format!("拒绝空归档路径: {raw}"));
    }
    Ok(out)
}

fn tokenize_path(
    path: &Path,
    home: &Path,
    roaming: Option<&Path>,
    local_app: Option<&Path>,
) -> Option<(String, String)> {
    // Prefer more specific AppData roots before $HOME when AppData resides under $HOME.
    if let Some(la) = local_app {
        if let Ok(rel) = path.strip_prefix(la) {
            if let Ok(norm) = normalize_rel_path(rel) {
                return Some(("$LOCALAPPDATA".to_string(), norm));
            }
        }
    }
    if let Some(roam) = roaming {
        if let Ok(rel) = path.strip_prefix(roam) {
            if let Ok(norm) = normalize_rel_path(rel) {
                return Some(("$APPDATA".to_string(), norm));
            }
        }
    }
    if let Ok(rel) = path.strip_prefix(home) {
        if let Ok(norm) = normalize_rel_path(rel) {
            return Some(("$HOME".to_string(), norm));
        }
    }
    None
}

fn resolve_token_root(
    token: &str,
    home: &Path,
    roaming: Option<&Path>,
    local_app: Option<&Path>,
) -> Result<PathBuf, String> {
    match token {
        "$HOME" => Ok(home.to_path_buf()),
        "$APPDATA" => roaming
            .map(|p| p.to_path_buf())
            .ok_or_else(|| "当前系统无法解析 $APPDATA 目录".to_string()),
        "$LOCALAPPDATA" => local_app
            .map(|p| p.to_path_buf())
            .ok_or_else(|| "当前系统无法解析 $LOCALAPPDATA 目录".to_string()),
        other => Err(format!("不支持的根目录占位符: {other}")),
    }
}

fn is_credential_file(path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
        return false;
    };
    let lower = name.to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "auth.json"
            | ".credentials.json"
            | "accounts.json"
            | "privacy_dpapi_vault.json"
            | "privacy_dpapi_vault.json.bak"
            | "agy_accounts.json"
            | "codex_oauth_auth.json"
    )
}

fn is_noise_dir(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "cache"
            | "caches"
            | "code cache"
            | "gpucache"
            | "dawncache"
            | "dawngraphitecache"
            | "dawnwebgpucache"
            | "cacheddata"
            | "cachedextensionvsixs"
            | "shadercache"
            | "blob_storage"
            | "compile-cache"
            | "cursor-compile-cache"
            | "cachestorage"
            | "logs"
            | "log"
            | "crashpad"
            | "crash reports"
            | "tmp"
            | "temp"
            | "temp-login"
            | "node_modules"
            | "backups"
            | "worktrees"
    )
}

fn is_session_path(rel_lower: &str) -> bool {
    rel_lower.contains("/sessions/")
        || rel_lower.contains("/archived_sessions/")
        || rel_lower.contains("/conversations/")
        || rel_lower.contains("/transcripts/")
        || rel_lower.contains("/history/")
        || rel_lower.contains("/chats/")
        || rel_lower.contains("/claude-code-sessions/")
        || rel_lower.contains("/projects/")
        || rel_lower.contains("/brain/")
        || rel_lower.ends_with("session_index.jsonl")
}

fn collect_files_recursive(
    root: &Path,
    out: &mut Vec<PathBuf>,
    depth: usize,
) {
    if depth > 10 || out.len() >= MAX_BACKUP_FILES {
        return;
    }
    let Ok(rd) = fs::read_dir(root) else {
        return;
    };
    for entry in rd.flatten() {
        if out.len() >= MAX_BACKUP_FILES {
            break;
        }
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_symlink() {
            continue;
        }
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if ft.is_dir() {
            if is_noise_dir(&name) || name == ".git" {
                continue;
            }
            collect_files_recursive(&path, out, depth + 1);
        } else if ft.is_file() {
            let lower = name.to_ascii_lowercase();
            if lower.ends_with(".tmp") || lower.ends_with(".log") || lower.ends_with(".dmp") || lower.ends_with(".cache") {
                continue;
            }
            out.push(path);
        }
    }
}

fn write_zip_from_items(
    dest_path: &Path,
    items: &[(String, String, String, PathBuf)], // (agent_id, agent_name, kind, file_path)
    include_credentials: bool,
    home: &Path,
    roaming: Option<&Path>,
    local_app: Option<&Path>,
) -> Result<(usize, u64, usize, Vec<String>), String> {
    if let Some(parent) = dest_path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建目标目录失败: {e}"))?;
    }
    let temp_path = dest_path.with_extension(format!("zip.tmp-{}", now_ms()));
    let file = File::create(&temp_path).map_err(|e| format!("创建备份临时文件失败: {e}"))?;
    let mut writer = ZipWriter::new(file);
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);

    let mut entries = Vec::new();
    let mut seen_archive_paths = HashSet::new();
    let mut warnings = Vec::new();
    let mut skipped_count = 0usize;
    let mut total_bytes = 0u64;

    for (agent_id, agent_name, kind, path) in items {
        let Ok(meta) = fs::symlink_metadata(path) else {
            skipped_count += 1;
            continue;
        };
        if meta.file_type().is_symlink() || !meta.is_file() {
            skipped_count += 1;
            continue;
        }
        if meta.len() > MAX_SINGLE_FILE_BYTES {
            warnings.push(format!("跳过超过 256 MB 的大文件: {}", path.display()));
            skipped_count += 1;
            continue;
        }
        if kind == "credential" && !include_credentials {
            skipped_count += 1;
            continue;
        }
        let Some((root_token, relative_path)) = tokenize_path(path, home, roaming, local_app) else {
            skipped_count += 1;
            continue;
        };
        let token_slug = root_token.trim_start_matches('$').to_ascii_lowercase();
        let archive_path = format!("files/{agent_id}/{token_slug}/{relative_path}");
        if !seen_archive_paths.insert(archive_path.clone()) {
            continue;
        }
        let data = match fs::read(path) {
            Ok(d) => d,
            Err(e) => {
                warnings.push(format!("无法读取 {}: {e}", path.display()));
                skipped_count += 1;
                continue;
            }
        };
        let digest = sha256_bytes(&data);
        let size_bytes = data.len() as u64;
        writer
            .start_file(&archive_path, options)
            .map_err(|e| format!("写入备份条目失败: {e}"))?;
        writer
            .write_all(&data)
            .map_err(|e| format!("写入备份内容失败: {e}"))?;

        total_bytes = total_bytes.saturating_add(size_bytes);
        entries.push(BackupManifestEntry {
            agent_id: agent_id.clone(),
            agent_name: agent_name.clone(),
            kind: kind.clone(),
            root_token,
            relative_path,
            archive_path,
            size_bytes,
            sha256: digest,
        });
    }

    let manifest = BackupManifest {
        format_version: BACKUP_FORMAT_VERSION,
        app: "Privacy Cockpit".to_string(),
        created_at_ms: now_ms(),
        source_os: std::env::consts::OS.to_string(),
        include_credentials,
        entries,
    };
    let manifest_bytes = serde_json::to_vec_pretty(&manifest)
        .map_err(|e| format!("序列化备份清单失败: {e}"))?;
    writer
        .start_file(MANIFEST_FILENAME, options)
        .map_err(|e| format!("写入备份清单失败: {e}"))?;
    writer
        .write_all(&manifest_bytes)
        .map_err(|e| format!("写入备份清单内容失败: {e}"))?;
    writer.finish().map_err(|e| format!("完成备份归档失败: {e}"))?;

    if dest_path.exists() {
        let _ = fs::remove_file(dest_path);
    }
    if let Err(e) = fs::rename(&temp_path, dest_path) {
        let _ = fs::remove_file(&temp_path);
        return Err(format!("落盘备份文件失败: {e}"));
    }

    Ok((manifest.entries.len(), total_bytes, skipped_count, warnings))
}

fn export_backup_with_dirs(
    req: &ExportBackupRequest,
    home: &Path,
    roaming: Option<&Path>,
    local_app: Option<&Path>,
    default_backup_dir: &Path,
) -> Result<ExportBackupReport, String> {
    let specs = agent_data_manager::agent_specs(home, roaming, local_app);
    let agent_filter: HashSet<&str> = req.agent_ids.iter().map(|s| s.as_str()).collect();
    let mut items: Vec<(String, String, String, PathBuf)> = Vec::new();
    let mut seen_paths = HashSet::new();

    if !req.session_paths.is_empty() {
        for raw in &req.session_paths {
            let p = PathBuf::from(raw.trim());
            if !p.exists() {
                continue;
            }
            let Ok(meta) = fs::symlink_metadata(&p) else {
                continue;
            };
            if meta.file_type().is_symlink() {
                continue;
            }
            let mut matched_agent: Option<(&'static str, &'static str)> = None;
            for (aid, aname, roots) in &specs {
                if roots.iter().any(|r| p.starts_with(r)) {
                    matched_agent = Some((*aid, *aname));
                    break;
                }
            }
            let Some((aid, aname)) = matched_agent else {
                continue;
            };
            if meta.is_dir() {
                let mut sub = Vec::new();
                collect_files_recursive(&p, &mut sub, 0);
                for f in sub {
                    if seen_paths.insert(f.clone()) {
                        items.push((aid.to_string(), aname.to_string(), "session".to_string(), f));
                    }
                }
            } else if meta.is_file() && seen_paths.insert(p.clone()) {
                items.push((aid.to_string(), aname.to_string(), "session".to_string(), p));
            }
        }
    } else {
        for (aid, aname, roots) in &specs {
            if !agent_filter.is_empty() && !agent_filter.contains(*aid) {
                continue;
            }
            for root in roots {
                let mut files = Vec::new();
                collect_files_recursive(root, &mut files, 0);
                for f in files {
                    if !seen_paths.insert(f.clone()) {
                        continue;
                    }
                    let rel = f
                        .strip_prefix(root)
                        .map(|r| format!("/{}", r.to_string_lossy().replace('\\', "/").to_ascii_lowercase()))
                        .unwrap_or_default();
                    let cred = is_credential_file(&f);
                    let kind = if cred {
                        if !req.include_credentials {
                            continue;
                        }
                        "credential"
                    } else if is_session_path(&rel) {
                        if !req.include_sessions {
                            continue;
                        }
                        "session"
                    } else {
                        if !req.include_configs {
                            continue;
                        }
                        "config"
                    };
                    items.push((aid.to_string(), aname.to_string(), kind.to_string(), f));
                }
            }
        }
    }

    if items.is_empty() {
        return Err("所选范围内没有可备份的文件。".to_string());
    }

    fs::create_dir_all(default_backup_dir).map_err(|e| format!("创建备份目录失败: {e}"))?;
    let default_name = format!("privacy-cockpit-backup-{}.zip", now_ms());
    let dest = req
        .destination_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| default_backup_dir.join(&default_name));

    let (file_count, total_bytes, skipped_count, warnings) =
        write_zip_from_items(&dest, &items, req.include_credentials, home, roaming, local_app)?;

    let local_snapshot_path = if req.save_local_snapshot && !dest.starts_with(default_backup_dir) {
        let snap = default_backup_dir.join(&default_name);
        match fs::copy(&dest, &snap) {
            Ok(_) => Some(snap.to_string_lossy().to_string()),
            Err(_) => None,
        }
    } else if dest.starts_with(default_backup_dir) {
        Some(dest.to_string_lossy().to_string())
    } else {
        None
    };

    Ok(ExportBackupReport {
        archive_path: dest.to_string_lossy().to_string(),
        local_snapshot_path,
        file_count,
        total_bytes,
        include_credentials: req.include_credentials,
        skipped_count,
        warnings,
    })
}

pub fn export_agent_backup(req: &ExportBackupRequest) -> Result<ExportBackupReport, String> {
    let (home, roaming, local_app) = resolve_default_dirs();
    let bdir = backups_dir()?;
    let report = export_backup_with_dirs(req, &home, roaming.as_deref(), local_app.as_deref(), &bdir)?;
    append_audit_log(DataManagerAuditEntry {
        timestamp_ms: now_ms(),
        action: "export_backup".to_string(),
        agent_id: if req.agent_ids.len() == 1 {
            req.agent_ids[0].clone()
        } else {
            "all".to_string()
        },
        target_count: report.file_count,
        bytes: report.total_bytes,
        delete_mode: None,
        backup_path: Some(report.archive_path.clone()),
        summary: format!(
            "导出备份 {} 个文件（{} 含凭据）",
            report.file_count,
            if req.include_credentials { "已" } else { "未" }
        ),
    });
    Ok(report)
}

// 普通导出允许部分成功；删除和覆盖前只接受逐项校验过、可恢复的完整快照。
pub(crate) struct SafetySnapshot {
    pub path: PathBuf,
    files: HashMap<PathBuf, (u64, String)>,
}

impl SafetySnapshot {
    // 归档后新增或改写的文件不在本次授权范围内，保留原件。
    pub fn covers(&self, path: &Path) -> bool {
        let Some((len, digest)) = self.files.get(path) else { return false };
        let Ok(meta) = fs::symlink_metadata(path) else { return false };
        if !meta.is_file() || is_link(&meta) || meta.len() != *len {
            return false;
        }
        let Ok(mut file) = File::open(path) else { return false };
        let mut hash = Sha256::new();
        std::io::copy(&mut file, &mut hash).is_ok() && format!("{:x}", hash.finalize()) == *digest
    }
}

pub(crate) fn is_link(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        // 包括目录联接点，不能只依赖 is_symlink。
        if meta.file_attributes() & 0x400 != 0 { return true; }
    }
    meta.file_type().is_symlink()
}

fn write_safety_snapshot(
    dir: &Path,
    prefix: &str,
    items: &[(String, String, String, PathBuf)],
    home: &Path,
    roaming: Option<&Path>,
    local_app: Option<&Path>,
) -> Result<SafetySnapshot, String> {
    if items.is_empty() || items.len() > MAX_BACKUP_FILES {
        return Err(format!("无法完整备份 {} 个文件，请分批操作。", items.len()));
    }
    // 校验前不让临时包出现在恢复列表；失败或异常退出该函数时自动清理。
    fs::create_dir_all(dir).map_err(|e| format!("创建备份目录失败: {e}"))?;
    let staging = tempfile::tempdir_in(dir).map_err(|e| format!("创建临时快照目录失败: {e}"))?;
    let temp = staging.path().join("snapshot.zip");
    let credentials = items.iter().any(|(_, _, kind, _)| kind == "credential");
    let (count, _, skipped, warnings) =
        write_zip_from_items(&temp, items, credentials, home, roaming, local_app)?;
    if count != items.len() || skipped > 0 {
        return Err(format!("备份不完整（{count}/{}），已取消本次操作并保留原文件。{}",
            items.len(), warnings.first().map(String::as_str).unwrap_or("请检查文件读取权限和路径。")));
    }

    let mut archive = ZipArchive::new(File::open(&temp).map_err(|e| e.to_string())?)
        .map_err(|e| format!("快照回读失败: {e}"))?;
    let manifest = read_manifest(&mut archive)?;
    if manifest.entries.len() != items.len() {
        return Err("快照清单不完整，已取消本次操作。".into());
    }
    let mut files = HashMap::new();
    for (entry, (_, _, _, path)) in manifest.entries.into_iter().zip(items) {
        let dest = resolve_token_root(&entry.root_token, home, roaming, local_app)?
            .join(validate_safe_relative(&entry.relative_path)?);
        validate_safe_relative(&entry.archive_path)?;
        let mut member = archive.by_name(&entry.archive_path).map_err(|e| format!("快照缺少文件: {e}"))?;
        let mut hash = Sha256::new();
        let len = std::io::copy(&mut member, &mut hash).map_err(|e| format!("快照校验失败: {e}"))?;
        if &dest != path || len != entry.size_bytes || format!("{:x}", hash.finalize()) != entry.sha256
            || files.insert(path.clone(), (len, entry.sha256)).is_some()
        {
            return Err(format!("快照校验失败，已保留原文件 {}", path.display()));
        }
    }
    drop(archive);
    let path = dir.join(format!("{prefix}-{}-{}.zip", now_ms(), uuid::Uuid::new_v4()));
    fs::rename(&temp, &path).map_err(|e| format!("保存快照失败: {e}"))?;
    Ok(SafetySnapshot { path, files })
}

// 删除前不能套用普通导出的日志过滤器，也不能静默跳过不可读目录或超限文件。
fn collect_delete_files(
    path: &Path,
    depth: usize,
    files: &mut HashSet<PathBuf>,
) -> Result<(), String> {
    let failed = |e| format!("无法完整备份 {}，已取消清理: {e}", path.display());
    let meta = fs::symlink_metadata(path).map_err(failed)?;
    let name = path.file_name().unwrap_or_default().to_string_lossy().to_ascii_lowercase();
    if is_link(&meta) || is_protected_filename(path) || depth > 10
        || (meta.is_dir() && matches!(name.as_str(), "worktrees" | "backups" | ".git" | "node_modules"))
    {
        return Err(format!("目标受保护、为链接或目录过深，已取消清理: {}", path.display()));
    }
    if meta.is_dir() {
        for entry in fs::read_dir(path).map_err(failed)? {
            collect_delete_files(&entry.map_err(failed)?.path(), depth + 1, files)?;
        }
    } else if !meta.is_file() || meta.len() > MAX_SINGLE_FILE_BYTES {
        return Err(format!("无法备份特殊文件或超过 256 MiB 的文件，已取消清理: {}", path.display()));
    } else {
        files.insert(path.to_owned());
        if files.len() > MAX_BACKUP_FILES {
            return Err("备份文件超过上限，请分批清理。".into());
        }
    }
    Ok(())
}

pub(crate) fn create_pre_delete_snapshot(
    paths: &[(String, String, PathBuf)],
) -> Result<SafetySnapshot, String> {
    let (home, roaming, local_app) = resolve_default_dirs();
    pre_delete_snapshot_at(paths, &backups_dir()?, &home, roaming.as_deref(), local_app.as_deref())
}

fn pre_delete_snapshot_at(
    paths: &[(String, String, PathBuf)],
    dir: &Path,
    home: &Path,
    roaming: Option<&Path>,
    local_app: Option<&Path>,
) -> Result<SafetySnapshot, String> {
    let mut items = Vec::new();
    let mut seen = HashSet::new();
    for (aid, aname, path) in paths {
        let mut files = HashSet::new();
        collect_delete_files(path, 0, &mut files)?;
        for file in files {
            if seen.insert(file.clone()) {
                items.push((aid.clone(), aname.clone(), "session".to_string(), file));
            }
        }
        if items.len() > MAX_BACKUP_FILES {
            return Err("备份文件超过上限，请分批清理。".into());
        }
    }
    write_safety_snapshot(dir, "pre-delete", &items, home, roaming, local_app)
}

fn read_manifest(archive: &mut ZipArchive<File>) -> Result<BackupManifest, String> {
    let mf = archive
        .by_name(MANIFEST_FILENAME)
        .map_err(|_| "备份包缺少 manifest.json，不是有效的 Privacy Cockpit 备份。".to_string())?;
    let mut buf = Vec::new();
    const LIMIT: u64 = 32 * 1024 * 1024;
    mf.take(LIMIT + 1).read_to_end(&mut buf)
        .map_err(|e| format!("读取 manifest.json 失败: {e}"))?;
    if buf.len() as u64 > LIMIT {
        return Err("备份清单过大，请分批备份。".into());
    }
    let mut manifest: BackupManifest =
        serde_json::from_slice(&buf).map_err(|e| format!("解析 manifest.json 失败: {e}"))?;
    if manifest.format_version != BACKUP_FORMAT_VERSION {
        return Err(format!("不支持的备份格式版本: {}", manifest.format_version));
    }
    if manifest.entries.len() > MAX_BACKUP_FILES {
        return Err("备份条目过多，请分批备份。".into());
    }
    for entry in &mut manifest.entries {
        // 外来备份可能把登录文件标成普通配置，预览和写入必须沿用同一判断。
        if is_credential_file(Path::new(&entry.relative_path)) {
            entry.kind = "credential".into();
        }
    }
    Ok(manifest)
}

#[derive(Serialize)]
struct ImportTarget {
    path: PathBuf,
    existing_sha: Option<String>,
}

// 逐级检查，避免经过目录联接点、父级符号链接或失效链接写到别处。
fn checked_target(root: &Path, relative: &Path) -> Result<(PathBuf, bool), String> {
    let mut dest = root.to_owned();
    let mut exists = false;
    for component in relative.components() {
        dest.push(component);
        match fs::symlink_metadata(&dest) {
            Ok(meta) if is_link(&meta) => return Err(format!("导入路径含链接，请检查 {}", dest.display())),
            Ok(meta) => exists = meta.is_file(),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok((root.join(relative), false)),
            Err(e) => return Err(format!("无法检查导入目标 {}: {e}", dest.display())),
        }
    }
    if !exists {
        return Err(format!("导入目标不是普通文件: {}", dest.display()));
    }
    Ok((dest, true))
}

fn import_targets(
    manifest: &BackupManifest, home: &Path, roaming: Option<&Path>, local_app: Option<&Path>,
) -> Result<(String, Vec<ImportTarget>), String> {
    let mut targets = Vec::with_capacity(manifest.entries.len());
    let mut seen = HashSet::new();
    for entry in &manifest.entries {
        validate_safe_relative(&entry.archive_path)?;
        let rel = validate_safe_relative(&entry.relative_path)?;
        let root = resolve_token_root(&entry.root_token, home, roaming, local_app)?;
        let (path, exists) = checked_target(&root, &rel)?;
        let mut key = path.to_string_lossy().into_owned();
        if cfg!(any(windows, target_os = "macos")) {
            key = key.to_lowercase();
        }
        if !seen.insert(key) {
            return Err(format!("备份包含重复目标: {}", path.display()));
        }
        let existing_sha = if exists {
            let mut hash = Sha256::new();
            let file = File::open(&path).map_err(|e| format!("无法读取 {}: {e}", path.display()))?;
            // 超限文件仍可选择跳过。覆盖时快照会拒绝超限文件。
            if file.metadata().map_err(|e| e.to_string())?.len() > MAX_SINGLE_FILE_BYTES {
                Some("oversize".into())
            } else {
                std::io::copy(&mut file.take(MAX_SINGLE_FILE_BYTES + 1), &mut hash)
                    .map_err(|e| format!("无法核对 {}: {e}", path.display()))?;
                Some(format!("{:x}", hash.finalize()))
            }
        } else {
            None
        };
        targets.push(ImportTarget { path, existing_sha });
    }
    // 只向界面返回整份预览的摘要，不向前端暴露各个本机文件的内容或摘要。
    let mut digest = Sha256::new();
    serde_json::to_writer(&mut digest, &(manifest, &targets)).map_err(|e| e.to_string())?;
    Ok((format!("{:x}", digest.finalize()), targets))
}

fn verify_member(archive: &mut ZipArchive<File>, entry: &BackupManifestEntry) -> Result<(), String> {
    let failed = || format!("备份文件校验失败: {}", entry.relative_path);
    let member = archive.by_name(&entry.archive_path).map_err(|_| failed())?;
    if entry.size_bytes > MAX_SINGLE_FILE_BYTES || member.size() != entry.size_bytes {
        return Err(failed());
    }
    let mut hash = Sha256::new();
    let size = std::io::copy(&mut member.take(entry.size_bytes + 1), &mut hash).map_err(|_| failed())?;
    if size != entry.size_bytes || format!("{:x}", hash.finalize()) != entry.sha256 {
        return Err(failed());
    }
    Ok(())
}

fn preview_backup_with_dirs(
    archive_path: &Path,
    home: &Path,
    roaming: Option<&Path>,
    local_app: Option<&Path>,
) -> Result<BackupImportPreview, String> {
    let file = File::open(archive_path).map_err(|e| format!("无法打开备份文件: {e}"))?;
    let mut archive = ZipArchive::new(file).map_err(|e| format!("无法解析 ZIP 备份包: {e}"))?;
    let manifest = read_manifest(&mut archive)?;

    let mut warnings = Vec::new();
    let mut checksum_valid = true;
    let mut by_agent: HashMap<String, BackupAgentPreview> = HashMap::new();
    let mut total_bytes = 0u64;

    let (preview_id, targets) = import_targets(&manifest, home, roaming, local_app)?;
    for (entry, target) in manifest.entries.iter().zip(targets) {
        if let Err(err) = verify_member(&mut archive, entry) {
            checksum_valid = false;
            warnings.push(err);
        }
        let exists = target.existing_sha.is_some();
        total_bytes = total_bytes.saturating_add(entry.size_bytes);
        let agg = by_agent.entry(entry.agent_id.clone()).or_insert_with(|| BackupAgentPreview {
            agent_id: entry.agent_id.clone(),
            agent_name: entry.agent_name.clone(),
            total_files: 0,
            new_files: 0,
            conflict_files: 0,
            credential_files: 0,
            total_bytes: 0,
        });
        agg.total_files += 1;
        agg.total_bytes = agg.total_bytes.saturating_add(entry.size_bytes);
        if exists {
            agg.conflict_files += 1;
        } else {
            agg.new_files += 1;
        }
        if entry.kind == "credential" {
            agg.credential_files += 1;
        }
    }

    let mut agents: Vec<BackupAgentPreview> = by_agent.into_values().collect();
    agents.sort_by(|a, b| b.total_bytes.cmp(&a.total_bytes));

    Ok(BackupImportPreview {
        preview_id,
        archive_path: archive_path.to_string_lossy().to_string(),
        created_at_ms: manifest.created_at_ms,
        source_os: manifest.source_os,
        contains_credentials: manifest.include_credentials
            || manifest.entries.iter().any(|e| e.kind == "credential"),
        total_files: manifest.entries.len(),
        total_bytes,
        checksum_valid,
        warnings,
        agents,
    })
}

pub fn preview_agent_backup(archive_path: &str) -> Result<BackupImportPreview, String> {
    let (home, roaming, local_app) = resolve_default_dirs();
    preview_backup_with_dirs(Path::new(archive_path.trim()), &home, roaming.as_deref(), local_app.as_deref())
}

fn import_backup_with_dirs(
    req: &ImportBackupRequest,
    home: &Path,
    roaming: Option<&Path>,
    local_app: Option<&Path>,
    backup_dir: &Path,
) -> Result<ImportBackupReport, String> {
    let file = File::open(req.archive_path.trim()).map_err(|e| format!("无法打开备份文件: {e}"))?;
    let mut archive = ZipArchive::new(file).map_err(|e| format!("无法解析 ZIP 备份包: {e}"))?;
    let manifest = read_manifest(&mut archive)?;

    let agent_filter: HashSet<&str> = req.agent_ids.iter().map(|s| s.as_str()).collect();
    let overwrite = req.conflict_policy == "overwrite_with_backup";

    let (preview_id, targets) = import_targets(&manifest, home, roaming, local_app)?;
    if req.preview_id != preview_id {
        return Err("备份包或本机文件已变化，请重新预览后再导入。".into());
    }
    // 先逐项校验，写入时只展开一个文件，避免整包解压内容常驻内存。
    let mut planned = Vec::new();
    let mut to_backup_existing: Vec<(String, String, String, PathBuf)> = Vec::new();
    let mut skipped_existing = 0usize;
    let mut skipped_credentials = 0usize;
    let mut warnings = Vec::new();

    for (entry, target) in manifest.entries.into_iter().zip(targets) {
        if !agent_filter.is_empty() && !agent_filter.contains(entry.agent_id.as_str()) {
            continue;
        }
        if entry.kind == "credential" && !req.allow_credentials {
            skipped_credentials += 1;
            continue;
        }
        if target.existing_sha.is_some() {
            if !overwrite {
                skipped_existing += 1;
                continue;
            }
            to_backup_existing.push((
                entry.agent_id.clone(),
                entry.agent_name.clone(),
                entry.kind.clone(),
                target.path.clone(),
            ));
        }
        verify_member(&mut archive, &entry)?;
        planned.push((entry, target));
    }

    let rollback = if overwrite && !to_backup_existing.is_empty() {
        Some(write_safety_snapshot(backup_dir, "pre-import", &to_backup_existing, home, roaming, local_app)?)
    } else {
        None
    };
    let backup_path = rollback.as_ref().map(|snap| snap.path.to_string_lossy().into_owned());

    let mut imported_files = 0usize;
    let mut overwritten_files = 0usize;
    for (entry, target) in planned {
        let mut data = Vec::new();
        archive.by_name(&entry.archive_path).map_err(|e| e.to_string())?
            .take(entry.size_bytes + 1).read_to_end(&mut data).map_err(|e| e.to_string())?;
        if data.len() as u64 != entry.size_bytes || sha256_bytes(&data) != entry.sha256 {
            return Err(format!("备份条目已变化，请重新预览: {}", entry.relative_path));
        }
        let root = resolve_token_root(&entry.root_token, home, roaming, local_app)?;
        let (dest, existed) = checked_target(&root, &validate_safe_relative(&entry.relative_path)?)?;
        // 预览、覆盖前快照和落盘前的内容必须一致，也不能重新创建刚被用户删除的文件。
        let unchanged = match &target.existing_sha {
            Some(expected) => existed && rollback.as_ref().is_some_and(|snap| {
                snap.files.get(&dest).is_some_and(|(_, hash)| hash == expected) && snap.covers(&dest)
            }),
            None => !existed,
        };
        if !unchanged {
            skipped_existing += 1;
            warnings.push(format!("导入目标有变化，已保留: {}", dest.display()));
            continue;
        }
        atomic_write::write_bytes_atomic(&dest, &data)?;
        imported_files += 1;
        if existed {
            overwritten_files += 1;
        }
    }

    Ok(ImportBackupReport {
        imported_files,
        skipped_existing,
        overwritten_files,
        skipped_credentials,
        backup_path,
        warnings,
    })
}

pub fn import_agent_backup(req: &ImportBackupRequest) -> Result<ImportBackupReport, String> {
    let (home, roaming, local_app) = resolve_default_dirs();
    let bdir = backups_dir()?;
    let report = import_backup_with_dirs(req, &home, roaming.as_deref(), local_app.as_deref(), &bdir)?;
    append_audit_log(DataManagerAuditEntry {
        timestamp_ms: now_ms(),
        action: "import_backup".to_string(),
        agent_id: if req.agent_ids.len() == 1 {
            req.agent_ids[0].clone()
        } else {
            "all".to_string()
        },
        target_count: report.imported_files,
        bytes: 0,
        delete_mode: None,
        backup_path: report.backup_path.clone(),
        summary: format!(
            "导入 {} 个文件（覆盖 {}，跳过已存在 {}，跳过凭据 {}）",
            report.imported_files,
            report.overwritten_files,
            report.skipped_existing,
            report.skipped_credentials
        ),
    });
    Ok(report)
}

pub fn list_local_backups() -> Result<Vec<LocalBackupSnapshot>, String> {
    let bdir = backups_dir()?;
    let mut out = Vec::new();
    let Ok(rd) = fs::read_dir(&bdir) else {
        return Ok(out);
    };
    for entry in rd.flatten() {
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if !meta.is_file() || meta.file_type().is_symlink() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if !name.to_ascii_lowercase().ends_with(".zip") {
            continue;
        }
        let kind = if name.starts_with("pre-delete-") {
            "pre_delete"
        } else if name.starts_with("pre-import-") {
            "pre_import"
        } else {
            "manual"
        };
        let modified_ms = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        let (file_count, contains_credentials) = File::open(&path)
            .ok()
            .and_then(|f| ZipArchive::new(f).ok())
            .and_then(|mut a| read_manifest(&mut a).ok())
            .map(|m| {
                (
                    Some(m.entries.len()),
                    m.include_credentials || m.entries.iter().any(|e| e.kind == "credential"),
                )
            })
            .unwrap_or((None, false));

        out.push(LocalBackupSnapshot {
            name,
            path: path.to_string_lossy().to_string(),
            kind: kind.to_string(),
            size_bytes: meta.len(),
            modified_ms,
            file_count,
            contains_credentials,
        });
    }
    out.sort_by(|a, b| b.modified_ms.cmp(&a.modified_ms));
    Ok(out)
}

pub fn delete_local_backup(path: &str) -> Result<(), String> {
    let bdir = backups_dir()?;
    let target = PathBuf::from(path.trim());
    if !target.exists() {
        return Err("备份文件不存在".to_string());
    }
    let canon_dir = fs::canonicalize(&bdir).map_err(|e| format!("无法定位备份目录: {e}"))?;
    let canon_target = fs::canonicalize(&target).map_err(|e| format!("无法定位备份文件: {e}"))?;
    if !canon_target.starts_with(&canon_dir) {
        return Err("禁止删除备份目录以外的文件".to_string());
    }
    trash::delete(&target).map_err(|e| format!("移入回收站失败: {e}"))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn backup_checks_actual_credential_name_and_rejects_wrong_member_size() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("home");
        let dst = dir.path().join("dst");
        let backups = dir.path().join("backups");
        let archive = backups.join("example.zip");
        fs::create_dir_all(&home).unwrap();
        let path = home.join("auth.json");
        fs::write(&path, b"dummy").unwrap();
        let files = [("codex".into(), "Codex".into(), "config".into(), path)];
        write_zip_from_items(&archive, &files, false, &home, None, None).unwrap();
        let preview = preview_backup_with_dirs(&archive, &dst, None, None).unwrap();
        assert!(preview.contains_credentials);
        assert_eq!(preview.agents[0].credential_files, 1);
        let req = ImportBackupRequest {
            preview_id: preview.preview_id,
            archive_path: preview.archive_path,
            conflict_policy: "skip".into(),
            allow_credentials: false,
            agent_ids: vec![],
        };
        let report = import_backup_with_dirs(&req, &dst, None, None, &backups).unwrap();
        assert_eq!(report.skipped_credentials, 1);
        assert!(!dst.join("auth.json").exists());
        let mut zip = ZipArchive::new(File::open(&archive).unwrap()).unwrap();
        let mut manifest = read_manifest(&mut zip).unwrap();
        manifest.entries[0].size_bytes = 1;
        assert!(verify_member(&mut zip, &manifest.entries[0]).is_err());
        manifest.entries.push(manifest.entries[0].clone());
        assert!(import_targets(&manifest, &dst, None, None).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn locked_attachment_cancels_pre_delete_snapshot_and_keeps_originals() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("home");
        let project = home.join("sessions");
        let attachments = project.join("attachments");
        let backups = dir.path().join("backups");
        fs::create_dir_all(&attachments).unwrap();
        let image = attachments.join("sample.png");
        let chat = project.join("session.jsonl");
        fs::write(&image, b"attachment").unwrap();
        fs::write(&chat, b"chat").unwrap();
        let items = [("codex".into(), "Codex".into(), project)];
        let snapshot = || pre_delete_snapshot_at(&items, &backups, &home, None, None);
        // 用系统共享模式制造真实的读取冲突，不需要打开用户的客户端或会话。
        let lock = File::options().read(true).share_mode(0).open(&image).unwrap();
        assert!(snapshot().is_err());
        assert_eq!(fs::read_dir(&backups).unwrap().count(), 0);
        drop(lock);
        assert_eq!(fs::read(&chat).unwrap(), b"chat");
        assert_eq!(fs::read(&image).unwrap(), b"attachment");
        let verified = snapshot().unwrap();
        assert!(verified.covers(&chat) && verified.covers(&image));
    }

    #[test]
    fn corrupt_last_member_aborts_before_first_write() {
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("src");
        let dst = dir.path().join("dst");
        let backups = dir.path().join("backups");
        let archive = backups.join("source.zip");
        fs::create_dir_all(&src).unwrap();
        let items = ["chat.jsonl", "attachment.png"].map(|name| {
            let path = src.join(name);
            fs::write(&path, name).unwrap();
            ("codex".into(), "Codex".into(), "session".into(), path)
        });
        write_zip_from_items(&archive, &items, false, &src, None, None).unwrap();
        let preview = preview_backup_with_dirs(&archive, &dst, None, None).unwrap();
        // 保留清单，只破坏最后一个成员的压缩数据。即使先前预览通过也不能先写入第一项。
        let mut zip = ZipArchive::new(File::open(&archive).unwrap()).unwrap();
        let manifest = read_manifest(&mut zip).unwrap();
        let offset = zip.by_name(&manifest.entries[1].archive_path).unwrap().data_start();
        drop(zip);
        let mut bytes = fs::read(&archive).unwrap();
        bytes[offset as usize] ^= 0xff;
        fs::write(&archive, bytes).unwrap();
        assert!(!preview_backup_with_dirs(&archive, &dst, None, None).unwrap().checksum_valid);
        let req = ImportBackupRequest {
            preview_id: preview.preview_id,
            archive_path: preview.archive_path,
            conflict_policy: "skip".into(),
            allow_credentials: false,
            agent_ids: vec![],
        };
        assert!(import_backup_with_dirs(&req, &dst, None, None, &backups).is_err());
        assert!(!dst.exists());
    }

    #[test]
    fn preview_must_match_archive_and_targets_before_any_import() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("home");
        let backups = dir.path().join("backups");
        let archive = backups.join("example.zip");
        let first = home.join("first.jsonl");
        let last = home.join("last.jsonl");
        fs::create_dir_all(&home).unwrap();
        fs::write(&first, b"first").unwrap();
        fs::write(&last, b"backup").unwrap();
        let files = [first.clone(), last.clone()].map(|path|
            ("codex".into(), "Codex".into(), "session".into(), path));
        write_zip_from_items(&archive, &files, false, &home, None, None).unwrap();
        fs::remove_file(&first).unwrap();
        fs::write(&last, b"old").unwrap();
        let preview = preview_backup_with_dirs(&archive, &home, None, None).unwrap();
        let request = ImportBackupRequest {
            preview_id: preview.preview_id,
            archive_path: preview.archive_path,
            conflict_policy: "overwrite_with_backup".into(),
            allow_credentials: false,
            agent_ids: vec![],
        };
        // 客户端在用户确认前保存了同长度的新内容，第一项也不能先行写入。
        fs::write(&last, b"new").unwrap();
        let restore = || import_backup_with_dirs(&request, &home, None, None, &backups);
        assert!(restore().unwrap_err().contains("重新预览"));
        assert!(!first.exists());
        assert_eq!(fs::read(&last).unwrap(), b"new");
        fs::write(&last, b"old").unwrap();
        write_zip_from_items(&archive, &files[1..], false, &home, None, None).unwrap();
        assert!(restore().unwrap_err().contains("重新预览"));
        assert_eq!(fs::read_dir(&backups).unwrap().count(), 1);
    }

    #[test]
    fn import_many_sessions_preserves_all_contents() {
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("src");
        let dst = dir.path().join("dst");
        let backups = dir.path().join("backups");
        let archive = backups.join("sessions.zip");
        fs::create_dir_all(&src).unwrap();
        // 合成 64 MiB 可压缩会话，不依赖真实账号。单独运行本例可以记录整个进程的峰值内存。
        let count = if std::env::var_os("SONGSONG_BENCH_BACKUP").is_some() { 32 } else { 2 };
        let files: Vec<_> = (0..count as u8).map(|id| {
            let path = src.join(format!("{id}.jsonl"));
            fs::write(&path, vec![id; 2 * 1024 * 1024]).unwrap();
            ("codex".into(), "Codex".into(), "session".into(), path)
        }).collect();
        write_zip_from_items(&archive, &files, false, &src, None, None).unwrap();
        let preview = preview_backup_with_dirs(&archive, &dst, None, None).unwrap();
        assert!(preview.checksum_valid);
        let result = import_backup_with_dirs(&ImportBackupRequest {
            preview_id: preview.preview_id,
            archive_path: preview.archive_path,
            conflict_policy: "skip".into(),
            allow_credentials: false,
            agent_ids: vec![],
        }, &dst, None, None, &backups).unwrap();
        assert_eq!(result.imported_files, files.len());
        for (_, _, _, path) in files {
            assert_eq!(fs::read(dst.join(path.file_name().unwrap())).unwrap(), fs::read(path).unwrap());
        }
    }

    #[test]
    fn export_preview_and_import_respects_credentials_and_conflict_backup() {
        let dir = tempfile::tempdir().unwrap();
        let src_home = dir.path().join("src_home");
        let dst_home = dir.path().join("dst_home");
        let backup_dir = dir.path().join("backups");
        let codex = src_home.join(".codex");
        fs::create_dir_all(codex.join("sessions")).unwrap();
        fs::create_dir_all(codex.join("Cache")).unwrap();
        fs::write(codex.join("sessions/chat1.jsonl"), b"{\"msg\":\"hello\"}").unwrap();
        fs::write(codex.join("config.toml"), b"model = \"gpt\"").unwrap();
        fs::write(codex.join("auth.json"), b"{\"token\":\"secret\"}").unwrap();
        fs::write(codex.join("Cache/junk.bin"), b"ignored").unwrap();

        let archive_path = backup_dir.join("test-export.zip");
        let export = export_backup_with_dirs(
            &ExportBackupRequest {
                agent_ids: vec!["codex".to_string()],
                session_paths: vec![],
                include_sessions: true,
                include_configs: true,
                include_credentials: false,
                destination_path: Some(archive_path.to_string_lossy().to_string()),
                save_local_snapshot: false,
            },
            &src_home,
            None,
            None,
            &backup_dir,
        )
        .unwrap();
        assert_eq!(export.file_count, 2); // session + config; no auth.json, no Cache

        let preview = preview_backup_with_dirs(&archive_path, &dst_home, None, None).unwrap();
        assert!(preview.checksum_valid);
        assert!(!preview.contains_credentials);
        assert_eq!(preview.total_files, 2);

        // Pre-seed conflicting config in dst_home
        let dst_codex = dst_home.join(".codex");
        fs::create_dir_all(&dst_codex).unwrap();
        fs::write(dst_codex.join("config.toml"), b"old-config").unwrap();

        // Safe merge (skip existing)
        let merged = import_backup_with_dirs(
            &ImportBackupRequest {
                preview_id: preview_backup_with_dirs(&archive_path, &dst_home, None, None).unwrap().preview_id,
                archive_path: archive_path.to_string_lossy().to_string(),
                conflict_policy: "skip".to_string(),
                allow_credentials: false,
                agent_ids: vec![],
            },
            &dst_home,
            None,
            None,
            &backup_dir,
        )
        .unwrap();
        assert_eq!(merged.imported_files, 1);
        assert_eq!(merged.skipped_existing, 1);
        assert_eq!(fs::read(dst_codex.join("config.toml")).unwrap(), b"old-config");
        assert!(dst_codex.join("sessions/chat1.jsonl").exists());

        // Overwrite with automatic pre-import backup
        let over = import_backup_with_dirs(
            &ImportBackupRequest {
                preview_id: preview_backup_with_dirs(&archive_path, &dst_home, None, None).unwrap().preview_id,
                archive_path: archive_path.to_string_lossy().to_string(),
                conflict_policy: "overwrite_with_backup".to_string(),
                allow_credentials: false,
                agent_ids: vec![],
            },
            &dst_home,
            None,
            None,
            &backup_dir,
        )
        .unwrap();
        assert_eq!(over.overwritten_files, 2);
        assert!(over.backup_path.is_some());
        assert_eq!(fs::read(dst_codex.join("config.toml")).unwrap(), b"model = \"gpt\"");
    }

    #[test]
    fn deletion_snapshot_aborts_on_oversize_protected_or_missing_inputs() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("home");
        let bdir = dir.path().join("backups");
        fs::create_dir_all(&home).unwrap();
        let small = home.join("small.jsonl");
        let large = home.join("large.jsonl");
        fs::write(&small, b"original").unwrap();
        File::create(&large).unwrap().set_len(MAX_SINGLE_FILE_BYTES + 1).unwrap();
        let take = |path| pre_delete_snapshot_at(
            &[("codex".into(), "Codex".into(), small.clone()), ("codex".into(), "Codex".into(), path)],
            &bdir, &home, None, None,
        );
        assert!(take(large.clone()).err().unwrap().contains("large.jsonl"));
        assert!(take(home.join("gone")).is_err());
        let protected = home.join("nested");
        fs::create_dir_all(&protected).unwrap();
        fs::write(protected.join("auth.json"), b"protected").unwrap();
        assert!(take(protected).is_err());
        assert_eq!(fs::read(small).unwrap(), b"original");
        assert_eq!(fs::metadata(large).unwrap().len(), MAX_SINGLE_FILE_BYTES + 1);
        assert!(!bdir.exists() || fs::read_dir(bdir).unwrap().count() == 0);
    }

    #[test]
    fn cleanup_only_deletes_verified_files_and_snapshot_restores_logs() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("home");
        let bdir = dir.path().join("backups");
        let root = home.join("sessions");
        fs::create_dir_all(root.join("logs")).unwrap();
        let log = root.join("logs/run.log");
        let changed = root.join("chat.jsonl");
        fs::write(&log, b"original log").unwrap();
        fs::write(&changed, b"old").unwrap();
        let snapshot = pre_delete_snapshot_at(
            &[("codex".into(), "Codex".into(), root.clone())], &bdir, &home, None, None,
        ).unwrap();
        // 模拟备份刚结束时客户端又改写同长度文件、创建新文件。
        fs::write(&changed, b"new").unwrap();
        fs::write(root.join("new.jsonl"), b"extra").unwrap();
        let (mut bytes, mut files, mut dirs, mut skipped) = (0, 0, 0, 0);
        agent_data_manager::delete_path_contents_safe(
            &root, agent_data_manager::DeleteMode::Permanent, Some(&snapshot),
            &mut bytes, &mut files, &mut dirs, &mut skipped,
        );
        assert_eq!((files, skipped), (1, 2));
        assert!(!log.exists());
        assert_eq!(fs::read(root.join("new.jsonl")).unwrap(), b"extra");
        let restored = import_backup_with_dirs(&ImportBackupRequest {
            preview_id: preview_backup_with_dirs(&snapshot.path, &home, None, None).unwrap().preview_id,
            archive_path: snapshot.path.to_string_lossy().into_owned(),
            conflict_policy: "skip".into(),
            allow_credentials: false,
            agent_ids: vec![],
        }, &home, None, None, &bdir).unwrap();
        assert_eq!(restored.imported_files, 1);
        assert_eq!(fs::read(log).unwrap(), b"original log");
        assert_eq!(fs::read(changed).unwrap(), b"new");
    }

    #[test]
    fn partial_rollback_snapshot_must_not_overwrite_any_original() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("home");
        let backups = dir.path().join("backups");
        fs::create_dir_all(&home).unwrap();
        let small = home.join("small.jsonl");
        let large = home.join("large.jsonl");
        let archive = backups.join("source.zip");
        let items: Vec<_> = [small.clone(), large.clone()].into_iter().map(|path| {
            fs::write(&path, b"replacement").unwrap();
            ("codex".into(), "Codex".into(), "session".into(), path)
        }).collect();
        write_zip_from_items(&archive, &items, false, &home, None, None).unwrap();
        fs::write(&small, b"keep me").unwrap();
        // 只设置文件长度，避免给测试分配 256 MiB 内存。
        File::create(&large).unwrap().set_len(MAX_SINGLE_FILE_BYTES + 1).unwrap();
        let result = import_backup_with_dirs(&ImportBackupRequest {
            preview_id: preview_backup_with_dirs(&archive, &home, None, None).unwrap().preview_id,
            archive_path: archive.to_string_lossy().into_owned(),
            conflict_policy: "overwrite_with_backup".into(),
            allow_credentials: false,
            agent_ids: vec![],
        }, &home, None, None, &backups);
        assert!(result.unwrap_err().contains("large.jsonl"));
        assert_eq!(fs::read(small).unwrap(), b"keep me");
        assert_eq!(fs::metadata(large).unwrap().len(), MAX_SINGLE_FILE_BYTES + 1);
        assert_eq!(fs::read_dir(backups).unwrap().count(), 1);
    }

    #[test]
    fn validate_safe_relative_rejects_zip_slip() {
        assert!(validate_safe_relative("../evil.txt").is_err());
        assert!(validate_safe_relative("a/../../evil.txt").is_err());
        assert!(validate_safe_relative("/etc/passwd").is_err());
        assert!(validate_safe_relative("C:/Windows/win.ini").is_err());
        assert!(validate_safe_relative("a\\b.txt").is_err());
        assert!(validate_safe_relative("sessions/chat.jsonl").is_ok());
    }
}
