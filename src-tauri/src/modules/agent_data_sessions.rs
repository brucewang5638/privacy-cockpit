//! Real per-Agent local session inspection and safe deletion.
//!
//! Zero mock/demo records: every returned session corresponds to a real file, directory,
//! or SQLite row present on this machine.

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::modules::agent_data_backup;
use crate::modules::agent_data_manager::{
    self, append_audit_log, is_protected_filename, resolve_default_dirs, AgentCleanupReport,
    CleanupItemOutcome, DataManagerAuditEntry, DeleteMode,
};
use crate::modules::codebuddy_session::{self, CodebuddySessionFilter, CodebuddySessionPlatform};

const MAX_SESSIONS_RETURNED: usize = 500;
const MAX_PREFIX_LINES: usize = 30;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentSessionItem {
    pub session_id: String,
    pub agent_id: String,
    pub title: String,
    pub workspace_path: Option<String>,
    pub updated_at_ms: Option<i64>,
    pub size_bytes: u64,
    pub message_count: Option<u64>,
    pub source_path: String,
    pub storage_kind: String, // "file" | "directory" | "sqlite_row" | "sqlite_db"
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
    let clean = raw.replace('\r', " ").replace('\n', " ").trim().to_string();
    let mut chars = clean.chars();
    let short: String = chars.by_ref().take(72).collect();
    if chars.next().is_some() {
        format!("{short}…")
    } else {
        short
    }
}

