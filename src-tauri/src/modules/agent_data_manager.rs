//! Fast cached, streaming disk accounting and strictly whitelisted safe cleanup
//! across all installed AI coding agents and Privacy Cockpit itself.
//!
//! Safety guarantees:
//! 1. Traversal uses `entry.file_type()` / `symlink_metadata()` and NEVER follows symlinks/junctions.
//! 2. Per-root traversal is bounded (`MAX_ENTRIES_PER_ROOT`) and marks `incomplete = true`.
//! 3. Core credentials/configs (`auth.json`, `.credentials.json`, `settings.json`,
//!    `config.toml`, `state.vscdb`, DPAPI vault, provider manifests, `accounts.json`, etc.)
//!    are classified as `core` and HARD-BLOCKED from deletion even inside subdirectories.
//! 4. Cleanup ONLY executes against target IDs verified by the scan registry.
//! 5. `sessions` targets are never cleaned unless `allow_sessions == true`.
//! 6. Default deletion moves files to the OS Recycle Bin (`DeleteMode::Trash`).

use std::collections::{HashMap, HashSet};
use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::modules::agent_data_backup;
use crate::modules::atomic_write;

const MAX_ENTRIES_PER_ROOT: usize = 60_000;
const LARGE_ITEM_THRESHOLD_BYTES: u64 = 5 * 1024 * 1024; // 5 MB
const MAX_LARGE_ITEMS: usize = 15;
const SCAN_CACHE_FILENAME: &str = "agent_data_scan_cache.json";
const AUDIT_LOG_FILENAME: &str = "data_manager_audit.jsonl";

pub(crate) const PROTECTED_FILENAMES: &[&str] = &[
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

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DeleteMode {
    #[default]
    Trash,
    Permanent,
}

impl DeleteMode {
    pub fn as_str(self) -> &'static str {
        match self {
            DeleteMode::Trash => "trash",
            DeleteMode::Permanent => "permanent",
        }
    }

    pub fn from_option(raw: Option<&str>) -> Self {
        match raw.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
            Some("permanent") => DeleteMode::Permanent,
            _ => DeleteMode::Trash,
        }
    }
}

#[derive(Debug, Clone)]
struct ValidatedTarget {
    agent_id: String,
    agent_name: String,
    category: String,
    path: PathBuf,
    allowed_root: PathBuf,
}

pub const SELF_APP_AGENT_ID: &str = "songsong_desk";
const SELF_APP_NAME: &str = "隐私工作台（自身）";

static LAST_SCAN_TARGETS: LazyLock<Mutex<HashMap<String, ValidatedTarget>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

static LAST_SELF_TARGETS: LazyLock<Mutex<HashMap<String, ValidatedTarget>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

