//! Structured per-Agent local conversation inspection and safe deletion.
//!
//! Zero mock/demo records and zero raw-file dumping:
//! - Codex: reuses `codex_session_display::SessionDisplayContext` + `session_index.jsonl` + rollout `session_meta`.
//! - Claude Code: parses `projects/<dir>/**/*.jsonl` transcripts with `sessions-index.json` and `claude-code-sessions/*.json` metadata.
//! - Antigravity: reads `conversation_summaries.db` strictly read-only, enriched with `conversations/<id>.pb` and `brain/<id>`.
//! - CodeBuddy / CodeBuddy CN / WorkBuddy: delegates to `codebuddy_session::list_sessions`.
//! - Other agents without structured parsers return an empty list with an honest explanatory note.

use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, UNIX_EPOCH};

use chrono::DateTime;
use rusqlite::types::ValueRef;
use rusqlite::{Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::modules::agent_data_backup;
use crate::modules::agent_data_manager::{
    self, append_audit_log, is_protected_filename, resolve_default_dirs, AgentCleanupReport,
    CleanupItemOutcome, DataManagerAuditEntry, DeleteMode,
};
use crate::modules::antigravity_token_usage::scanner::{
    decode_workspace_uris, parse_timestamp_ms, UNASSIGNED_WORKSPACE_KEY,
};
use crate::modules::codebuddy_session::{self, CodebuddySessionFilter, CodebuddySessionPlatform};
use crate::modules::codex_session_display::SessionDisplayContext;
use crate::modules::codex_session_manager::classify_session_kind;
use crate::modules::profiling_index::schema::{
    decode_claude_project_dir_name, extract_project_name, resolve_repo_root_name,
};

const MAX_SESSIONS_RETURNED: usize = 500;
const MAX_JSONL_LINES: usize = 5_000;
const MAX_LINE_BYTES: u64 = 2 * 1024 * 1024;
const MAX_SESSION_CACHE_ENTRIES: usize = 16_384;
const SQLITE_BUSY_TIMEOUT: Duration = Duration::from_millis(300);
const PROFILING_DB_BUSY_TIMEOUT: Duration = Duration::from_millis(150);
const UNTITLED_SESSION: &str = "未命名会话";

type SessionFileStamp = (u64, Option<i64>);

static CODEX_ROLLOUT_CACHE: LazyLock<Mutex<HashMap<PathBuf, (SessionFileStamp, CodexRolloutParsed)>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));
static CLAUDE_TRANSCRIPT_CACHE: LazyLock<
    Mutex<HashMap<PathBuf, (SessionFileStamp, ClaudeTranscriptParsed)>>,
> = LazyLock::new(|| Mutex::new(HashMap::new()));

fn normalize_path_key(path: &Path) -> String {
    let raw = path.to_string_lossy().replace('\\', "/");
    if cfg!(windows) {
        raw.to_ascii_lowercase()
    } else {
        raw
    }
}

fn contains_any_bytes(haystack: &[u8], needles: &[&[u8]]) -> bool {
    needles.iter().any(|needle| {
        !needle.is_empty()
            && haystack
                .windows(needle.len())
                .any(|window| window == *needle)
    })
}

#[derive(Debug, Clone)]
struct ProfilingIndexHint {
    file_size: u64,
    mtime_ms: i64,
    session_id: String,
    title_redacted: String,
    primary_project: Option<String>,
    turns: u64,
    ended_at_ms: Option<i64>,
}

fn load_profiling_index_hints_from_db(
    db_path: &Path,
    agent_id: &str,
) -> HashMap<String, ProfilingIndexHint> {
    let mut map = HashMap::new();
    if !db_path.is_file() {
        return map;
    }
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY.union(OpenFlags::SQLITE_OPEN_NO_MUTEX);
    let Ok(conn) = Connection::open_with_flags(db_path, flags) else {
        return map;
    };
    let _ = conn.busy_timeout(PROFILING_DB_BUSY_TIMEOUT);
    let sql = "SELECT f.physical_path, f.file_size, f.mtime_ms, s.session_id, s.title_redacted, \
               s.primary_project, s.turns, s.ended_at_ms \
               FROM indexed_files f \
               JOIN profile_sessions s ON f.file_key = s.file_key \
               WHERE f.agent_id = ?1 AND f.status = 'ready'";
    let Ok(mut stmt) = conn.prepare(sql) else {
        return map;
    };
    let Ok(rows) = stmt.query_map([agent_id], |row| {
        let physical_path: String = row.get(0)?;
        let file_size: i64 = row.get(1)?;
        let mtime_ms: i64 = row.get(2)?;
        let session_id: String = row.get(3)?;
        let title_redacted: String = row.get(4)?;
        let primary_project: Option<String> = row.get(5)?;
        let turns: i64 = row.get(6)?;
        let ended_at_ms: Option<i64> = row.get(7)?;
        Ok((
            physical_path,
            ProfilingIndexHint {
                file_size: file_size.max(0) as u64,
                mtime_ms,
                session_id,
                title_redacted,
                primary_project,
                turns: turns.max(0) as u64,
                ended_at_ms,
            },
        ))
    }) else {
        return map;
    };
    for (physical_path, hint) in rows.flatten() {
        let key = normalize_path_key(Path::new(&physical_path));
        map.insert(key, hint);
    }
    map
}

fn load_profiling_index_hints(agent_id: &str) -> HashMap<String, ProfilingIndexHint> {
    let Ok(data_dir) = crate::modules::account::get_data_dir() else {
        return HashMap::new();
    };
    let db_path = data_dir.join(crate::modules::profiling_index::schema::PROFILING_DB_FILE);
    load_profiling_index_hints_from_db(&db_path, agent_id)
}

fn claude_index_entry_is_fresh(entry: &ClaudeIndexMeta, file_mtime: Option<i64>) -> bool {
    let has_title = entry.title.is_some() || entry.first_prompt.is_some();
    if !has_title || entry.project_path.is_none() || entry.message_count == 0 {
        return false;
    }
    match (entry.modified_ms, file_mtime) {
        (Some(idx_ms), Some(fs_ms)) => (idx_ms - fs_ms).abs() <= 2_000,
        _ => false,
    }
}

