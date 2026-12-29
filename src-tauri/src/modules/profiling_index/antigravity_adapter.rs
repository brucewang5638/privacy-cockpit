//! Antigravity adapter: directly reads `brain/<id>/.system_generated/logs/transcript.jsonl`
//! (skipping all 40K+ screenshot/step artifacts!) and optionally backfills exact tokens
//! from the existing `antigravity_token_usage` overview/snapshot without double-counting.

use std::fs;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::Path;
use std::time::Instant;

use rusqlite::{Connection, OptionalExtension};
use serde_json::Value;

use crate::modules::antigravity_token_usage::audit::infer_workspace_from_transcript;

use super::codex_adapter::{file_mtime_ms, parse_rfc3339_or_epoch_ms, ChunkBudget, DiscoveredFile};
use super::schema::{extract_project_name, file_anchor, hash_path_64};
use super::state_machine::{
    apply_event, commit_chunk_atomic, is_doc_path, is_test_command_text, record_parse_error,
    ChunkDelta, SessionParserState,
};
use super::types::{ConsentPauseWindow, DataFidelity, NormalizedEvent, METRIC_VERSION};

const MAX_LINE_BYTES: u64 = 2 * 1024 * 1024;

pub fn discover_antigravity_transcripts_in_root(ag_root: &Path) -> Vec<DiscoveredFile> {
    let brain_dir = ag_root.join("brain");
    let Ok(rd) = fs::read_dir(&brain_dir) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in rd.flatten() {
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if !ft.is_dir() || ft.is_symlink() {
            continue;
        }
        let conv_id = entry.file_name().to_string_lossy().to_string();
        let tr = entry
            .path()
            .join(".system_generated")
            .join("logs")
            .join("transcript.jsonl");
        let Ok(meta) = fs::metadata(&tr) else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        out.push(DiscoveredFile {
            file_key: format!("antigravity:{conv_id}"),
            agent_id: "antigravity",
            compressed: false,
            size: meta.len(),
            mtime_ms: file_mtime_ms(&meta),
            path: tr,
        });
    }
    out.sort_by(|a, b| b.mtime_ms.cmp(&a.mtime_ms));
    out
}

pub fn discover_antigravity_transcripts() -> Vec<DiscoveredFile> {
    let Some(home) = dirs::home_dir() else {
        return Vec::new();
    };
    let mut out = discover_antigravity_transcripts_in_root(&home.join(".gemini").join("antigravity"));
    let cli = discover_antigravity_transcripts_in_root(&home.join(".gemini").join("antigravity-cli"));
    for item in cli {
        if !out.iter().any(|x| x.file_key == item.file_key) {
            out.push(item);
        }
    }
    out.sort_by(|a, b| b.mtime_ms.cmp(&a.mtime_ms));
    out
}

