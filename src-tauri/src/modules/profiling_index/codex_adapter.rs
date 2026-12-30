//! Codex rollout adapter reusing `codex_session_rollout_reader` (streaming `.zst` + plain JSONL)
//! and Codex's canonical thread-ID / dedup / high-water rules.
//!
//! Dispatches profiling events BEFORE token-only filtering so tool calls, errors,
//! user messages, aborts, and workspace metadata are captured in one pass.

use std::fs;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, UNIX_EPOCH};

use chrono::DateTime;
use rusqlite::{Connection, OpenFlags, OptionalExtension};
use serde_json::Value;

use crate::modules::{codex_session_rollout_reader as rollout_reader, codex_session_usage};

use super::pricing::estimate_cost_breakdown;
use super::schema::{
    extract_project_name, file_anchor, hash_path_64, hash_text_64, is_subdir_of_workspace,
    is_ts_in_pause_window, resolve_repo_root_name,
};
use super::state_machine::{
    apply_event, commit_chunk_atomic, is_doc_path, is_test_command_text, local_bucket_parts,
    record_parse_error, ChunkDelta, SessionParserState,
};
use super::types::{
    ConsentPauseWindow, DataFidelity, NormalizedEvent, ProjectTrust, ToolOutcome, METRIC_VERSION,
};

const MAX_LINE_BYTES: u64 = 2 * 1024 * 1024;

#[derive(Debug, Clone)]
pub struct DiscoveredFile {
    pub file_key: String,
    pub agent_id: &'static str,
    pub path: PathBuf,
    pub size: u64,
    pub mtime_ms: i64,
    pub compressed: bool,
}

#[derive(Debug, Clone, Default)]
pub struct ChunkBudget {
    pub max_bytes: u64,
    pub max_events: usize,
    pub max_time: Duration,
}

impl ChunkBudget {
    pub fn background() -> Self {
        Self {
            max_bytes: 16 * 1024 * 1024,
            max_events: 2048,
            max_time: Duration::from_millis(200),
        }
    }

    pub fn oneshot() -> Self {
        Self {
            max_bytes: u64::MAX,
            max_events: usize::MAX,
            max_time: Duration::from_secs(3600),
        }
    }
}

pub fn file_mtime_ms(meta: &fs::Metadata) -> i64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub fn parse_rfc3339_or_epoch_ms(value: Option<&Value>) -> Option<i64> {
    match value? {
        Value::String(s) => DateTime::parse_from_rfc3339(s.trim())
            .ok()
            .map(|dt| dt.timestamp_millis()),
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                Some(if i.abs() < 1_000_000_000_000 {
                    i.saturating_mul(1000)
                } else {
                    i
                })
            } else {
                n.as_f64().map(|f| {
                    if f.abs() < 1_000_000_000_000.0 {
                        (f * 1000.0) as i64
                    } else {
                        f as i64
                    }
                })
            }
        }
        _ => None,
    }
}

pub fn canonical_codex_file_key(path: &Path) -> String {
    if let Some(tid) = codex_session_usage::canonical_thread_id_for_profiling(path) {
        return format!("codex:{tid}");
    }
    let stem = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("unknown")
        .trim_end_matches(".zst")
        .trim_end_matches(".jsonl");
    format!("codex:{stem}")
}

fn collect_rollout_files_in_dir(dir: &Path, out: &mut Vec<DiscoveredFile>) {
    if !dir.is_dir() {
        return;
    }
    let mut stack = vec![dir.to_path_buf()];
    while let Some(cur) = stack.pop() {
        let Ok(rd) = fs::read_dir(&cur) else {
            continue;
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
                stack.push(path);
            } else if ft.is_file() {
                let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
                if !name.ends_with(".jsonl") && !name.ends_with(".jsonl.zst") {
                    continue;
                }
                let Ok(meta) = entry.metadata() else {
                    continue;
                };
                out.push(DiscoveredFile {
                    file_key: canonical_codex_file_key(&path),
                    agent_id: "codex",
                    compressed: codex_session_usage::is_compressed_rollout_for_profiling(&path),
                    size: meta.len(),
                    mtime_ms: file_mtime_ms(&meta),
                    path,
                });
            }
        }
    }
}

pub fn discover_codex_files_in_root(root: &Path) -> Vec<DiscoveredFile> {
    let mut raw = Vec::new();
    for sub in ["sessions", "archived_sessions"] {
        collect_rollout_files_in_dir(&root.join(sub), &mut raw);
    }
    dedup_codex_candidates(raw)
}

