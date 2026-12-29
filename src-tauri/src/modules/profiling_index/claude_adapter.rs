//! Streaming Claude Code (`~/.claude/projects/**/*.jsonl`) adapter.
//!
//! Captures exact `message.usage` (with `(requestId, message.id)` deduplication),
//! tool uses & errors, `file-history-snapshot`, `cwd`, `gitBranch`, `customTitle`,
//! and user interruptions with zero raw chat/code persistence.

use std::fs;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::Path;
use std::time::Instant;

use rusqlite::{Connection, OptionalExtension};
use serde_json::Value;

use super::codex_adapter::{file_mtime_ms, parse_rfc3339_or_epoch_ms, ChunkBudget, DiscoveredFile};
use super::schema::{
    decode_claude_project_dir_name, extract_project_name, file_anchor, hash_path_64, hash_text_64,
    is_subdir_of_workspace, resolve_repo_root_name,
};
use super::state_machine::{
    apply_event, commit_chunk_atomic, is_doc_path, is_test_command_text, record_parse_error,
    ChunkDelta, SessionParserState,
};
use super::types::{
    ConsentPauseWindow, DataFidelity, NormalizedEvent, ProjectTrust, ToolOutcome, METRIC_VERSION,
};

const MAX_LINE_BYTES: u64 = 2 * 1024 * 1024;

pub fn canonical_claude_file_key(path: &Path) -> String {
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("unknown");
    format!("claude_manager:{stem}")
}

pub fn discover_claude_files_in_root(claude_root: &Path) -> Vec<DiscoveredFile> {
    let mut out = Vec::new();
    let proj = claude_root.join("projects");
    if !proj.is_dir() {
        return out;
    }
    let mut stack = vec![proj];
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
                if !name.ends_with(".jsonl") {
                    continue;
                }
                let Ok(meta) = entry.metadata() else {
                    continue;
                };
                out.push(DiscoveredFile {
                    file_key: canonical_claude_file_key(&path),
                    agent_id: "claude_manager",
                    compressed: false,
                    size: meta.len(),
                    mtime_ms: file_mtime_ms(&meta),
                    path,
                });
            }
        }
    }
    out.sort_by(|a, b| b.mtime_ms.cmp(&a.mtime_ms));
    out
}

pub fn discover_claude_files() -> Vec<DiscoveredFile> {
    let Some(home) = dirs::home_dir() else {
        return Vec::new();
    };
    discover_claude_files_in_root(&home.join(".claude"))
}

