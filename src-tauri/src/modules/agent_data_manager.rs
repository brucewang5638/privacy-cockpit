//! Read-only disk accounting and strictly whitelisted safe cleanup across all
//! installed AI coding agents and Songsong Desk itself.
//!
//! Safety guarantees:
//! 1. Traversal uses `symlink_metadata()` and NEVER follows symlinks/junctions.
//! 2. Per-root traversal is bounded (`MAX_ENTRIES_PER_ROOT`) and marks `incomplete = true`.
//! 3. Core credentials/configs (`auth.json`, `.credentials.json`, `settings.json`,
//!    `config.toml`, `state.vscdb`, DPAPI vault, provider manifests, `accounts.json`, etc.)
//!    are classified as `core` and HARD-BLOCKED from deletion even inside subdirectories.
//! 4. Cleanup ONLY executes against target IDs verified by the last scan registry.
//! 5. `sessions` targets are never cleaned unless `allow_sessions == true`.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

const MAX_ENTRIES_PER_ROOT: usize = 60_000;

const PROTECTED_FILENAMES: &[&str] = &[
    "auth.json",
    ".credentials.json",
    ".claude.json",
    "settings.json",
    "config.toml",
    "state.vscdb",
    "state.vscdb.backup",
    "accounts.json",
    "privacy_dpapi_vault.json",
    "privacy_dpapi_vault.json.bak",
    "privacy_consent.json",
    "privacy_consent.json.bak",
    "vault_manifest.json",
    "songsong_custom_providers.json",
    "cc-switch.db",
    "agy_accounts.json",
    "codex_oauth_auth.json",
];

#[derive(Debug, Clone)]
struct ValidatedTarget {
    agent_id: String,
    category: String,
    path: PathBuf,
    allowed_root: PathBuf,
}

static LAST_SCAN_TARGETS: LazyLock<Mutex<HashMap<String, ValidatedTarget>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DataBucketSizes {
    pub cache: u64,
    pub logs: u64,
    pub temp: u64,
    pub sessions: u64,
    pub core: u64,
    pub total: u64,
    pub safe_cleanable: u64,
}

impl DataBucketSizes {
    fn recompute_totals(&mut self) {
        self.safe_cleanable = self
            .cache
            .saturating_add(self.logs)
            .saturating_add(self.temp);
        self.total = self
            .safe_cleanable
            .saturating_add(self.sessions)
            .saturating_add(self.core);
    }