/// Prefer uncompressed live `.jsonl` over `.zst` archive when the same canonical
/// `file_key` appears in both `sessions/` and `archived_sessions/`, never double-counting.
pub fn dedup_codex_candidates(mut items: Vec<DiscoveredFile>) -> Vec<DiscoveredFile> {
    use std::collections::HashMap;
    items.sort_by(|a, b| {
        a.compressed
            .cmp(&b.compressed)
            .then_with(|| b.mtime_ms.cmp(&a.mtime_ms))
            .then_with(|| b.size.cmp(&a.size))
    });
    let mut by_key: HashMap<String, DiscoveredFile> = HashMap::new();
    for item in items {
        by_key
            .entry(item.file_key.clone())
            .and_modify(|existing| {
                // Always prefer live uncompressed `.jsonl` over `.zst` archive; on tie prefer newer mtime then larger file.
                let prefer_new = (!item.compressed && existing.compressed)
                    || (item.compressed == existing.compressed && item.mtime_ms > existing.mtime_ms)
                    || (item.compressed == existing.compressed
                        && item.mtime_ms == existing.mtime_ms
                        && item.size > existing.size);
                if prefer_new {
                    *existing = item.clone();
                }
            })
            .or_insert(item);
    }
    let mut out: Vec<DiscoveredFile> = by_key.into_values().collect();
    out.sort_by(|a, b| b.mtime_ms.cmp(&a.mtime_ms));
    out
}

pub fn discover_codex_files() -> Vec<DiscoveredFile> {
    let mut raw = Vec::new();
    if let Ok(instances) = codex_session_usage::collect_usage_instances_for_profiling() {
        for inst in instances {
            for sub in ["sessions", "archived_sessions"] {
                collect_rollout_files_in_dir(&inst.data_dir.join(sub), &mut raw);
            }
        }
    }
    dedup_codex_candidates(raw)
}

fn parse_u64_field(obj: &Value, key: &str) -> Option<u64> {
    obj.get(key).and_then(Value::as_u64)
}

fn extract_codex_message_text(payload: &Value) -> String {
    if let Some(msg) = payload.get("message").and_then(Value::as_str) {
        return msg.to_string();
    }
    if let Some(content) = payload.get("content") {
        if let Some(s) = content.as_str() {
            return s.to_string();
        }
        if let Some(arr) = content.as_array() {
            let mut buf = String::new();
            for item in arr {
                if let Some(t) = item.get("text").and_then(Value::as_str) {
                    if !buf.is_empty() {
                        buf.push('\n');
                    }
                    buf.push_str(t);
                }
            }
            return buf;
        }
    }
    String::new()
}

pub fn is_codex_auto_injected_user_text(text: &str) -> bool {
    let t = text.trim_start();
    if t.is_empty() {
        return true;
    }
    const PREFIXES: &[&str] = &[
        "# AGENTS.md",
        "AGENTS.md instructions",
        "<environment_context>",
        "<INSTRUCTIONS>",
        "<permissions",
        "<collaboration_mode>",
        "<turn_aborted>",
        "<subagent_notification>",
        "<send_user_message_question_re",
        "<skill>",
        "<user_instructions>",
        "<system-reminder>",
        "<local-command-",
    ];
    PREFIXES.iter().any(|p| t.starts_with(p))
}

fn extract_codex_output_text(output: &Value) -> String {
    match output {
        Value::String(s) => s.clone(),
        Value::Array(arr) => {
            let mut buf = String::new();
            for item in arr {
                if let Some(t) = item.get("text").and_then(Value::as_str) {
                    if !buf.is_empty() {
                        buf.push('\n');
                    }
                    buf.push_str(t);
                } else if let Some(s) = item.as_str() {
                    if !buf.is_empty() {
                        buf.push('\n');
                    }
                    buf.push_str(s);
                }
            }
            buf
        }
        Value::Object(map) => {
            for k in ["output", "text", "stdout", "stderr", "error", "message"] {
                if let Some(s) = map.get(k).and_then(Value::as_str) {
                    return s.to_string();
                }
            }
            String::new()
        }
        _ => String::new(),
    }
}

fn parse_exit_code_in_text(text: &str) -> Option<i64> {
    for needle in [
        "Exit code:",
        "exit code:",
        "Process exited with code ",
        "exited with code ",
        "\"exit_code\":",
        "\"exit_code\": ",
    ] {
        if let Some(idx) = text.find(needle) {
            let rest = text[idx + needle.len()..].trim_start();
            let num: String = rest
                .chars()
                .take_while(|c| c.is_ascii_digit() || *c == '-')
                .collect();
            if let Ok(code) = num.parse::<i64>() {
                return Some(code);
            }
        }
    }
    None
}