fn extract_claude_user_text(val: &Value) -> String {
    let Some(content) = val.get("message").and_then(|m| m.get("content")) else {
        return String::new();
    };
    if let Some(s) = content.as_str() {
        return s.to_string();
    }
    if let Some(arr) = content.as_array() {
        let mut buf = String::new();
        for item in arr {
            if item.get("type").and_then(Value::as_str) == Some("text") {
                if let Some(t) = item.get("text").and_then(Value::as_str) {
                    if !buf.is_empty() {
                        buf.push('\n');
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

fn resolve_claude_project(cwd: &str, state: &mut SessionParserState) -> Option<(String, ProjectTrust)> {
    let trimmed = cwd.trim();
    if trimmed.is_empty() {
        return None;
    }
    // Fold `cd` subdirectories back into the session's established workspace root!
    if let Some(ref root) = state.workspace_root_path {
        if is_subdir_of_workspace(trimmed, root) {
            if let Some(name) = state.primary_project.clone() {
                return Some((name, ProjectTrust::from_db(&state.project_trust)));
            }
        }
    }
    if let Some((repo_root, repo_name)) = resolve_repo_root_name(trimmed) {
        if state.workspace_root_path.is_none() {
            state.workspace_root_path = Some(repo_root);
        }
        return Some((repo_name, ProjectTrust::RepoRoot));
    }
    let name = extract_project_name(trimmed)?;
    if state.workspace_root_path.is_none() {
        // Lock the first seen cwd as workspace root so later `cd Game/Assets/textures` fold into it.
        state.workspace_root_path = Some(trimmed.to_string());
    }
    Some((name, ProjectTrust::Explicit))
}

fn extract_claude_events(
    line: &str,
    state: &mut SessionParserState,
    default_session_id: &str,
    fallback_ts_ms: i64,
    out: &mut Vec<NormalizedEvent>,
) {
    let Ok(val) = serde_json::from_str::<Value>(line) else {
        return;
    };
    let ev_type = val.get("type").and_then(Value::as_str).unwrap_or("");
    let explicit_ts_ms = parse_rfc3339_or_epoch_ms(val.get("timestamp"));
    // Never invent `file.mtime_ms` for metadata-only events (`custom-title`) missing `timestamp`.
    let ts_ms = explicit_ts_ms
        .or(state.ended_at_ms)
        .unwrap_or(fallback_ts_ms);

    let cwd_resolved = val
        .get("cwd")
        .and_then(Value::as_str)
        .and_then(|cwd| resolve_claude_project(cwd, state));
    let git_branch = val
        .get("gitBranch")
        .and_then(Value::as_str)
        .map(|s| s.to_string());

    if let Some((ref proj, trust)) = cwd_resolved {
        if matches!(ev_type, "custom-title" | "user" | "assistant") {
            out.push(NormalizedEvent::ProjectTouch {
                project: proj.clone(),
                project_trust: trust,
                timestamp_ms: None,
            });
        }
    }

    match ev_type {
        "custom-title" => {
            let sid = val
                .get("sessionId")
                .and_then(Value::as_str)
                .unwrap_or(default_session_id)
                .to_string();
            let title = val
                .get("customTitle")
                .and_then(Value::as_str)
                .map(|s| s.to_string());
            let (project, project_trust) = cwd_resolved
                .map(|(p, t)| (Some(p), t))
                .unwrap_or((None, ProjectTrust::Unassigned));
            out.push(NormalizedEvent::SessionMeta {
                session_id: sid,
                parent_session_id: None,
                title_hint: title,
                project,
                project_trust,
                git_branch,
                model: None,
                // Keep exact event timestamp if present; NEVER fall back to `file.mtime_ms`!
                timestamp_ms: explicit_ts_ms,
            });
        }
        "user" => {
            let is_sidechain = val.get("isSidechain").and_then(Value::as_bool) == Some(true);
            let is_meta = val.get("isMeta").and_then(Value::as_bool) == Some(true);
            let parent = val
                .get("parentUuid")
                .and_then(Value::as_str)
                .map(|s| s.to_string());
            let sid = val
                .get("sessionId")
                .and_then(Value::as_str)
                .unwrap_or(default_session_id)
                .to_string();
            let msg = val.get("message");
            let mut has_tool_result = false;

            if let Some(content) = msg.and_then(|m| m.get("content")) {
                if let Some(arr) = content.as_array() {
                    for item in arr {
                        let itype = item.get("type").and_then(Value::as_str).unwrap_or("");
                        if itype == "tool_result" {
                            has_tool_result = true;
                            let is_err =
                                item.get("is_error").and_then(Value::as_bool) == Some(true);
                            let call_id = item
                                .get("tool_use_id")
                                .and_then(Value::as_str)
                                .map(|s| s.to_string());
                            let explicit_name = val
                                .get("attributionMcpTool")
                                .and_then(Value::as_str)
                                .map(|s| s.to_string());
                            let dedup = call_id.as_ref().map(|id| format!("tr:{id}"));
                            out.push(NormalizedEvent::ToolResult {
                                timestamp_ms: ts_ms,
                                call_id,
                                tool_name: explicit_name,
                                outcome: if is_err {
                                    ToolOutcome::Failed
                                } else {
                                    ToolOutcome::Succeeded
                                },
                                dedup_key: dedup,
                            });
                        }
                    }
                }
            }

            if val
                .get("toolUseResult")
                .and_then(|r| r.get("interrupted"))
                .and_then(Value::as_bool)
                == Some(true)
            {
                let dedup = val
                    .get("uuid")
                    .and_then(Value::as_str)
                    .map(|u| format!("ab:{u}"));
                out.push(NormalizedEvent::UserAbort {
                    timestamp_ms: ts_ms,
                    dedup_key: dedup,
                });
            }

            if cwd_resolved.is_some() || parent.is_some() {
                let (project, project_trust) = cwd_resolved
                    .map(|(p, t)| (Some(p), t))
                    .unwrap_or((None, ProjectTrust::Unassigned));
                out.push(NormalizedEvent::SessionMeta {
                    session_id: sid,
                    parent_session_id: if is_sidechain { parent } else { None },
                    title_hint: None,
                    project,
                    project_trust,
                    git_branch,
                    model: None,
                    timestamp_ms: explicit_ts_ms,
                });
            }

            if !has_tool_result && !is_sidechain && !is_meta {
                let text = extract_claude_user_text(&val);
                if !is_claude_auto_injected_user_text(&text) {
                    let dedup = val
                        .get("uuid")
                        .and_then(Value::as_str)
                        .map(|u| format!("up:{u}"));
                    out.push(NormalizedEvent::UserPrompt {
                        timestamp_ms: ts_ms,
                        source: "claude_user",
                        text_hash: Some(hash_text_64(&text)),
                        dedup_key: dedup,
                    });
                }
            }
        }
        "assistant" => {
            let Some(msg) = val.get("message") else {
                return;
            };
            let model = msg
                .get("model")
                .or_else(|| val.get("requestedModel"))
                .and_then(Value::as_str)
                .unwrap_or("unknown")
                .to_string();
            let req_id = val.get("requestId").and_then(Value::as_str).unwrap_or("");
            let msg_id = msg.get("id").and_then(Value::as_str).unwrap_or("");
            let usage_dedup = if !req_id.is_empty() || !msg_id.is_empty() {
                Some(format!("u:{req_id}:{msg_id}"))
            } else {
                val.get("uuid").and_then(Value::as_str).map(|u| format!("u:{u}"))
            };

            out.push(NormalizedEvent::AssistantTurn {
                timestamp_ms: ts_ms,
                model: Some(model.clone()),
                dedup_key: usage_dedup.as_ref().map(|k| format!("t:{k}")),
            });

            if let Some(usage) = msg.get("usage").filter(|u| u.is_object()) {
                let inp = usage.get("input_tokens").and_then(Value::as_u64).unwrap_or(0);
                let out_tok = usage.get("output_tokens").and_then(Value::as_u64).unwrap_or(0);
                let cr = usage
                    .get("cache_read_input_tokens")
                    .and_then(Value::as_u64)
                    .unwrap_or(0);
                let cw = usage
                    .get("cache_creation_input_tokens")
                    .and_then(Value::as_u64)
                    .unwrap_or(0);
                if inp + out_tok + cr + cw > 0 {
                    out.push(NormalizedEvent::TokenUsage {
                        timestamp_ms: ts_ms,
                        model,
                        input_tokens: inp,
                        output_tokens: out_tok,
                        thinking_tokens: 0,
                        cache_read_tokens: cr,
                        cache_write_tokens: cw,
                        dedup_key: usage_dedup,
                    });
                }
            }

            if let Some(arr) = msg.get("content").and_then(Value::as_array) {
                for item in arr {
                    if item.get("type").and_then(Value::as_str) == Some("tool_use") {
                        let name = item
                            .get("name")
                            .and_then(Value::as_str)
                            .unwrap_or("tool")
                            .to_string();
                        let input = item.get("input").unwrap_or(&Value::Null);
                        let mut target_hash = None;
                        let mut target_base = None;
                        let mut is_doc = false;
                        for k in ["file_path", "path", "notebook_path"] {
                            if let Some(p) = input.get(k).and_then(Value::as_str) {
                                target_hash = Some(hash_path_64(p));
                                target_base = extract_project_name(p);
                                is_doc = is_doc_path(p);
                                break;
                            }
                        }
                        let is_test = input
                            .get("command")
                            .and_then(Value::as_str)
                            .is_some_and(is_test_command_text);
                        let call_id = item
                            .get("id")
                            .and_then(Value::as_str)
                            .map(|s| s.to_string());
                        let dedup = call_id.as_ref().map(|id| format!("tc:{id}"));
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
                }
            }
        }
        _ => {}
    }
}

pub fn index_claude_file(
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
        file.path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or(&file.file_key)
            .to_string(),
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
        let can_resume = version_ok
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
            state = serde_json::from_str(state_json.as_deref().unwrap_or("{}")).unwrap_or(state);
        } else {
            reset_existing = true;
        }
    }

    // Seed workspace project from `~/.claude/projects/<encoded-dir>` before reading lines.
    if state.primary_project.is_none() {
        if let Some(dir_name) = file
            .path
            .parent()
            .and_then(|p| p.file_name())
            .and_then(|n| n.to_str())
        {
            if let Some(proj) = decode_claude_project_dir_name(dir_name) {
                state.touch_primary_project(&proj, ProjectTrust::Explicit);
                // Reconstruct root path when it matches an existing Windows drive path (`C--Projects-foo`).
                if let Some((drive, rest)) = dir_name.split_once("--") {
                    let cand = format!("{drive}:\\{}", rest.replace('-', "\\"));
                    if Path::new(&cand).is_dir() {
                        state.workspace_root_path = Some(cand);
                    }
                }
            }
        }
    }

    let mut f = fs::File::open(&file.path)
        .map_err(|e| format!("无法打开 Claude 会话 {}: {e}", file.path.display()))?;
    f.seek(SeekFrom::Start(start_offset))
        .map_err(|e| e.to_string())?;
    let mut reader = BufReader::new(f);
    let mut offset = start_offset;
    let default_sid = state.session_id.clone();
    let started = Instant::now();
    let mut delta = ChunkDelta::default();
    let mut events_buf = Vec::new();
    let mut processed_events = 0usize;
    let mut line_bytes = Vec::new();
    let mut discard_rest = false;
    let mut waiting_for_newline = false;

    let complete = loop {
        if processed_events > 0 && processed_events % 64 == 0 {
            auth_check()?;
        }
        if line_offset > 0
            && (offset.saturating_sub(start_offset) >= budget.max_bytes
                || processed_events >= budget.max_events
                || started.elapsed() >= budget.max_time)
        {
            let eof = reader
                .fill_buf()
                .map(|b| b.is_empty())
                .map_err(|e| e.to_string())?;
            break eof;
        }

        line_bytes.clear();
        let before = offset;
        let read_n = reader
            .by_ref()
            .take(MAX_LINE_BYTES + 1)
            .read_until(b'\n', &mut line_bytes)
            .map_err(|e| e.to_string())?;
        if read_n == 0 {
            break true;
        }
        offset += read_n as u64;

        if discard_rest {
            discard_rest = line_bytes.last() != Some(&b'\n');
            continue;
        }
        if line_bytes.len() as u64 > MAX_LINE_BYTES {
            discard_rest = line_bytes.last() != Some(&b'\n');
            line_offset += 1;
            continue;
        }
        if !line_bytes.ends_with(b"\n") {
            offset = before;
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
        extract_claude_events(line, &mut state, &default_sid, file.mtime_ms, &mut events_buf);
        for ev in events_buf.drain(..) {
            apply_event(&mut state, &mut delta, ev, pause_windows);
            processed_events += 1;
        }
    };

    let anchor = file_anchor(&file.path, offset, false).unwrap_or_default();
    let status = if complete { "complete" } else { "partial" };
    commit_chunk_atomic(
        conn,
        &file.file_key,
        "claude_manager",
        &file.path.to_string_lossy(),
        file.size,
        file.mtime_ms,
        false,
        offset,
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

pub fn index_claude_file_or_record_error(
    conn: &mut Connection,
    file: &DiscoveredFile,
    budget: ChunkBudget,
    pause_windows: &[ConsentPauseWindow],
    auth_check: &dyn Fn() -> Result<(), String>,
) -> Result<bool, String> {
    match index_claude_file(conn, file, budget, pause_windows, auth_check) {
        Ok(done) => Ok(done),
        Err(err) => {
            if auth_check().is_err() {
                return Err(err);
            }
            let _ = record_parse_error(
                conn,
                &file.file_key,
                "claude_manager",
                &file.path.to_string_lossy(),
                file.size,
                file.mtime_ms,
                false,
                &err,
            );
            Err(err)
        }
    }
}