    fn add(&mut self, cat: &str, bytes: u64) {
        match cat {
            "cache" => self.cache = self.cache.saturating_add(bytes),
            "logs" => self.logs = self.logs.saturating_add(bytes),
            "temp" => self.temp = self.temp.saturating_add(bytes),
            "sessions" => self.sessions = self.sessions.saturating_add(bytes),
            _ => self.core = self.core.saturating_add(bytes),
        }
        self.recompute_totals();
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CleanableTarget {
    pub id: String,
    pub agent_id: String,
    pub category: String, // "cache" | "logs" | "temp" | "sessions"
    pub label: String,
    pub path: String,
    pub bytes: u64,
    pub file_count: u64,
    pub safe_by_default: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentStorageEntry {
    pub agent_id: String,
    pub name: String,
    pub detected: bool,
    pub roots: Vec<String>,
    pub sizes: DataBucketSizes,
    pub cleanable_targets: Vec<CleanableTarget>,
    pub incomplete: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentDataOverview {
    pub scanned_at_ms: u64,
    pub total_bytes: u64,
    pub safe_cleanable_bytes: u64,
    pub sessions_bytes: u64,
    pub core_bytes: u64,
    pub agents: Vec<AgentStorageEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CleanupItemOutcome {
    pub target_id: String,
    pub path: String,
    pub category: String,
    pub status: String, // "cleaned" | "partial" | "skipped_locked" | "rejected" | "missing"
    pub freed_bytes: u64,
    pub deleted_files: u64,
    pub skipped_files: u64,
    pub message: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentCleanupReport {
    pub freed_bytes: u64,
    pub deleted_files: u64,
    pub deleted_dirs: u64,
    pub skipped_locked: u64,
    pub rejected: u64,
    pub items: Vec<CleanupItemOutcome>,
}

fn target_id_for(agent_id: &str, path: &Path) -> String {
    let mut hasher = Sha256::new();
    hasher.update(agent_id.as_bytes());
    hasher.update(b"::");
    hasher.update(path.to_string_lossy().as_bytes());
    let digest = hasher.finalize();
    format!(
        "dm-{}",
        digest[..8]
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>()
    )
}

fn is_protected_filename(path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
        return false;
    };
    let lower = name.to_ascii_lowercase();
    PROTECTED_FILENAMES.iter().any(|p| *p == lower) || lower.ends_with(".bak")
}

fn classify_entry_name(name: &str, is_dir: bool) -> &'static str {
    let lower = name.to_ascii_lowercase();
    if PROTECTED_FILENAMES.iter().any(|p| *p == lower)
        || (!is_dir && lower.ends_with(".bak"))
        || (is_dir && (lower == "worktrees" || lower == "backups"))
    {
        return "core";
    }
    if lower == "cache"
        || lower == "caches"
        || lower == "code cache"
        || lower == "gpucache"
        || lower == "dawncache"
        || lower == "dawngraphitecache"
        || lower == "dawnwebgpucache"
        || lower == "cacheddata"
        || lower == "cachedextensionvsixs"
        || lower == "shadercache"
        || lower == "blob_storage"
        || lower == "compile-cache"
        || lower == "cursor-compile-cache"
        || lower == "cachestorage"
        || (!is_dir && lower.ends_with(".cache"))
    {
        return "cache";
    }
    if lower == "logs"
        || lower == "log"
        || lower == "crashpad"
        || lower == "crash reports"
        || (!is_dir
            && (lower.ends_with(".log")
                || lower.contains(".log.")
                || lower.ends_with(".dmp")))
    {
        return "logs";
    }
    if lower == "tmp"
        || lower == "temp"
        || lower == "temp-login"
        || (!is_dir && lower.ends_with(".tmp"))
    {
        return "temp";
    }
    if lower == "sessions"
        || lower == "history"
        || lower == "conversations"
        || lower == "transcripts"
        || lower == "warmup_history.json"
    {
        return "sessions";
    }
    "core"
}

fn category_label(cat: &str, name: &str) -> String {
    match cat {
        "cache" => format!("缓存 · {name}"),
        "logs" => format!("日志 · {name}"),
        "temp" => format!("临时文件 · {name}"),
        "sessions" => format!("会话/历史 · {name}"),
        _ => name.to_string(),
    }
}

/// Computes total size & file count without following symlinks.
fn measure_path(path: &Path, remaining_entries: &mut usize) -> (u64, u64, bool) {
    let Ok(meta) = fs::symlink_metadata(path) else {
        return (0, 0, false);
    };
    if meta.file_type().is_symlink() {
        return (0, 0, false);
    }
    if meta.is_file() {
        return (meta.len(), 1, false);
    }
    if !meta.is_dir() {
        return (0, 0, false);
    }

    let mut stack = vec![path.to_path_buf()];
    let mut bytes = 0u64;
    let mut files = 0u64;
    let mut incomplete = false;

    while let Some(dir) = stack.pop() {
        let Ok(entries) = fs::read_dir(&dir) else {
            incomplete = true;
            continue;
        };
        for entry in entries.flatten() {
            if *remaining_entries == 0 {
                incomplete = true;
                return (bytes, files, incomplete);
            }
            *remaining_entries -= 1;
            let p = entry.path();
            let Ok(m) = fs::symlink_metadata(&p) else {
                incomplete = true;
                continue;
            };
            if m.file_type().is_symlink() {
                continue;
            }
            if m.is_file() {
                bytes = bytes.saturating_add(m.len());
                files = files.saturating_add(1);
            } else if m.is_dir() {
                stack.push(p);
            }
        }
    }

    (bytes, files, incomplete)
}

fn scan_root_dir(
    agent_id: &str,
    root: &Path,
    sizes: &mut DataBucketSizes,
    targets: &mut Vec<CleanableTarget>,
    registry: &mut HashMap<String, ValidatedTarget>,
) -> bool {
    let Ok(meta) = fs::symlink_metadata(root) else {
        return false;
    };
    if meta.file_type().is_symlink() {
        return false;
    }
    let mut remaining = MAX_ENTRIES_PER_ROOT;
    if meta.is_file() {
        sizes.add("core", meta.len());
        return false;
    }
    let Ok(rd) = fs::read_dir(root) else {
        return true;
    };

    let mut incomplete = false;
    for entry in rd.flatten() {
        if remaining == 0 {
            incomplete = true;
            break;
        }
        remaining -= 1;
        let path = entry.path();
        let Ok(m) = fs::symlink_metadata(&path) else {
            incomplete = true;
            continue;
        };
        if m.file_type().is_symlink() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        let cat = classify_entry_name(&name, m.is_dir());

        if m.is_file() {
            let len = m.len();
            sizes.add(cat, len);
            if cat != "core" && len > 0 && !is_protected_filename(&path) {
                let tid = target_id_for(agent_id, &path);
                registry.insert(
                    tid.clone(),
                    ValidatedTarget {
                        agent_id: agent_id.to_string(),
                        category: cat.to_string(),
                        path: path.clone(),
                        allowed_root: root.to_path_buf(),
                    },
                );
                targets.push(CleanableTarget {
                    id: tid,
                    agent_id: agent_id.to_string(),
                    category: cat.to_string(),
                    label: category_label(cat, &name),
                    path: path.to_string_lossy().to_string(),
                    bytes: len,
                    file_count: 1,
                    safe_by_default: cat != "sessions",
                });
            }
            continue;
        }

        if m.is_dir() {
            if cat != "core" {
                let (b, f, inc) = measure_path(&path, &mut remaining);
                if inc {
                    incomplete = true;
                }
                sizes.add(cat, b);
                if b > 0 {
                    let tid = target_id_for(agent_id, &path);
                    registry.insert(
                        tid.clone(),
                        ValidatedTarget {
                            agent_id: agent_id.to_string(),
                            category: cat.to_string(),
                            path: path.clone(),
                            allowed_root: root.to_path_buf(),
                        },
                    );
                    targets.push(CleanableTarget {
                        id: tid,
                        agent_id: agent_id.to_string(),
                        category: cat.to_string(),
                        label: category_label(cat, &name),
                        path: path.to_string_lossy().to_string(),
                        bytes: b,
                        file_count: f,
                        safe_by_default: cat != "sessions",
                    });
                }
            } else {
                // One level deeper for Electron/Chromium dirs like `User/Cache` or `CachedData`
                let Ok(sub_rd) = fs::read_dir(&path) else {
                    incomplete = true;
                    continue;
                };
                for sub in sub_rd.flatten() {
                    if remaining == 0 {
                        incomplete = true;
                        break;
                    }
                    remaining -= 1;
                    let sp = sub.path();
                    let Ok(sm) = fs::symlink_metadata(&sp) else {
                        incomplete = true;
                        continue;
                    };
                    if sm.file_type().is_symlink() {
                        continue;
                    }
                    let sname = sub.file_name().to_string_lossy().to_string();
                    let scat = classify_entry_name(&sname, sm.is_dir());
                    let (sb, sf, sinc) = measure_path(&sp, &mut remaining);
                    if sinc {
                        incomplete = true;
                    }
                    sizes.add(scat, sb);
                    if scat != "core" && sb > 0 && !is_protected_filename(&sp) {
                        let tid = target_id_for(agent_id, &sp);
                        registry.insert(
                            tid.clone(),
                            ValidatedTarget {
                                agent_id: agent_id.to_string(),
                                category: scat.to_string(),
                                path: sp.clone(),
                                allowed_root: root.to_path_buf(),
                            },
                        );
                        targets.push(CleanableTarget {
                            id: tid,
                            agent_id: agent_id.to_string(),
                            category: scat.to_string(),
                            label: category_label(scat, &format!("{name}/{sname}")),
                            path: sp.to_string_lossy().to_string(),
                            bytes: sb,
                            file_count: sf,
                            safe_by_default: scat != "sessions",
                        });
                    }
                }
            }
        }
    }

    incomplete
}

fn agent_specs(
    home: &Path,
    roaming: Option<&Path>,
    local_app: Option<&Path>,
) -> Vec<(&'static str, &'static str, Vec<PathBuf>)> {
    let push_opt = |base: Option<&Path>, name: &str| -> Option<PathBuf> {
        base.map(|p| p.join(name))
    };
    let compact = |items: Vec<Option<PathBuf>>| -> Vec<PathBuf> {
        let mut seen = HashSet::new();
        items
            .into_iter()
            .flatten()
            .filter(|p| p.exists() && seen.insert(p.clone()))
            .collect()
    };

    vec![
        (
            "codex",
            "Codex",
            compact(vec![
                Some(home.join(".codex")),
                push_opt(roaming, "Codex"),
                push_opt(local_app, "Codex"),
            ]),
        ),
        (
            "claude_manager",
            "Claude",
            compact(vec![
                Some(home.join(".claude")),
                push_opt(roaming, "Claude"),
                push_opt(local_app, "Claude"),
                push_opt(local_app, "claude-cli-nodejs"),
            ]),
        ),
        (
            "antigravity",
            "Antigravity",
            compact(vec![
                push_opt(roaming, "Antigravity"),
                push_opt(roaming, "Antigravity IDE"),
                push_opt(local_app, "antigravity"),
                push_opt(local_app, "agy"),
                Some(home.join(".antigravity_tools")),
            ]),
        ),
        (
            "cursor",
            "Cursor",
            compact(vec![
                push_opt(roaming, "Cursor"),
                push_opt(local_app, "cursor-agent"),
                push_opt(local_app, "cursor-compile-cache"),
            ]),
        ),
        (
            "github-copilot",
            "GitHub Copilot",
            compact(vec![
                Some(home.join(".copilot")),
                push_opt(local_app, "copilot"),
            ]),
        ),
        (
            "windsurf",
            "Windsurf",
            compact(vec![
                push_opt(roaming, "Windsurf"),
                Some(home.join(".codeium").join("windsurf")),
            ]),
        ),
        (
            "kiro",
            "Kiro",
            compact(vec![push_opt(roaming, "Kiro")]),
        ),
        (
            "gemini_desktop",
            "Gemini Desktop",
            compact(vec![
                Some(home.join(".gemini")),
                push_opt(roaming, "Gemini"),
            ]),
        ),
        ("trae", "Trae", compact(vec![push_opt(roaming, "Trae")])),
        (
            "codebuddy",
            "CodeBuddy",
            compact(vec![push_opt(roaming, "CodeBuddy")]),
        ),
        (
            "workbuddy",
            "WorkBuddy",
            compact(vec![push_opt(roaming, "WorkBuddy")]),
        ),
        ("qoder", "Qoder", compact(vec![push_opt(roaming, "Qoder")])),
        (
            "zed",
            "Zed",
            compact(vec![push_opt(local_app, "Zed"), push_opt(roaming, "Zed")]),
        ),
        ("zcode", "ZCode", compact(vec![push_opt(roaming, "ZCode")])),
        (
            "songsong_desk",
            "隐私工作台（自身）",
            compact(vec![
                Some(home.join(crate::modules::data_paths::DATA_DIR)),
                Some(home.join(crate::modules::data_paths::DEV_DATA_DIR)),
                push_opt(local_app, "privacy-cockpit"),
                push_opt(local_app, "privacy-cockpit-dev"),
                push_opt(local_app, "io.github.brucewang5638.privacycockpit"),
            ]),
        ),
    ]
}

fn scan_with_registry(
    home: &Path,
    roaming: Option<&Path>,
    local_app: Option<&Path>,
) -> (AgentDataOverview, HashMap<String, ValidatedTarget>) {
    let mut registry = HashMap::new();
    let mut agents = Vec::new();
    let mut total_bytes = 0u64;
    let mut safe_cleanable_bytes = 0u64;
    let mut sessions_bytes = 0u64;
    let mut core_bytes = 0u64;

    for (agent_id, name, roots) in agent_specs(home, roaming, local_app) {
        let mut sizes = DataBucketSizes::default();
        let mut targets = Vec::new();
        let mut incomplete = false;
        let detected = !roots.is_empty();

        for r in &roots {
            if scan_root_dir(agent_id, r, &mut sizes, &mut targets, &mut registry) {
                incomplete = true;
            }
        }
        targets.sort_by(|a, b| b.bytes.cmp(&a.bytes));

        total_bytes = total_bytes.saturating_add(sizes.total);
        safe_cleanable_bytes = safe_cleanable_bytes.saturating_add(sizes.safe_cleanable);
        sessions_bytes = sessions_bytes.saturating_add(sizes.sessions);
        core_bytes = core_bytes.saturating_add(sizes.core);

        if detected {
            agents.push(AgentStorageEntry {
                agent_id: agent_id.to_string(),
                name: name.to_string(),
                detected,
                roots: roots
                    .into_iter()
                    .map(|p| p.to_string_lossy().to_string())
                    .collect(),
                sizes,
                cleanable_targets: targets,
                incomplete,
            });
        }
    }

    agents.sort_by(|a, b| b.sizes.total.cmp(&a.sizes.total));
    let scanned_at_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);

    let overview = AgentDataOverview {
        scanned_at_ms,
        total_bytes,
        safe_cleanable_bytes,
        sessions_bytes,
        core_bytes,
        agents,
    };
    (overview, registry)
}

pub fn scan_all_agents() -> AgentDataOverview {
    let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
    let roaming = dirs::config_dir();
    let local_app = dirs::data_local_dir();
    let (overview, registry) = scan_with_registry(&home, roaming.as_deref(), local_app.as_deref());
    if let Ok(mut guard) = LAST_SCAN_TARGETS.lock() {
        *guard = registry;
    }
    overview
}

fn delete_path_contents_safe(
    target: &Path,
    freed: &mut u64,
    deleted_files: &mut u64,
    deleted_dirs: &mut u64,
    skipped_files: &mut u64,
) {
    let Ok(meta) = fs::symlink_metadata(target) else {
        return;
    };
    if meta.file_type().is_symlink() || is_protected_filename(target) {
        *skipped_files += 1;
        return;
    }
    if meta.is_file() {
        let len = meta.len();
        match fs::remove_file(target) {
            Ok(()) => {
                *freed = freed.saturating_add(len);
                *deleted_files += 1;
            }
            Err(_) => {
                *skipped_files += 1;
            }
        }
        return;
    }
    if !meta.is_dir() {
        return;
    }

    let Ok(rd) = fs::read_dir(target) else {
        *skipped_files += 1;
        return;
    };
    for entry in rd.flatten() {
        let p = entry.path();
        let Ok(m) = fs::symlink_metadata(&p) else {
            *skipped_files += 1;
            continue;
        };
        if m.file_type().is_symlink() || is_protected_filename(&p) {
            *skipped_files += 1;
            continue;
        }
        if m.is_dir() {
            delete_path_contents_safe(&p, freed, deleted_files, deleted_dirs, skipped_files);
            if fs::remove_dir(&p).is_ok() {
                *deleted_dirs += 1;
            }
        } else if m.is_file() {
            let len = m.len();
            match fs::remove_file(&p) {
                Ok(()) => {
                    *freed = freed.saturating_add(len);
                    *deleted_files += 1;
                }
                Err(_) => {
                    *skipped_files += 1;
                }
            }
        }
    }
}

fn clean_targets_from_map(
    target_ids: &[String],
    allow_sessions: bool,
    registry: &HashMap<String, ValidatedTarget>,
) -> AgentCleanupReport {
    let mut report = AgentCleanupReport::default();
    let mut seen = HashSet::new();

    for tid in target_ids {
        if !seen.insert(tid.as_str()) {
            continue;
        }
        let Some(vt) = registry.get(tid) else {
            report.rejected += 1;
            report.items.push(CleanupItemOutcome {
                target_id: tid.clone(),
                path: String::new(),
                category: String::new(),
                status: "rejected".to_string(),
                freed_bytes: 0,
                deleted_files: 0,
                skipped_files: 0,
                message: "目标不在最近一次受信任扫描清单中，已拒绝删除。".to_string(),
            });
            continue;
        };
        if vt.category == "sessions" && !allow_sessions {
            report.rejected += 1;
            report.items.push(CleanupItemOutcome {
                target_id: tid.clone(),
                path: vt.path.to_string_lossy().to_string(),
                category: vt.category.clone(),
                status: "rejected".to_string(),
                freed_bytes: 0,
                deleted_files: 0,
                skipped_files: 0,
                message: "未开启「允许清理会话与历史」二次确认，已保护跳过。".to_string(),
            });
            continue;
        }
        if !vt.path.starts_with(&vt.allowed_root) || is_protected_filename(&vt.path) {
            report.rejected += 1;
            report.items.push(CleanupItemOutcome {
                target_id: tid.clone(),
                path: vt.path.to_string_lossy().to_string(),
                category: vt.category.clone(),
                status: "rejected".to_string(),
                freed_bytes: 0,
                deleted_files: 0,
                skipped_files: 0,
                message: "受保护的核心配置或越界路径，硬编码禁止删除。".to_string(),
            });
            continue;
        }
        if !vt.path.exists() {
            report.items.push(CleanupItemOutcome {
                target_id: tid.clone(),
                path: vt.path.to_string_lossy().to_string(),
                category: vt.category.clone(),
                status: "missing".to_string(),
                freed_bytes: 0,
                deleted_files: 0,
                skipped_files: 0,
                message: "路径已不存在，无需清理。".to_string(),
            });
            continue;
        }
        if let Ok(meta) = fs::symlink_metadata(&vt.path) {
            if meta.file_type().is_symlink() {
                report.rejected += 1;
                report.items.push(CleanupItemOutcome {
                    target_id: tid.clone(),
                    path: vt.path.to_string_lossy().to_string(),
                    category: vt.category.clone(),
                    status: "rejected".to_string(),
                    freed_bytes: 0,
                    deleted_files: 0,
                    skipped_files: 0,
                    message: "符号链接/重解析点已拒绝清理。".to_string(),
                });
                continue;
            }
        }

        let mut freed = 0u64;
        let mut del_files = 0u64;
        let mut del_dirs = 0u64;
        let mut skipped = 0u64;
        delete_path_contents_safe(
            &vt.path,
            &mut freed,
            &mut del_files,
            &mut del_dirs,
            &mut skipped,
        );

        let status = if skipped == 0 {
            "cleaned"
        } else if del_files > 0 || freed > 0 {
            "partial"
        } else {
            "skipped_locked"
        };
        let message = match status {
            "cleaned" => format!("已清理 {del_files} 个文件。"),
            "partial" => format!("已清理 {del_files} 个文件，跳过 {skipped} 个被占用或受保护文件。"),
            _ => format!("跳过 {skipped} 个被占用或受保护文件。"),
        };

        report.freed_bytes = report.freed_bytes.saturating_add(freed);
        report.deleted_files = report.deleted_files.saturating_add(del_files);
        report.deleted_dirs = report.deleted_dirs.saturating_add(del_dirs);
        report.skipped_locked = report.skipped_locked.saturating_add(skipped);
        report.items.push(CleanupItemOutcome {
            target_id: tid.clone(),
            path: vt.path.to_string_lossy().to_string(),
            category: vt.category.clone(),
            status: status.to_string(),
            freed_bytes: freed,
            deleted_files: del_files,
            skipped_files: skipped,
            message,
        });
    }

    report
}

pub fn clean_targets(target_ids: &[String], allow_sessions: bool) -> AgentCleanupReport {
    let snapshot = LAST_SCAN_TARGETS
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default();
    clean_targets_from_map(target_ids, allow_sessions, &snapshot)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scan_classifies_cache_logs_temp_sessions_and_protects_core() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("home");
        let codex = home.join(".codex");
        fs::create_dir_all(codex.join("Cache")).unwrap();
        fs::create_dir_all(codex.join("logs")).unwrap();
        fs::create_dir_all(codex.join("tmp")).unwrap();
        fs::create_dir_all(codex.join("sessions")).unwrap();
        fs::write(codex.join("Cache/a.bin"), vec![1u8; 1024]).unwrap();
        fs::write(codex.join("logs/app.log"), vec![2u8; 512]).unwrap();
        fs::write(codex.join("tmp/work.tmp"), vec![3u8; 256]).unwrap();
        fs::write(codex.join("sessions/chat.jsonl"), vec![4u8; 2048]).unwrap();
        fs::write(codex.join("auth.json"), b"{\"synth\":true}").unwrap();

        let (overview, registry) = scan_with_registry(&home, None, None);
        assert_eq!(overview.agents.len(), 1);
        let entry = &overview.agents[0];
        assert_eq!(entry.agent_id, "codex");
        assert_eq!(entry.sizes.cache, 1024);
        assert_eq!(entry.sizes.logs, 512);
        assert_eq!(entry.sizes.temp, 256);
        assert_eq!(entry.sizes.sessions, 2048);
        assert_eq!(entry.sizes.safe_cleanable, 1024 + 512 + 256);
        assert!(entry.sizes.core > 0);
        // Core file auth.json must NEVER appear in cleanable targets or registry
        assert!(!entry.cleanable_targets.iter().any(|t| t.path.ends_with("auth.json")));
        assert!(!registry.values().any(|v| v.path.ends_with("auth.json")));
    }

    #[test]
    fn cleanup_removes_safe_targets_and_never_touches_core_or_unauthorized_sessions() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("home");
        let codex = home.join(".codex");
        fs::create_dir_all(codex.join("Cache")).unwrap();
        fs::create_dir_all(codex.join("sessions")).unwrap();
        fs::write(codex.join("Cache/item.bin"), vec![1u8; 1000]).unwrap();
        // Protected file placed INSIDE cache directory must still survive!
        fs::write(codex.join("Cache/auth.json"), b"protected").unwrap();
        fs::write(codex.join("sessions/s1.jsonl"), vec![2u8; 500]).unwrap();
        fs::write(codex.join("auth.json"), b"root-protected").unwrap();

        let (overview, registry) = scan_with_registry(&home, None, None);
        let ids: Vec<String> = overview.agents[0]
            .cleanable_targets
            .iter()
            .map(|t| t.id.clone())
            .collect();

        // Attempt cleanup WITHOUT allow_sessions
        let report = clean_targets_from_map(&ids, false, &registry);
        assert_eq!(report.freed_bytes, 1000);
        assert_eq!(report.rejected, 1); // sessions rejected
        assert!(!codex.join("Cache/item.bin").exists());
        assert!(codex.join("Cache/auth.json").exists(), "Protected file inside Cache must survive!");
        assert!(codex.join("sessions/s1.jsonl").exists(), "Sessions must survive when not authorized!");
        assert!(codex.join("auth.json").exists());
    }

    #[test]
    fn cleanup_rejects_unknown_ids_and_protected_files() {
        let registry = HashMap::new();
        let report = clean_targets_from_map(&["dm-nonexistent".to_string()], true, &registry);
        assert_eq!(report.rejected, 1);
        assert_eq!(report.freed_bytes, 0);
        assert_eq!(report.items[0].status, "rejected");
    }

    #[test]
    fn protects_backups_worktrees_vault_and_upstream_cockpit_tools_data() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("home");
        let local_app = dir.path().join("local");
        let codex = home.join(".codex");
        fs::create_dir_all(codex.join("worktrees/feature-a")).unwrap();
        fs::create_dir_all(codex.join("backups/snapshot-1")).unwrap();
        fs::write(codex.join("worktrees/feature-a/wip.txt"), b"uncommitted").unwrap();
        fs::write(codex.join("backups/snapshot-1/config.toml"), b"backup").unwrap();
        fs::write(codex.join("config.toml.bak"), b"bak").unwrap();
        fs::write(codex.join("vault_manifest.json"), b"manifest").unwrap();

        // Upstream Cockpit Tools directory must NEVER be scanned as Privacy Cockpit self data.
        let upstream_home = home.join(".cockpit_tools");
        let upstream_local = local_app.join("com.jlcodes.cockpit-tools");
        fs::create_dir_all(upstream_home.join("Cache")).unwrap();
        fs::create_dir_all(upstream_local.join("Cache")).unwrap();
        fs::write(upstream_home.join("Cache/upstream.bin"), b"do-not-touch").unwrap();
        fs::write(upstream_local.join("Cache/upstream.bin"), b"do-not-touch").unwrap();

        let self_dir = home.join(crate::modules::data_paths::DATA_DIR);
        fs::create_dir_all(self_dir.join("Cache")).unwrap();
        fs::write(self_dir.join("Cache/self.bin"), vec![1u8; 64]).unwrap();

        let (overview, registry) = scan_with_registry(&home, None, Some(&local_app));
        let self_entry = overview
            .agents
            .iter()
            .find(|a| a.agent_id == "songsong_desk")
            .expect("self entry");
        for root in &self_entry.roots {
            assert!(!root.contains(".cockpit_tools"));
            assert!(!root.contains("com.jlcodes.cockpit-tools"));
        }
        assert!(!registry
            .values()
            .any(|v| v.path.to_string_lossy().contains(".cockpit_tools")
                || v.path.to_string_lossy().contains("worktrees")
                || v.path.to_string_lossy().contains("backups")
                || v.path.to_string_lossy().ends_with(".bak")
                || v.path.to_string_lossy().ends_with("vault_manifest.json")));

        let codex_entry = overview
            .agents
            .iter()
            .find(|a| a.agent_id == "codex")
            .expect("codex entry");
        assert_eq!(codex_entry.sizes.safe_cleanable, 0);
        assert_eq!(codex_entry.sizes.sessions, 0);
        assert!(codex_entry.sizes.core > 0);
    }
}
