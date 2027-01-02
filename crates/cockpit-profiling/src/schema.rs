//! SQLite schema management, privacy pause-window tracking, atomic chunk commits,
//! and strict zero-PII sanitization helpers for `profiling_index.sqlite`.

use std::path::Path;
use std::sync::OnceLock;
use std::time::Duration;

use regex::Regex;
use rusqlite::{params, Connection, OptionalExtension};

use super::types::{ConsentPauseWindow, INDEX_SCHEMA_VERSION, METRIC_VERSION};

pub const PROFILING_DB_FILE: &str = "profiling_index.sqlite";

pub fn open_db(path: &Path) -> Result<Connection, String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("无法创建画像索引目录: {e}"))?;
    }
    let conn = Connection::open(path).map_err(|e| format!("无法打开画像索引库: {e}"))?;
    conn.busy_timeout(Duration::from_millis(3000))
        .map_err(|e| e.to_string())?;
    initialize_schema(&conn)?;
    Ok(conn)
}

pub fn initialize_schema(conn: &Connection) -> Result<(), String> {
    conn.execute_batch("PRAGMA foreign_keys = ON;")
        .map_err(|e| format!("启用画像索引外键检查失败: {e}"))?;

    // Fast path: skip WAL mode pragma, DDL, and version upserts when schema & metric
    // versions are already current and required tables exist (avoids write-on-open).
    let current_ok = (|| -> rusqlite::Result<bool> {
        let tables_ok: i64 = conn.query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN (
                'profile_index_state', 'consent_pause_windows', 'indexed_files', 'profile_sessions'
            )",
            [],
            |r| r.get(0),
        )?;
        if tables_ok < 4 {
            return Ok(false);
        }
        let schema_ver: Option<u32> = conn
            .query_row(
                "SELECT value FROM profile_index_state WHERE key = 'index_schema_version'",
                [],
                |r| r.get::<_, String>(0),
            )
            .optional()?
            .and_then(|s| s.parse::<u32>().ok());
        let metric_ver: Option<u32> = conn
            .query_row(
                "SELECT value FROM profile_index_state WHERE key = 'metric_version'",
                [],
                |r| r.get::<_, String>(0),
            )
            .optional()?
            .and_then(|s| s.parse::<u32>().ok());
        Ok(schema_ver == Some(INDEX_SCHEMA_VERSION) && metric_ver == Some(METRIC_VERSION))
    })()
    .unwrap_or(false);
    if current_ok {
        return Ok(());
    }

    conn.execute_batch(
        "
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = NORMAL;
        PRAGMA foreign_keys = ON;
        CREATE TABLE IF NOT EXISTS profile_index_state (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS consent_pause_windows (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            paused_from_ms INTEGER NOT NULL,
            resumed_at_ms INTEGER
        );
        ",
    )
    .map_err(|e| format!("初始化画像索引元表失败: {e}"))?;

    let stored_schema: Option<u32> = conn
        .query_row(
            "SELECT value FROM profile_index_state WHERE key = 'index_schema_version'",
            [],
            |r| r.get::<_, String>(0),
        )
        .optional()
        .map_err(|e| e.to_string())?
        .and_then(|s| s.parse::<u32>().ok());

    if stored_schema.is_some_and(|v| v != INDEX_SCHEMA_VERSION) {
        // Recreate derived tables and reset index-bound state keys cleanly while preserving consent_pause_windows.
        drop_derived_tables(conn)?;
        conn.execute_batch(
            "DELETE FROM profile_index_state WHERE key IN (
                'codex_backfill_src_size',
                'codex_backfill_src_mtime_ms',
                'verified_recent_days',
                'discovered_total_files'
            );",
        )
        .map_err(|e| format!("清理旧版索引状态键失败: {e}"))?;
    }

    create_derived_tables(conn)?;

    conn.execute(
        "INSERT INTO profile_index_state(key, value) VALUES('index_schema_version', ?1)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        [INDEX_SCHEMA_VERSION.to_string()],
    )
    .map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT INTO profile_index_state(key, value) VALUES('metric_version', ?1)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        [METRIC_VERSION.to_string()],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn drop_derived_tables(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "
        DROP TABLE IF EXISTS file_diagnostics;
        DROP TABLE IF EXISTS file_active_spans;
        DROP TABLE IF EXISTS file_tool_rollups;
        DROP TABLE IF EXISTS file_activity_buckets;
        DROP TABLE IF EXISTS profile_sessions;
        DROP TABLE IF EXISTS indexed_files;
        ",
    )
    .map_err(|e| format!("清理旧版画像索引表失败: {e}"))
}