fn dir_size_and_mtime(dir: &Path) -> (u64, Option<i64>) {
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

fn read_jsonl_hint(path: &Path) -> (Option<String>, Option<String>, Option<u64>) {
    let Ok(file) = File::open(path) else {
        return (None, None, None);
    };
    let reader = BufReader::new(file);
    let mut title: Option<String> = None;
    let mut cwd: Option<String> = None;
    let mut lines_count = 0u64;

    for line in reader.lines().map_while(Result::ok) {
        lines_count += 1;
        if lines_count <= MAX_PREFIX_LINES as u64 && (title.is_none() || cwd.is_none()) {
            if let Ok(val) = serde_json::from_str::<Value>(&line) {
                if cwd.is_none() {
                    cwd = val
                        .get("cwd")
                        .and_then(|v| v.as_str())
                        .or_else(|| val.pointer("/payload/cwd").and_then(|v| v.as_str()))
                        .map(|s| s.to_string());
                }
                if title.is_none() {
                    let candidate = val
                        .get("summary")
                        .and_then(|v| v.as_str())
                        .or_else(|| val.get("title").and_then(|v| v.as_str()))
                        .or_else(|| val.pointer("/message/content").and_then(|v| v.as_str()))
                        .or_else(|| {
                            val.pointer("/message/content/0/text").and_then(|v| v.as_str())
                        })
                        .or_else(|| {
                            val.pointer("/payload/content/0/text").and_then(|v| v.as_str())
                        })
                        .or_else(|| val.get("text").and_then(|v| v.as_str()));
                    if let Some(raw) = candidate {
                        let trimmed = truncate_title(raw);
                        if !trimmed.is_empty() {
                            title = Some(trimmed);
                        }
                    }
                }
            }
        }
        if lines_count > 5_000 {
            break;
        }
    }

    (title, cwd, Some(lines_count))
}

fn collect_files_with_ext(root: &Path, exts: &[&str], out: &mut Vec<PathBuf>, depth: usize) {
    if depth > 6 || out.len() >= MAX_SESSIONS_RETURNED * 2 {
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

fn load_codex_sessions(agent_id: &str, roots: &[PathBuf]) -> Vec<AgentSessionItem> {
    let mut index_map: HashMap<String, (String, Option<String>)> = HashMap::new();
    for root in roots {
        let idx = root.join("session_index.jsonl");
        if let Ok(f) = File::open(&idx) {
            for line in BufReader::new(f).lines().map_while(Result::ok) {
                if let Ok(v) = serde_json::from_str::<Value>(&line) {
                    if let Some(id) = v.get("id").or_else(|| v.get("session_id")).and_then(|x| x.as_str()) {
                        let t = v
                            .get("thread_name")
                            .or_else(|| v.get("title"))
                            .and_then(|x| x.as_str())
                            .map(truncate_title)
                            .unwrap_or_default();
                        let cwd = v.get("cwd").and_then(|x| x.as_str()).map(|s| s.to_string());
                        if !t.is_empty() || cwd.is_some() {
                            index_map.insert(id.to_string(), (t, cwd));
                        }
                    }
                }
            }
        }
    }

    let mut files = Vec::new();
    for root in roots {
        for sub in ["sessions", "archived_sessions"] {
            let dir = root.join(sub);
            if dir.is_dir() {
                collect_files_with_ext(&dir, &[".jsonl"], &mut files, 0);
            }
        }
    }

    let mut out = Vec::new();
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
        let (idx_title, idx_cwd) = index_map
            .iter()
            .find(|(k, _)| stem.contains(k.as_str()))
            .map(|(_, v)| (Some(v.0.clone()).filter(|s| !s.is_empty()), v.1.clone()))
            .unwrap_or((None, None));
        let (hint_title, hint_cwd, msg_count) = read_jsonl_hint(&path);
        out.push(AgentSessionItem {
            session_id: stem.clone(),
            agent_id: agent_id.to_string(),
            title: idx_title.or(hint_title).unwrap_or_else(|| stem.clone()),
            workspace_path: idx_cwd.or(hint_cwd),
            updated_at_ms: file_mtime_ms(&meta),
            size_bytes: meta.len(),
            message_count: msg_count,
            source_path: path.to_string_lossy().to_string(),
            storage_kind: "file".to_string(),
            can_export: true,
            can_delete_single: true,
        });
    }
    out
}

fn load_claude_sessions(agent_id: &str, roots: &[PathBuf]) -> Vec<AgentSessionItem> {
    let mut files = Vec::new();
    for root in roots {
        let proj = root.join("projects");
        if proj.is_dir() {
            collect_files_with_ext(&proj, &[".jsonl"], &mut files, 0);
        }
        let desktop = root.join("claude-code-sessions");
        if desktop.is_dir() {
            collect_files_with_ext(&desktop, &[".json"], &mut files, 0);
        }
    }
    let mut out = Vec::new();
    for path in files {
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
        let (title, cwd, msg_count) = if name.ends_with(".jsonl") {
            read_jsonl_hint(&path)
        } else {
            let parsed = fs::read_to_string(&path)
                .ok()
                .and_then(|s| serde_json::from_str::<Value>(&s).ok());
            let t = parsed
                .as_ref()
                .and_then(|v| v.get("title").or_else(|| v.get("name")).and_then(|x| x.as_str()))
                .map(truncate_title);
            let c = parsed
                .as_ref()
                .and_then(|v| v.get("cwd").and_then(|x| x.as_str()))
                .map(|s| s.to_string());
            (t, c, None)
        };
        out.push(AgentSessionItem {
            session_id: stem.clone(),
            agent_id: agent_id.to_string(),
            title: title.unwrap_or(stem),
            workspace_path: cwd,
            updated_at_ms: file_mtime_ms(&meta),
            size_bytes: meta.len(),
            message_count: msg_count,
            source_path: path.to_string_lossy().to_string(),
            storage_kind: "file".to_string(),
            can_export: true,
            can_delete_single: true,
        });
    }
    out
}

fn load_antigravity_sessions(agent_id: &str, home: &Path) -> Vec<AgentSessionItem> {
    let base = home.join(".gemini").join("antigravity");
    let conv_dir = base.join("conversations");
    let brain_dir = base.join("brain");
    let mut out = Vec::new();
    let mut seen_ids = std::collections::HashSet::new();

    if conv_dir.is_dir() {
        if let Ok(rd) = fs::read_dir(&conv_dir) {
            for entry in rd.flatten() {
                let path = entry.path();
                let Ok(meta) = fs::symlink_metadata(&path) else {
                    continue;
                };
                if !meta.is_file() || meta.file_type().is_symlink() {
                    continue;
                }
                let stem = path
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or("conversation")
                    .to_string();
                let brain_match = brain_dir.join(&stem);
                let mut size = meta.len();
                let mut latest = file_mtime_ms(&meta);
                let mut title = None;
                if brain_match.is_dir() {
                    let (bs, bm) = dir_size_and_mtime(&brain_match);
                    size = size.saturating_add(bs);
                    if let Some(m) = bm {
                        latest = Some(latest.map_or(m, |prev| prev.max(m)));
                    }
                    if let Ok(txt) = fs::read_to_string(brain_match.join("task.md")) {
                        title = txt
                            .lines()
                            .find(|l| !l.trim().is_empty())
                            .map(|l| truncate_title(l.trim_start_matches('#').trim()));
                    }
                }
                seen_ids.insert(stem.clone());
                out.push(AgentSessionItem {
                    session_id: stem.clone(),
                    agent_id: agent_id.to_string(),
                    title: title.unwrap_or(stem),
                    workspace_path: None,
                    updated_at_ms: latest,
                    size_bytes: size,
                    message_count: None,
                    source_path: path.to_string_lossy().to_string(),
                    storage_kind: "file".to_string(),
                    can_export: true,
                    can_delete_single: true,
                });
            }
        }
    }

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
                let name = entry.file_name().to_string_lossy().to_string();
                if seen_ids.contains(&name) {
                    continue;
                }
                let (size, latest) = dir_size_and_mtime(&path);
                let title = fs::read_to_string(path.join("task.md"))
                    .ok()
                    .and_then(|txt| {
                        txt.lines()
                            .find(|l| !l.trim().is_empty())
                            .map(|l| truncate_title(l.trim_start_matches('#').trim()))
                    });
                out.push(AgentSessionItem {
                    session_id: name.clone(),
                    agent_id: agent_id.to_string(),
                    title: title.unwrap_or(name),
                    workspace_path: None,
                    updated_at_ms: latest.or_else(|| file_mtime_ms(&meta)),
                    size_bytes: size,
                    message_count: None,
                    source_path: path.to_string_lossy().to_string(),
                    storage_kind: "directory".to_string(),
                    can_export: true,
                    can_delete_single: true,
                });
            }
        }
    }
    out
}