static LAST_SCAN_OVERVIEW: LazyLock<Mutex<Option<AgentDataOverview>>> =
    LazyLock::new(|| Mutex::new(None));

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
pub struct LargeDataItem {
    pub agent_id: String,
    pub agent_name: String,
    pub label: String,
    pub path: String,
    pub category: String,
    pub bytes: u64,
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
    #[serde(default)]
    pub large_items: Vec<LargeDataItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanProgressEvent {
    pub scan_id: String,
    pub completed_agents: usize,
    pub total_agents: usize,
    pub current_agent_id: String,
    pub current_agent_name: String,
    pub percent: u8,
    pub partial_entry: Option<AgentStorageEntry>,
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
    #[serde(default)]
    pub delete_mode: String,
    #[serde(default)]
    pub backup_path: Option<String>,
    pub items: Vec<CleanupItemOutcome>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DataManagerAuditEntry {
    pub timestamp_ms: u64,
    pub action: String, // "clean_targets" | "delete_sessions" | "export_backup" | "import_backup"
    pub agent_id: String,
    pub target_count: usize,
    pub bytes: u64,
    pub delete_mode: Option<String>,
    pub backup_path: Option<String>,
    pub summary: String,
}

pub(crate) fn resolve_default_dirs() -> (PathBuf, Option<PathBuf>, Option<PathBuf>) {
    let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
    let roaming = dirs::config_dir();
    let local_app = dirs::data_local_dir();
    (home, roaming, local_app)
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

pub(crate) fn is_protected_filename(path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
        return false;
    };
    let lower = name.to_ascii_lowercase();
    PROTECTED_FILENAMES.iter().any(|p| *p == lower) || lower.ends_with(".bak")
}

fn should_skip_heavy_dir(name: &str) -> bool {
    matches!(name.to_ascii_lowercase().as_str(), "node_modules" | ".git")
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

/// Computes total size & file count without following symlinks, using cached `entry.file_type()`.
fn measure_path(path: &Path, remaining_entries: &mut usize, skip_heavy: bool) -> (u64, u64, bool) {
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
            let Ok(ft) = entry.file_type() else {
                incomplete = true;
                continue;
            };
            if ft.is_symlink() {
                continue;
            }
            if ft.is_file() {
                if let Ok(m) = entry.metadata() {
                    bytes = bytes.saturating_add(m.len());
                    files = files.saturating_add(1);
                } else {
                    incomplete = true;
                }
            } else if ft.is_dir() {
                if skip_heavy {
                    let name = entry.file_name();
                    if should_skip_heavy_dir(&name.to_string_lossy()) {
                        incomplete = true;
                        continue;
                    }
                }
                stack.push(entry.path());
            }
        }
    }

    (bytes, files, incomplete)
}

fn scan_root_dir(
    agent_id: &str,
    agent_name: &str,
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
        let Ok(ft) = entry.file_type() else {
            incomplete = true;
            continue;
        };
        if ft.is_symlink() {
            continue;
        }
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        let cat = classify_entry_name(&name, ft.is_dir());

        if ft.is_file() {
            let len = entry.metadata().map(|m| m.len()).unwrap_or(0);
            sizes.add(cat, len);
            if cat != "core" && len > 0 && !is_protected_filename(&path) {
                let tid = target_id_for(agent_id, &path);
                registry.insert(
                    tid.clone(),
                    ValidatedTarget {
                        agent_id: agent_id.to_string(),
                        agent_name: agent_name.to_string(),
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

        if ft.is_dir() {
            if cat != "core" {
                let (b, f, inc) = measure_path(&path, &mut remaining, false);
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
                            agent_name: agent_name.to_string(),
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
            } else if should_skip_heavy_dir(&name) {
                incomplete = true;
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
                    let Ok(sft) = sub.file_type() else {
                        incomplete = true;
                        continue;
                    };
                    if sft.is_symlink() {
                        continue;
                    }
                    let sp = sub.path();
                    let sname = sub.file_name().to_string_lossy().to_string();
                    let scat = classify_entry_name(&sname, sft.is_dir());
                    if sft.is_dir() && scat == "core" && should_skip_heavy_dir(&sname) {
                        incomplete = true;
                        continue;
                    }
                    let (sb, sf, sinc) = measure_path(&sp, &mut remaining, scat == "core");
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
                                agent_name: agent_name.to_string(),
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

pub(crate) fn agent_specs(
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
    ]
}

fn self_app_roots(
    home: &Path,
    local_app: Option<&Path>,
    active_data_dir: Option<&Path>,
) -> Vec<PathBuf> {
    let candidates = [
        active_data_dir.map(Path::to_path_buf),
        Some(home.join(crate::modules::data_paths::DATA_DIR)),
        Some(home.join(crate::modules::data_paths::DEV_DATA_DIR)),
        local_app.map(|p| p.join("privacy-cockpit")),
        local_app.map(|p| p.join("privacy-cockpit-dev")),
        local_app.map(|p| p.join("io.github.brucewang5638.privacycockpit")),
    ];
    let mut seen = HashSet::new();
    candidates
        .into_iter()
        .flatten()
        .filter(|p| p.exists() && seen.insert(p.clone()))
        .collect()
}

fn scan_self_app_with_registry(
    home: &Path,
    local_app: Option<&Path>,
    active_data_dir: Option<&Path>,
) -> (AgentStorageEntry, HashMap<String, ValidatedTarget>) {
    let roots = self_app_roots(home, local_app, active_data_dir);
    scan_one_spec(SELF_APP_AGENT_ID, SELF_APP_NAME, roots)
}

pub fn scan_self_app_storage() -> AgentStorageEntry {
    let (home, _, local_app) = resolve_default_dirs();
    let active_data_dir = crate::modules::data_paths::resolve_data_dir().ok();
    let (entry, registry) =
        scan_self_app_with_registry(&home, local_app.as_deref(), active_data_dir.as_deref());
    if let Ok(mut guard) = LAST_SELF_TARGETS.lock() {
        *guard = registry;
    }
    entry
}

fn scan_one_spec(
    agent_id: &'static str,
    name: &'static str,
    roots: Vec<PathBuf>,
) -> (AgentStorageEntry, HashMap<String, ValidatedTarget>) {
    let mut sizes = DataBucketSizes::default();
    let mut targets = Vec::new();
    let mut registry = HashMap::new();
    let mut incomplete = false;
    for r in &roots {
        if scan_root_dir(agent_id, name, r, &mut sizes, &mut targets, &mut registry) {
            incomplete = true;
        }
    }
    targets.sort_by(|a, b| b.bytes.cmp(&a.bytes));
    let entry = AgentStorageEntry {
        agent_id: agent_id.to_string(),
        name: name.to_string(),
        detected: !roots.is_empty(),
        roots: roots
            .into_iter()
            .map(|p| p.to_string_lossy().to_string())
            .collect(),
        sizes,
        cleanable_targets: targets,
        incomplete,
    };
    (entry, registry)
}

fn compute_large_items(agents: &[AgentStorageEntry]) -> Vec<LargeDataItem> {
    let mut items = Vec::new();
    for a in agents {
        for t in &a.cleanable_targets {
            if t.bytes >= LARGE_ITEM_THRESHOLD_BYTES {
                items.push(LargeDataItem {
                    agent_id: a.agent_id.clone(),
                    agent_name: a.name.clone(),
                    label: t.label.clone(),
                    path: t.path.clone(),
                    category: t.category.clone(),
                    bytes: t.bytes,
                });
            }
        }
    }
    items.sort_by(|a, b| b.bytes.cmp(&a.bytes));
    items.truncate(MAX_LARGE_ITEMS);
    items
}

fn build_overview(mut agents: Vec<AgentStorageEntry>) -> AgentDataOverview {
    agents.sort_by(|a, b| b.sizes.total.cmp(&a.sizes.total));
    let mut total_bytes = 0u64;
    let mut safe_cleanable_bytes = 0u64;
    let mut sessions_bytes = 0u64;
    let mut core_bytes = 0u64;
    for a in &agents {
        total_bytes = total_bytes.saturating_add(a.sizes.total);
        safe_cleanable_bytes = safe_cleanable_bytes.saturating_add(a.sizes.safe_cleanable);
        sessions_bytes = sessions_bytes.saturating_add(a.sizes.sessions);
        core_bytes = core_bytes.saturating_add(a.sizes.core);
    }
    let large_items = compute_large_items(&agents);
    let scanned_at_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    AgentDataOverview {
        scanned_at_ms,
        total_bytes,
        safe_cleanable_bytes,
        sessions_bytes,
        core_bytes,
        agents,
        large_items,
    }
}

fn persist_overview_cache(overview: &AgentDataOverview) {
    if let Ok(dir) = crate::modules::account::get_data_dir() {
        let path = dir.join(SCAN_CACHE_FILENAME);
        if let Ok(bytes) = serde_json::to_vec(overview) {
            let _ = atomic_write::write_bytes_atomic(&path, &bytes);
        }
    }
}

fn rebuild_registry_from_overview(
    overview: &AgentDataOverview,
    home: &Path,
    roaming: Option<&Path>,
    local_app: Option<&Path>,
) -> HashMap<String, ValidatedTarget> {
    let specs = agent_specs(home, roaming, local_app);
    let root_map: HashMap<&str, (&str, Vec<PathBuf>)> = specs
        .into_iter()
        .map(|(id, name, roots)| (id, (name, roots)))
        .collect();
    let mut registry = HashMap::new();
    for agent in &overview.agents {
        let Some((aname, roots)) = root_map.get(agent.agent_id.as_str()) else {
            continue;
        };
        for t in &agent.cleanable_targets {
            let p = PathBuf::from(&t.path);
            if is_protected_filename(&p) {
                continue;
            }
            if let Some(root) = roots.iter().find(|r| p.starts_with(r)) {
                registry.insert(
                    t.id.clone(),
                    ValidatedTarget {
                        agent_id: agent.agent_id.clone(),
                        agent_name: (*aname).to_string(),
                        category: t.category.clone(),
                        path: p,
                        allowed_root: root.clone(),
                    },
                );
            }
        }
    }
    registry
}

pub fn get_cached_overview() -> Option<AgentDataOverview> {
    if let Ok(guard) = LAST_SCAN_OVERVIEW.lock() {
        if let Some(ov) = guard.as_ref() {
            return Some(ov.clone());
        }
    }
    let dir = crate::modules::account::get_data_dir().ok()?;
    let bytes = fs::read(dir.join(SCAN_CACHE_FILENAME)).ok()?;
    let mut overview: AgentDataOverview = serde_json::from_slice(&bytes).ok()?;
    let original_len = overview.agents.len();
    overview.agents.retain(|a| a.agent_id != SELF_APP_AGENT_ID);
    if overview.agents.len() != original_len {
        let original_scanned_at = overview.scanned_at_ms;
        overview = build_overview(overview.agents);
        overview.scanned_at_ms = original_scanned_at;
    }
    let (home, roaming, local_app) = resolve_default_dirs();
    let rebuilt = rebuild_registry_from_overview(&overview, &home, roaming.as_deref(), local_app.as_deref());
    if let Ok(mut reg_guard) = LAST_SCAN_TARGETS.lock() {
        *reg_guard = rebuilt;
    }
    if let Ok(mut ov_guard) = LAST_SCAN_OVERVIEW.lock() {
        *ov_guard = Some(overview.clone());
    }
    Some(overview)
}

fn scan_with_registry(
    home: &Path,
    roaming: Option<&Path>,
    local_app: Option<&Path>,
) -> (AgentDataOverview, HashMap<String, ValidatedTarget>) {
    let mut registry = HashMap::new();
    let mut agents = Vec::new();
    for (agent_id, name, roots) in agent_specs(home, roaming, local_app) {
        if roots.is_empty() {
            continue;
        }
        let (entry, sub_reg) = scan_one_spec(agent_id, name, roots);
        registry.extend(sub_reg);
        agents.push(entry);
    }
    (build_overview(agents), registry)
}

pub fn scan_all_agents_with_progress<F>(scan_id: String, on_progress: F) -> AgentDataOverview
where
    F: Fn(ScanProgressEvent) + Sync,
{
    let (home, roaming, local_app) = resolve_default_dirs();
    let specs: Vec<(&'static str, &'static str, Vec<PathBuf>)> =
        agent_specs(&home, roaming.as_deref(), local_app.as_deref())
            .into_iter()
            .filter(|(_, _, roots)| !roots.is_empty())
            .collect();
    let total = specs.len();

    on_progress(ScanProgressEvent {
        scan_id: scan_id.clone(),
        completed_agents: 0,
        total_agents: total,
        current_agent_id: String::new(),
        current_agent_name: if total > 0 {
            "正在准备并行扫描…".to_string()
        } else {
            "未检测到已安装的 Agent".to_string()
        },
        percent: if total == 0 { 100 } else { 0 },
        partial_entry: None,
    });

    let results: Mutex<(Vec<AgentStorageEntry>, HashMap<String, ValidatedTarget>, usize)> =
        Mutex::new((Vec::with_capacity(total), HashMap::new(), 0));

    let chunk_size = 4usize;
    for chunk in specs.chunks(chunk_size) {
        std::thread::scope(|scope| {
            for (agent_id, name, roots) in chunk {
                let agent_id = *agent_id;
                let name = *name;
                let roots = roots.clone();
                let results_ref = &results;
                let progress_ref = &on_progress;
                let scan_id_ref = &scan_id;
                scope.spawn(move || {
                    let (entry, sub_reg) = scan_one_spec(agent_id, name, roots);
                    let completed = {
                        let mut guard = results_ref.lock().unwrap_or_else(|e| e.into_inner());
                        guard.0.push(entry.clone());
                        guard.1.extend(sub_reg);
                        guard.2 += 1;
                        guard.2
                    };
                    let pct = if total > 0 {
                        ((completed * 100) / total).min(100) as u8
                    } else {
                        100
                    };
                    progress_ref(ScanProgressEvent {
                        scan_id: scan_id_ref.clone(),
                        completed_agents: completed,
                        total_agents: total,
                        current_agent_id: agent_id.to_string(),
                        current_agent_name: name.to_string(),
                        percent: pct,
                        partial_entry: Some(entry),
                    });
                });
            }
        });
    }

    let (agents, registry, _) = results.into_inner().unwrap_or_else(|e| e.into_inner());
    let overview = build_overview(agents);
    if let Ok(mut guard) = LAST_SCAN_TARGETS.lock() {
        *guard = registry;
    }
    if let Ok(mut guard) = LAST_SCAN_OVERVIEW.lock() {
        *guard = Some(overview.clone());
    }
    persist_overview_cache(&overview);
    overview
}

#[allow(dead_code)]
pub fn scan_all_agents() -> AgentDataOverview {
    scan_all_agents_with_progress("direct".to_string(), |_| {})
}

pub fn scan_single_agent(agent_id: &str) -> Result<AgentDataOverview, String> {
    let (home, roaming, local_app) = resolve_default_dirs();
    let Some((spec_id, spec_name, roots)) =
        agent_specs(&home, roaming.as_deref(), local_app.as_deref())
            .into_iter()
            .find(|(id, _, _)| *id == agent_id)
    else {
        return Err(format!("未知的 Agent: {agent_id}"));
    };

    let (updated_entry, updated_reg) = scan_one_spec(spec_id, spec_name, roots);

    let mut agents = get_cached_overview().map(|ov| ov.agents).unwrap_or_default();
    agents.retain(|a| a.agent_id != spec_id);
    if updated_entry.detected {
        agents.push(updated_entry);
    }

    if let Ok(mut reg_guard) = LAST_SCAN_TARGETS.lock() {
        reg_guard.retain(|_, v| v.agent_id != spec_id);
        reg_guard.extend(updated_reg);
    }
    let overview = build_overview(agents);
    if let Ok(mut ov_guard) = LAST_SCAN_OVERVIEW.lock() {
        *ov_guard = Some(overview.clone());
    }
    persist_overview_cache(&overview);
    Ok(overview)
}

fn remove_single_file(path: &Path, mode: DeleteMode) -> Result<(), String> {
    match mode {
        DeleteMode::Trash => trash::delete(path).map_err(|e| e.to_string()),
        DeleteMode::Permanent => fs::remove_file(path).map_err(|e| e.to_string()),
    }
}

pub(crate) fn delete_path_contents_safe(
    target: &Path,
    mode: DeleteMode,
    snapshot: Option<&agent_data_backup::SafetySnapshot>,
    freed: &mut u64,
    deleted_files: &mut u64,
    deleted_dirs: &mut u64,
    skipped_files: &mut u64,
) {
    let Ok(meta) = fs::symlink_metadata(target) else {
        *skipped_files += 1;
        return;
    };
    if agent_data_backup::is_link(&meta) || is_protected_filename(target) {
        *skipped_files += 1;
        return;
    }
    if meta.is_file() {
        // 逐文件核对快照，避免扫描后才出现或内容变化的文件被一起删除。
        if snapshot.is_some_and(|snap| !snap.covers(target)) || remove_single_file(target, mode).is_err() {
            *skipped_files += 1;
        } else {
            *freed = freed.saturating_add(meta.len());
            *deleted_files += 1;
        }
        return;
    }
    if !meta.is_dir() {
        *skipped_files += 1;
        return;
    }
    let Ok(rd) = fs::read_dir(target) else {
        *skipped_files += 1;
        return;
    };
    for entry in rd {
        let Ok(entry) = entry else {
            *skipped_files += 1;
            continue;
        };
        let p = entry.path();
        let is_dir = entry.file_type().is_ok_and(|ft| ft.is_dir());
        let before = *skipped_files;
        delete_path_contents_safe(&p, mode, snapshot, freed, deleted_files, deleted_dirs, skipped_files);
        if is_dir && *skipped_files == before && fs::remove_dir(&p).is_ok() {
            *deleted_dirs += 1;
        }
    }
}

fn clean_targets_from_map(
    target_ids: &[String],
    allow_sessions: bool,
    delete_mode: DeleteMode,
    backup_before_delete: bool,
    registry: &HashMap<String, ValidatedTarget>,
) -> Result<AgentCleanupReport, String> {
    let mut report = AgentCleanupReport {
        delete_mode: delete_mode.as_str().to_string(),
        ..Default::default()
    };
    let mut seen = HashSet::new();
    let mut ready: Vec<(String, ValidatedTarget)> = Vec::new();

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
        ready.push((tid.clone(), vt.clone()));
    }

    let snapshot = if backup_before_delete && !ready.is_empty() {
        let snap_inputs: Vec<(String, String, PathBuf)> = ready
            .iter()
            .map(|(_, vt)| (vt.agent_id.clone(), vt.agent_name.clone(), vt.path.clone()))
            .collect();
        let snap = agent_data_backup::create_pre_delete_snapshot(&snap_inputs)?;
        report.backup_path = Some(snap.path.to_string_lossy().into_owned());
        Some(snap)
    } else {
        None
    };

    for (tid, vt) in ready {
        let mut freed = 0u64;
        let mut del_files = 0u64;
        let mut del_dirs = 0u64;
        let mut skipped = 0u64;
        delete_path_contents_safe(
            &vt.path,
            delete_mode,
            snapshot.as_ref(),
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
        let mode_hint = if matches!(delete_mode, DeleteMode::Trash) {
            "移入回收站"
        } else {
            "永久删除"
        };
        let message = match status {
            "cleaned" => format!("已{mode_hint} {del_files} 个文件。"),
            "partial" => format!("已{mode_hint} {del_files} 个文件，跳过 {skipped} 个被占用或受保护文件。"),
            _ => format!("跳过 {skipped} 个被占用或受保护文件。"),
        };

        report.freed_bytes = report.freed_bytes.saturating_add(freed);
        report.deleted_files = report.deleted_files.saturating_add(del_files);
        report.deleted_dirs = report.deleted_dirs.saturating_add(del_dirs);
        report.skipped_locked = report.skipped_locked.saturating_add(skipped);
        report.items.push(CleanupItemOutcome {
            target_id: tid,
            path: vt.path.to_string_lossy().to_string(),
            category: vt.category,
            status: status.to_string(),
            freed_bytes: freed,
            deleted_files: del_files,
            skipped_files: skipped,
            message,
        });
    }

    Ok(report)
}

pub fn clean_targets_with_options(
    target_ids: &[String],
    allow_sessions: bool,
    delete_mode: DeleteMode,
    backup_before_delete: bool,
) -> Result<AgentCleanupReport, String> {
    let snapshot = LAST_SCAN_TARGETS
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default();
    let report = clean_targets_from_map(
        target_ids,
        allow_sessions,
        delete_mode,
        backup_before_delete,
        &snapshot,
    )?;
    if report.deleted_files > 0 || report.freed_bytes > 0 {
        append_audit_log(DataManagerAuditEntry {
            timestamp_ms: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0),
            action: "clean_targets".to_string(),
            agent_id: "selected".to_string(),
            target_count: report.deleted_files as usize,
            bytes: report.freed_bytes,
            delete_mode: Some(delete_mode.as_str().to_string()),
            backup_path: report.backup_path.clone(),
            summary: format!(
                "清理 {} 个文件（{}，跳过 {}，拒绝 {}）",
                report.deleted_files,
                if matches!(delete_mode, DeleteMode::Trash) {
                    "移入回收站"
                } else {
                    "永久删除"
                },
                report.skipped_locked,
                report.rejected
            ),
        });
    }
    Ok(report)
}

pub fn clean_self_app_targets(
    target_ids: &[String],
    delete_mode: DeleteMode,
) -> Result<AgentCleanupReport, String> {
    let snapshot = LAST_SELF_TARGETS
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default();
    let report = clean_targets_from_map(target_ids, false, delete_mode, false, &snapshot)?;
    if report.deleted_files > 0 || report.freed_bytes > 0 {
        append_audit_log(DataManagerAuditEntry {
            timestamp_ms: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0),
            action: "clean_targets".to_string(),
            agent_id: SELF_APP_AGENT_ID.to_string(),
            target_count: report.deleted_files as usize,
            bytes: report.freed_bytes,
            delete_mode: Some(delete_mode.as_str().to_string()),
            backup_path: report.backup_path.clone(),
            summary: format!(
                "清理隐私工作台自身缓存 {} 个文件（{}，跳过 {}，拒绝 {}）",
                report.deleted_files,
                if matches!(delete_mode, DeleteMode::Trash) {
                    "移入回收站"
                } else {
                    "永久删除"
                },
                report.skipped_locked,
                report.rejected
            ),
        });
    }
    Ok(report)
}

#[allow(dead_code)]
pub fn clean_targets(target_ids: &[String], allow_sessions: bool) -> AgentCleanupReport {
    clean_targets_with_options(target_ids, allow_sessions, DeleteMode::Trash, false)
        .unwrap_or_default()
}

pub(crate) fn append_audit_log(entry: DataManagerAuditEntry) {
    let Ok(dir) = crate::modules::account::get_data_dir() else {
        return;
    };
    let path = dir.join(AUDIT_LOG_FILENAME);
    if let Ok(line) = serde_json::to_string(&entry) {
        if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(path) {
            let _ = writeln!(file, "{line}");
        }
    }
}

pub fn list_audit_logs(limit: usize) -> Vec<DataManagerAuditEntry> {
    let Ok(dir) = crate::modules::account::get_data_dir() else {
        return Vec::new();
    };
    let Ok(file) = fs::File::open(dir.join(AUDIT_LOG_FILENAME)) else {
        return Vec::new();
    };
    let mut rows: Vec<DataManagerAuditEntry> = BufReader::new(file)
        .lines()
        .map_while(Result::ok)
        .filter_map(|line| serde_json::from_str::<DataManagerAuditEntry>(&line).ok())
        .collect();
    rows.reverse();
    rows.truncate(limit.max(1));
    rows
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
        fs::write(codex.join("Cache/auth.json"), b"protected").unwrap();
        fs::write(codex.join("sessions/s1.jsonl"), vec![2u8; 500]).unwrap();
        fs::write(codex.join("auth.json"), b"root-protected").unwrap();

        let (overview, registry) = scan_with_registry(&home, None, None);
        let ids: Vec<String> = overview.agents[0]
            .cleanable_targets
            .iter()
            .map(|t| t.id.clone())
            .collect();

        let report =
            clean_targets_from_map(&ids, false, DeleteMode::Permanent, false, &registry).unwrap();
        assert_eq!(report.freed_bytes, 1000);
        assert_eq!(report.rejected, 1);
        assert!(!codex.join("Cache/item.bin").exists());
        assert!(codex.join("Cache/auth.json").exists());
        assert!(codex.join("sessions/s1.jsonl").exists());
        assert!(codex.join("auth.json").exists());
    }

    #[test]
    fn cleanup_rejects_unknown_ids_and_protected_files() {
        let registry = HashMap::new();
        let report = clean_targets_from_map(
            &["dm-nonexistent".to_string()],
            true,
            DeleteMode::Permanent,
            false,
            &registry,
        )
        .unwrap();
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

        let upstream_home = home.join(".cockpit_tools");
        let upstream_local = local_app.join("com.jlcodes.cockpit-tools");
        fs::create_dir_all(upstream_home.join("Cache")).unwrap();
        fs::create_dir_all(upstream_local.join("Cache")).unwrap();
        fs::write(upstream_home.join("Cache/upstream.bin"), b"do-not-touch").unwrap();
        fs::write(upstream_local.join("Cache/upstream.bin"), b"do-not-touch").unwrap();

        let self_dir = home.join(crate::modules::data_paths::DATA_DIR);
        fs::create_dir_all(self_dir.join("Cache")).unwrap();
        fs::write(self_dir.join("Cache/self.bin"), vec![1u8; 64]).unwrap();
        fs::write(self_dir.join("privacy_dpapi_vault.json"), b"vault").unwrap();
        fs::write(self_dir.join("privacy_consent.json"), b"consent").unwrap();
        fs::write(self_dir.join("privacy_dpapi_vault.json.bak"), b"bak").unwrap();
        fs::write(self_dir.join("vault_manifest.json"), b"manifest").unwrap();

        let (overview, registry) = scan_with_registry(&home, None, Some(&local_app));
        // Data Management must strictly exclude Privacy Cockpit (self)
        assert!(!overview.agents.iter().any(|a| a.agent_id == SELF_APP_AGENT_ID));
        assert!(!registry.values().any(|v| v.agent_id == SELF_APP_AGENT_ID));
        assert!(!registry
            .values()
            .any(|v| v.path.to_string_lossy().contains(".cockpit_tools")
                || v.path.to_string_lossy().contains("worktrees")
                || v.path.to_string_lossy().contains("backups")
                || v.path.to_string_lossy().ends_with(".bak")
                || v.path.to_string_lossy().ends_with("vault_manifest.json")));

        // Settings self-app storage scanner returns songsong_desk cleanly isolated
        let (self_entry, self_registry) =
            scan_self_app_with_registry(&home, Some(&local_app), None);
        assert_eq!(self_entry.agent_id, SELF_APP_AGENT_ID);
        assert_eq!(self_entry.sizes.cache, 64);
        for root in &self_entry.roots {
            assert!(!root.contains(".cockpit_tools"));
            assert!(!root.contains("com.jlcodes.cockpit-tools"));
        }
        assert!(self_registry
            .values()
            .any(|v| v.path.to_string_lossy().contains("Cache")));
        assert!(!self_registry.values().any(|v| {
            let p = v.path.to_string_lossy();
            p.contains(".cockpit_tools")
                || p.contains("com.jlcodes.cockpit-tools")
                || p.ends_with("privacy_dpapi_vault.json")
                || p.ends_with("privacy_consent.json")
                || p.ends_with(".bak")
                || p.ends_with("vault_manifest.json")
        }));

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