pub fn classify_codex_tool_outcome(payload: &Value, output_text: &str) -> ToolOutcome {
    if payload.get("is_error").and_then(Value::as_bool) == Some(true) {
        return ToolOutcome::Failed;
    }
    if let Some(code) = payload.get("exit_code").and_then(Value::as_i64) {
        return if code == 0 {
            ToolOutcome::Succeeded
        } else {
            ToolOutcome::Failed
        };
    }
    let trimmed = output_text.trim_start();
    if let Some(code) = parse_exit_code_in_text(output_text) {
        return if code == 0 {
            ToolOutcome::Succeeded
        } else {
            ToolOutcome::Failed
        };
    }
    if trimmed.starts_with("Script failed")
        || trimmed.starts_with("Command failed")
        || trimmed.starts_with("Error:")
        || trimmed.starts_with("apply_patch failed")
        || trimmed.contains("Internal Error ()")
        || trimmed.contains("\"status\":\"error\"")
        || trimmed.contains("\"status\": \"error\"")
    {
        return ToolOutcome::Failed;
    }
    if trimmed.starts_with("Script running with cell ID")
        || trimmed.starts_with("Process running with session ID")
    {
        return ToolOutcome::Unknown;
    }
    if trimmed.starts_with("Script completed")
        || trimmed.starts_with("Success. Updated the following files:")
        || trimmed.starts_with("Chunk ID:")
        || payload.get("is_error").and_then(Value::as_bool) == Some(false)
    {
        return ToolOutcome::Succeeded;
    }
    ToolOutcome::Unknown
}

fn resolve_codex_project(
    cwd: &str,
    state: &mut SessionParserState,
    is_meta: bool,
) -> Option<(String, ProjectTrust)> {
    let trimmed = cwd.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some(ref root) = state.workspace_root_path {
        if is_subdir_of_workspace(trimmed, root) {
            if let Some(name) = state.primary_project.clone() {
                return Some((name, ProjectTrust::from_db(&state.project_trust)));
            }
        }
    }
    if let Some((repo_root, repo_name)) = resolve_repo_root_name(trimmed) {
        if is_meta || state.workspace_root_path.is_none() {
            state.workspace_root_path = Some(repo_root);
        }
        return Some((repo_name, ProjectTrust::RepoRoot));
    }
    let name = extract_project_name(trimmed)?;
    if is_meta || state.workspace_root_path.is_none() {
        state.workspace_root_path = Some(trimmed.to_string());
    }
    Some((name, ProjectTrust::Explicit))
}

