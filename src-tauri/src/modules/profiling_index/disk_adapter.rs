//! Lightweight bounded-header disk-session adapter for non-primary agents
//! (Cursor, Windsurf, Trae, CodeBuddy, WorkBuddy, Qoder, Kiro, Zed, ZCode, Copilot).
//!
//! Reads at most `DISK_HEADER_MAX_LINES` / `DISK_HEADER_MAX_BYTES` per file and skips
//! unchanged files using `(file_size, mtime_ms)` so it stays fast even on huge directories.

use std::fs;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};

use rusqlite::Connection;
use serde_json::Value;

use crate::modules::agent_data_manager;

use super::codex_adapter::{file_mtime_ms, DiscoveredFile};
use super::schema::extract_project_name;
use super::state_machine::{apply_event, commit_chunk_atomic, ChunkDelta, SessionParserState};
use super::types::{
    ConsentPauseWindow, DataFidelity, NormalizedEvent, ProjectTrust, DISK_HEADER_MAX_BYTES,
    DISK_HEADER_MAX_LINES, METRIC_VERSION,
};

const DISK_AGENT_IDS: &[&str] = &[
    "cursor",
    "github-copilot",
    "windsurf",
    "kiro",
    "trae",
    "codebuddy",
    "workbuddy",
    "qoder",
    "zed",
    "zcode",
];

fn collect_disk_files(agent_id: &'static str, roots: &[PathBuf]) -> Vec<DiscoveredFile> {
    let mut out = Vec::new();
    for root in roots {
        for sub in ["sessions", "conversations", "transcripts", "history", "chats"] {
            let dir = root.join(sub);
            if !dir.is_dir() {
                continue;
            }
            let mut stack = vec![(dir, 0usize)];
            while let Some((cur, depth)) = stack.pop() {
                if depth > 4 {
                    continue;
                }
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
                        stack.push((path, depth + 1));
                    } else if ft.is_file() {
                        let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
                        if !name.ends_with(".jsonl") && !name.ends_with(".json") {
                            continue;
                        }
                        let Ok(meta) = entry.metadata() else {
                            continue;
                        };
                        let stem = path
                            .file_stem()
                            .and_then(|s| s.to_str())
                            .unwrap_or("session");
                        out.push(DiscoveredFile {
                            file_key: format!("{agent_id}:{stem}"),
                            agent_id,
                            compressed: false,
                            size: meta.len(),
                            mtime_ms: file_mtime_ms(&meta),
                            path,
                        });
                    }
                }
            }
        }
    }
    out.sort_by(|a, b| b.mtime_ms.cmp(&a.mtime_ms));
    out
}

pub fn discover_disk_agent_files() -> Vec<DiscoveredFile> {
    let (home, roaming, local_app) = agent_data_manager::resolve_default_dirs();
    let specs = agent_data_manager::agent_specs(&home, roaming.as_deref(), local_app.as_deref());
    let mut out = Vec::new();
    for (id, _name, roots) in specs {
        if DISK_AGENT_IDS.contains(&id) {
            out.extend(collect_disk_files(id, &roots));
        }
    }
    out.sort_by(|a, b| b.mtime_ms.cmp(&a.mtime_ms));
    out
}

fn read_bounded_hint(path: &Path) -> (Option<String>, Option<String>) {
    let Ok(file) = fs::File::open(path) else {
        return (None, None);
    };
    let reader = BufReader::new(file.take(DISK_HEADER_MAX_BYTES as u64));
    let mut title = None;
    let mut project = None;

    for (idx, line) in reader.lines().map_while(Result::ok).enumerate() {
        if idx >= DISK_HEADER_MAX_LINES || (title.is_some() && project.is_some()) {
            break;
        }
        let Ok(val) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        if project.is_none() {
            project = val
                .get("cwd")
                .or_else(|| val.pointer("/payload/cwd"))
                .and_then(Value::as_str)
                .and_then(extract_project_name);
        }
        if title.is_none() {
            title = val
                .get("title")
                .or_else(|| val.get("summary"))
                .or_else(|| val.get("customTitle"))
                .and_then(Value::as_str)
                .map(|s| s.to_string());
        }
    }
    (title, project)
}

pub fn index_disk_file(
    conn: &mut Connection,
    file: &DiscoveredFile,
    pause_windows: &[ConsentPauseWindow],
    auth_check: &dyn Fn() -> Result<(), String>,
) -> Result<bool, String> {
    auth_check()?;
    let skip: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM indexed_files WHERE file_key = ?1 AND file_size = ?2 AND mtime_ms = ?3 AND status = 'complete' AND metric_version = ?4)",
            rusqlite::params![file.file_key, file.size as i64, file.mtime_ms, METRIC_VERSION as i64],
            |r| r.get(0),
        )
        .unwrap_or(false);
    if skip {
        return Ok(true);
    }

    let (title, project) = read_bounded_hint(&file.path);
    let sid = file
        .path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(&file.file_key)
        .to_string();
    let mut state = SessionParserState::new(sid.clone(), DataFidelity::SessionsOnly);
    let mut delta = ChunkDelta::default();
    let trust = if project.is_some() {
        ProjectTrust::Inferred
    } else {
        ProjectTrust::Unassigned
    };
    apply_event(
        &mut state,
        &mut delta,
        NormalizedEvent::SessionMeta {
            session_id: sid,
            parent_session_id: None,
            title_hint: title,
            project,
            project_trust: trust,
            git_branch: None,
            model: None,
            timestamp_ms: Some(file.mtime_ms),
        },
        pause_windows,
    );
    apply_event(
        &mut state,
        &mut delta,
        NormalizedEvent::UserPrompt {
            timestamp_ms: file.mtime_ms,
            source: "disk",
            text_hash: None,
            dedup_key: None,
        },
        pause_windows,
    );

    commit_chunk_atomic(
        conn,
        &file.file_key,
        file.agent_id,
        &file.path.to_string_lossy(),
        file.size,
        file.mtime_ms,
        false,
        file.size,
        1,
        "header",
        "complete",
        None,
        true,
        &state,
        &delta,
        auth_check,
    )?;
    Ok(true)
}