fn profiling_hint_matches<'a>(
    hints: &'a HashMap<String, ProfilingIndexHint>,
    path: &Path,
    file_size: u64,
    file_mtime: Option<i64>,
) -> Option<&'a ProfilingIndexHint> {
    let mtime = file_mtime?;
    let hint = hints.get(&normalize_path_key(path))?;
    if hint.file_size == file_size
        && hint.mtime_ms == mtime
        && !hint.title_redacted.trim().is_empty()
    {
        Some(hint)
    } else {
        None
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentSessionItem {
    pub session_id: String,
    pub agent_id: String,
    pub title: String,
    pub workspace_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_kind: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    pub updated_at_ms: Option<i64>,
    pub size_bytes: u64,
    pub message_count: Option<u64>,
    pub source_path: String,
    pub storage_kind: String, // "conversation" | "sqlite_row"
    pub can_export: bool,
    pub can_delete_single: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentSessionListResponse {
    pub agent_id: String,
    pub agent_name: String,
    pub total_count: usize,
    pub total_bytes: u64,
    pub sessions: Vec<AgentSessionItem>,
    pub note: Option<String>,
}

fn file_mtime_ms(meta: &fs::Metadata) -> Option<i64> {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
}

fn truncate_title(raw: &str) -> String {
    let clean = raw
        .replace('\r', " ")
        .replace('\n', " ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let mut chars = clean.chars();
    let short: String = chars.by_ref().take(72).collect();
    if chars.next().is_some() {
        format!("{short}…")
    } else {
        short
    }
}

fn parse_json_timestamp_ms(val: Option<&Value>) -> Option<i64> {
    let v = val?;
    if let Some(s) = v.as_str() {
        if let Ok(dt) = DateTime::parse_from_rfc3339(s.trim()) {
            return Some(dt.timestamp_millis());
        }
        return parse_timestamp_ms(s);
    }
    if let Some(n) = v.as_i64() {
        if n > 100_000_000_000 {
            return Some(n);
        }
        if n > 0 {
            return Some(n.saturating_mul(1_000));
        }
    }
    if let Some(f) = v.as_f64() {
        if f.is_finite() && f > 0.0 {
            let n = f as i64;
            if n > 100_000_000_000 {
                return Some(n);
            }
            return Some(n.saturating_mul(1_000));
        }
    }
    None
}

fn value_ref_to_string(val: ValueRef<'_>) -> String {
    match val {
        ValueRef::Null => String::new(),
        ValueRef::Integer(i) => i.to_string(),
        ValueRef::Real(f) => f.to_string(),
        ValueRef::Text(b) => String::from_utf8_lossy(b).into_owned(),
        ValueRef::Blob(b) => String::from_utf8_lossy(b).into_owned(),
    }
}

fn value_ref_to_usize(val: ValueRef<'_>) -> usize {
    match val {
        ValueRef::Integer(i) if i > 0 => i as usize,
        ValueRef::Text(b) => std::str::from_utf8(b)
            .ok()
            .and_then(|s| s.trim().parse::<usize>().ok())
            .unwrap_or(0),
        _ => 0,
    }
}

/// Reads the next line from `reader`, returning `Ok(None)` on EOF or `Ok(Some(None))`
/// when a line exceeds `MAX_LINE_BYTES` (drained safely without buffering it).
fn read_bounded_line(reader: &mut BufReader<File>, buf: &mut Vec<u8>) -> std::io::Result<Option<Option<String>>> {
    buf.clear();
    let n = reader
        .by_ref()
        .take(MAX_LINE_BYTES + 1)
        .read_until(b'\n', buf)?;
    if n == 0 {
        return Ok(None);
    }
    if buf.len() as u64 > MAX_LINE_BYTES && !buf.ends_with(b"\n") {
        // Drain remainder of oversized line in small chunks so the next read starts cleanly.
        let mut discard = [0u8; 8192];
        loop {
            let m = reader.read(&mut discard)?;
            if m == 0 || discard[..m].contains(&b'\n') {
                break;
            }
        }
        return Ok(Some(None));
    }
    Ok(Some(Some(String::from_utf8_lossy(buf).into_owned())))
}

fn dir_size_and_mtime(dir: &Path) -> (u64, Option<i64>) {
    // 子文件追加内容不会更新父目录时间。保留文件解析缓存，统计时只重新读文件元数据。
    let mut stack = vec![dir.to_path_buf()];
    let mut total = 0u64;
    let mut latest = None;
    let mut budget = 10_000usize;
    while let Some(cur) = stack.pop() {
        let Ok(rd) = fs::read_dir(&cur) else {
            continue;
        };
        for entry in rd.flatten() {
            if budget == 0 {
                return (total, latest);
            }
            budget -= 1;
            let Ok(ft) = entry.file_type() else {
                continue;
            };
            if ft.is_symlink() {
                continue;
            }
            let p = entry.path();
            if ft.is_file() {
                if let Ok(m) = entry.metadata() {
                    total = total.saturating_add(m.len());
                    if let Some(ms) = file_mtime_ms(&m) {
                        latest = Some(latest.map_or(ms, |prev: i64| prev.max(ms)));
                    }
                }
            } else if ft.is_dir() {
                stack.push(p);
            }
        }
    }
    (total, latest)
}

fn collect_files_with_ext(root: &Path, exts: &[&str], out: &mut Vec<PathBuf>, depth: usize) {
    if depth > 6 || out.len() >= MAX_SESSIONS_RETURNED * 4 {
        return;
    }
    let Ok(rd) = fs::read_dir(root) else {
        return;
    };
    for entry in rd.flatten() {
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_symlink() {
            continue;
        }
        let path = entry.path();
        if ft.is_dir() {
            collect_files_with_ext(&path, exts, out, depth + 1);
        } else if ft.is_file() {
            let name_l = entry.file_name().to_string_lossy().to_ascii_lowercase();
            if exts.iter().any(|ext| name_l.ends_with(ext)) {
                out.push(path);
            }
        }
    }
}

fn non_empty_trimmed(raw: Option<&str>) -> Option<String> {
    raw.map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
}

fn extract_text_from_content_value(content: Option<&Value>) -> String {
    let Some(content) = content else {
        return String::new();
    };
    if let Some(s) = content.as_str() {
        return s.to_string();
    }
    if let Some(arr) = content.as_array() {
        let mut buf = String::new();
        for item in arr {
            let itype = item.get("type").and_then(Value::as_str).unwrap_or("");
            if matches!(itype, "text" | "input_text") {
                if let Some(t) = item.get("text").and_then(Value::as_str) {
                    if !buf.is_empty() {
                        buf.push(' ');
                    }
                    buf.push_str(t);
                }
            }
        }
        return buf;
    }
    String::new()
}

fn is_claude_auto_injected_user_text(text: &str) -> bool {
    let t = text.trim_start();
    if t.is_empty() {
        return true;
    }
    const PREFIXES: &[&str] = &[
        "<local-command-stdout>",
        "<local-command-caveat>",
        "<local-command-stderr>",
        "<command-name>",
        "<system-reminder>",
        "<user-prompt-submit-hook>",
    ];
    PREFIXES.iter().any(|p| t.starts_with(p))
}

fn is_codex_auto_injected_text(text: &str) -> bool {
    let t = text.trim_start();
    if t.is_empty() {
        return true;
    }
    const PREFIXES: &[&str] = &[
        "<environment_context>",
        "<user_instructions>",
        "<instructions>",
        "# AGENTS.md",
        "<permissions instructions>",
    ];
    PREFIXES.iter().any(|p| t.starts_with(p))
}

fn canonical_session_agent(agent_id: &str) -> (&'static str, Option<&'static str>) {
    match agent_id {
        "antigravity_ide" => ("antigravity", Some("Antigravity")),
        "codebuddy_cn" => ("codebuddy_cn", Some("CodeBuddy CN")),
        "workbuddy_ai" => ("workbuddy", Some("WorkBuddy")),
        "trae_cn" | "trae_solo" | "trae_solo_cn" => ("trae", Some("Trae")),
        "qoder_cn" => ("qoder", Some("Qoder")),
        _ => ("", None),
    }
}

fn resolve_agent_entry(
    agent_id: &str,
    home: &Path,
    roaming: Option<&Path>,
    local_app: Option<&Path>,
) -> Result<(String, String, Vec<PathBuf>), String> {
    let specs = agent_data_manager::agent_specs(home, roaming, local_app);
    let (alias_target, alias_name) = canonical_session_agent(agent_id);
    let lookup_id = if !alias_target.is_empty() {
        alias_target
    } else {
        agent_id
    };

    if let Some((_, spec_name, roots)) = specs.into_iter().find(|(id, _, _)| *id == lookup_id) {
        let name = alias_name.unwrap_or(spec_name).to_string();
        return Ok((agent_id.to_string(), name, roots));
    }

    if lookup_id == "codebuddy_cn" {
        let mut roots = Vec::new();
        if let Some(r) = roaming {
            let p = r.join("CodeBuddy CN");
            if p.exists() {
                roots.push(p);
            }
        }
        return Ok((
            agent_id.to_string(),
            alias_name.unwrap_or("CodeBuddy CN").to_string(),
            roots,
        ));
    }

    Err(format!("未知的 Agent: {agent_id}"))
}

// ---------------------------------------------------------------------------
// Codex structured session loader
// ---------------------------------------------------------------------------

#[derive(Clone)]
struct CodexRolloutParsed {
    session_id: Option<String>,
    cwd: Option<String>,
    fallback_title: Option<String>,
    updated_at_ms: Option<i64>,
    turn_count: u64,
}

fn parse_codex_rollout_cached(path: &Path, stamp: SessionFileStamp) -> CodexRolloutParsed {
    if let Ok(cache) = CODEX_ROLLOUT_CACHE.lock() {
        if let Some((cached_stamp, parsed)) = cache.get(path) {
            if *cached_stamp == stamp {
                return parsed.clone();
            }
        }
    }
    let parsed = parse_codex_rollout(path);
    if let Ok(mut cache) = CODEX_ROLLOUT_CACHE.lock() {
        if cache.len() < MAX_SESSION_CACHE_ENTRIES || cache.contains_key(path) {
            cache.insert(path.to_path_buf(), (stamp, parsed.clone()));
        }
    }
    parsed
}

fn parse_codex_rollout(path: &Path) -> CodexRolloutParsed {
    let mut parsed = CodexRolloutParsed {
        session_id: None,
        cwd: None,
        fallback_title: None,
        updated_at_ms: None,
        turn_count: 0,
    };
    let Ok(file) = File::open(path) else {
        return parsed;
    };
    let mut reader = BufReader::new(file);
    let mut buf = Vec::new();
    const CODEX_KEYS: &[&[u8]] = &[
        b"session_meta",
        b"response_item",
        b"event_msg",
        b"\"user\"",
        b"\"assistant\"",
        b"\"summary\"",
        b"\"cwd\"",
    ];

    for _ in 0..MAX_JSONL_LINES {
        let line = match read_bounded_line(&mut reader, &mut buf) {
            Ok(Some(Some(l))) => l,
            Ok(Some(None)) => continue,
            _ => break,
        };
        if !contains_any_bytes(line.as_bytes(), CODEX_KEYS) {
            continue;
        }
        let Ok(val) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        if let Some(ts) = parse_json_timestamp_ms(val.get("timestamp")) {
            parsed.updated_at_ms = Some(parsed.updated_at_ms.map_or(ts, |prev| prev.max(ts)));
        }
        let ev_type = val.get("type").and_then(Value::as_str).unwrap_or("");
        if ev_type == "session_meta" || (parsed.session_id.is_none() && val.get("payload").is_some()) {
            if parsed.session_id.is_none() {
                parsed.session_id = non_empty_trimmed(
                    val.pointer("/payload/id")
                        .and_then(Value::as_str)
                        .or_else(|| val.get("id").and_then(Value::as_str)),
                );
            }
            if parsed.cwd.is_none() {
                parsed.cwd = non_empty_trimmed(
                    val.pointer("/payload/cwd")
                        .and_then(Value::as_str)
                        .or_else(|| val.get("cwd").and_then(Value::as_str)),
                );
            }
        }
        if parsed.cwd.is_none() {
            parsed.cwd = non_empty_trimmed(
                val.get("cwd")
                    .and_then(Value::as_str)
                    .or_else(|| val.pointer("/payload/cwd").and_then(Value::as_str)),
            );
        }

        // Count real conversational turns and capture first user prompt/summary fallback.
        let payload_type = val
            .pointer("/payload/type")
            .and_then(Value::as_str)
            .unwrap_or("");
        let role = val
            .pointer("/payload/role")
            .and_then(Value::as_str)
            .or_else(|| val.get("role").and_then(Value::as_str))
            .unwrap_or("");
        if (ev_type == "response_item" && payload_type == "message" && matches!(role, "user" | "assistant"))
            || matches!(ev_type, "user" | "assistant")
            || (ev_type == "event_msg" && matches!(payload_type, "user_message" | "agent_message"))
        {
            parsed.turn_count += 1;
            if parsed.fallback_title.is_none()
                && (role == "user" || ev_type == "user" || payload_type == "user_message")
            {
                let raw_text = extract_text_from_content_value(
                    val.pointer("/payload/content")
                        .or_else(|| val.pointer("/message/content")),
                );
                let raw_text = if raw_text.is_empty() {
                    val.pointer("/payload/message")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string()
                } else {
                    raw_text
                };
                if !is_codex_auto_injected_text(&raw_text) {
                    let t = truncate_title(&raw_text);
                    if !t.is_empty() {
                        parsed.fallback_title = Some(t);
                    }
                }
            }
        } else if parsed.fallback_title.is_none() {
            if let Some(summary) = val.get("summary").and_then(Value::as_str) {
                let t = truncate_title(summary);
                if !t.is_empty() {
                    parsed.fallback_title = Some(t);
                }
            }
        }
    }

    parsed
}

fn load_codex_sessions(agent_id: &str, roots: &[PathBuf]) -> Vec<AgentSessionItem> {
    let profiling_hints = load_profiling_index_hints("codex");
    let mut index_map: HashMap<String, (Option<String>, Option<String>)> = HashMap::new();
    let mut contexts: Vec<(PathBuf, SessionDisplayContext)> = Vec::new();

    for root in roots {
        contexts.push((root.clone(), SessionDisplayContext::load(root)));
        let idx = root.join("session_index.jsonl");
        if let Ok(f) = File::open(&idx) {
            for line in BufReader::new(f).lines().map_while(Result::ok) {
                if let Ok(v) = serde_json::from_str::<Value>(&line) {
                    if let Some(id) = v
                        .get("id")
                        .or_else(|| v.get("session_id"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        let t = non_empty_trimmed(
                            v.get("thread_name")
                                .or_else(|| v.get("title"))
                                .and_then(Value::as_str),
                        )
                        .map(|s| truncate_title(&s))
                        .filter(|s| !s.is_empty());
                        let cwd = non_empty_trimmed(v.get("cwd").and_then(Value::as_str));
                        if t.is_some() || cwd.is_some() {
                            index_map.insert(id.to_string(), (t, cwd));
                        }
                    }
                }
            }
        }
    }

    let mut out_map: HashMap<String, AgentSessionItem> = HashMap::new();
    for root in roots {
        let display_ctx = contexts
            .iter()
            .find(|(r, _)| r == root)
            .map(|(_, ctx)| ctx);
        let mut files = Vec::new();
        for sub in ["sessions", "archived_sessions"] {
            let dir = root.join(sub);
            if dir.is_dir() {
                collect_files_with_ext(&dir, &[".jsonl"], &mut files, 0);
            }
        }
        for path in files {
            let Ok(meta) = fs::symlink_metadata(&path) else {
                continue;
            };
            if !meta.is_file() || meta.file_type().is_symlink() {
                continue;
            }
            let stem = path
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("session")
                .to_string();
            let file_mtime = file_mtime_ms(&meta);
            let size_bytes = meta.len();
            let parsed = if let Some(hint) =
                profiling_hint_matches(&profiling_hints, &path, size_bytes, file_mtime)
            {
                CodexRolloutParsed {
                    session_id: non_empty_trimmed(Some(&hint.session_id)),
                    cwd: None,
                    fallback_title: non_empty_trimmed(Some(&hint.title_redacted)),
                    updated_at_ms: hint.ended_at_ms.or(file_mtime),
                    turn_count: hint.turns,
                }
            } else {
                parse_codex_rollout_cached(&path, (size_bytes, file_mtime))
            };
            let session_id = parsed.session_id.unwrap_or_else(|| stem.clone());

            let (idx_title, idx_cwd) = index_map
                .get(&session_id)
                .or_else(|| index_map.iter().find(|(k, _)| stem.contains(k.as_str())).map(|(_, v)| v))
                .map(|(t, c)| (t.clone(), c.clone()))
                .unwrap_or((None, None));

            let cwd = parsed.cwd.or(idx_cwd);
            let title = display_ctx
                .and_then(|ctx| ctx.resolve_title(&session_id, idx_title.as_deref()))
                .or(idx_title)
                .or(parsed.fallback_title)
                .unwrap_or_else(|| UNTITLED_SESSION.to_string());
            let project_name = cwd
                .as_deref()
                .and_then(|c| {
                    display_ctx
                        .and_then(|ctx| ctx.project_name_for_cwd(c))
                        .or_else(|| extract_project_name(c))
                })
                .or_else(|| {
                    profiling_hint_matches(&profiling_hints, &path, size_bytes, file_mtime)
                        .and_then(|h| non_empty_trimmed(h.primary_project.as_deref()))
                });
            let session_kind = classify_session_kind(&title, cwd.as_deref().unwrap_or(""));
            let updated_at_ms = parsed.updated_at_ms.or(file_mtime);

            let item = AgentSessionItem {
                session_id: session_id.clone(),
                agent_id: agent_id.to_string(),
                title,
                workspace_path: cwd,
                project_name,
                session_kind: Some(session_kind),
                status: None,
                updated_at_ms,
                size_bytes,
                message_count: (parsed.turn_count > 0).then_some(parsed.turn_count),
                source_path: path.to_string_lossy().to_string(),
                storage_kind: "conversation".to_string(),
                can_export: true,
                can_delete_single: true,
            };

            out_map
                .entry(session_id)
                .and_modify(|existing| {
                    let newer = item.updated_at_ms.unwrap_or(0) > existing.updated_at_ms.unwrap_or(0);
                    let larger = item.updated_at_ms == existing.updated_at_ms
                        && item.size_bytes > existing.size_bytes;
                    if newer || larger {
                        *existing = item.clone();
                    }
                })
                .or_insert(item);
        }
    }

    out_map.into_values().collect()
}

// ---------------------------------------------------------------------------
// Claude Code structured session loader
// ---------------------------------------------------------------------------

#[derive(Default, Clone)]
struct ClaudeIndexMeta {
    title: Option<String>,
    first_prompt: Option<String>,
    project_path: Option<String>,
    message_count: u64,
    modified_ms: Option<i64>,
    is_sidechain: bool,
}

fn load_claude_desktop_metadata(roots: &[PathBuf]) -> HashMap<String, (Option<String>, Option<i64>)> {
    let mut map: HashMap<String, (Option<String>, Option<i64>)> = HashMap::new();
    for root in roots {
        let desktop_dir = root.join("claude-code-sessions");
        if !desktop_dir.is_dir() {
            continue;
        }
        let mut files = Vec::new();
        collect_files_with_ext(&desktop_dir, &[".json"], &mut files, 0);
        for path in files {
            let name = path.file_name().and_then(|s| s.to_str()).unwrap_or("");
            if name.starts_with(".cockpit-observed") {
                continue;
            }
            let Ok(raw) = fs::read_to_string(&path) else {
                continue;
            };
            let Ok(val) = serde_json::from_str::<Value>(&raw) else {
                continue;
            };
            let Some(cli_id) = non_empty_trimmed(val.get("cliSessionId").and_then(Value::as_str)) else {
                continue;
            };
            let title = non_empty_trimmed(
                val.get("title")
                    .or_else(|| val.get("name"))
                    .and_then(Value::as_str),
            )
            .map(|s| truncate_title(&s))
            .filter(|s| !s.is_empty());
            let last_ms = parse_json_timestamp_ms(val.get("lastActivityAt"))
                .or_else(|| parse_json_timestamp_ms(val.get("lastFocusedAt")));
            map.entry(cli_id)
                .and_modify(|(prev_title, prev_ms)| {
                    if last_ms.unwrap_or(0) >= prev_ms.unwrap_or(0) {
                        if title.is_some() {
                            *prev_title = title.clone();
                        }
                        if last_ms.is_some() {
                            *prev_ms = last_ms;
                        }
                    } else if prev_title.is_none() && title.is_some() {
                        *prev_title = title.clone();
                    }
                })
                .or_insert((title, last_ms));
        }
    }
    map
}

fn load_claude_sessions_index(project_dir: &Path) -> HashMap<String, ClaudeIndexMeta> {
    let mut map = HashMap::new();
    let idx_path = project_dir.join("sessions-index.json");
    let Ok(raw) = fs::read_to_string(&idx_path) else {
        return map;
    };
    let Ok(val) = serde_json::from_str::<Value>(&raw) else {
        return map;
    };
    let entries = val
        .get("entries")
        .and_then(Value::as_array)
        .or_else(|| val.as_array());
    let Some(entries) = entries else {
        return map;
    };
    for entry in entries {
        let Some(sid) = non_empty_trimmed(entry.get("sessionId").and_then(Value::as_str)) else {
            continue;
        };
        let title = non_empty_trimmed(
            entry
                .get("customTitle")
                .or_else(|| entry.get("summary"))
                .and_then(Value::as_str),
        )
        .map(|s| truncate_title(&s))
        .filter(|s| !s.is_empty());
        let first_prompt = non_empty_trimmed(entry.get("firstPrompt").and_then(Value::as_str))
            .filter(|s| !is_claude_auto_injected_user_text(s))
            .map(|s| truncate_title(&s))
            .filter(|s| !s.is_empty());
        let project_path = non_empty_trimmed(
            entry
                .get("projectPath")
                .or_else(|| entry.get("cwd"))
                .and_then(Value::as_str),
        );
        let message_count = entry
            .get("messageCount")
            .and_then(Value::as_u64)
            .unwrap_or(0);
        let modified_ms = parse_json_timestamp_ms(entry.get("modified"))
            .or_else(|| parse_json_timestamp_ms(entry.get("fileMtime")));
        let is_sidechain = entry
            .get("isSidechain")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        map.insert(
            sid,
            ClaudeIndexMeta {
                title,
                first_prompt,
                project_path,
                message_count,
                modified_ms,
                is_sidechain,
            },
        );
    }
    map
}

#[derive(Clone)]
struct ClaudeTranscriptParsed {
    session_id: Option<String>,
    cwd: Option<String>,
    custom_title: Option<String>,
    summary: Option<String>,
    first_user_prompt: Option<String>,
    latest_ts_ms: Option<i64>,
    turn_count: u64,
    is_sidechain: bool,
}

fn parse_claude_transcript_cached(path: &Path, stamp: SessionFileStamp) -> ClaudeTranscriptParsed {
    if let Ok(cache) = CLAUDE_TRANSCRIPT_CACHE.lock() {
        if let Some((cached_stamp, parsed)) = cache.get(path) {
            if *cached_stamp == stamp {
                return parsed.clone();
            }
        }
    }
    let parsed = parse_claude_transcript(path);
    if let Ok(mut cache) = CLAUDE_TRANSCRIPT_CACHE.lock() {
        if cache.len() < MAX_SESSION_CACHE_ENTRIES || cache.contains_key(path) {
            cache.insert(path.to_path_buf(), (stamp, parsed.clone()));
        }
    }
    parsed
}

fn parse_claude_transcript(path: &Path) -> ClaudeTranscriptParsed {
    let mut parsed = ClaudeTranscriptParsed {
        session_id: None,
        cwd: None,
        custom_title: None,
        summary: None,
        first_user_prompt: None,
        latest_ts_ms: None,
        turn_count: 0,
        is_sidechain: false,
    };
    let Ok(file) = File::open(path) else {
        return parsed;
    };
    let mut reader = BufReader::new(file);
    let mut buf = Vec::new();
    const CLAUDE_KEYS: &[&[u8]] = &[
        b"\"user\"",
        b"\"assistant\"",
        b"custom-title",
        b"customTitle",
        b"\"summary\"",
    ];

    for _ in 0..MAX_JSONL_LINES {
        let line = match read_bounded_line(&mut reader, &mut buf) {
            Ok(Some(Some(l))) => l,
            Ok(Some(None)) => continue,
            _ => break,
        };
        if !contains_any_bytes(line.as_bytes(), CLAUDE_KEYS) {
            continue;
        }
        let Ok(val) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        if parsed.session_id.is_none() {
            parsed.session_id = non_empty_trimmed(val.get("sessionId").and_then(Value::as_str));
        }
        if parsed.cwd.is_none() {
            parsed.cwd = non_empty_trimmed(val.get("cwd").and_then(Value::as_str));
        }
        if let Some(ts) = parse_json_timestamp_ms(val.get("timestamp")) {
            parsed.latest_ts_ms = Some(parsed.latest_ts_ms.map_or(ts, |prev| prev.max(ts)));
        }
        let ev_type = val.get("type").and_then(Value::as_str).unwrap_or("");
        match ev_type {
            "custom-title" => {
                if let Some(t) = non_empty_trimmed(val.get("customTitle").and_then(Value::as_str)) {
                    let clean = truncate_title(&t);
                    if !clean.is_empty() {
                        parsed.custom_title = Some(clean);
                    }
                }
            }
            "summary" => {
                if parsed.summary.is_none() {
                    if let Some(s) = non_empty_trimmed(val.get("summary").and_then(Value::as_str)) {
                        let clean = truncate_title(&s);
                        if !clean.is_empty() {
                            parsed.summary = Some(clean);
                        }
                    }
                }
            }
            "user" => {
                let is_meta = val.get("isMeta").and_then(Value::as_bool).unwrap_or(false);
                let is_sidechain = val.get("isSidechain").and_then(Value::as_bool).unwrap_or(false);
                if is_sidechain {
                    parsed.is_sidechain = true;
                }
                if is_meta {
                    continue;
                }
                let text = extract_text_from_content_value(val.pointer("/message/content"));
                let has_real_text = !is_claude_auto_injected_user_text(&text);
                if has_real_text {
                    parsed.turn_count += 1;
                    if !is_sidechain && parsed.first_user_prompt.is_none() {
                        let clean = truncate_title(&text);
                        if !clean.is_empty() {
                            parsed.first_user_prompt = Some(clean);
                        }
                    }
                }
            }
            "assistant" => {
                parsed.turn_count += 1;
            }
            _ => {
                if parsed.summary.is_none() {
                    if let Some(s) = non_empty_trimmed(val.get("summary").and_then(Value::as_str)) {
                        let clean = truncate_title(&s);
                        if !clean.is_empty() {
                            parsed.summary = Some(clean);
                        }
                    }
                }
            }
        }
    }

    parsed
}

fn is_subagent_path(path: &Path, project_dir: &Path) -> bool {
    path.strip_prefix(project_dir)
        .ok()
        .map(|rel| {
            rel.components().any(|c| {
                c.as_os_str()
                    .to_str()
                    .is_some_and(|s| s.eq_ignore_ascii_case("subagents"))
            })
        })
        .unwrap_or(false)
}

fn load_claude_sessions(agent_id: &str, roots: &[PathBuf]) -> Vec<AgentSessionItem> {
    let profiling_hints = load_profiling_index_hints("claude_manager");
    let desktop_meta = load_claude_desktop_metadata(roots);
    let mut out_map: HashMap<String, AgentSessionItem> = HashMap::new();

    for root in roots {
        let projects_root = root.join("projects");
        if !projects_root.is_dir() {
            continue;
        }
        let Ok(proj_entries) = fs::read_dir(&projects_root) else {
            continue;
        };
        for proj_entry in proj_entries.flatten() {
            let Ok(ft) = proj_entry.file_type() else {
                continue;
            };
            if !ft.is_dir() || ft.is_symlink() {
                continue;
            }
            let project_dir = proj_entry.path();
            let encoded_dir_name = proj_entry.file_name().to_string_lossy().to_string();
            let index_map = load_claude_sessions_index(&project_dir);

            let mut jsonl_files = Vec::new();
            collect_files_with_ext(&project_dir, &[".jsonl"], &mut jsonl_files, 0);

            for path in jsonl_files {
                let Ok(meta) = fs::symlink_metadata(&path) else {
                    continue;
                };
                if !meta.is_file() || meta.file_type().is_symlink() {
                    continue;
                }
                let name = path.file_name().and_then(|s| s.to_str()).unwrap_or("");
                if name.starts_with(".cockpit-observed") {
                    continue;
                }
                let stem = path
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or("session")
                    .to_string();
                let is_subagent_file = is_subagent_path(&path, &project_dir);
                let file_mtime = file_mtime_ms(&meta);
                let size_bytes = meta.len();
                let fast_idx = if !is_subagent_file {
                    index_map
                        .get(&stem)
                        .filter(|e| claude_index_entry_is_fresh(e, file_mtime))
                } else {
                    None
                };
                let prof_hint =
                    profiling_hint_matches(&profiling_hints, &path, size_bytes, file_mtime);
                let parsed = if let Some(idx) = fast_idx {
                    // 快路径 1：sessions-index.json 已包含新鲜且完整的元信息，跳过逐行解析 JSONL。
                    ClaudeTranscriptParsed {
                        session_id: Some(stem.clone()),
                        cwd: idx.project_path.clone(),
                        custom_title: idx.title.clone(),
                        summary: None,
                        first_user_prompt: idx.first_prompt.clone(),
                        latest_ts_ms: idx.modified_ms,
                        turn_count: idx.message_count,
                        is_sidechain: idx.is_sidechain,
                    }
                } else if let Some(hint) = prof_hint {
                    // 快路径 2：复用只读 profiling_index.sqlite，跳过逐行解析 JSONL。
                    ClaudeTranscriptParsed {
                        session_id: non_empty_trimmed(Some(&hint.session_id))
                            .or_else(|| Some(stem.clone())),
                        cwd: None,
                        custom_title: None,
                        summary: non_empty_trimmed(Some(&hint.title_redacted)),
                        first_user_prompt: None,
                        latest_ts_ms: hint.ended_at_ms.or(file_mtime),
                        turn_count: hint.turns,
                        is_sidechain: is_subagent_file,
                    }
                } else {
                    parse_claude_transcript_cached(&path, (size_bytes, file_mtime))
                };
                let session_id = if is_subagent_file {
                    stem.clone()
                } else {
                    parsed.session_id.clone().unwrap_or_else(|| stem.clone())
                };
                let idx_entry = index_map.get(&session_id);
                let desktop_entry = desktop_meta.get(&session_id);

                // Skip empty / file-history-snapshot-only noise files.
                if parsed.turn_count == 0
                    && parsed.custom_title.is_none()
                    && parsed.summary.is_none()
                    && parsed.first_user_prompt.is_none()
                    && idx_entry.is_none()
                {
                    continue;
                }

                let title = parsed
                    .custom_title
                    .or_else(|| idx_entry.and_then(|e| e.title.clone()))
                    .or_else(|| desktop_entry.and_then(|(t, _)| t.clone()))
                    .or(parsed.summary)
                    .or(parsed.first_user_prompt)
                    .or_else(|| idx_entry.and_then(|e| e.first_prompt.clone()))
                    .unwrap_or_else(|| UNTITLED_SESSION.to_string());

                let workspace_path = parsed
                    .cwd
                    .or_else(|| idx_entry.and_then(|e| e.project_path.clone()));
                let project_name = workspace_path
                    .as_deref()
                    .and_then(|ws| {
                        resolve_repo_root_name(ws)
                            .map(|(_, repo)| repo)
                            .or_else(|| extract_project_name(ws))
                    })
                    .or_else(|| prof_hint.and_then(|h| non_empty_trimmed(h.primary_project.as_deref())))
                    .or_else(|| decode_claude_project_dir_name(&encoded_dir_name));

                let is_subagent = is_subagent_file
                    || idx_entry.is_some_and(|e| e.is_sidechain)
                    || (parsed.is_sidechain && parsed.session_id.as_deref() == Some(&stem));
                let session_kind = if is_subagent {
                    "subagent".to_string()
                } else {
                    "conversation".to_string()
                };

                let turn_count = parsed
                    .turn_count
                    .max(idx_entry.map_or(0, |e| e.message_count));
                let updated_at_ms = parsed
                    .latest_ts_ms
                    .or_else(|| idx_entry.and_then(|e| e.modified_ms))
                    .or_else(|| desktop_entry.and_then(|(_, ms)| *ms))
                    .or(file_mtime);

                let item = AgentSessionItem {
                    session_id: session_id.clone(),
                    agent_id: agent_id.to_string(),
                    title,
                    workspace_path,
                    project_name,
                    session_kind: Some(session_kind),
                    status: None,
                    updated_at_ms,
                    size_bytes,
                    message_count: (turn_count > 0).then_some(turn_count),
                    source_path: path.to_string_lossy().to_string(),
                    storage_kind: "conversation".to_string(),
                    can_export: true,
                    can_delete_single: true,
                };

                out_map
                    .entry(session_id)
                    .and_modify(|existing| {
                        let newer =
                            item.updated_at_ms.unwrap_or(0) > existing.updated_at_ms.unwrap_or(0);
                        let larger = item.updated_at_ms == existing.updated_at_ms
                            && item.size_bytes > existing.size_bytes;
                        if newer || larger {
                            *existing = item.clone();
                        }
                    })
                    .or_insert(item);
            }
        }
    }

    out_map.into_values().collect()
}

// ---------------------------------------------------------------------------
// Antigravity structured session loader (read-only conversation_summaries.db)
// ---------------------------------------------------------------------------

struct AgySummaryRow {
    conversation_id: String,
    title: String,
    preview: String,
    step_count: usize,
    last_modified_ms: Option<i64>,
    workspace_uris: String,
    status: String,
    parent_conversation_id: String,
    nesting_depth: usize,
}

fn read_antigravity_summaries_db(db_path: &Path) -> Vec<AgySummaryRow> {
    if !db_path.is_file() {
        return Vec::new();
    }
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY.union(OpenFlags::SQLITE_OPEN_NO_MUTEX);
    let Ok(conn) = Connection::open_with_flags(db_path, flags) else {
        return Vec::new();
    };
    let _ = conn.busy_timeout(SQLITE_BUSY_TIMEOUT);

    let full_sql = "SELECT conversation_id, title, preview, step_count, last_modified_time, \
                    workspace_uris, status, parent_conversation_id, nesting_depth \
                    FROM conversation_summaries";
    if let Ok(mut stmt) = conn.prepare(full_sql) {
        if let Ok(rows) = stmt.query_map([], |row| {
            Ok(AgySummaryRow {
                conversation_id: value_ref_to_string(row.get_ref(0)?).trim().to_string(),
                title: value_ref_to_string(row.get_ref(1)?),
                preview: value_ref_to_string(row.get_ref(2)?),
                step_count: value_ref_to_usize(row.get_ref(3)?),
                last_modified_ms: parse_timestamp_ms(&value_ref_to_string(row.get_ref(4)?)),
                workspace_uris: value_ref_to_string(row.get_ref(5)?),
                status: value_ref_to_string(row.get_ref(6)?).trim().to_string(),
                parent_conversation_id: value_ref_to_string(row.get_ref(7)?).trim().to_string(),
                nesting_depth: value_ref_to_usize(row.get_ref(8)?),
            })
        }) {
            return rows
                .flatten()
                .filter(|r| !r.conversation_id.is_empty())
                .collect();
        }
    }

    let minimal_sql =
        "SELECT conversation_id, title, preview, step_count, last_modified_time, workspace_uris \
         FROM conversation_summaries";
    let Ok(mut stmt) = conn.prepare(minimal_sql) else {
        return Vec::new();
    };
    let Ok(rows) = stmt.query_map([], |row| {
        Ok(AgySummaryRow {
            conversation_id: value_ref_to_string(row.get_ref(0)?).trim().to_string(),
            title: value_ref_to_string(row.get_ref(1)?),
            preview: value_ref_to_string(row.get_ref(2)?),
            step_count: value_ref_to_usize(row.get_ref(3)?),
            last_modified_ms: parse_timestamp_ms(&value_ref_to_string(row.get_ref(4)?)),
            workspace_uris: value_ref_to_string(row.get_ref(5)?),
            status: String::new(),
            parent_conversation_id: String::new(),
            nesting_depth: 0,
        })
    }) else {
        return Vec::new();
    };
    rows.flatten()
        .filter(|r| !r.conversation_id.is_empty())
        .collect()
}

fn read_brain_task_title(brain_match: &Path) -> Option<String> {
    let txt = fs::read_to_string(brain_match.join("task.md")).ok()?;
    txt.lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .map(|l| truncate_title(l.trim_start_matches('#').trim()))
        .filter(|s| !s.is_empty())
}

fn load_antigravity_sessions_from_root(agent_id: &str, base: &Path) -> Vec<AgentSessionItem> {
    if !base.is_dir() {
        return Vec::new();
    }
    let conv_dir = base.join("conversations");
    let brain_dir = base.join("brain");
    let mut out = Vec::new();
    let mut seen_ids = HashSet::new();

    for row in read_antigravity_summaries_db(&base.join("conversation_summaries.db")) {
        let id = row.conversation_id;
        let pb_path = conv_dir.join(format!("{id}.pb"));
        let brain_match = brain_dir.join(&id);
        let mut size = 0u64;
        let mut latest = row.last_modified_ms;
        let mut source_path = String::new();

        if let Ok(meta) = fs::symlink_metadata(&pb_path) {
            if meta.is_file() && !meta.file_type().is_symlink() {
                size = size.saturating_add(meta.len());
                source_path = pb_path.to_string_lossy().to_string();
                if latest.is_none() {
                    latest = file_mtime_ms(&meta);
                }
            }
        }
        if brain_match.is_dir() {
            let (bs, bm) = dir_size_and_mtime(&brain_match);
            size = size.saturating_add(bs);
            if latest.is_none() {
                latest = bm;
            }
            if source_path.is_empty() {
                source_path = brain_match.to_string_lossy().to_string();
            }
        }

        let ws = decode_workspace_uris(&row.workspace_uris);
        let (workspace_path, project_name) = if ws.workspace_key != UNASSIGNED_WORKSPACE_KEY {
            (
                non_empty_trimmed(Some(&ws.workspace_path)),
                non_empty_trimmed(Some(&ws.workspace_name)),
            )
        } else {
            (None, None)
        };

        let title = non_empty_trimmed(Some(&row.title))
            .or_else(|| non_empty_trimmed(Some(&row.preview)))
            .map(|s| truncate_title(&s))
            .filter(|s| !s.is_empty())
            .or_else(|| read_brain_task_title(&brain_match))
            .unwrap_or_else(|| UNTITLED_SESSION.to_string());

        let session_kind = if !row.parent_conversation_id.is_empty() || row.nesting_depth > 0 {
            "subagent".to_string()
        } else {
            "conversation".to_string()
        };
        let has_disk_source = !source_path.is_empty();
        seen_ids.insert(id.clone());

        out.push(AgentSessionItem {
            session_id: id,
            agent_id: agent_id.to_string(),
            title,
            workspace_path,
            project_name,
            session_kind: Some(session_kind),
            status: non_empty_trimmed(Some(&row.status)),
            updated_at_ms: latest,
            size_bytes: size,
            message_count: (row.step_count > 0).then_some(row.step_count as u64),
            source_path,
            storage_kind: "conversation".to_string(),
            can_export: has_disk_source,
            can_delete_single: has_disk_source,
        });
    }

    // Fallback: only include brain/<id> folders that clearly contain a real conversation
    // (task.md or transcript.jsonl), never arbitrary stray folders.
    if brain_dir.is_dir() {
        if let Ok(rd) = fs::read_dir(&brain_dir) {
            for entry in rd.flatten() {
                let path = entry.path();
                let Ok(meta) = fs::symlink_metadata(&path) else {
                    continue;
                };
                if !meta.is_dir() || meta.file_type().is_symlink() {
                    continue;
                }
                let id = entry.file_name().to_string_lossy().to_string();
                if seen_ids.contains(&id) {
                    continue;
                }
                let has_task = path.join("task.md").is_file();
                let has_transcript = path
                    .join(".system_generated")
                    .join("logs")
                    .join("transcript.jsonl")
                    .is_file();
                if !has_task && !has_transcript {
                    continue;
                }
                let (mut size, latest) = dir_size_and_mtime(&path);
                let pb_path = conv_dir.join(format!("{id}.pb"));
                let source_path = if let Ok(pb_meta) = fs::symlink_metadata(&pb_path) {
                    if pb_meta.is_file() && !pb_meta.file_type().is_symlink() {
                        size = size.saturating_add(pb_meta.len());
                        pb_path.to_string_lossy().to_string()
                    } else {
                        path.to_string_lossy().to_string()
                    }
                } else {
                    path.to_string_lossy().to_string()
                };
                let title = read_brain_task_title(&path)
                    .unwrap_or_else(|| UNTITLED_SESSION.to_string());
                out.push(AgentSessionItem {
                    session_id: id,
                    agent_id: agent_id.to_string(),
                    title,
                    workspace_path: None,
                    project_name: None,
                    session_kind: Some("conversation".to_string()),
                    status: None,
                    updated_at_ms: latest.or_else(|| file_mtime_ms(&meta)),
                    size_bytes: size,
                    message_count: None,
                    source_path,
                    storage_kind: "conversation".to_string(),
                    can_export: true,
                    can_delete_single: true,
                });
            }
        }
    }

    out
}

fn load_antigravity_sessions(agent_id: &str, home: &Path) -> Vec<AgentSessionItem> {
    let mut out_map: HashMap<String, AgentSessionItem> = HashMap::new();
    for root in [
        home.join(".gemini").join("antigravity"),
        home.join(".gemini").join("antigravity-cli"),
    ] {
        for item in load_antigravity_sessions_from_root(agent_id, &root) {
            out_map
                .entry(item.session_id.clone())
                .and_modify(|existing| {
                    let newer =
                        item.updated_at_ms.unwrap_or(0) > existing.updated_at_ms.unwrap_or(0);
                    let larger = item.updated_at_ms == existing.updated_at_ms
                        && item.size_bytes > existing.size_bytes;
                    if newer || larger {
                        *existing = item.clone();
                    }
                })
                .or_insert(item);
        }
    }
    out_map.into_values().collect()
}

// ---------------------------------------------------------------------------
// Public dispatch & safe deletion
// ---------------------------------------------------------------------------

fn list_agent_sessions_with_dirs(
    agent_id: &str,
    home: &Path,
    roaming: Option<&Path>,
    local_app: Option<&Path>,
) -> Result<AgentSessionListResponse, String> {
    let (resolved_id, name, roots) = resolve_agent_entry(agent_id, home, roaming, local_app)?;

    let mut note: Option<String> = None;
    let mut sessions = match resolved_id.as_str() {
        "codex" => load_codex_sessions(&resolved_id, &roots),
        "claude_manager" => load_claude_sessions(&resolved_id, &roots),
        "antigravity" | "antigravity_ide" => load_antigravity_sessions(&resolved_id, home),
        "codebuddy" | "codebuddy_cn" | "workbuddy" | "workbuddy_ai" => {
            let platform = match resolved_id.as_str() {
                "codebuddy_cn" => CodebuddySessionPlatform::Cn,
                "workbuddy" | "workbuddy_ai" => CodebuddySessionPlatform::Workbuddy,
                _ => CodebuddySessionPlatform::Intl,
            };
            note = Some(
                "该平台会话存储在 SQLite 数据库中；支持查看记录，如需删除请使用官方客户端。"
                    .to_string(),
            );
            let filter = CodebuddySessionFilter {
                keyword: None,
                status: None,
            };
            match codebuddy_session::list_sessions(&platform, &filter) {
                Ok(ov) => ov
                    .sessions
                    .into_iter()
                    .map(|s| {
                        let ws = non_empty_trimmed(Some(&s.cwd));
                        let project_name = ws.as_deref().and_then(extract_project_name);
                        AgentSessionItem {
                            session_id: s.conversation_id,
                            agent_id: resolved_id.clone(),
                            title: non_empty_trimmed(Some(&s.title))
                                .map(|t| truncate_title(&t))
                                .unwrap_or_else(|| UNTITLED_SESSION.to_string()),
                            workspace_path: ws,
                            project_name,
                            session_kind: Some("conversation".to_string()),
                            status: non_empty_trimmed(Some(&s.status)),
                            updated_at_ms: s.updated_at,
                            size_bytes: 0,
                            message_count: None,
                            source_path: String::new(),
                            storage_kind: "sqlite_row".to_string(),
                            can_export: false,
                            can_delete_single: false,
                        }
                    })
                    .collect(),
                Err(err) => {
                    note = Some(format!("暂未读取到该平台的 SQLite 会话索引：{err}"));
                    Vec::new()
                }
            }
        }
        _ => {
            note = Some(
                "该 Agent 暂未接入结构化会话解析（其聊天记录位于加密数据库或客户端私有存储中）；如需查看或清理本地目录占用，请切换到「空间与清理」标签页。"
                    .to_string(),
            );
            Vec::new()
        }
    };

    sessions.sort_by(|a, b| b.updated_at_ms.unwrap_or(0).cmp(&a.updated_at_ms.unwrap_or(0)));
    let total_count = sessions.len();
    let total_bytes: u64 = sessions.iter().map(|s| s.size_bytes).sum();
    if sessions.len() > MAX_SESSIONS_RETURNED {
        sessions.truncate(MAX_SESSIONS_RETURNED);
    }

    Ok(AgentSessionListResponse {
        agent_id: resolved_id,
        agent_name: name,
        total_count,
        total_bytes,
        sessions,
        note,
    })
}

pub fn list_agent_sessions(agent_id: &str) -> Result<AgentSessionListResponse, String> {
    let (home, roaming, local_app) = resolve_default_dirs();
    list_agent_sessions_with_dirs(agent_id, &home, roaming.as_deref(), local_app.as_deref())
}

fn delete_agent_sessions_with_dirs(
    agent_id: &str,
    session_paths: &[String],
    delete_mode: DeleteMode,
    backup_before_delete: bool,
    home: &Path,
    roaming: Option<&Path>,
    local_app: Option<&Path>,
) -> Result<AgentCleanupReport, String> {
    let (resolved_id, agent_name, mut allowed_roots) =
        resolve_agent_entry(agent_id, home, roaming, local_app)?;
    if matches!(resolved_id.as_str(), "antigravity" | "antigravity_ide") {
        for sub in ["antigravity", "antigravity-cli"] {
            let extra = home.join(".gemini").join(sub);
            if extra.exists() {
                allowed_roots.push(extra);
            }
        }
    }
    let canon_roots: Vec<PathBuf> = allowed_roots
        .iter()
        .filter_map(|r| fs::canonicalize(r).ok())
        .collect();

    let mut validated: Vec<(String, String, PathBuf)> = Vec::new();
    let mut report = AgentCleanupReport {
        delete_mode: delete_mode.as_str().to_string(),
        ..Default::default()
    };

    for raw in session_paths {
        let p = PathBuf::from(raw.trim());
        if !p.exists() {
            report.items.push(CleanupItemOutcome {
                target_id: raw.clone(),
                path: raw.clone(),
                category: "sessions".to_string(),
                status: "missing".to_string(),
                freed_bytes: 0,
                deleted_files: 0,
                skipped_files: 0,
                message: "会话文件已不存在".to_string(),
            });
            continue;
        }
        let Ok(meta) = fs::symlink_metadata(&p) else {
            report.rejected += 1;
            continue;
        };
        if meta.file_type().is_symlink() || is_protected_filename(&p) {
            report.rejected += 1;
            report.items.push(CleanupItemOutcome {
                target_id: raw.clone(),
                path: raw.clone(),
                category: "sessions".to_string(),
                status: "rejected".to_string(),
                freed_bytes: 0,
                deleted_files: 0,
                skipped_files: 1,
                message: "受保护文件或符号链接已拒绝删除".to_string(),
            });
            continue;
        }
        let Ok(canon_p) = fs::canonicalize(&p) else {
            report.rejected += 1;
            continue;
        };
        if !canon_roots.iter().any(|r| canon_p.starts_with(r)) {
            report.rejected += 1;
            report.items.push(CleanupItemOutcome {
                target_id: raw.clone(),
                path: raw.clone(),
                category: "sessions".to_string(),
                status: "rejected".to_string(),
                freed_bytes: 0,
                deleted_files: 0,
                skipped_files: 1,
                message: "路径不在该 Agent 合法目录内，已拒绝删除".to_string(),
            });
            continue;
        }
        validated.push((resolved_id.clone(), agent_name.clone(), p));
    }

    if validated.is_empty() {
        return Ok(report);
    }

    let snapshot = if backup_before_delete {
        let snap = agent_data_backup::create_pre_delete_snapshot(&validated)?;
        report.backup_path = Some(snap.path.to_string_lossy().into_owned());
        Some(snap)
    } else {
        None
    };

    for (_, _, target) in validated {
        if let Some(snap) = snapshot.as_ref() {
            // 快照模式只逐件移除已验证文件，绝不整目录移走新写入的会话。
            let (mut bytes, mut files, mut dirs, mut skipped) = (0, 0, 0, 0);
            agent_data_manager::delete_path_contents_safe(
                &target, delete_mode, Some(snap), &mut bytes, &mut files, &mut dirs, &mut skipped,
            );
            if skipped == 0 && target.is_dir() && fs::remove_dir(&target).is_err() {
                skipped += 1;
            }
            report.freed_bytes = report.freed_bytes.saturating_add(bytes);
            report.deleted_files += u64::from(files > 0 && skipped == 0);
            report.deleted_dirs += dirs;
            report.skipped_locked += skipped;
            report.items.push(CleanupItemOutcome {
                target_id: target.to_string_lossy().into_owned(),
                path: target.to_string_lossy().into_owned(),
                category: "sessions".into(),
                status: if skipped == 0 {
                    "cleaned"
                } else if files > 0 {
                    "partial"
                } else {
                    "skipped_locked"
                }
                .into(),
                freed_bytes: bytes,
                deleted_files: files,
                skipped_files: skipped,
                message: format!(
                    "已处理 {files} 个文件，保留 {skipped} 个未确认、已变更或被占用的项目。"
                ),
            });
            continue;
        }
        let (size_bytes, _) = if target.is_dir() {
            dir_size_and_mtime(&target)
        } else {
            (fs::metadata(&target).map(|m| m.len()).unwrap_or(0), None)
        };
        let result = match delete_mode {
            DeleteMode::Trash => trash::delete(&target).map_err(|e| e.to_string()),
            DeleteMode::Permanent => {
                if target.is_dir() {
                    fs::remove_dir_all(&target).map_err(|e| e.to_string())
                } else {
                    fs::remove_file(&target).map_err(|e| e.to_string())
                }
            }
        };
        match result {
            Ok(()) => {
                report.freed_bytes = report.freed_bytes.saturating_add(size_bytes);
                report.deleted_files += 1;
                report.items.push(CleanupItemOutcome {
                    target_id: target.to_string_lossy().to_string(),
                    path: target.to_string_lossy().to_string(),
                    category: "sessions".to_string(),
                    status: "cleaned".to_string(),
                    freed_bytes: size_bytes,
                    deleted_files: 1,
                    skipped_files: 0,
                    message: if matches!(delete_mode, DeleteMode::Trash) {
                        "已移入系统回收站".to_string()
                    } else {
                        "已永久删除".to_string()
                    },
                });
            }
            Err(err) => {
                report.skipped_locked += 1;
                report.items.push(CleanupItemOutcome {
                    target_id: target.to_string_lossy().to_string(),
                    path: target.to_string_lossy().to_string(),
                    category: "sessions".to_string(),
                    status: "skipped_locked".to_string(),
                    freed_bytes: 0,
                    deleted_files: 0,
                    skipped_files: 1,
                    message: format!("删除失败: {err}"),
                });
            }
        }
    }

    append_audit_log(DataManagerAuditEntry {
        timestamp_ms: std::time::SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0),
        action: "delete_sessions".to_string(),
        agent_id: resolved_id,
        target_count: report.deleted_files as usize,
        bytes: report.freed_bytes,
        delete_mode: Some(delete_mode.as_str().to_string()),
        backup_path: report.backup_path.clone(),
        summary: format!(
            "删除 {} 条会话（{}）",
            report.deleted_files,
            if matches!(delete_mode, DeleteMode::Trash) {
                "回收站"
            } else {
                "永久删除"
            }
        ),
    });

    Ok(report)
}

pub fn delete_agent_sessions(
    agent_id: &str,
    session_paths: &[String],
    delete_mode: DeleteMode,
    backup_before_delete: bool,
) -> Result<AgentCleanupReport, String> {
    let (home, roaming, local_app) = resolve_default_dirs();
    delete_agent_sessions_with_dirs(
        agent_id,
        session_paths,
        delete_mode,
        backup_before_delete,
        &home,
        roaming.as_deref(),
        local_app.as_deref(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_codex_sessions_with_metadata_and_rejects_outside_or_protected_delete() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("home");
        let codex = home.join(".codex/sessions/2026/12");
        fs::create_dir_all(&codex).unwrap();
        let s1 = codex.join("rollout-2026-12-29-abc.jsonl");
        fs::write(
            &s1,
            concat!(
                "{\"type\":\"session_meta\",\"payload\":{\"id\":\"sess-123\",\"cwd\":\"/workspace/privacy-cockpit\"}}\n",
                "{\"type\":\"response_item\",\"payload\":{\"type\":\"message\",\"role\":\"user\",\"content\":[{\"type\":\"input_text\",\"text\":\"Fix CI build\"}]}}\n",
                "{\"type\":\"response_item\",\"payload\":{\"type\":\"message\",\"role\":\"assistant\",\"content\":[{\"type\":\"text\",\"text\":\"Done\"}]}}\n"
            ),
        )
        .unwrap();
        fs::write(
            home.join(".codex/session_index.jsonl"),
            "{\"id\":\"sess-123\",\"thread_name\":\"CI Repair Thread\",\"cwd\":\"/workspace/privacy-cockpit\"}\n",
        )
        .unwrap();
        fs::write(home.join(".codex/auth.json"), b"secret").unwrap();

        let outside = dir.path().join("outside.jsonl");
        fs::write(&outside, b"{}").unwrap();

        let resp = list_agent_sessions_with_dirs("codex", &home, None, None).unwrap();
        assert_eq!(resp.sessions.len(), 1);
        let item = &resp.sessions[0];
        assert_eq!(item.session_id, "sess-123");
        assert_eq!(item.title, "CI Repair Thread");
        assert_eq!(item.project_name.as_deref(), Some("privacy-cockpit"));
        assert_eq!(item.session_kind.as_deref(), Some("conversation"));
        assert_eq!(item.storage_kind, "conversation");
        assert_eq!(item.message_count, Some(2));
        assert!(item.can_delete_single);

        let report = delete_agent_sessions_with_dirs(
            "codex",
            &[
                outside.to_string_lossy().to_string(),
                home.join(".codex/auth.json").to_string_lossy().to_string(),
                s1.to_string_lossy().to_string(),
            ],
            DeleteMode::Permanent,
            false,
            &home,
            None,
            None,
        )
        .unwrap();
        assert_eq!(report.rejected, 2);
        assert_eq!(report.deleted_files, 1);
        assert!(outside.exists());
        assert!(home.join(".codex/auth.json").exists());
        assert!(!s1.exists());
    }

    #[test]
    fn parses_claude_conversations_and_skips_noise_and_desktop_json() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("home");
        let proj = home.join(".claude/projects/C--Projects-my-app");
        let sub_dir = proj.join("subagents");
        let desktop = home.join(".claude/claude-code-sessions/acc/org");
        fs::create_dir_all(&sub_dir).unwrap();
        fs::create_dir_all(&desktop).unwrap();

        // Real conversation with auto-injected prefix first, then real prompt, then custom-title.
        fs::write(
            proj.join("uuid-main.jsonl"),
            concat!(
                "{\"type\":\"user\",\"sessionId\":\"uuid-main\",\"cwd\":\"/repo/my-app\",\"message\":{\"content\":\"<local-command-caveat>ignore me</local-command-caveat>\"}}\n",
                "{\"type\":\"user\",\"sessionId\":\"uuid-main\",\"cwd\":\"/repo/my-app\",\"timestamp\":\"2026-12-20T10:00:00Z\",\"message\":{\"content\":[{\"type\":\"text\",\"text\":\"Refactor session list UI\"}]}}\n",
                "{\"type\":\"assistant\",\"sessionId\":\"uuid-main\",\"timestamp\":\"2026-12-20T10:01:00Z\",\"message\":{\"content\":\"Sure\"}}\n",
                "{\"type\":\"custom-title\",\"sessionId\":\"uuid-main\",\"customTitle\":\"Session UI Refactor\"}\n"
            ),
        )
        .unwrap();

        // Snapshot-only noise file must be ignored.
        fs::write(
            proj.join("noise.jsonl"),
            "{\"type\":\"file-history-snapshot\",\"snapshot\":{}}\n",
        )
        .unwrap();

        // Subagent file must be classified as subagent.
        fs::write(
            sub_dir.join("agent-sub-1.jsonl"),
            concat!(
                "{\"type\":\"user\",\"sessionId\":\"uuid-main\",\"isSidechain\":true,\"message\":{\"content\":\"Inspect files\"}}\n",
                "{\"type\":\"assistant\",\"sessionId\":\"uuid-main\",\"isSidechain\":true,\"message\":{\"content\":\"Found 2\"}}\n"
            ),
        )
        .unwrap();

        // Desktop session JSON metadata must not appear as a separate session row.
        fs::write(
            desktop.join("local_1.json"),
            "{\"cliSessionId\":\"uuid-main\",\"title\":\"Desktop Title\",\"lastActivityAt\":1700000000000}",
        )
        .unwrap();

        // Conversation whose title comes from sessions-index.json.
        fs::write(
            proj.join("uuid-idx.jsonl"),
            "{\"type\":\"user\",\"sessionId\":\"uuid-idx\",\"message\":{\"content\":\"<system-reminder>x</system-reminder>\"}}\n",
        )
        .unwrap();
        fs::write(
            proj.join("sessions-index.json"),
            serde_json::json!({
                "entries": [{
                    "sessionId": "uuid-idx",
                    "customTitle": "Indexed Title",
                    "projectPath": "/repo/other-app",
                    "messageCount": 5,
                    "modified": "2026-12-21T12:00:00Z"
                }]
            })
            .to_string(),
        )
        .unwrap();

        let resp = list_agent_sessions_with_dirs("claude_manager", &home, None, None).unwrap();
        assert_eq!(resp.sessions.len(), 3);

        let main = resp.sessions.iter().find(|s| s.session_id == "uuid-main").unwrap();
        assert_eq!(main.title, "Session UI Refactor");
        assert_eq!(main.project_name.as_deref(), Some("my-app"));
        assert_eq!(main.session_kind.as_deref(), Some("conversation"));
        assert_eq!(main.storage_kind, "conversation");
        assert_eq!(main.message_count, Some(2));

        let idx = resp.sessions.iter().find(|s| s.session_id == "uuid-idx").unwrap();
        assert_eq!(idx.title, "Indexed Title");
        assert_eq!(idx.project_name.as_deref(), Some("other-app"));
        assert_eq!(idx.message_count, Some(5));

        let sub = resp.sessions.iter().find(|s| s.session_id == "agent-sub-1").unwrap();
        assert_eq!(sub.session_kind.as_deref(), Some("subagent"));
        assert_eq!(sub.project_name.as_deref(), Some("my-app"));
    }

    #[test]
    fn parses_antigravity_conversations_from_summaries_db() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("home");
        let agy = home.join(".gemini/antigravity");
        let conv_dir = agy.join("conversations");
        let brain_dir = agy.join("brain/conv-1");
        let stray_brain = agy.join("brain/stray-empty");
        fs::create_dir_all(&conv_dir).unwrap();
        fs::create_dir_all(&brain_dir).unwrap();
        fs::create_dir_all(&stray_brain).unwrap();
        fs::write(conv_dir.join("conv-1.pb"), b"protobuf-bytes").unwrap();
        fs::write(brain_dir.join("task.md"), "# Fallback Task Title\n").unwrap();

        let db_path = agy.join("conversation_summaries.db");
        let conn = Connection::open(&db_path).unwrap();
        conn.execute(
            "CREATE TABLE conversation_summaries (
                conversation_id TEXT,
                title TEXT,
                preview TEXT,
                step_count INTEGER,
                last_modified_time TEXT,
                workspace_uris TEXT,
                status TEXT,
                parent_conversation_id TEXT,
                nesting_depth INTEGER
            )",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO conversation_summaries VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)",
            rusqlite::params![
                "conv-1",
                "Privacy Audit Fix",
                "preview text",
                42,
                "2026-12-25T08:00:00Z",
                "[\"file:///C:/Projects/privacy-cockpit\"]",
                "completed",
                "",
                0
            ],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO conversation_summaries VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)",
            rusqlite::params![
                "conv-sub",
                "Subagent Run",
                "",
                7,
                "2026-12-25T09:00:00Z",
                "[]",
                "done",
                "conv-1",
                1
            ],
        )
        .unwrap();
        drop(conn);

        let resp = list_agent_sessions_with_dirs("antigravity", &home, None, None).unwrap();
        assert_eq!(resp.sessions.len(), 2);

        let sub = resp.sessions.iter().find(|s| s.session_id == "conv-sub").unwrap();
        assert_eq!(sub.title, "Subagent Run");
        assert_eq!(sub.session_kind.as_deref(), Some("subagent"));
        assert_eq!(sub.message_count, Some(7));
        assert!(!sub.can_delete_single);

        let main = resp.sessions.iter().find(|s| s.session_id == "conv-1").unwrap();
        assert_eq!(main.title, "Privacy Audit Fix");
        assert_eq!(main.project_name.as_deref(), Some("privacy-cockpit"));
        assert_eq!(main.session_kind.as_deref(), Some("conversation"));
        assert_eq!(main.status.as_deref(), Some("completed"));
        assert_eq!(main.message_count, Some(42));
        assert_eq!(main.storage_kind, "conversation");
        assert!(main.can_delete_single);
    }

    #[test]
    fn unsupported_agent_does_not_dump_raw_files_or_vscdb() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("home");
        let roaming = dir.path().join("roaming");
        let cursor_tmp = roaming.join("Cursor/tmp");
        let ws = roaming.join("Cursor/User/workspaceStorage/hash1");
        fs::create_dir_all(&cursor_tmp).unwrap();
        fs::create_dir_all(&ws).unwrap();
        fs::write(cursor_tmp.join("foo.json"), b"{}").unwrap();
        fs::write(ws.join("state.vscdb"), b"sqlite").unwrap();

        let resp = list_agent_sessions_with_dirs("cursor", &home, Some(&roaming), None).unwrap();
        assert!(resp.sessions.is_empty());
        assert!(resp.note.is_some());
    }

    #[test]
    fn session_cache_tracks_changes_inside_existing_subdirectories() {
        let dir = tempfile::tempdir().unwrap();
        let nested = dir.path().join("nested");
        fs::create_dir(&nested).unwrap();
        let file = nested.join("summary.txt");
        fs::write(&file, b"a").unwrap();
        assert_eq!(dir_size_and_mtime(dir.path()).0, 1);
        fs::write(&file, b"abcdef").unwrap();
        assert_eq!(dir_size_and_mtime(dir.path()).0, 6);
    }

    #[test]
    fn session_cache_invalidates_and_fast_paths_work() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("sess-cache.jsonl");
        fs::write(
            &file,
            "{\"type\":\"user\",\"sessionId\":\"sc-1\",\"message\":{\"content\":\"First title\"}}\n",
        )
        .unwrap();
        let meta = fs::metadata(&file).unwrap();
        let stamp = (meta.len(), file_mtime_ms(&meta));
        let first = parse_claude_transcript_cached(&file, stamp);
        assert_eq!(first.first_user_prompt.as_deref(), Some("First title"));

        // Overwrite with same stamp passed -> returns cached value
        fs::write(
            &file,
            "{\"type\":\"user\",\"sessionId\":\"sc-1\",\"message\":{\"content\":\"Changed title\"}}\n",
        )
        .unwrap();
        let cached = parse_claude_transcript_cached(&file, stamp);
        assert_eq!(cached.first_user_prompt.as_deref(), Some("First title"));

        // Changed length stamp invalidates cache
        let new_meta = fs::metadata(&file).unwrap();
        let new_stamp = (new_meta.len(), file_mtime_ms(&new_meta));
        let refreshed = parse_claude_transcript_cached(&file, new_stamp);
        assert_eq!(refreshed.first_user_prompt.as_deref(), Some("Changed title"));
        CLAUDE_TRANSCRIPT_CACHE.lock().unwrap().remove(&file);

        // Claude sessions-index.json freshness check
        let idx = ClaudeIndexMeta {
            title: Some("Indexed title".into()),
            first_prompt: None,
            project_path: Some("/repo".into()),
            message_count: 5,
            modified_ms: Some(1_000_000),
            is_sidechain: false,
        };
        assert!(claude_index_entry_is_fresh(&idx, Some(1_001_500)));
        assert!(!claude_index_entry_is_fresh(&idx, Some(1_010_000)));

        // profiling_index.sqlite read-only hint matching & invalidation
        let db_path = dir.path().join("profiling_index.sqlite");
        let conn = crate::modules::profiling_index::schema::open_db(&db_path).unwrap();
        let p_str = file.to_string_lossy().to_string();
        conn.execute(
            "INSERT INTO indexed_files (
                file_key, agent_id, physical_path, file_size, mtime_ms, compressed,
                parsed_offset, line_offset, anchor, status, metric_version, updated_at_ms
            ) VALUES ('fk-1', 'claude_manager', ?1, ?2, ?3, 0, 0, 0, 'a', 'ready', 1, 0)",
            rusqlite::params![p_str, new_meta.len() as i64, 555_i64],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO profile_sessions (
                file_key, agent_id, session_id, title_redacted, primary_project,
                active_duration_ms, turns, user_prompts, tool_calls, tool_errors,
                file_reads, file_edits, commands_run, tests_run, docs_written,
                subagent_calls, mcp_calls, plan_mode_uses, user_aborts, compaction_count,
                input_tokens, output_tokens, thinking_tokens, cache_read_tokens, cache_write_tokens,
                estimated_usd, cache_savings_usd, data_fidelity, ended_at_ms
            ) VALUES (
                'fk-1', 'claude_manager', 'sc-1', 'Fast Index Title', 'my-proj',
                0, 12, 6, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
                0.0, 0.0, 'complete', 999
            )",
            [],
        )
        .unwrap();
        drop(conn);

        let hints = load_profiling_index_hints_from_db(&db_path, "claude_manager");
        let hit = profiling_hint_matches(&hints, &file, new_meta.len(), Some(555)).unwrap();
        assert_eq!(hit.title_redacted, "Fast Index Title");
        assert_eq!(hit.turns, 12);
        // Changed mtime or size must miss
        assert!(profiling_hint_matches(&hints, &file, new_meta.len(), Some(556)).is_none());
        assert!(profiling_hint_matches(&hints, &file, new_meta.len() + 1, Some(555)).is_none());
    }
}