fn extract_codex_events_from_line(
    line: &str,
    state: &mut SessionParserState,
    default_session_id: &str,
    fallback_ts_ms: i64,
    out: &mut Vec<NormalizedEvent>,
) {
    // Fast pre-check before JSON parse (covers ALL profiling events, NOT just token_count!).
    let has_meta = line.contains("\"session_meta\"");
    let has_turn_ctx = line.contains("\"turn_context\"");
    let has_event_msg = line.contains("\"event_msg\"");
    let has_resp_item = line.contains("\"response_item\"");
    if !has_meta && !has_turn_ctx && !has_event_msg && !has_resp_item {
        return;
    }

    let Ok(value) = serde_json::from_str::<Value>(line) else {
        return;
    };
    let Some(event_type) = value.get("type").and_then(Value::as_str) else {
        return;
    };
    let ts_ms = parse_rfc3339_or_epoch_ms(value.get("timestamp")).unwrap_or(fallback_ts_ms);
    let payload = value.get("payload").unwrap_or(&Value::Null);

    match event_type {
        "session_meta" => {
            let meta_id = payload
                .get("id")
                .or_else(|| payload.get("thread_id"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let mut parent_id = payload
                .get("forked_from_id")
                .or_else(|| payload.get("parent_thread_id"))
                .and_then(Value::as_str)
                .map(|s| s.to_string());
            let has_canonical_leaf = !default_session_id.is_empty()
                && !default_session_id.starts_with("codex:");
            let sid = match (has_canonical_leaf, meta_id) {
                (true, Some(mid)) if mid != default_session_id => {
                    // Child/forked Codex rollouts often copy their parent's `session_meta.payload.id`.
                    // Keep the canonical leaf thread UUID as `session_id` and record the inherited id as `parent_session_id`.
                    if parent_id.is_none() {
                        parent_id = Some(mid.to_string());
                    }
                    default_session_id.to_string()
                }
                (true, _) => default_session_id.to_string(),
                (false, Some(mid)) => mid.to_string(),
                (false, None) => default_session_id.to_string(),
            };
            let (project, project_trust) = payload
                .get("cwd")
                .and_then(Value::as_str)
                .and_then(|cwd| resolve_codex_project(cwd, state, true))
                .map(|(p, t)| (Some(p), t))
                .unwrap_or((None, ProjectTrust::Unassigned));
            let branch = payload
                .get("git")
                .and_then(|g| g.get("branch"))
                .or_else(|| payload.get("git_branch"))
                .and_then(Value::as_str)
                .map(|s| s.to_string());
            let model = payload
                .get("model")
                .and_then(Value::as_str)
                .map(codex_session_usage::normalize_codex_model_for_profiling);
            let forked_from = payload
                .get("forked_from_id")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            if forked_from.is_some() && value.get("timestamp").is_some() {
                state.codex_tokens.fork_cutoff_ts_ms = Some(ts_ms);
            }
            out.push(NormalizedEvent::SessionMeta {
                session_id: sid,
                parent_session_id: parent_id,
                title_hint: None,
                project,
                project_trust,
                git_branch: branch,
                model,
                timestamp_ms: Some(ts_ms),
            });
        }
        "turn_context" => {
            if let Some(model) = payload
                .get("model")
                .or_else(|| payload.get("info").and_then(|i| i.get("model")))
                .and_then(Value::as_str)
            {
                let norm = codex_session_usage::normalize_codex_model_for_profiling(model);
                out.push(NormalizedEvent::ModelSwitch {
                    model: norm,
                    timestamp_ms: Some(ts_ms),
                });
            }
            if let Some((proj, trust)) = payload
                .get("cwd")
                .and_then(Value::as_str)
                .and_then(|cwd| resolve_codex_project(cwd, state, false))
            {
                out.push(NormalizedEvent::ProjectTouch {
                    project: proj,
                    project_trust: trust,
                    timestamp_ms: Some(ts_ms),
                });
            }
        }
        "event_msg" => {
            let ptype = payload.get("type").and_then(Value::as_str).unwrap_or("");
            match ptype {
                "user_message" => {
                    let text = extract_codex_message_text(payload);
                    if is_codex_auto_injected_user_text(&text) {
                        return;
                    }
                    let dedup = value
                        .get("ordinal")
                        .and_then(Value::as_u64)
                        .map(|o| format!("up:{o}"));
                    out.push(NormalizedEvent::UserPrompt {
                        timestamp_ms: ts_ms,
                        source: "event_msg",
                        text_hash: Some(hash_text_64(&text)),
                        dedup_key: dedup,
                    });
                }
                "turn_aborted" => {
                    let dedup = value
                        .get("ordinal")
                        .and_then(Value::as_u64)
                        .map(|o| format!("ab:{o}"));
                    out.push(NormalizedEvent::UserAbort {
                        timestamp_ms: ts_ms,
                        dedup_key: dedup,
                    });
                }
                "token_count" => {
                    let Some(info) = payload.get("info").filter(|i| !i.is_null()) else {
                        return;
                    };
                    if let Some(m) = info
                        .get("model")
                        .or_else(|| info.get("model_name"))
                        .or_else(|| payload.get("model"))
                        .and_then(Value::as_str)
                    {
                        let norm = codex_session_usage::normalize_codex_model_for_profiling(m);
                        out.push(NormalizedEvent::ModelSwitch {
                            model: norm,
                            timestamp_ms: None,
                        });
                    }

                    let total_obj = info.get("total_token_usage");
                    let last_obj = info.get("last_token_usage");
                    let sig = total_obj.map(|t| {
                        format!(
                            "{}:{}:{}:{}",
                            parse_u64_field(t, "input_tokens").unwrap_or(0),
                            parse_u64_field(t, "cached_input_tokens").unwrap_or(0),
                            parse_u64_field(t, "output_tokens").unwrap_or(0),
                            parse_u64_field(t, "total_tokens").unwrap_or(0),
                        )
                    });
                    let duplicate = sig.is_some() && state.codex_tokens.last_signature == sig;
                    if let Some(ref s) = sig {
                        state.codex_tokens.last_signature = Some(s.clone());
                    }

                    let (raw_in, raw_cached, raw_out, raw_think, raw_cw) = if duplicate {
                        (0, 0, 0, 0, 0)
                    } else if let Some(last) = last_obj {
                        let i = parse_u64_field(last, "input_tokens").unwrap_or(0);
                        let c = parse_u64_field(last, "cached_input_tokens").unwrap_or(0);
                        let cw = parse_u64_field(last, "cache_write_input_tokens").unwrap_or(0);
                        let o = parse_u64_field(last, "output_tokens").unwrap_or(0);
                        let r = parse_u64_field(last, "reasoning_output_tokens").unwrap_or(0);
                        (i.saturating_sub(c), c, o.saturating_sub(r), r, cw)
                    } else if let Some(total) = total_obj {
                        let ti = parse_u64_field(total, "input_tokens").unwrap_or(0);
                        let tc = parse_u64_field(total, "cached_input_tokens").unwrap_or(0);
                        let to = parse_u64_field(total, "output_tokens").unwrap_or(0);
                        let di = if state.codex_tokens.has_high_water {
                            ti.saturating_sub(state.codex_tokens.last_total_input)
                        } else {
                            ti
                        };
                        let dc = if state.codex_tokens.has_high_water {
                            tc.saturating_sub(state.codex_tokens.last_total_cached)
                        } else {
                            tc
                        };
                        let d_out = if state.codex_tokens.has_high_water {
                            to.saturating_sub(state.codex_tokens.last_total_output)
                        } else {
                            to
                        };
                        (di.saturating_sub(dc), dc, d_out, 0, 0)
                    } else {
                        (0, 0, 0, 0, 0)
                    };

                    let had_high_water_before = state.codex_tokens.has_high_water;
                    if let Some(total) = total_obj {
                        let ti = parse_u64_field(total, "input_tokens").unwrap_or(0);
                        let tc = parse_u64_field(total, "cached_input_tokens").unwrap_or(0);
                        let to = parse_u64_field(total, "output_tokens").unwrap_or(0);
                        if !state.codex_tokens.has_high_water {
                            state.codex_tokens.has_high_water = true;
                            state.codex_tokens.last_total_input = ti;
                            state.codex_tokens.last_total_cached = tc;
                            state.codex_tokens.last_total_output = to;
                        } else {
                            state.codex_tokens.last_total_input =
                                state.codex_tokens.last_total_input.max(ti);
                            state.codex_tokens.last_total_cached =
                                state.codex_tokens.last_total_cached.max(tc);
                            state.codex_tokens.last_total_output =
                                state.codex_tokens.last_total_output.max(to);
                        }
                    }

                    let is_fork_replay = state
                        .codex_tokens
                        .fork_cutoff_ts_ms
                        .is_some_and(|cutoff| ts_ms < cutoff);
                    if is_fork_replay {
                        // Advance high-water mark and signature without double-counting parent history.
                        if let Some(total) = total_obj {
                            let ti = parse_u64_field(total, "input_tokens").unwrap_or(0);
                            let tc = parse_u64_field(total, "cached_input_tokens").unwrap_or(0);
                            let to = parse_u64_field(total, "output_tokens").unwrap_or(0);
                            state.codex_tokens.has_high_water = true;
                            state.codex_tokens.last_total_input = state.codex_tokens.last_total_input.max(ti);
                            state.codex_tokens.last_total_cached = state.codex_tokens.last_total_cached.max(tc);
                            state.codex_tokens.last_total_output = state.codex_tokens.last_total_output.max(to);
                        }
                        return;
                    }

                    // Capture whether we had a high-water mark BEFORE this event was processed.
                    let missing_last_on_first_post_fork = last_obj.is_none()
                        && total_obj.is_some()
                        && state.codex_tokens.fork_cutoff_ts_ms.is_some_and(|cutoff| ts_ms >= cutoff)
                        && !had_high_water_before;
                    if missing_last_on_first_post_fork {
                        // First post-fork event lacks `last_token_usage`; treat `total_token_usage`
                        // as baseline only to prevent swallowing parent cumulative history,
                        // and mark metering incomplete explicitly.
                        state.codex_tokens.fork_baseline_uncertain = true;
                        return;
                    }
                    if raw_in + raw_cached + raw_out + raw_think + raw_cw > 0 {
                        out.push(NormalizedEvent::TokenUsage {
                            timestamp_ms: ts_ms,
                            model: state.current_model.clone(),
                            input_tokens: raw_in,
                            output_tokens: raw_out,
                            thinking_tokens: raw_think,
                            cache_read_tokens: raw_cached,
                            cache_write_tokens: raw_cw,
                            dedup_key: None,
                        });
                        out.push(NormalizedEvent::AssistantTurn {
                            timestamp_ms: ts_ms,
                            model: None,
                            dedup_key: None,
                        });
                    }
                }
                _ => {}
            }
        }
        "response_item" => {
            let ptype = payload.get("type").and_then(Value::as_str).unwrap_or("");
            match ptype {
                "message" => {
                    let role = payload.get("role").and_then(Value::as_str).unwrap_or("");
                    if role == "user" {
                        let text = extract_codex_message_text(payload);
                        if is_codex_auto_injected_user_text(&text) {
                            return;
                        }
                        let dedup = value
                            .get("ordinal")
                            .and_then(Value::as_u64)
                            .map(|o| format!("msg_u:{o}"));
                        out.push(NormalizedEvent::UserPrompt {
                            timestamp_ms: ts_ms,
                            source: "response_item",
                            text_hash: Some(hash_text_64(&text)),
                            dedup_key: dedup,
                        });
                    }
                }
                "function_call" | "custom_tool_call" => {
                    let raw_name = payload
                        .get("name")
                        .and_then(Value::as_str)
                        .unwrap_or("tool");
                    let ns = payload
                        .get("namespace")
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    let name = if ns.to_ascii_lowercase().contains("mcp")
                        && !raw_name.to_ascii_lowercase().starts_with("mcp")
                    {
                        format!("mcp__{ns}__{raw_name}")
                    } else {
                        raw_name.to_string()
                    };
                    let args_str = payload
                        .get("arguments")
                        .or_else(|| payload.get("input"))
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    let is_test = is_test_command_text(args_str);
                    let mut target_hash = None;
                    let mut target_base = None;
                    let mut is_doc = false;
                    if let Ok(args_json) = serde_json::from_str::<Value>(args_str) {
                        for k in ["path", "file_path", "target_file", "Path"] {
                            if let Some(p) = args_json.get(k).and_then(Value::as_str) {
                                target_hash = Some(hash_path_64(p));
                                target_base = extract_project_name(p);
                                is_doc = is_doc_path(p);
                                break;
                            }
                        }
                    }
                    let call_id = payload
                        .get("call_id")
                        .and_then(Value::as_str)
                        .map(|s| s.to_string());
                    let dedup = call_id.as_ref().map(|cid| format!("tc:{cid}"));
                    out.push(NormalizedEvent::ToolCall {
                        timestamp_ms: ts_ms,
                        call_id,
                        tool_name: name,
                        target_path_hash: target_hash,
                        target_basename: target_base,
                        is_test_command: is_test,
                        is_doc_target: is_doc,
                        dedup_key: dedup,
                    });
                }
                "function_call_output" | "custom_tool_call_output" => {
                    let output_text = payload
                        .get("output")
                        .map(extract_codex_output_text)
                        .unwrap_or_default();
                    let outcome = classify_codex_tool_outcome(payload, &output_text);
                    let call_id = payload
                        .get("call_id")
                        .and_then(Value::as_str)
                        .map(|s| s.to_string());
                    let explicit_name = payload
                        .get("name")
                        .and_then(Value::as_str)
                        .map(|s| s.to_string());
                    let dedup = call_id.as_ref().map(|cid| format!("tr:{cid}"));
                    out.push(NormalizedEvent::ToolResult {
                        timestamp_ms: ts_ms,
                        call_id,
                        tool_name: explicit_name,
                        outcome,
                        dedup_key: dedup,
                    });
                }
                _ => {}
            }
        }
        _ => {}
    }
}

struct StreamState {
    path: PathBuf,
    offset: u64,
    reader: BufReader<Box<dyn Read>>,
}

/// Index a Codex rollout file (plain `.jsonl` or `.jsonl.zst`) with optional chunk budget.
/// Returns `Ok(true)` when the file reached EOF (`complete`), `Ok(false)` when paused mid-file (`partial`).
pub fn index_codex_file(
    conn: &mut Connection,
    file: &DiscoveredFile,
    budget: ChunkBudget,
    pause_windows: &[ConsentPauseWindow],
    auth_check: &dyn Fn() -> Result<(), String>,
) -> Result<bool, String> {
    auth_check()?;

    let existing: Option<(i64, i64, i64, i64, String, String, i64, Option<String>)> = conn
        .query_row(
            "SELECT file_size, mtime_ms, parsed_offset, line_offset, anchor, status, metric_version, parser_state_json
             FROM indexed_files WHERE file_key = ?1",
            [&file.file_key],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get(6)?,
                    r.get(7)?,
                ))
            },
        )
        .optional()
        .map_err(|e| e.to_string())?;

    let mut reset_existing = false;
    let mut start_offset = 0u64;
    let mut line_offset = 0i64;
    let mut state = SessionParserState::new(
        codex_session_usage::canonical_thread_id_for_profiling(&file.path)
            .unwrap_or_else(|| file.file_key.clone()),
        DataFidelity::TokensAndBehavior,
    );

    if let Some((prev_size, prev_mtime, prev_off, prev_line, prev_anchor, status, mver, state_json)) =
        existing
    {
        let version_ok = mver == METRIC_VERSION as i64;
        if version_ok
            && status == "complete"
            && prev_size as u64 == file.size
            && prev_mtime == file.mtime_ms
        {
            return Ok(true);
        }

        // Compressed archives cannot safely seek to uncompressed byte offsets after process restart.
        let can_resume = version_ok
            && !file.compressed
            && file.size >= prev_size.max(0) as u64
            && prev_off >= 0
            && (prev_off as u64) <= file.size
            && file_anchor(&file.path, prev_off as u64, false).is_ok_and(|a| a == prev_anchor)
            && state_json
                .as_deref()
                .and_then(|j| serde_json::from_str::<SessionParserState>(j).ok())
                .is_some();

        if can_resume {
            start_offset = prev_off as u64;
            line_offset = prev_line;
            state = serde_json::from_str(state_json.as_deref().unwrap_or("{}"))
                .unwrap_or(state);
        } else {
            reset_existing = true;
        }
    }

    let mut stream = if file.compressed {
        let dec = rollout_reader::open(&file.path)
            .map_err(|e| format!("无法解压 Codex 归档 {}: {e}", file.path.display()))?;
        StreamState {
            path: file.path.clone(),
            offset: 0,
            reader: BufReader::new(dec),
        }
    } else {
        let mut f = fs::File::open(&file.path)
            .map_err(|e| format!("无法打开 Codex 会话 {}: {e}", file.path.display()))?;
        f.seek(SeekFrom::Start(start_offset))
            .map_err(|e| e.to_string())?;
        StreamState {
            path: file.path.clone(),
            offset: start_offset,
            reader: BufReader::new(Box::new(f)),
        }
    };

    let default_sid = state.session_id.clone();
    let started = Instant::now();
    let mut delta = ChunkDelta::default();
    let mut events_buf = Vec::new();
    let mut processed_events = 0usize;
    let mut line_bytes = Vec::new();
    let mut discard_rest = false;
    let mut waiting_for_newline = false;

    let complete = loop {
        // Respect mid-file auth revocation / pause signal.
        if processed_events > 0 && processed_events % 64 == 0 {
            auth_check()?;
        }

        // Only chunk plain JSONL files mid-stream so `.zst` archives are never decompressed twice.
        if !file.compressed
            && line_offset > 0
            && (stream.offset.saturating_sub(start_offset) >= budget.max_bytes
                || processed_events >= budget.max_events
                || started.elapsed() >= budget.max_time)
        {
            let eof = stream
                .reader
                .fill_buf()
                .map(|b| b.is_empty())
                .map_err(|e| e.to_string())?;
            break eof;
        }

        line_bytes.clear();
        let before = stream.offset;
        let read_n = stream
            .reader
            .by_ref()
            .take(MAX_LINE_BYTES + 1)
            .read_until(b'\n', &mut line_bytes)
            .map_err(|e| e.to_string())?;
        if read_n == 0 {
            break true;
        }
        stream.offset += read_n as u64;

        if discard_rest {
            discard_rest = line_bytes.last() != Some(&b'\n');
            continue;
        }
        if line_bytes.len() as u64 > MAX_LINE_BYTES {
            // Sniff only the small JSON prefix for oversized user messages (e.g. pasted screenshots)
            // without buffering image payloads.
            let prefix_len = line_bytes.len().min(1024);
            let prefix = String::from_utf8_lossy(&line_bytes[..prefix_len]);
            let is_user_msg = prefix.contains("\"response_item\"")
                && (prefix.contains("\"type\":\"message\"") || prefix.contains("\"type\": \"message\""))
                && (prefix.contains("\"role\":\"user\"") || prefix.contains("\"role\": \"user\""));
            let is_auto_prefix = prefix.contains("# AGENTS.md")
                || prefix.contains("AGENTS.md instructions")
                || prefix.contains("<environment_context>")
                || prefix.contains("<INSTRUCTIONS>");
            if is_user_msg && !is_auto_prefix {
                let ts_ms = prefix
                    .find("\"timestamp\"")
                    .and_then(|pos| prefix[pos..].find(':').map(|c| &prefix[pos + c + 1..]))
                    .and_then(|rest| {
                        let s = rest.trim_start();
                        let q = s.strip_prefix('"')?;
                        let end = q.find('"')?;
                        DateTime::parse_from_rfc3339(&q[..end])
                            .ok()
                            .map(|dt| dt.timestamp_millis())
                    })
                    .unwrap_or(file.mtime_ms);
                apply_event(
                    &mut state,
                    &mut delta,
                    NormalizedEvent::UserPrompt {
                        timestamp_ms: ts_ms,
                        source: "response_item",
                        text_hash: None,
                        dedup_key: Some(format!("oversized_u:{line_offset}")),
                    },
                    pause_windows,
                );
                processed_events += 1;
            }
            discard_rest = line_bytes.last() != Some(&b'\n');
            line_offset += 1;
            continue;
        }
        // Unterminated trailing line on plain live JSONL -> stop before it and retry next sync!
        if !file.compressed && !line_bytes.ends_with(b"\n") {
            stream.offset = before;
            waiting_for_newline = true;
            break false;
        }

        line_offset += 1;
        let Ok(line) = std::str::from_utf8(&line_bytes) else {
            continue;
        };
        if line.trim().is_empty() {
            continue;
        }

        events_buf.clear();
        extract_codex_events_from_line(line, &mut state, &default_sid, file.mtime_ms, &mut events_buf);
        for ev in events_buf.drain(..) {
            apply_event(&mut state, &mut delta, ev, pause_windows);
            processed_events += 1;
        }
    };

    let anchor = file_anchor(&stream.path, stream.offset, file.compressed).unwrap_or_default();
    let status = if complete { "complete" } else { "partial" };
    commit_chunk_atomic(
        conn,
        &file.file_key,
        "codex",
        &file.path.to_string_lossy(),
        file.size,
        file.mtime_ms,
        file.compressed,
        stream.offset,
        line_offset,
        &anchor,
        status,
        None,
        reset_existing,
        &state,
        &delta,
        auth_check,
    )?;

    Ok(complete || waiting_for_newline)
}