/// Atomically clears all derived profiling tables and progress counters while
/// strictly preserving `consent_pause_windows` so paused periods are never backfilled.
pub fn clear_derived_index_preserving_consent(conn: &mut Connection) -> Result<(), String> {
    let tx = conn
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| format!("开启清空画像索引事务失败: {e}"))?;
    drop_derived_tables(&tx)?;
    create_derived_tables(&tx)?;
    tx.execute_batch(
        "DELETE FROM profile_index_state WHERE key IN (
            'codex_backfill_src_size',
            'codex_backfill_src_mtime_ms',
            'verified_recent_days',
            'discovered_total_files',
            'last_updated_at_ms'
        );",
    )
    .map_err(|e| format!("清理画像索引进度状态失败: {e}"))?;
    tx.commit()
        .map_err(|e| format!("提交清空画像索引事务失败: {e}"))?;
    let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
    Ok(())
}

pub fn create_derived_tables(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS indexed_files (
            file_key TEXT PRIMARY KEY,
            agent_id TEXT NOT NULL,
            physical_path TEXT NOT NULL,
            file_size INTEGER NOT NULL,
            mtime_ms INTEGER NOT NULL,
            compressed INTEGER NOT NULL,
            parsed_offset INTEGER NOT NULL,
            line_offset INTEGER NOT NULL,
            anchor TEXT NOT NULL,
            status TEXT NOT NULL,
            metric_version INTEGER NOT NULL,
            parser_state_json TEXT,
            error_message TEXT,
            updated_at_ms INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_indexed_files_agent_status
            ON indexed_files(agent_id, status);

        CREATE TABLE IF NOT EXISTS profile_sessions (
            file_key TEXT PRIMARY KEY,
            agent_id TEXT NOT NULL,
            account_id TEXT,
            session_id TEXT NOT NULL,
            parent_session_id TEXT,
            title_redacted TEXT NOT NULL,
            primary_project TEXT,
            project_trust TEXT NOT NULL DEFAULT 'unassigned',
            git_branch TEXT,
            primary_model TEXT,
            started_at_ms INTEGER,
            ended_at_ms INTEGER,
            active_duration_ms INTEGER NOT NULL,
            turns INTEGER NOT NULL,
            user_prompts INTEGER NOT NULL,
            tool_calls INTEGER NOT NULL,
            tool_succeeded INTEGER NOT NULL DEFAULT 0,
            tool_errors INTEGER NOT NULL,
            tool_unknown INTEGER NOT NULL DEFAULT 0,
            orphan_tool_results INTEGER NOT NULL DEFAULT 0,
            file_reads INTEGER NOT NULL,
            file_edits INTEGER NOT NULL,
            commands_run INTEGER NOT NULL,
            tests_run INTEGER NOT NULL,
            docs_written INTEGER NOT NULL,
            subagent_calls INTEGER NOT NULL,
            mcp_calls INTEGER NOT NULL,
            plan_mode_uses INTEGER NOT NULL,
            user_aborts INTEGER NOT NULL,
            compaction_count INTEGER NOT NULL,
            input_tokens INTEGER NOT NULL,
            output_tokens INTEGER NOT NULL,
            thinking_tokens INTEGER NOT NULL,
            cache_read_tokens INTEGER NOT NULL,
            cache_write_tokens INTEGER NOT NULL,
            priced_tokens INTEGER NOT NULL DEFAULT 0,
            unpriced_tokens INTEGER NOT NULL DEFAULT 0,
            free_tokens INTEGER NOT NULL DEFAULT 0,
            estimated_usd REAL NOT NULL,
            cache_savings_usd REAL NOT NULL,
            data_fidelity TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_profile_sessions_agent_time
            ON profile_sessions(agent_id, ended_at_ms);

        CREATE TABLE IF NOT EXISTS file_activity_buckets (
            file_key TEXT NOT NULL,
            agent_id TEXT NOT NULL,
            account_id TEXT NOT NULL DEFAULT '',
            hour_bucket TEXT NOT NULL,
            day TEXT NOT NULL,
            weekday INTEGER NOT NULL,
            hour INTEGER NOT NULL,
            project TEXT NOT NULL DEFAULT '',
            project_trust TEXT NOT NULL DEFAULT 'unassigned',
            model TEXT NOT NULL DEFAULT '',
            prompts INTEGER NOT NULL,
            turns INTEGER NOT NULL,
            tool_calls INTEGER NOT NULL,
            tool_succeeded INTEGER NOT NULL DEFAULT 0,
            tool_errors INTEGER NOT NULL,
            tool_unknown INTEGER NOT NULL DEFAULT 0,
            orphan_tool_results INTEGER NOT NULL DEFAULT 0,
            tests_run INTEGER NOT NULL DEFAULT 0,
            docs_written INTEGER NOT NULL DEFAULT 0,
            compaction_count INTEGER NOT NULL DEFAULT 0,
            user_aborts INTEGER NOT NULL,
            active_duration_ms INTEGER NOT NULL,
            input_tokens INTEGER NOT NULL,
            output_tokens INTEGER NOT NULL,
            thinking_tokens INTEGER NOT NULL,
            cache_read_tokens INTEGER NOT NULL,
            cache_write_tokens INTEGER NOT NULL,
            priced_tokens INTEGER NOT NULL DEFAULT 0,
            unpriced_tokens INTEGER NOT NULL DEFAULT 0,
            free_tokens INTEGER NOT NULL DEFAULT 0,
            estimated_usd REAL NOT NULL,
            cache_savings_usd REAL NOT NULL,
            PRIMARY KEY (file_key, hour_bucket, project, model)
        );
        CREATE INDEX IF NOT EXISTS idx_buckets_day ON file_activity_buckets(day);
        CREATE INDEX IF NOT EXISTS idx_buckets_agent_day ON file_activity_buckets(agent_id, day);
        CREATE INDEX IF NOT EXISTS idx_buckets_agent_day_model ON file_activity_buckets(agent_id, day, model);
        CREATE INDEX IF NOT EXISTS idx_buckets_day_agent_pm ON file_activity_buckets(day, agent_id, project, model);

        CREATE TABLE IF NOT EXISTS file_tool_rollups (
            file_key TEXT NOT NULL,
            agent_id TEXT NOT NULL,
            day TEXT NOT NULL,
            project TEXT NOT NULL DEFAULT '',
            model TEXT NOT NULL DEFAULT '',
            tool_category TEXT NOT NULL,
            tool_name TEXT NOT NULL,
            calls INTEGER NOT NULL,
            succeeded INTEGER NOT NULL DEFAULT 0,
            errors INTEGER NOT NULL,
            unknown_outcomes INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (file_key, day, project, model, tool_category, tool_name)
        );
        CREATE INDEX IF NOT EXISTS idx_tools_agent_day ON file_tool_rollups(agent_id, day);
        CREATE INDEX IF NOT EXISTS idx_tools_agent_day_model ON file_tool_rollups(agent_id, day, model);

        CREATE TABLE IF NOT EXISTS file_active_spans (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            file_key TEXT NOT NULL,
            agent_id TEXT NOT NULL,
            start_ms INTEGER NOT NULL,
            end_ms INTEGER NOT NULL,
            project TEXT NOT NULL DEFAULT '',
            model TEXT NOT NULL DEFAULT '',
            is_open INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_spans_agent_time
            ON file_active_spans(agent_id, start_ms, end_ms);
        CREATE INDEX IF NOT EXISTS idx_spans_agent_time_model
            ON file_active_spans(agent_id, start_ms, end_ms, model);
        CREATE INDEX IF NOT EXISTS idx_spans_file_key ON file_active_spans(file_key);

        CREATE TABLE IF NOT EXISTS file_diagnostics (
            id TEXT PRIMARY KEY,
            file_key TEXT NOT NULL,
            agent_id TEXT NOT NULL,
            session_id TEXT NOT NULL,
            project TEXT NOT NULL DEFAULT '',
            model TEXT NOT NULL DEFAULT '',
            kind TEXT NOT NULL,
            severity TEXT NOT NULL,
            detected_at_ms INTEGER NOT NULL,
            count INTEGER NOT NULL,
            evidence_json TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_diag_agent_time
            ON file_diagnostics(agent_id, detected_at_ms);
        CREATE INDEX IF NOT EXISTS idx_diag_agent_time_pm
            ON file_diagnostics(agent_id, detected_at_ms, project, model);
        CREATE INDEX IF NOT EXISTS idx_diag_file_key ON file_diagnostics(file_key);
        ",
    )
    .map_err(|e| format!("创建画像索引表失败: {e}"))
}

pub fn set_state(conn: &Connection, key: &str, value: &str) -> Result<(), String> {
    conn.execute(
        "INSERT INTO profile_index_state(key, value) VALUES(?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![key, value],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn get_state(conn: &Connection, key: &str) -> Result<Option<String>, String> {
    conn.query_row(
        "SELECT value FROM profile_index_state WHERE key = ?1",
        [key],
        |r| r.get(0),
    )
    .optional()
    .map_err(|e| e.to_string())
}

pub fn clean_file_rows(conn: &Connection, file_key: &str) -> Result<(), String> {
    for table in [
        "file_diagnostics",
        "file_active_spans",
        "file_tool_rollups",
        "file_activity_buckets",
        "profile_sessions",
    ] {
        conn.execute(
            &format!("DELETE FROM {table} WHERE file_key = ?1"),
            [file_key],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub fn record_consent_paused(conn: &Connection, now_ms: i64) -> Result<(), String> {
    let has_open: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM consent_pause_windows WHERE resumed_at_ms IS NULL)",
            [],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    if !has_open {
        conn.execute(
            "INSERT INTO consent_pause_windows(paused_from_ms, resumed_at_ms) VALUES(?1, NULL)",
            [now_ms],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub fn record_consent_resumed(conn: &Connection, now_ms: i64) -> Result<(), String> {
    conn.execute(
        "UPDATE consent_pause_windows SET resumed_at_ms = ?1 WHERE resumed_at_ms IS NULL",
        [now_ms],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn load_pause_windows(conn: &Connection) -> Result<Vec<ConsentPauseWindow>, String> {
    let mut stmt = conn
        .prepare("SELECT paused_from_ms, resumed_at_ms FROM consent_pause_windows ORDER BY paused_from_ms ASC")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok(ConsentPauseWindow {
                paused_from_ms: r.get(0)?,
                resumed_at_ms: r.get(1)?,
            })
        })
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r.map_err(|e| e.to_string())?);
    }
    Ok(out)
}

pub fn is_ts_in_pause_window(ts_ms: i64, windows: &[ConsentPauseWindow]) -> bool {
    for w in windows {
        if ts_ms >= w.paused_from_ms && w.resumed_at_ms.is_none_or(|end| ts_ms <= end) {
            return true;
        }
    }
    false
}

/// Redact API keys, JWTs, bearer headers, emails, URLs/DB connection strings,
/// IPv4 addresses, and local absolute paths from metadata or error text.
pub fn redact_sensitive_text(raw: &str) -> String {
    static SECRET_RE: OnceLock<Regex> = OnceLock::new();
    static URL_RE: OnceLock<Regex> = OnceLock::new();
    static EMAIL_RE: OnceLock<Regex> = OnceLock::new();
    static WIN_PATH_RE: OnceLock<Regex> = OnceLock::new();
    static UNIX_PATH_RE: OnceLock<Regex> = OnceLock::new();
    static IPV4_RE: OnceLock<Regex> = OnceLock::new();

    let secret_re = SECRET_RE.get_or_init(|| {
        Regex::new(
            r"(?i)(sk-[a-z0-9_\-]{12,}|ghp_[a-z0-9]{12,}|gho_[a-z0-9]{12,}|aiza[a-z0-9_\-]{16,}|xox[baprs]-[a-z0-9\-]{10,}|bearer\s+[a-z0-9._\-]{12,}|eyj[a-z0-9_\-]{10,}\.[a-z0-9_\-]{10,}\.[a-z0-9_\-]{10,})",
        )
        .expect("valid secret redaction regex")
    });
    let url_re = URL_RE.get_or_init(|| {
        Regex::new(r"(?i)(?:https?|postgres(?:ql)?|mysql|mongodb(?:\+srv)?|rediss?|amqps?|wss?)://[^\s\x22'<>]+")
            .expect("valid url redaction regex")
    });
    let email_re = EMAIL_RE.get_or_init(|| {
        Regex::new(r"(?i)[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}")
            .expect("valid email redaction regex")
    });
    let win_path_re = WIN_PATH_RE.get_or_init(|| {
        Regex::new(r#"[A-Za-z]:\\[^\s\x22'<>|;]+"#).expect("valid win path redaction regex")
    });
    let unix_path_re = UNIX_PATH_RE.get_or_init(|| {
        Regex::new(r"/(?:Users|home|var|etc|tmp)/[^\s\x22'<>|;]+")
            .expect("valid unix path redaction regex")
    });
    let ipv4_re = IPV4_RE.get_or_init(|| {
        Regex::new(r"\b(?:\d{1,3}\.){3}\d{1,3}\b").expect("valid ipv4 redaction regex")
    });

    let flattened = raw.replace(['\r', '\n', '\t'], " ");
    let s = secret_re.replace_all(flattened.trim(), "[REDACTED]");
    let s = url_re.replace_all(&s, "[REDACTED_URL]");
    let s = email_re.replace_all(&s, "[REDACTED_EMAIL]");
    let s = win_path_re.replace_all(&s, "[REDACTED_PATH]");
    let s = unix_path_re.replace_all(&s, "[REDACTED_PATH]");
    let s = ipv4_re.replace_all(&s, "[REDACTED_IP]");
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Strictly redact secrets/tokens/URLs/emails/paths and truncate titles so
/// sensitive metadata is minimized in `profiling_index.sqlite`.
pub fn sanitize_title(raw: &str) -> String {
    let trimmed = redact_sensitive_text(raw);
    let mut chars = trimmed.chars();
    let short: String = chars.by_ref().take(72).collect();
    if chars.next().is_some() {
        format!("{short}…")
    } else {
        short
    }
}

/// Extract just the last path segment (project name) from a workspace path.
pub fn extract_project_name(raw: &str) -> Option<String> {
    let cleaned = raw
        .trim()
        .trim_end_matches(['/', '\\'])
        .trim_start_matches("file://")
        .trim_start_matches("file:///");
    if cleaned.is_empty() {
        return None;
    }
    cleaned
        .rsplit(['/', '\\'])
        .find(|seg| !seg.is_empty())
        .map(|s| s.to_string())
}

/// Hash a file path to a stable 64-bit value (for repeat-read detection without storing full paths).
pub fn hash_path_64(raw: &str) -> u64 {
    use sha2::{Digest, Sha256};
    let mut hasher = Sha256::new();
    hasher.update(raw.trim().to_ascii_lowercase().as_bytes());
    let digest = hasher.finalize();
    u64::from_le_bytes(digest[..8].try_into().unwrap_or([0; 8]))
}

/// Hash normalized prompt text (whitespace-collapsed) into a 64-bit SHA-256 digest
/// for cross-source deduplication without storing any raw prompt text.
pub fn hash_text_64(raw: &str) -> u64 {
    use sha2::{Digest, Sha256};
    let normalized = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut hasher = Sha256::new();
    hasher.update(normalized.as_bytes());
    let digest = hasher.finalize();
    u64::from_le_bytes(digest[..8].try_into().unwrap_or([0; 8]))
}

/// Normalize a local file/directory path string for cross-OS prefix comparison.
pub fn normalize_fs_path_for_match(raw: &str) -> String {
    let mut s = raw
        .trim()
        .trim_start_matches("file:///")
        .trim_start_matches("file://")
        .replace('/', "\\");
    // Strip leading backslash before Windows drive letter if any (`\C:\...`).
    if s.len() >= 3 && s.starts_with('\\') && s.as_bytes()[2] == b':' {
        s.remove(0);
    }
    while s.len() > 3 && s.ends_with('\\') {
        s.pop();
    }
    if cfg!(windows) {
        s.to_ascii_lowercase()
    } else {
        s
    }
}

/// Return true if `child_raw` equals or lives strictly inside `root_raw`.
pub fn is_subdir_of_workspace(child_raw: &str, root_raw: &str) -> bool {
    let child = normalize_fs_path_for_match(child_raw);
    let root = normalize_fs_path_for_match(root_raw);
    if child.is_empty() || root.is_empty() {
        return false;
    }
    if child == root {
        return true;
    }
    child
        .strip_prefix(&root)
        .is_some_and(|rest| rest.starts_with('\\'))
}

/// Walk upward from `raw_path` to locate the enclosing `.git` repository root (cached).
/// Returns `Some((canonical_root_path, display_project_name))` only when the path exists
/// on disk inside an actual git repository.
pub fn resolve_repo_root_name(raw_path: &str) -> Option<(String, String)> {
    use std::collections::HashMap;
    use std::path::PathBuf;
    use std::sync::Mutex;

    static CACHE: OnceLock<Mutex<HashMap<PathBuf, Option<(String, String)>>>> = OnceLock::new();
    let trimmed = raw_path
        .trim()
        .trim_start_matches("file:///")
        .trim_start_matches("file://");
    if trimmed.is_empty() {
        return None;
    }
    let start = PathBuf::from(trimmed);
    let probe = if start.is_file() {
        start.parent()?.to_path_buf()
    } else if start.is_dir() {
        start
    } else {
        // Non-existent path (pruned dir or synthetic unit test path): do not fabricate a repo root.
        return None;
    };

    let cache = CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(guard) = cache.lock() {
        if let Some(hit) = guard.get(&probe) {
            return hit.clone();
        }
    }

    let mut found = None;
    let mut cur = probe.as_path();
    for _ in 0..16 {
        if cur.join(".git").exists() {
            if let Some(name) = cur.file_name().and_then(|n| n.to_str()).filter(|s| !s.is_empty()) {
                found = Some((cur.to_string_lossy().to_string(), name.to_string()));
            }
            break;
        }
        match cur.parent() {
            Some(p) if p != cur => cur = p,
            _ => break,
        }
    }

    if let Ok(mut guard) = cache.lock() {
        if guard.len() > 2048 {
            guard.clear();
        }
        guard.insert(probe, found.clone());
    }
    found
}

/// Best-effort decoder for Claude Code's encoded project directory name
/// (e.g. `C--Projects-songsong-charge` -> `songsong-charge`, `C--Users-...-scratch-...` -> `None`).
pub fn decode_claude_project_dir_name(dir_name: &str) -> Option<String> {
    let trimmed = dir_name.trim();
    if trimmed.is_empty() {
        return None;
    }
    // Skip Claude desktop internal scratch workspace folders so they stay Unassigned.
    if trimmed.to_ascii_lowercase().contains("scratch-workspaces") {
        return None;
    }
    // Try to reconstruct real path on disk for Windows drive-prefixed encoded names (`C--Projects-foo`).
    let stripped = if let Some((drive, rest)) = trimmed.split_once("--") {
        let candidate_slash = format!("{}:\\{}", drive, rest.replace('-', "\\"));
        if let Some((_, repo_name)) = resolve_repo_root_name(&candidate_slash) {
            return Some(repo_name);
        }
        rest
    } else {
        trimmed
    };
    // Common folder containers: take everything after `Projects-` / `Project-` / `repos-` / `code-`.
    let lower = stripped.to_ascii_lowercase();
    for marker in ["projects-", "project-", "workspaces-", "workspace-", "repos-", "code-"] {
        if let Some(idx) = lower.find(marker) {
            let tail = &stripped[idx + marker.len()..];
            if !tail.is_empty() {
                return Some(tail.to_string());
            }
        }
    }
    let cleaned = stripped.trim_matches(['-', '_', ' ']);
    if cleaned.is_empty() {
        None
    } else {
        Some(cleaned.to_string())
    }
}

/// Compute a head+tail SHA-256 anchor over the first/last 1KB of a file at `offset`
/// (or full file length for `.zst` compressed archives).
pub fn file_anchor(path: &Path, offset: u64, compressed: bool) -> Result<String, String> {
    use sha2::{Digest, Sha256};
    use std::io::{Read, Seek, SeekFrom};

    let mut file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let effective_offset = if compressed {
        file.metadata().map_err(|e| e.to_string())?.len()
    } else {
        offset
    };
    let mut hash = Sha256::new();
    let mut buf = [0u8; 1024];
    let head = effective_offset.min(buf.len() as u64) as usize;
    if head > 0 {
        file.read_exact(&mut buf[..head])
            .map_err(|e| e.to_string())?;
        hash.update(&buf[..head]);
    }
    let tail = effective_offset.min(buf.len() as u64) as usize;
    if tail > 0 {
        file.seek(SeekFrom::Start(effective_offset - tail as u64))
            .map_err(|e| e.to_string())?;
        file.read_exact(&mut buf[..tail])
            .map_err(|e| e.to_string())?;
        hash.update(&buf[..tail]);
    }
    Ok(format!("{:x}", hash.finalize()))
}

pub fn index_file_size_bytes(path: &Path) -> u64 {
    let mut total = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    for suffix in ["-wal", "-shm"] {
        let side = Path::new(&format!("{}{}", path.display(), suffix)).to_path_buf();
        total = total.saturating_add(std::fs::metadata(&side).map(|m| m.len()).unwrap_or(0));
    }
    total
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_title_redacts_secrets_and_truncates() {
        let s = sanitize_title("Fix sk-1234567890abcdef123456 and Bearer eyJhbGciOiJIUzI1NiJ9.abcdefghijkl.mnopqrstuvwx");
        assert!(!s.contains("sk-1234567890"));
        assert!(!s.contains("eyJhbGciOi"));
        assert!(s.contains("[REDACTED]"));
    }
}