fn extract_agy_events(
    line: &str,
    _default_sid: &str,
    fallback_ts_ms: i64,
    out: &mut Vec<NormalizedEvent>,
) {
    let Ok(val) = serde_json::from_str::<Value>(line) else {
        return;
    };
    let step_type = val.get("type").and_then(Value::as_str).unwrap_or("");
    let ts_ms = parse_rfc3339_or_epoch_ms(val.get("created_at"))
        .or_else(|| parse_rfc3339_or_epoch_ms(val.get("timestamp")))
        .unwrap_or(fallback_ts_ms);
    let step_idx = val.get("step_index").and_then(Value::as_u64);

    match step_type {
        "USER_INPUT" | "USER_MESSAGE" => {
            out.push(NormalizedEvent::UserPrompt {
                timestamp_ms: ts_ms,
                dedup_key: step_idx.map(|i| format!("up:{i}:{ts_ms}")),
            });
        }
        "CHECKPOINT" | "CONTEXT_COMPACTION" => {
            out.push(NormalizedEvent::Compaction {
                timestamp_ms: ts_ms,
                dedup_key: step_idx.map(|i| format!("cp:{i}:{ts_ms}")),
            });
        }
        "PLANNER_RESPONSE" => {
            let model = val
                .get("model")
                .and_then(Value::as_str)
                .map(|s| s.to_string());
            out.push(NormalizedEvent::AssistantTurn {
                timestamp_ms: ts_ms,
                model: model.clone(),
                dedup_key: step_idx.map(|i| format!("t:{i}:{ts_ms}")),
            });
            let inp = val.get("input_tokens").and_then(Value::as_u64).unwrap_or(0);
            let cr = val
                .get("cache_read_tokens")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            let cw = val
                .get("cache_write_tokens")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            let out_tok = val.get("output_tokens").and_then(Value::as_u64).unwrap_or(0);
            let think = val.get("thinking_tokens").and_then(Value::as_u64).unwrap_or(0);
            if inp + cr + cw + out_tok + think > 0 {
                out.push(NormalizedEvent::TokenUsage {
                    timestamp_ms: ts_ms,
                    model: model.unwrap_or_else(|| "unknown".to_string()),
                    input_tokens: inp,
                    output_tokens: out_tok,
                    thinking_tokens: think,
                    cache_read_tokens: cr,
                    cache_write_tokens: cw,
                    dedup_key: step_idx.map(|i| format!("u:{i}:{ts_ms}")),
                });
            }
            if let Some(tcs) = val.get("tool_calls").and_then(Value::as_array) {
                for (tc_i, tc) in tcs.iter().enumerate() {
                    let name = tc
                        .get("name")
                        .or_else(|| tc.get("tool_name"))
                        .and_then(Value::as_str)
                        .unwrap_or("tool")
                        .trim()
                        .to_string();
                    if name.is_empty() {
                        continue;
                    }
                    let args = tc
                        .get("args")
                        .or_else(|| tc.get("arguments"))
                        .unwrap_or(&Value::Null);
                    let mut target_hash = None;
                    let mut target_base = None;
                    let mut is_doc = false;
                    for k in ["Path", "path", "TargetFile", "file_path"] {
                        if let Some(p) = args.get(k).and_then(Value::as_str) {
                            target_hash = Some(hash_path_64(p));
                            target_base = extract_project_name(p);
                            is_doc = is_doc_path(p);
                            break;
                        }
                    }
                    let is_test = args
                        .get("CommandLine")
                        .or_else(|| args.get("command"))
                        .and_then(Value::as_str)
                        .is_some_and(is_test_command_text);
                    out.push(NormalizedEvent::ToolCall {
                        timestamp_ms: ts_ms,
                        tool_name: name,
                        target_path_hash: target_hash,
                        target_basename: target_base,
                        is_test_command: is_test,
                        is_doc_target: is_doc,
                        dedup_key: step_idx.map(|i| format!("tc:{i}:{tc_i}:{ts_ms}")),
                    });
                }
            }
        }
        _ => {
            let has_err = val
                .get("error")
                .is_some_and(|e| !e.is_null() && e.as_str().is_none_or(|s| !s.is_empty()))
                || val
                    .get("exit_code")
                    .and_then(Value::as_i64)
                    .is_some_and(|c| c != 0);
            if has_err || val.get("exit_code").is_some() {
                out.push(NormalizedEvent::ToolResult {
                    timestamp_ms: ts_ms,
                    tool_name: val
                        .get("source")
                        .and_then(Value::as_str)
                        .unwrap_or("tool")
                        .to_string(),
                    is_error: has_err,
                    dedup_key: step_idx.map(|i| format!("tr:{i}:{ts_ms}")),
                });
            }
        }
    }
}

pub fn index_antigravity_file(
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

    let conv_id = file
        .file_key
        .strip_prefix("antigravity:")
        .unwrap_or(&file.file_key)
        .to_string();

    let mut reset_existing = false;
    let mut start_offset = 0u64;
    let mut line_offset = 0i64;
    let mut state = SessionParserState::new(conv_id.clone(), DataFidelity::TokensAndBehavior);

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

    if state.primary_project.is_none() {
        if let Some((_, _, ws_name)) = infer_workspace_from_transcript(&file.path) {
            if !ws_name.trim().is_empty() && ws_name != "(Unassigned)" {
                state.current_project = ws_name.clone();
                state.primary_project = Some(ws_name);
            }
        }
    }

    let mut f = fs::File::open(&file.path)
        .map_err(|e| format!("无法打开 Antigravity 日志 {}: {e}", file.path.display()))?;
    f.seek(SeekFrom::Start(start_offset))
        .map_err(|e| e.to_string())?;
    let mut reader = BufReader::new(f);
    let mut offset = start_offset;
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
        extract_agy_events(line, &conv_id, file.mtime_ms, &mut events_buf);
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
        "antigravity",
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

pub fn index_antigravity_file_or_record_error(
    conn: &mut Connection,
    file: &DiscoveredFile,
    budget: ChunkBudget,
    pause_windows: &[ConsentPauseWindow],
    auth_check: &dyn Fn() -> Result<(), String>,
) -> Result<bool, String> {
    match index_antigravity_file(conn, file, budget, pause_windows, auth_check) {
        Ok(done) => Ok(done),
        Err(err) => {
            if auth_check().is_err() {
                return Err(err);
            }
            let _ = record_parse_error(
                conn,
                &file.file_key,
                "antigravity",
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