pub fn index_codex_file_or_record_error(
    conn: &mut Connection,
    file: &DiscoveredFile,
    budget: ChunkBudget,
    pause_windows: &[ConsentPauseWindow],
    auth_check: &dyn Fn() -> Result<(), String>,
) -> Result<bool, String> {
    match index_codex_file(conn, file, budget, pause_windows, auth_check) {
        Ok(done) => Ok(done),
        Err(err) => {
            if auth_check().is_err() {
                return Err(err);
            }
            let _ = record_parse_error(
                conn,
                &file.file_key,
                "codex",
                &file.path.to_string_lossy(),
                file.size,
                file.mtime_ms,
                file.compressed,
                &err,
            );
            Err(err)
        }
    }
}

/// Historical backfill from existing `codex_session_usage.sqlite` so sessions whose
/// raw rollout files were pruned (or not yet re-parsed) keep their verified token totals.
pub fn backfill_from_codex_usage_db(
    conn: &mut Connection,
    codex_db_path: &Path,
    pause_windows: &[ConsentPauseWindow],
    auth_check: &dyn Fn() -> Result<(), String>,
) -> Result<usize, String> {
    if !codex_db_path.is_file() {
        return Ok(0);
    }
    auth_check()?;

    let src = Connection::open_with_flags(codex_db_path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|e| format!("打开 Codex 用量库失败: {e}"))?;
    let mut stmt = src
        .prepare(
            "SELECT session_id, model, timestamp, input_tokens, cached_input_tokens, output_tokens
             FROM session_usage_events
             ORDER BY timestamp ASC",
        )
        .map_err(|e| e.to_string())?;

    use std::collections::HashMap;
    struct BackfillAgg {
        state: SessionParserState,
        delta: ChunkDelta,
        latest_ts_ms: i64,
    }
    let mut by_session: HashMap<String, BackfillAgg> = HashMap::new();

    let rows = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, i64>(2)?,
                r.get::<_, i64>(3)?.max(0) as u64,
                r.get::<_, i64>(4)?.max(0) as u64,
                r.get::<_, i64>(5)?.max(0) as u64,
            ))
        })
        .map_err(|e| e.to_string())?;

    for row in rows {
        let (sid, model, ts_sec, inp, cached, out_tok) = row.map_err(|e| e.to_string())?;
        let ts_ms = if ts_sec.abs() < 1_000_000_000_000 {
            ts_sec.saturating_mul(1000)
        } else {
            ts_sec
        };
        if is_ts_in_pause_window(ts_ms, pause_windows) {
            continue;
        }
        let file_key = format!("codex:{sid}");
        // Skip sessions already indexed at full TokensAndBehavior fidelity.
        let already_full: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM profile_sessions WHERE file_key = ?1 AND data_fidelity = 'tokens_and_behavior')",
                [&file_key],
                |r| r.get(0),
            )
            .unwrap_or(false);
        if already_full {
            continue;
        }

        let entry = by_session.entry(file_key).or_insert_with(|| BackfillAgg {
            state: SessionParserState::new(sid.clone(), DataFidelity::TokensBackfill),
            delta: ChunkDelta::default(),
            latest_ts_ms: ts_ms,
        });
        entry.latest_ts_ms = entry.latest_ts_ms.max(ts_ms);
        let cost = estimate_cost_breakdown(
            &model,
            Some(ts_ms),
            inp.saturating_sub(cached),
            out_tok,
            0,
            cached,
            0,
        );
        entry.state.input_tokens = entry.state.input_tokens.saturating_add(inp.saturating_sub(cached));
        entry.state.cache_read_tokens = entry.state.cache_read_tokens.saturating_add(cached);
        entry.state.output_tokens = entry.state.output_tokens.saturating_add(out_tok);
        entry.state.priced_tokens = entry.state.priced_tokens.saturating_add(cost.priced_tokens);
        entry.state.unpriced_tokens = entry.state.unpriced_tokens.saturating_add(cost.unpriced_tokens);
        entry.state.free_tokens = entry.state.free_tokens.saturating_add(cost.free_tokens);
        entry.state.turns = entry.state.turns.saturating_add(1);
        entry.state.estimated_usd += cost.estimated_usd;
        entry.state.cache_savings_usd += cost.cache_savings_usd;
        entry.state.started_at_ms = Some(entry.state.started_at_ms.map_or(ts_ms, |p| p.min(ts_ms)));
        entry.state.ended_at_ms = Some(entry.state.ended_at_ms.map_or(ts_ms, |p| p.max(ts_ms)));
        entry.state.primary_model = Some(model.clone());
        entry.state.current_model = model.clone();

        let (hour_bucket, day, weekday, hour) = local_bucket_parts(ts_ms);
        let bk = super::state_machine::BucketKey {
            hour_bucket,
            day,
            weekday,
            hour,
            project: String::new(),
            model,
        };
        let b = entry.delta.buckets.entry(bk).or_default();
        b.project_trust = ProjectTrust::Unassigned.as_str().to_string();
        b.turns = b.turns.saturating_add(1);
        b.input_tokens = b.input_tokens.saturating_add(inp.saturating_sub(cached));
        b.cache_read_tokens = b.cache_read_tokens.saturating_add(cached);
        b.output_tokens = b.output_tokens.saturating_add(out_tok);
        b.priced_tokens = b.priced_tokens.saturating_add(cost.priced_tokens);
        b.unpriced_tokens = b.unpriced_tokens.saturating_add(cost.unpriced_tokens);
        b.free_tokens = b.free_tokens.saturating_add(cost.free_tokens);
        b.estimated_usd += cost.estimated_usd;
        b.cache_savings_usd += cost.cache_savings_usd;
    }

    let mut count = 0usize;
    for (file_key, agg) in by_session {
        auth_check()?;
        commit_chunk_atomic(
            conn,
            &file_key,
            "codex",
            &codex_db_path.to_string_lossy(),
            0,
            agg.latest_ts_ms,
            false,
            0,
            0,
            "backfill",
            "backfill",
            None,
            true,
            &agg.state,
            &agg.delta,
            auth_check,
        )?;
        count += 1;
    }
    Ok(count)
}