fn load_generic_sessions(agent_id: &str, roots: &[PathBuf]) -> Vec<AgentSessionItem> {
    let mut out = Vec::new();
    for root in roots {
        for sub in ["sessions", "conversations", "transcripts", "history", "chats", "tmp"] {
            let dir = root.join(sub);
            if !dir.is_dir() {
                continue;
            }
            let mut files = Vec::new();
            collect_files_with_ext(&dir, &[".jsonl", ".json", ".pb", ".md"], &mut files, 0);
            for path in files {
                let Ok(meta) = fs::symlink_metadata(&path) else {
                    continue;
                };
                if !meta.is_file() || meta.file_type().is_symlink() || is_protected_filename(&path) {
                    continue;
                }
                let stem = path
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or("session")
                    .to_string();
                let (title, cwd, msg_count) = if path
                    .extension()
                    .and_then(|e| e.to_str())
                    .is_some_and(|e| e.eq_ignore_ascii_case("jsonl"))
                {
                    read_jsonl_hint(&path)
                } else {
                    (None, None, None)
                };
                out.push(AgentSessionItem {
                    session_id: stem.clone(),
                    agent_id: agent_id.to_string(),
                    title: title.unwrap_or(stem),
                    workspace_path: cwd,
                    updated_at_ms: file_mtime_ms(&meta),
                    size_bytes: meta.len(),
                    message_count: msg_count,
                    source_path: path.to_string_lossy().to_string(),
                    storage_kind: "file".to_string(),
                    can_export: true,
                    can_delete_single: true,
                });
            }
        }

        // Electron/VS Code style workspaceStorage/<id>/workspace.json + state.vscdb (read-only metadata!)
        let ws_dir = root.join("User").join("workspaceStorage");
        if ws_dir.is_dir() {
            if let Ok(rd) = fs::read_dir(&ws_dir) {
                for entry in rd.flatten() {
                    let p = entry.path();
                    if !p.is_dir() {
                        continue;
                    }
                    let db = p.join("state.vscdb");
                    let Ok(meta) = fs::symlink_metadata(&db) else {
                        continue;
                    };
                    if !meta.is_file() || meta.file_type().is_symlink() {
                        continue;
                    }
                    let ws_name = fs::read_to_string(p.join("workspace.json"))
                        .ok()
                        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
                        .and_then(|v| {
                            v.get("folder")
                                .or_else(|| v.get("workspace"))
                                .and_then(|x| x.as_str())
                                .map(|s| s.to_string())
                        });
                    let id = entry.file_name().to_string_lossy().to_string();
                    out.push(AgentSessionItem {
                        session_id: id.clone(),
                        agent_id: agent_id.to_string(),
                        title: ws_name
                            .as_deref()
                            .and_then(|s| s.rsplit(['/', '\\']).next())
                            .filter(|s| !s.is_empty())
                            .map(|s| format!("工作区 · {s}"))
                            .unwrap_or_else(|| format!("工作区 · {id}")),
                        workspace_path: ws_name,
                        updated_at_ms: file_mtime_ms(&meta),
                        size_bytes: meta.len(),
                        message_count: None,
                        source_path: db.to_string_lossy().to_string(),
                        storage_kind: "sqlite_db".to_string(),
                        can_export: true,
                        can_delete_single: false,
                    });
                }
            }
        }
    }
    out
}

fn list_agent_sessions_with_dirs(
    agent_id: &str,
    home: &Path,
    roaming: Option<&Path>,
    local_app: Option<&Path>,
) -> Result<AgentSessionListResponse, String> {
    let specs = agent_data_manager::agent_specs(home, roaming, local_app);
    let Some((_, name, roots)) = specs.into_iter().find(|(id, _, _)| *id == agent_id) else {
        return Err(format!("未知的 Agent: {agent_id}"));
    };

    let mut note: Option<String> = None;
    let mut sessions = match agent_id {
        "codex" => load_codex_sessions(agent_id, &roots),
        "claude_manager" => load_claude_sessions(agent_id, &roots),
        "antigravity" => load_antigravity_sessions(agent_id, home),
        "codebuddy" | "workbuddy" => {
            let platform = if agent_id == "workbuddy" {
                CodebuddySessionPlatform::Workbuddy
            } else {
                CodebuddySessionPlatform::Intl
            };
            note = Some(
                "该平台会话存储在 SQLite 数据库中；支持查看记录，如需删除请使用整包备份或官方客户端。"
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
                    .map(|s| AgentSessionItem {
                        session_id: s.conversation_id,
                        agent_id: agent_id.to_string(),
                        title: if s.title.trim().is_empty() {
                            "未命名会话".to_string()
                        } else {
                            truncate_title(&s.title)
                        },
                        workspace_path: if s.cwd.trim().is_empty() { None } else { Some(s.cwd) },
                        updated_at_ms: s.updated_at,
                        size_bytes: 0,
                        message_count: None,
                        source_path: String::new(),
                        storage_kind: "sqlite_row".to_string(),
                        can_export: false,
                        can_delete_single: false,
                    })
                    .collect(),
                Err(_) => load_generic_sessions(agent_id, &roots),
            }
        }
        _ => load_generic_sessions(agent_id, &roots),
    };

    if note.is_none() && sessions.iter().any(|s| s.storage_kind == "sqlite_db") {
        note = Some(
            "该平台部分会话保存在共享工作区 SQLite (state.vscdb) 中，已自动禁用单条删除以防误删其它配置。"
                .to_string(),
        );
    }

    sessions.sort_by(|a, b| b.updated_at_ms.unwrap_or(0).cmp(&a.updated_at_ms.unwrap_or(0)));
    let total_count = sessions.len();
    let total_bytes: u64 = sessions.iter().map(|s| s.size_bytes).sum();
    if sessions.len() > MAX_SESSIONS_RETURNED {
        sessions.truncate(MAX_SESSIONS_RETURNED);
    }

    Ok(AgentSessionListResponse {
        agent_id: agent_id.to_string(),
        agent_name: name.to_string(),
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
    let specs = agent_data_manager::agent_specs(home, roaming, local_app);
    let Some((_, agent_name, mut allowed_roots)) =
        specs.into_iter().find(|(id, _, _)| *id == agent_id)
    else {
        return Err(format!("未知的 Agent: {agent_id}"));
    };
    if agent_id == "antigravity" {
        let extra = home.join(".gemini").join("antigravity");
        if extra.exists() {
            allowed_roots.push(extra);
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
        let _ = canon_p;
        validated.push((agent_id.to_string(), agent_name.to_string(), p));
    }

    if validated.is_empty() {
        return Ok(report);
    }

    if backup_before_delete {
        let snap = agent_data_backup::create_pre_delete_snapshot(&validated)?;
        report.backup_path = Some(snap.to_string_lossy().to_string());
    }

    for (_, _, target) in validated {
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
        agent_id: agent_id.to_string(),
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
    fn lists_codex_and_claude_sessions_and_rejects_outside_or_protected_delete() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("home");
        let codex = home.join(".codex/sessions/2026/12");
        fs::create_dir_all(&codex).unwrap();
        let s1 = codex.join("rollout-abc.jsonl");
        fs::write(&s1, "{\"cwd\":\"/repo\",\"summary\":\"Fix CI build\"}\n").unwrap();
        fs::write(home.join(".codex/auth.json"), b"secret").unwrap();

        let outside = dir.path().join("outside.jsonl");
        fs::write(&outside, b"{}").unwrap();

        let resp = list_agent_sessions_with_dirs("codex", &home, None, None).unwrap();
        assert_eq!(resp.sessions.len(), 1);
        assert_eq!(resp.sessions[0].title, "Fix CI build");
        assert!(resp.sessions[0].can_delete_single);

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
}
