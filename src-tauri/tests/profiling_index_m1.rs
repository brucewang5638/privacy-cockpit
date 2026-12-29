//! M1 acceptance tests and ignored real-local-directory benchmark for `profiling_index`.

use std::fs::{self, File};
use std::io::Write;
use std::path::Path;
use std::time::{Duration, Instant};

use chrono::{Duration as ChronoDuration, Local, TimeZone, Utc};
use rusqlite::{params, Connection};
use sysinfo::{Pid, ProcessesToUpdate, System};
use tempfile::tempdir;

use antigravity_cockpit_tools_lib::profiling_index::antigravity_adapter::{discover_antigravity_transcripts_in_root, index_antigravity_file};
use antigravity_cockpit_tools_lib::profiling_index::claude_adapter::{discover_claude_files_in_root, index_claude_file};
use antigravity_cockpit_tools_lib::profiling_index::codex_adapter::{
    backfill_from_codex_usage_db, dedup_codex_candidates, discover_codex_files_in_root,
    index_codex_file, index_codex_file_or_record_error, ChunkBudget, DiscoveredFile,
};
use antigravity_cockpit_tools_lib::profiling_index::disk_adapter::{discover_disk_agent_files, index_disk_file};
use antigravity_cockpit_tools_lib::profiling_index::query::{build_index_status, query_profiling_index};
use antigravity_cockpit_tools_lib::profiling_index::schema::{
    create_derived_tables, drop_derived_tables, is_ts_in_pause_window, load_pause_windows, open_db,
    record_consent_paused, record_consent_resumed, set_state,
};
use antigravity_cockpit_tools_lib::profiling_index::state_machine::{
    apply_event, build_diagnostics, commit_chunk_atomic, ChunkDelta, SessionParserState,
};
use antigravity_cockpit_tools_lib::profiling_index::types::{
    DataFidelity, MetricCredibility, MetricValueState, NormalizedEvent,
    ProfilingQueryRequest, METRIC_VERSION,
};

fn ok_auth() -> Result<(), String> {
    Ok(())
}

fn rfc3339(ts_ms: i64) -> String {
    chrono::DateTime::<Utc>::from_timestamp_millis(ts_ms)
        .unwrap()
        .to_rfc3339()
}

fn write_text(path: &Path, content: &str) {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    fs::write(path, content).unwrap();
}

fn write_zst(path: &Path, content: &str) {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    let file = File::create(path).unwrap();
    let mut enc = zstd::stream::Encoder::new(file, 3).unwrap();
    enc.write_all(content.as_bytes()).unwrap();
    enc.finish().unwrap();
}

fn sample_codex_lines(base_ms: i64, session_id: &str, cwd: &str, model: &str) -> Vec<String> {
    let t0 = base_ms;
    let t1 = base_ms + 1_000;
    let t2 = base_ms + 5_000;
    let t3 = base_ms + 12_000;
    let t4 = base_ms + 20_000;
    vec![
        serde_json::json!({
            "timestamp": rfc3339(t0),
            "type": "session_meta",
            "payload": {
                "id": session_id,
                "cwd": cwd,
                "git": { "branch": "main" },
                "model": model
            }
        })
        .to_string(),
        serde_json::json!({
            "timestamp": rfc3339(t1),
            "type": "response_item",
            "payload": {
                "type": "message",
                "role": "user",
                "content": [{ "type": "input_text", "text": "SECRET_PROMPT_DO_NOT_PERSIST fix login bug" }]
            }
        })
        .to_string(),
        serde_json::json!({
            "timestamp": rfc3339(t2),
            "type": "response_item",
            "payload": {
                "type": "function_call",
                "name": "exec_command",
                "call_id": "call-1",
                "arguments": serde_json::json!({ "cmd": "cargo test --secret-token=SECRET_CMD_123" }).to_string()
            }
        })
        .to_string(),
        serde_json::json!({
            "timestamp": rfc3339(t3),
            "type": "response_item",
            "payload": {
                "type": "function_call_output",
                "call_id": "call-1",
                "output": "exit code 0\nok"
            }
        })
        .to_string(),
        serde_json::json!({
            "timestamp": rfc3339(t4),
            "type": "event_msg",
            "payload": {
                "type": "token_count",
                "info": {
                    "model": model,
                    "last_token_usage": {
                        "input_tokens": 1200,
                        "cached_input_tokens": 400,
                        "output_tokens": 300,
                        "reasoning_output_tokens": 50,
                        "total_tokens": 1500
                    },
                    "total_token_usage": {
                        "input_tokens": 1200,
                        "cached_input_tokens": 400,
                        "output_tokens": 300,
                        "reasoning_output_tokens": 50,
                        "total_tokens": 1500
                    }
                }
            }
        })
        .to_string(),
    ]
}

fn sample_claude_lines(base_ms: i64, session_id: &str, cwd: &str, model: &str) -> Vec<String> {
    vec![
        serde_json::json!({
            "type": "custom-title",
            "sessionId": session_id,
            "customTitle": "Refactor profiler",
            "cwd": cwd,
            "gitBranch": "feat/m1",
            "timestamp": rfc3339(base_ms)
        })
        .to_string(),
        serde_json::json!({
            "type": "user",
            "sessionId": session_id,
            "uuid": "u-1",
            "cwd": cwd,
            "timestamp": rfc3339(base_ms + 1_000),
            "message": { "role": "user", "content": "SECRET_CLAUDE_CHAT read foo.rs" }
        })
        .to_string(),
        serde_json::json!({
            "type": "assistant",
            "sessionId": session_id,
            "requestId": "req-1",
            "cwd": cwd,
            "timestamp": rfc3339(base_ms + 3_000),
            "message": {
                "id": "msg-1",
                "model": model,
                "usage": {
                    "input_tokens": 500,
                    "cache_read_input_tokens": 1000,
                    "cache_creation_input_tokens": 200,
                    "output_tokens": 150
                },
                "content": [
                    {
                        "type": "tool_use",
                        "id": "tu-1",
                        "name": "Read",
                        "input": { "file_path": "/repo/privacy-cockpit/src/app.rs" }
                    },
                    {
                        "type": "tool_use",
                        "id": "tu-2",
                        "name": "mcp__github__list_issues",
                        "input": {}
                    }
                ]
            }
        })
        .to_string(),
        // Duplicate assistant snapshot with same (requestId, message.id) must NOT double count tokens
        serde_json::json!({
            "type": "assistant",
            "sessionId": session_id,
            "requestId": "req-1",
            "cwd": cwd,
            "timestamp": rfc3339(base_ms + 3_500),
            "message": {
                "id": "msg-1",
                "model": model,
                "usage": {
                    "input_tokens": 500,
                    "cache_read_input_tokens": 1000,
                    "cache_creation_input_tokens": 200,
                    "output_tokens": 150
                },
                "content": []
            }
        })
        .to_string(),
        serde_json::json!({
            "type": "user",
            "sessionId": session_id,
            "uuid": "u-2",
            "cwd": cwd,
            "timestamp": rfc3339(base_ms + 4_000),
            "message": {
                "role": "user",
                "content": [
                    { "type": "tool_result", "tool_use_id": "tu-1", "is_error": false, "content": "SECRET_FILE_BODY" },
                    { "type": "tool_result", "tool_use_id": "tu-2", "is_error": true, "content": "rate limit" }
                ]
            }
        })
        .to_string(),
    ]
}

fn sample_agy_lines(base_ms: i64, model: &str) -> Vec<String> {
    vec![
        serde_json::json!({
            "type": "USER_INPUT",
            "step_index": 0,
            "created_at": rfc3339(base_ms),
            "content": "Check workspace docs/README.md SECRET_AGY_TEXT"
        })
        .to_string(),
        serde_json::json!({
            "type": "PLANNER_RESPONSE",
            "step_index": 1,
            "created_at": rfc3339(base_ms + 5_000),
            "model": model,
            "input_tokens": 800,
            "cache_read_tokens": 300,
            "output_tokens": 120,
            "tool_calls": [
                { "name": "read_file", "args": { "Path": "c:/Projects/songsong-clip-share/README.md" } }
            ]
        })
        .to_string(),
        serde_json::json!({
            "type": "GENERIC",
            "step_index": 2,
            "created_at": rfc3339(base_ms + 6_000),
            "exit_code": 0,
            "error": ""
        })
        .to_string(),
    ]
}

fn default_query(agent_id: &str, range_days: u32) -> ProfilingQueryRequest {
    ProfilingQueryRequest {
        agent_id: agent_id.to_string(),
        range_days,
        project: None,
        model: None,
    }
}

fn query_snapshot_fingerprint(
    conn: &Connection,
    db_path: &Path,
) -> (Option<u64>, Option<u64>, Option<u64>, Option<u64>, Option<u64>, Option<u64>, Option<u64>, Option<u64>) {
    let q = query_profiling_index(
        conn,
        db_path,
        &default_query("all", 30),
        false,
        false,
        true,
        None,
        None,
    )
    .unwrap();
    (
        q.current.sessions.value,
        q.current.prompts.value,
        q.current.total_tokens.value,
        q.current.tool_calls.value,
        q.current.tool_errors.value,
        q.current.tests_run.value,
        q.current.distinct_projects.value,
        q.current.project_switches.value,
    )
}

#[test]
fn test_idempotent_reindex() {
    let tmp = tempdir().unwrap();
    let db_path = tmp.path().join("profiling.sqlite");
    let mut conn = open_db(&db_path).unwrap();

    let now = Utc::now().timestamp_millis() - 3600_000;
    let codex_root = tmp.path().join(".codex");
    let codex_file = codex_root.join("sessions/2026/01/01/rollout-2026-01-01-aaaa1111.jsonl");
    write_text(
        &codex_file,
        &(sample_codex_lines(now, "aaaa1111", "c:/Projects/alpha", "gpt-5").join("\n") + "\n"),
    );

    let files = discover_codex_files_in_root(&codex_root);
    assert_eq!(files.len(), 1);
    index_codex_file(&mut conn, &files[0], ChunkBudget::oneshot(), &[], &ok_auth).unwrap();
    let fp1 = query_snapshot_fingerprint(&conn, &db_path);

    // Re-run indexing twice on the unchanged file.
    index_codex_file(&mut conn, &files[0], ChunkBudget::oneshot(), &[], &ok_auth).unwrap();
    index_codex_file(&mut conn, &files[0], ChunkBudget::oneshot(), &[], &ok_auth).unwrap();
    let fp2 = query_snapshot_fingerprint(&conn, &db_path);

    assert_eq!(fp1, fp2);
    assert_eq!(fp1.0, Some(1));
    assert_eq!(fp1.1, Some(1));
    assert_eq!(fp1.2, Some(1500));
    assert_eq!(fp1.3, Some(1));
    assert_eq!(fp1.5, Some(1));
}

#[test]
fn test_incremental_matches_full_rebuild() {
    let tmp = tempdir().unwrap();
    let base_ms = Utc::now().timestamp_millis() - 7200_000;
    let codex_root = tmp.path().join(".codex");
    let file_path = codex_root.join("sessions/2026/01/01/rollout-2026-01-01-inc1.jsonl");

    let lines = sample_codex_lines(base_ms, "inc1", "c:/Projects/alpha", "gpt-5");
    write_text(&file_path, &(lines[..3].join("\n") + "\n"));

    let db_inc_path = tmp.path().join("inc.sqlite");
    let mut db_inc = open_db(&db_inc_path).unwrap();
    let f1 = discover_codex_files_in_root(&codex_root);
    index_codex_file(&mut db_inc, &f1[0], ChunkBudget::oneshot(), &[], &ok_auth).unwrap();

    // Append remaining lines + a second token event.
    let mut f = fs::OpenOptions::new().append(true).open(&file_path).unwrap();
    writeln!(f, "{}", lines[3]).unwrap();
    writeln!(f, "{}", lines[4]).unwrap();
    writeln!(
        f,
        "{}",
        serde_json::json!({
            "timestamp": rfc3339(base_ms + 30_000),
            "type": "event_msg",
            "payload": {
                "type": "token_count",
                "info": {
                    "model": "gpt-5",
                    "last_token_usage": {
                        "input_tokens": 200,
                        "cached_input_tokens": 100,
                        "output_tokens": 80,
                        "total_tokens": 280
                    },
                    "total_token_usage": {
                        "input_tokens": 1400,
                        "cached_input_tokens": 500,
                        "output_tokens": 380,
                        "total_tokens": 1780
                    }
                }
            }
        })
    )
    .unwrap();
    drop(f);

    let f2 = discover_codex_files_in_root(&codex_root);
    index_codex_file(&mut db_inc, &f2[0], ChunkBudget::oneshot(), &[], &ok_auth).unwrap();

    let db_full_path = tmp.path().join("full.sqlite");
    let mut db_full = open_db(&db_full_path).unwrap();
    index_codex_file(&mut db_full, &f2[0], ChunkBudget::oneshot(), &[], &ok_auth).unwrap();

    let fp_inc = query_snapshot_fingerprint(&db_inc, &db_inc_path);
    let fp_full = query_snapshot_fingerprint(&db_full, &db_full_path);
    assert_eq!(fp_inc, fp_full);
    assert_eq!(fp_inc.2, Some(1780));
}

#[test]
fn test_chunked_matches_oneshot_and_zst_and_unterminated_line() {
    let tmp = tempdir().unwrap();
    let base_ms = Utc::now().timestamp_millis() - 5000_000;
    let codex_root = tmp.path().join(".codex");
    let zst_path = codex_root.join("archived_sessions/rollout-2026-01-01-zst1.jsonl.zst");

    let mut lines = sample_codex_lines(base_ms, "zst1", "c:/Projects/beta", "gpt-5");
    // Append an unterminated trailing line (simulate writer still flushing).
    let raw_with_partial = format!(
        "{}\n{{\"timestamp\":\"{}\",\"type\":\"event_msg\",\"pay",
        lines.drain(..).collect::<Vec<_>>().join("\n"),
        rfc3339(base_ms + 90_000)
    );
    write_zst(&zst_path, &raw_with_partial);

    let files = discover_codex_files_in_root(&codex_root);
    assert_eq!(files.len(), 1);
    assert!(files[0].compressed);

    // Verify .zst parses in one streaming pass (never re-decompresses) and ignores unterminated trailing line.
    let db_one_path = tmp.path().join("one.sqlite");
    let mut db_one = open_db(&db_one_path).unwrap();
    let done_zst = index_codex_file(&mut db_one, &files[0], ChunkBudget::oneshot(), &[], &ok_auth).unwrap();
    assert!(done_zst);

    // Also write the exact same content as plain .jsonl and verify tiny-budget multi-chunk == oneshot .zst.
    let plain_root = tmp.path().join(".codex_plain");
    let plain_path = plain_root.join("sessions/2026/01/01/rollout-2026-01-01-zst1.jsonl");
    write_text(&plain_path, &raw_with_partial);
    let plain_files = discover_codex_files_in_root(&plain_root);
    assert_eq!(plain_files.len(), 1);
    assert!(!plain_files[0].compressed);

    let db_chunk_path = tmp.path().join("chunk.sqlite");
    let mut db_chunk = open_db(&db_chunk_path).unwrap();
    let tiny_budget = ChunkBudget {
        max_bytes: 200,
        max_events: 1,
        max_time: Duration::from_secs(10),
    };
    let mut iterations = 0usize;
    loop {
        iterations += 1;
        assert!(iterations < 50, "chunked loop did not finish");
        if index_codex_file(&mut db_chunk, &plain_files[0], tiny_budget.clone(), &[], &ok_auth).unwrap() {
            break;
        }
    }
    assert!(iterations >= 2, "expected multiple chunks on plain jsonl");

    assert_eq!(
        query_snapshot_fingerprint(&db_one, &db_one_path),
        query_snapshot_fingerprint(&db_chunk, &db_chunk_path)
    );
}

#[test]
fn test_crash_recovery_resumes_without_duplicates_or_loss() {
    let tmp = tempdir().unwrap();
    let base_ms = Utc::now().timestamp_millis() - 5000_000;
    let claude_root = tmp.path().join(".claude");
    let path = claude_root.join("projects/alpha/sess-crash.jsonl");
    write_text(
        &path,
        &(sample_claude_lines(base_ms, "sess-crash", "c:/Projects/privacy-cockpit", "claude-sonnet-4-5")
            .join("\n")
            + "\n"),
    );
    let files = discover_claude_files_in_root(&claude_root);
    assert_eq!(files.len(), 1);

    let db_path = tmp.path().join("crash.sqlite");
    let mut conn = open_db(&db_path).unwrap();
    let tiny = ChunkBudget {
        max_bytes: 256,
        max_events: 1,
        max_time: Duration::from_secs(10),
    };

    // Process 2 chunks then "crash" (close connection and reopen).
    let done1 = index_claude_file(&mut conn, &files[0], tiny.clone(), &[], &ok_auth).unwrap();
    assert!(!done1);
    drop(conn);

    // Reopen and finish.
    let mut conn2 = open_db(&db_path).unwrap();
    let mut loops = 0usize;
    while !index_claude_file(&mut conn2, &files[0], tiny.clone(), &[], &ok_auth).unwrap() {
        loops += 1;
        assert!(loops < 50);
    }

    // Compare against fresh oneshot DB.
    let db_ref_path = tmp.path().join("ref.sqlite");
    let mut db_ref = open_db(&db_ref_path).unwrap();
    index_claude_file(&mut db_ref, &files[0], ChunkBudget::oneshot(), &[], &ok_auth).unwrap();

    let fp_crash = query_snapshot_fingerprint(&conn2, &db_path);
    let fp_ref = query_snapshot_fingerprint(&db_ref, &db_ref_path);
    assert_eq!(fp_crash, fp_ref);
    // Verify (requestId, message.id) duplicate was NOT double counted: 500+1000+200+150 = 1850
    assert_eq!(fp_crash.2, Some(1850));
    assert_eq!(fp_crash.3, Some(2));
    assert_eq!(fp_crash.4, Some(1));
}

#[test]
fn test_archive_migration_and_fork_dedup() {
    let tmp = tempdir().unwrap();
    let base_ms = Utc::now().timestamp_millis() - 5000_000;
    let codex_root = tmp.path().join(".codex");
    let tid = "11111111-2222-3333-4444-555555555555";
    let content = sample_codex_lines(base_ms, tid, "c:/Projects/alpha", "gpt-5").join("\n") + "\n";

    let live = codex_root.join(format!("sessions/2026/01/01/rollout-2026-01-01-{tid}.jsonl"));
    let archived = codex_root.join(format!("archived_sessions/rollout-2026-01-01-{tid}.jsonl.zst"));
    write_text(&live, &content);
    write_zst(&archived, &content);

    let deduped = discover_codex_files_in_root(&codex_root);
    assert_eq!(deduped.len(), 1, "live .jsonl and archived .zst for same thread must dedup");
    assert!(!deduped[0].compressed, "must prefer live .jsonl over archived .zst");

    // Also test explicit dedup_codex_candidates when archived is newer.
    let mut manual = vec![
        DiscoveredFile {
            file_key: format!("codex:{tid}"),
            agent_id: "codex",
            path: live.clone(),
            size: 100,
            mtime_ms: 1000,
            compressed: false,
        },
        DiscoveredFile {
            file_key: format!("codex:{tid}"),
            agent_id: "codex",
            path: archived.clone(),
            size: 50,
            mtime_ms: 2000,
            compressed: true,
        },
    ];
    manual = dedup_codex_candidates(manual);
    assert_eq!(manual.len(), 1);
    assert!(!manual[0].compressed);
}

#[test]
fn test_token_cache_backfill_and_metric_version_upgrade() {
    let tmp = tempdir().unwrap();
    let codex_db = tmp.path().join("codex_session_usage.sqlite");
    let src = Connection::open(&codex_db).unwrap();
    src.execute_batch(
        "CREATE TABLE session_usage_events (
            session_id TEXT, model TEXT, timestamp INTEGER,
            input_tokens INTEGER, cached_input_tokens INTEGER, output_tokens INTEGER
        );",
    )
    .unwrap();
    let ts_ms = Utc::now().timestamp_millis() - 3600_000;
    src.execute(
        "INSERT INTO session_usage_events VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params!["legacy-sess-1", "gpt-5", ts_ms / 1000, 1000_i64, 400_i64, 200_i64],
    )
    .unwrap();
    drop(src);

    let db_path = tmp.path().join("profiling.sqlite");
    let mut conn = open_db(&db_path).unwrap();
    let count = backfill_from_codex_usage_db(&mut conn, &codex_db, &[], &ok_auth).unwrap();
    assert_eq!(count, 1);

    let q = query_profiling_index(
        &conn,
        &db_path,
        &default_query("codex", 30),
        false,
        false,
        true,
        None,
        None,
    )
    .unwrap();
    assert_eq!(q.data_fidelity, DataFidelity::TokensBackfill);
    assert_eq!(q.current.total_tokens.value, Some(1200));

    // Simulate metric version upgrade: drop & recreate derived tables while preserving pause windows.
    record_consent_paused(&conn, ts_ms + 1000).unwrap();
    record_consent_resumed(&conn, ts_ms + 5000).unwrap();
    drop_derived_tables(&conn).unwrap();
    create_derived_tables(&conn).unwrap();
    set_state(&conn, "metric_version", &(METRIC_VERSION + 1).to_string()).unwrap();

    let windows = load_pause_windows(&conn).unwrap();
    assert_eq!(windows.len(), 1);
    assert!(is_ts_in_pause_window(ts_ms + 2000, &windows));
}

#[test]
fn test_multi_agent_project_model_range_reconciliation_and_180d_comparison() {
    let tmp = tempdir().unwrap();
    let db_path = tmp.path().join("multi.sqlite");
    let mut conn = open_db(&db_path).unwrap();
    let now = Utc::now().timestamp_millis();

    // Recent Codex (5d ago) on project alpha, model gpt-5
    let codex_root = tmp.path().join(".codex");
    let cf = codex_root.join("sessions/2026/01/01/rollout-2026-01-01-m1.jsonl");
    write_text(
        &cf,
        &(sample_codex_lines(now - 5 * 86_400_000, "m1", "c:/Projects/alpha", "gpt-5").join("\n") + "\n"),
    );
    for f in discover_codex_files_in_root(&codex_root) {
        index_codex_file(&mut conn, &f, ChunkBudget::oneshot(), &[], &ok_auth).unwrap();
    }

    // Recent Claude (10d ago) on project beta, model claude-sonnet-4-5
    let claude_root = tmp.path().join(".claude");
    let clf = claude_root.join("projects/beta/cl1.jsonl");
    write_text(
        &clf,
        &(sample_claude_lines(now - 10 * 86_400_000, "cl1", "c:/Projects/beta", "claude-sonnet-4-5")
            .join("\n")
            + "\n"),
    );
    for f in discover_claude_files_in_root(&claude_root) {
        index_claude_file(&mut conn, &f, ChunkBudget::oneshot(), &[], &ok_auth).unwrap();
    }

    // Prior 90d window (120d ago) Antigravity on project songsong-clip-share
    let ag_root = tmp.path().join(".gemini/antigravity");
    let af = ag_root.join("brain/ag1/.system_generated/logs/transcript.jsonl");
    write_text(&af, &(sample_agy_lines(now - 120 * 86_400_000, "gemini-2.5-pro").join("\n") + "\n"));
    for f in discover_antigravity_transcripts_in_root(&ag_root) {
        index_antigravity_file(&mut conn, &f, ChunkBudget::oneshot(), &[], &ok_auth).unwrap();
    }

    let q_all_30 = query_profiling_index(&conn, &db_path, &default_query("all", 30), false, false, true, None, None).unwrap();
    let q_codex_30 = query_profiling_index(&conn, &db_path, &default_query("codex", 30), false, false, true, None, None).unwrap();
    let q_claude_30 = query_profiling_index(&conn, &db_path, &default_query("claude_manager", 30), false, false, true, None, None).unwrap();
    assert_eq!(
        q_all_30.current.total_tokens.value.unwrap(),
        q_codex_30.current.total_tokens.value.unwrap() + q_claude_30.current.total_tokens.value.unwrap()
    );

    // Filter by project alpha -> only codex tokens (1500)
    let q_proj = query_profiling_index(
        &conn,
        &db_path,
        &ProfilingQueryRequest {
            agent_id: "all".into(),
            range_days: 30,
            project: Some("alpha".into()),
            model: None,
        },
        false,
        false,
        true,
        None,
        None,
    )
    .unwrap();
    assert_eq!(q_proj.current.total_tokens.value, Some(1500));

    // Filter by model claude-sonnet-4-5 -> only claude tokens (1850)
    let q_model = query_profiling_index(
        &conn,
        &db_path,
        &ProfilingQueryRequest {
            agent_id: "all".into(),
            range_days: 30,
            project: None,
            model: Some("claude-sonnet-4-5".into()),
        },
        false,
        false,
        true,
        None,
        None,
    )
    .unwrap();
    assert_eq!(q_model.current.total_tokens.value, Some(1850));

    // 90d query with earliest record only 120d ago MUST report previous_window_covered = false (no deterministic growth claim).
    let q_all_90_gap = query_profiling_index(&conn, &db_path, &default_query("all", 90), false, false, true, None, None).unwrap();
    assert!(!q_all_90_gap.growth.previous_window_covered);
    assert!(q_all_90_gap.growth.previous_coverage_gap_days > 0);
    assert_eq!(q_all_90_gap.growth.total_tokens.state, MetricValueState::MissingData);
    assert_eq!(q_all_90_gap.previous_daily_series.len(), 90);

    // Add a historical anchor record 185d ago so the full 180d history window is covered.
    let old_af = ag_root.join("brain/ag-old/.system_generated/logs/transcript.jsonl");
    write_text(
        &old_af,
        &(serde_json::json!({
            "type": "USER_INPUT",
            "step_index": 0,
            "created_at": rfc3339(now - 185 * 86_400_000),
            "content": "old anchor"
        })
        .to_string()
            + "\n"),
    );
    for f in discover_antigravity_transcripts_in_root(&ag_root) {
        if f.file_key.contains("ag-old") {
            index_antigravity_file(&mut conn, &f, ChunkBudget::oneshot(), &[], &ok_auth).unwrap();
        }
    }

    let q_all_90 = query_profiling_index(&conn, &db_path, &default_query("all", 90), false, false, true, None, None).unwrap();
    assert!(q_all_90.growth.previous_window_covered);
    assert_eq!(q_all_90.growth.previous_coverage_gap_days, 0);
    assert_eq!(q_all_90.previous_daily_series.len(), 90);
    assert_eq!(q_all_90.growth.total_tokens.previous, Some(1220.0));
}

#[test]
fn test_cross_hour_cross_midnight_parallel_spans_project_switches_and_diagnostics() {
    let tmp = tempdir().unwrap();
    let db_path = tmp.path().join("diag.sqlite");
    let mut conn = open_db(&db_path).unwrap();

    // Pick a deterministic local midnight within the last 3 days.
    let today = Local::now().date_naive() - ChronoDuration::days(2);
    let late = Local
        .from_local_datetime(&today.and_hms_opt(23, 50, 0).unwrap())
        .unwrap()
        .timestamp_millis();
    let early = Local
        .from_local_datetime(&(today + ChronoDuration::days(1)).and_hms_opt(0, 10, 0).unwrap())
        .unwrap()
        .timestamp_millis();

    // Session 1 (Codex): A -> B -> A -> B -> A (2 distinct projects, 4 switches)
    // + 4 consecutive failures (repeated_failure) + 4 reads within 5m (repeated_file_read)
    // + 1 bloated turn with low cache hit.
    let mut s1 = SessionParserState::new("diag-1".to_string(), DataFidelity::TokensAndBehavior);
    let mut d1 = ChunkDelta::default();
    let apply = |st: &mut SessionParserState, d: &mut ChunkDelta, ev: NormalizedEvent| {
        apply_event(st, d, ev, &[]);
    };

    for (i, proj) in ["proj-a", "proj-b", "proj-a", "proj-b", "proj-a"].iter().enumerate() {
        apply(
            &mut s1,
            &mut d1,
            NormalizedEvent::ProjectTouch {
                project: (*proj).to_string(),
                timestamp_ms: Some(late + i as i64 * 1000),
            },
        );
    }
    // Cross-midnight prompt & >15m idle gap split.
    apply(&mut s1, &mut d1, NormalizedEvent::UserPrompt { timestamp_ms: late, dedup_key: Some("p1".into()) });
    apply(&mut s1, &mut d1, NormalizedEvent::UserPrompt { timestamp_ms: early, dedup_key: Some("p2".into()) });

    for i in 0..4 {
        let ts = early + i * 20_000;
        apply(
            &mut s1,
            &mut d1,
            NormalizedEvent::ToolCall {
                timestamp_ms: ts,
                tool_name: "exec_command".into(),
                target_path_hash: None,
                target_basename: None,
                is_test_command: true,
                is_doc_target: false,
                dedup_key: Some(format!("fc-{i}")),
            },
        );
        apply(
            &mut s1,
            &mut d1,
            NormalizedEvent::ToolResult {
                timestamp_ms: ts + 1000,
                tool_name: "exec_command".into(),
                is_error: true,
                dedup_key: Some(format!("fr-{i}")),
            },
        );
    }
    for i in 0..4 {
        let ts = early + 120_000 + i * 30_000;
        apply(
            &mut s1,
            &mut d1,
            NormalizedEvent::ToolCall {
                timestamp_ms: ts,
                tool_name: "Read".into(),
                target_path_hash: Some(42),
                target_basename: Some("foo.rs".into()),
                is_test_command: false,
                is_doc_target: false,
                dedup_key: Some(format!("rd-{i}")),
            },
        );
    }
    // Bloated context (>= 26 turns with low cache hit rate and non-zero tokens).
    for i in 0..26 {
        apply(
            &mut s1,
            &mut d1,
            NormalizedEvent::AssistantTurn {
                timestamp_ms: early + 260_000 + i * 1_000,
                model: Some("gpt-5".into()),
                dedup_key: Some(format!("turn-{i}")),
            },
        );
    }
    apply(
        &mut s1,
        &mut d1,
        NormalizedEvent::TokenUsage {
            timestamp_ms: early + 300_000,
            model: "gpt-5".into(),
            input_tokens: 120_000,
            output_tokens: 1_000,
            thinking_tokens: 0,
            cache_read_tokens: 1_000,
            cache_write_tokens: 0,
            dedup_key: Some("tk-1".into()),
        },
    );
    let diags = build_diagnostics("codex:diag-1", &s1);
    commit_chunk_atomic(
        &mut conn,
        "codex:diag-1",
        "codex",
        "diag-1.jsonl",
        100,
        early + 300_000,
        false,
        100,
        10,
        "a",
        "complete",
        None,
        true,
        &s1,
        &d1,
        &ok_auth,
    )
    .unwrap();

    // Session 2 (Claude): overlaps Session 1 at `early..early+120_000`
    let mut s2 = SessionParserState::new("diag-2".to_string(), DataFidelity::TokensAndBehavior);
    let mut d2 = ChunkDelta::default();
    apply(&mut s2, &mut d2, NormalizedEvent::UserPrompt { timestamp_ms: early, dedup_key: Some("cp1".into()) });
    apply(&mut s2, &mut d2, NormalizedEvent::UserPrompt { timestamp_ms: early + 120_000, dedup_key: Some("cp2".into()) });
    commit_chunk_atomic(
        &mut conn,
        "claude:diag-2",
        "claude_manager",
        "diag-2.jsonl",
        50,
        early + 120_000,
        false,
        50,
        2,
        "b",
        "complete",
        None,
        true,
        &s2,
        &d2,
        &ok_auth,
    )
    .unwrap();

    let kinds: Vec<&str> = diags.iter().map(|d| d.kind.as_str()).collect();
    assert!(kinds.contains(&"repeated_failure"), "expected repeated_failure, got {:?}", kinds);
    assert!(kinds.contains(&"repeated_file_read"), "expected repeated_file_read, got {:?}", kinds);
    assert!(kinds.contains(&"bloated_context"), "expected bloated_context, got {:?}", kinds);

    let q = query_profiling_index(&conn, &db_path, &default_query("all", 7), false, false, true, None, None).unwrap();
    assert_eq!(q.current.distinct_projects.value, Some(2));
    assert_eq!(q.current.project_switches.value, Some(4));
    assert_eq!(q.current.max_concurrent_agents.value, Some(2));
    assert!(q.daily_series.len() >= 2, "expected cross-midnight buckets across 2 days");
    assert_eq!(q.hour_weekday_matrix.iter().filter(|c| c.hour == 23 || c.hour == 0).count() >= 2, true);
}

#[test]
fn test_metric_value_states_and_privacy_zero_pii() {
    let tmp = tempdir().unwrap();
    let db_path = tmp.path().join("privacy.sqlite");
    let mut conn = open_db(&db_path).unwrap();
    let now = Utc::now().timestamp_millis();

    // Pause window covering [now - 60_000, now - 10_000].
    record_consent_paused(&conn, now - 60_000).unwrap();
    record_consent_resumed(&conn, now - 10_000).unwrap();
    let windows = load_pause_windows(&conn).unwrap();

    let codex_root = tmp.path().join(".codex");
    let cf = codex_root.join("sessions/2026/01/01/rollout-2026-01-01-priv1.jsonl");
    // All sample_codex_lines span [now - 45_000, now - 25_000], strictly inside the pause window.
    let mut lines = sample_codex_lines(now - 45_000, "priv1", "c:/Projects/secret-proj", "gpt-5");
    // Post-resume user prompt + token event (outside the pause window).
    lines.push(
        serde_json::json!({
            "timestamp": rfc3339(now - 2_500),
            "type": "response_item",
            "payload": {
                "type": "message",
                "role": "user",
                "content": [{ "type": "input_text", "text": "post resume check" }]
            }
        })
        .to_string(),
    );
    lines.push(
        serde_json::json!({
            "timestamp": rfc3339(now - 2_000),
            "type": "event_msg",
            "payload": {
                "type": "token_count",
                "info": {
                    "model": "gpt-5",
                    "last_token_usage": {
                        "input_tokens": 50,
                        "cached_input_tokens": 0,
                        "output_tokens": 10,
                        "total_tokens": 60
                    }
                }
            }
        })
        .to_string(),
    );
    write_text(&cf, &(lines.join("\n") + "\n"));
    let files = discover_codex_files_in_root(&codex_root);

    // Mid-scan revocation MUST abort before commit.
    let revoked_err = index_codex_file(
        &mut conn,
        &files[0],
        ChunkBudget::oneshot(),
        &windows,
        &|| Err("统计授权已关闭".into()),
    );
    assert!(revoked_err.is_err());

    // Resumed scan skips paused window events (1500 tokens inside pause window), keeps post-resume (60 tokens, 1 prompt, 0 tool calls).
    index_codex_file(&mut conn, &files[0], ChunkBudget::oneshot(), &windows, &ok_auth).unwrap();
    let q = query_profiling_index(&conn, &db_path, &default_query("codex", 7), false, false, true, None, None).unwrap();
    assert_eq!(q.current.total_tokens.value, Some(60));
    assert_eq!(q.current.total_tokens.credibility, MetricCredibility::Measured);
    assert_eq!(q.current.estimated_usd.credibility, MetricCredibility::Estimated);
    assert_eq!(q.current.avg_tool_calls_per_prompt.credibility, MetricCredibility::Computed);
    assert_eq!(q.current.avg_tool_calls_per_prompt.state, MetricValueState::Zero);

    // Also index Claude & Antigravity sample logs to verify Zero-PII across all 3 primary adapters.
    let claude_root = tmp.path().join(".claude");
    let clf = claude_root.join("projects/alpha/priv-cl.jsonl");
    write_text(
        &clf,
        &(sample_claude_lines(now - 1_500, "priv-cl", "c:/Projects/secret-proj", "claude-sonnet-4-5")
            .join("\n")
            + "\n"),
    );
    for f in discover_claude_files_in_root(&claude_root) {
        index_claude_file(&mut conn, &f, ChunkBudget::oneshot(), &windows, &ok_auth).unwrap();
    }

    let ag_root = tmp.path().join(".gemini/antigravity");
    let af = ag_root.join("brain/priv-ag/.system_generated/logs/transcript.jsonl");
    write_text(
        &af,
        &(sample_agy_lines(now - 1_200, "gemini-2.5-pro").join("\n") + "\n"),
    );
    for f in discover_antigravity_transcripts_in_root(&ag_root) {
        index_antigravity_file(&mut conn, &f, ChunkBudget::oneshot(), &windows, &ok_auth).unwrap();
    }

    // Zero-PII check: raw prompt text, file bodies, and raw secret command token must NOT exist in SQLite file bytes.
    drop(conn);
    let raw_bytes = fs::read(&db_path).unwrap();
    let haystack = String::from_utf8_lossy(&raw_bytes);
    assert!(!haystack.contains("SECRET_PROMPT_DO_NOT_PERSIST"));
    assert!(!haystack.contains("SECRET_CMD_123"));
    assert!(!haystack.contains("SECRET_CLAUDE_CHAT"));
    assert!(!haystack.contains("SECRET_FILE_BODY"));
    assert!(!haystack.contains("SECRET_AGY_TEXT"));

    // Distinct states: empty agent -> MissingData; parse error status tracked.
    let mut conn2 = open_db(&db_path).unwrap();
    let bad = codex_root.join("sessions/2026/01/01/rollout-2026-01-01-bad.jsonl");
    write_text(&bad, "not-valid-json\n");
    let bad_df = DiscoveredFile {
        file_key: "codex:bad".into(),
        agent_id: "codex",
        path: bad,
        size: 15,
        mtime_ms: now,
        compressed: false,
    };
    let _ = index_codex_file_or_record_error(&mut conn2, &bad_df, ChunkBudget::oneshot(), &[], &ok_auth);
    let q_empty = query_profiling_index(&conn2, &db_path, &default_query("cursor", 7), false, false, true, None, None).unwrap();
    assert_eq!(q_empty.current.total_tokens.state, MetricValueState::MissingData);
    assert_eq!(q_empty.data_fidelity, DataFidelity::Empty);
}

#[test]
fn test_unterminated_line_recovery_on_append() {
    let tmp = tempdir().unwrap();
    let db_path = tmp.path().join("append_nl.sqlite");
    let mut conn = open_db(&db_path).unwrap();
    let now = Utc::now().timestamp_millis() - 60_000;

    let codex_root = tmp.path().join(".codex");
    let cf = codex_root.join("sessions/2026/01/01/rollout-2026-01-01-unterm.jsonl");
    let lines = sample_codex_lines(now, "unterm", "c:/Projects/alpha", "gpt-5");
    // Complete lines [0..4] + truncated half of line[4] (no trailing newline).
    let split_at = lines[4].len() / 2;
    let first_write = format!("{}\n{}", lines[..4].join("\n"), &lines[4][..split_at]);
    write_text(&cf, &first_write);

    let files1 = discover_codex_files_in_root(&codex_root);
    let done1 = index_codex_file(&mut conn, &files1[0], ChunkBudget::oneshot(), &[], &ok_auth).unwrap();
    assert!(done1, "must return true (yield) instead of spinning forever on unterminated line");
    let st1: String = conn
        .query_row("SELECT status FROM indexed_files WHERE file_key = ?1", [&files1[0].file_key], |r| r.get(0))
        .unwrap();
    assert_eq!(st1, "partial");

    // Append remainder of line[4] + newline + another complete token event.
    let mut f = fs::OpenOptions::new().append(true).open(&cf).unwrap();
    writeln!(f, "{}", &lines[4][split_at..]).unwrap();
    writeln!(
        f,
        "{}",
        serde_json::json!({
            "timestamp": rfc3339(now + 25_000),
            "type": "event_msg",
            "payload": {
                "type": "token_count",
                "info": {
                    "model": "gpt-5",
                    "last_token_usage": {
                        "input_tokens": 300,
                        "cached_input_tokens": 100,
                        "output_tokens": 100,
                        "total_tokens": 400
                    },
                    "total_token_usage": {
                        "input_tokens": 1500,
                        "cached_input_tokens": 500,
                        "output_tokens": 400,
                        "total_tokens": 1900
                    }
                }
            }
        })
    )
    .unwrap();
    drop(f);

    let files2 = discover_codex_files_in_root(&codex_root);
    let done2 = index_codex_file(&mut conn, &files2[0], ChunkBudget::oneshot(), &[], &ok_auth).unwrap();
    assert!(done2);
    let st2: String = conn
        .query_row("SELECT status FROM indexed_files WHERE file_key = ?1", [&files2[0].file_key], |r| r.get(0))
        .unwrap();
    assert_eq!(st2, "complete");

    let q = query_profiling_index(&conn, &db_path, &default_query("codex", 7), false, false, true, None, None).unwrap();
    assert_eq!(q.current.total_tokens.value, Some(1900));
    assert_eq!(q.current.prompts.value, Some(1));
    assert_eq!(q.current.tool_calls.value, Some(1));
}

#[test]
fn test_privacy_wal_and_error_redaction() {
    use antigravity_cockpit_tools_lib::profiling_index::schema::sanitize_title;
    use antigravity_cockpit_tools_lib::profiling_index::state_machine::record_parse_error;

    let dirty_title = "客户 alice@acme-corp.com postgres://admin:pw@10.20.30.40/prod sk-1234567890abcdef1234 C:\\Users\\bob\\secret.env";
    let clean = sanitize_title(dirty_title);
    for forbidden in ["alice@acme-corp.com", "postgres://", "pw@10.20.30.40", "sk-1234567890abcdef1234", "C:\\Users\\bob\\secret.env"] {
        assert!(!clean.contains(forbidden), "title leaked {forbidden}: {clean}");
    }

    let tmp = tempdir().unwrap();
    let db_path = tmp.path().join("wal_privacy.sqlite");
    let mut conn = open_db(&db_path).unwrap();
    let now = Utc::now().timestamp_millis() - 5_000;

    // Force WAL active content and test parse error redaction.
    let claude_root = tmp.path().join(".claude");
    let clf = claude_root.join("projects/priv/wal.jsonl");
    let mut lines = sample_claude_lines(now, "wal-s1", "c:/Projects/privacy-cockpit", "claude-sonnet-4-5");
    lines[0] = serde_json::json!({
        "type": "custom-title",
        "sessionId": "wal-s1",
        "customTitle": dirty_title,
        "cwd": "c:/Projects/privacy-cockpit",
        "timestamp": rfc3339(now)
    })
    .to_string();
    write_text(&clf, &(lines.join("\n") + "\n"));
    for f in discover_claude_files_in_root(&claude_root) {
        index_claude_file(&mut conn, &f, ChunkBudget::oneshot(), &[], &ok_auth).unwrap();
    }

    record_parse_error(
        &conn,
        "codex:err1",
        "codex",
        "C:\\Users\\bob\\.codex\\err.jsonl",
        10,
        now,
        false,
        "failed reading /Users/bob/secret.jsonl with postgres://user:pass@192.168.1.9/db",
    )
    .unwrap();
    let stored_err: String = conn
        .query_row("SELECT error_message FROM indexed_files WHERE file_key = 'codex:err1'", [], |r| r.get(0))
        .unwrap();
    assert!(!stored_err.contains("/Users/bob/secret.jsonl"));
    assert!(!stored_err.contains("postgres://user:pass"));
    assert!(!stored_err.contains("192.168.1.9"));

    // Scan main DB + WAL + SHM BEFORE closing/checkpointing!
    let forbidden_bytes = [
        "SECRET_CLAUDE_CHAT",
        "SECRET_FILE_BODY",
        "alice@acme-corp.com",
        "sk-1234567890abcdef1234",
        "postgres://admin:pw",
        "C:\\Users\\bob\\secret.env",
        "postgres://user:pass",
    ];
    for suffix in ["", "-wal", "-shm"] {
        let p = std::path::PathBuf::from(format!("{}{}", db_path.display(), suffix));
        if p.exists() {
            let bytes = fs::read(&p).unwrap();
            let text = String::from_utf8_lossy(&bytes);
            for pat in &forbidden_bytes {
                assert!(!text.contains(pat), "file {suffix} leaked {pat}");
            }
        }
    }

    drop(conn);
    let bytes_after = fs::read(&db_path).unwrap();
    let text_after = String::from_utf8_lossy(&bytes_after);
    for pat in &forbidden_bytes {
        assert!(!text_after.contains(pat), "post-close DB leaked {pat}");
    }
}

fn percentile_ms(samples: &mut [f64], p: f64) -> f64 {
    if samples.is_empty() {
        return 0.0;
    }
    samples.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let idx = ((samples.len() - 1) as f64 * p).round() as usize;
    samples[idx.min(samples.len() - 1)]
}

fn pick_stratified_10(mut files: Vec<DiscoveredFile>) -> Vec<DiscoveredFile> {
    if files.len() <= 10 {
        return files;
    }
    files.sort_by_key(|f| f.size);
    let n = files.len();
    let mut picked = Vec::with_capacity(10);
    // 3 small, 3 medium, 3 large, 1 compressed/special (or largest remaining)
    let mut idxs = vec![0, n / 12, n / 6, n / 3, n / 2, (2 * n) / 3, n - 4, n - 3, n - 2];
    idxs.sort();
    idxs.dedup();
    let mut used = std::collections::HashSet::new();
    for i in idxs {
        if i < n && used.insert(i) {
            picked.push(files[i].clone());
        }
    }
    if let Some((ci, _)) = files.iter().enumerate().find(|(i, f)| f.compressed && !used.contains(i)) {
        used.insert(ci);
        picked.push(files[ci].clone());
    }
    for (i, f) in files.iter().enumerate().rev() {
        if picked.len() >= 10 {
            break;
        }
        if used.insert(i) {
            picked.push(f.clone());
        }
    }
    picked
}

#[test]
#[ignore]
fn audit_30_real_sessions_ground_truth() {
    use std::io::{BufRead, BufReader};
    use serde_json::Value;

    let tmp = tempdir().unwrap();
    let db_path = tmp.path().join("audit30.sqlite");
    let mut conn = open_db(&db_path).unwrap();

    let codex_all = antigravity_cockpit_tools_lib::profiling_index::codex_adapter::discover_codex_files();
    let claude_all = antigravity_cockpit_tools_lib::profiling_index::claude_adapter::discover_claude_files();
    let agy_all = antigravity_cockpit_tools_lib::profiling_index::antigravity_adapter::discover_antigravity_transcripts();

    // 1. Audit Claude 90d breakdown first to explain token composition (cache_read vs input/output/cache_write).
    println!("=== Claude Full Token Composition Audit (all {} files) ===", claude_all.len());
    let mut cl_cutoff = Utc::now().timestamp_millis() - 90 * 86_400_000;
    cl_cutoff -= 0;
    for f in &claude_all {
        index_claude_file(&mut conn, f, ChunkBudget::oneshot(), &[], &ok_auth).unwrap();
    }
    {
        let mut stmt = conn
            .prepare(
                "SELECT s.file_key, s.input_tokens, s.cache_read_tokens, s.cache_write_tokens, s.output_tokens,
                        s.turns, s.tool_calls, s.started_at_ms, s.ended_at_ms
                 FROM profile_sessions s WHERE s.agent_id = 'claude_manager' ORDER BY (s.input_tokens+s.cache_read_tokens+s.cache_write_tokens+s.output_tokens) DESC LIMIT 12",
            )
            .unwrap();
        for row in stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, i64>(2)?,
                r.get::<_, i64>(3)?,
                r.get::<_, i64>(4)?,
                r.get::<_, i64>(5)?,
                r.get::<_, i64>(6)?,
                r.get::<_, Option<i64>>(8)?.unwrap_or(0),
            ))
        }).unwrap() {
            let (fk, inp, cr, cw, out, turns, tools, end_ms) = row.unwrap();
            let tot = inp + cr + cw + out;
            let cr_pct = if tot > 0 { cr as f64 / tot as f64 * 100.0 } else { 0.0 };
            let in_90 = if end_ms >= cl_cutoff { "90d" } else { "old" };
            println!("  [{in_90}] {fk:<48} tot={tot:>12} in={inp:>9} cr={cr:>11} ({cr_pct:>5.1}%) cw={cw:>9} out={out:>9} turns={turns:>5} tools={tools:>5}");
        }
    }

    // 2. Stratified 10 sessions per platform = 30 samples ground truth vs SQLite.
    let mut mismatches = Vec::new();
    let sample_codex = pick_stratified_10(codex_all);
    let sample_claude = pick_stratified_10(claude_all);
    let sample_agy = pick_stratified_10(agy_all);

    println!("\n=== 30-Session Ground-Truth Reconciliation (10 Codex + 10 Claude + 10 Antigravity) ===");
    for f in &sample_codex {
        index_codex_file_or_record_error(&mut conn, f, ChunkBudget::oneshot(), &[], &ok_auth).unwrap();
    }
    for f in &sample_agy {
        index_antigravity_file(&mut conn, f, ChunkBudget::oneshot(), &[], &ok_auth).unwrap();
    }

    // Claude independent reference check (10 samples)
    for f in &sample_claude {
        let mut seen_u = std::collections::HashSet::new();
        let (mut r_in, mut r_cr, mut r_cw, mut r_out, mut r_tools) = (0u64, 0u64, 0u64, 0u64, 0u64);
        let rdr = BufReader::new(fs::File::open(&f.path).unwrap());
        for line in rdr.lines().map_while(Result::ok) {
            let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
            if v.get("type").and_then(Value::as_str) == Some("assistant") {
                if let Some(m) = v.get("message") {
                    if let Some(u) = m.get("usage").filter(|u| u.is_object()) {
                        let req = v.get("requestId").and_then(Value::as_str).unwrap_or("");
                        let mid = m.get("id").and_then(Value::as_str).unwrap_or("");
                        let k = if !req.is_empty() || !mid.is_empty() {
                            format!("u:{req}:{mid}")
                        } else {
                            format!("u:{}", v.get("uuid").and_then(Value::as_str).unwrap_or(""))
                        };
                        if seen_u.insert(k) {
                            r_in += u.get("input_tokens").and_then(Value::as_u64).unwrap_or(0);
                            r_cr += u.get("cache_read_input_tokens").and_then(Value::as_u64).unwrap_or(0);
                            r_cw += u.get("cache_creation_input_tokens").and_then(Value::as_u64).unwrap_or(0);
                            r_out += u.get("output_tokens").and_then(Value::as_u64).unwrap_or(0);
                        }
                    }
                    if let Some(arr) = m.get("content").and_then(Value::as_array) {
                        r_tools += arr.iter().filter(|x| x.get("type").and_then(Value::as_str) == Some("tool_use")).count() as u64;
                    }
                }
            }
        }
        let (d_in, d_cr, d_cw, d_out, d_tools): (u64, u64, u64, u64, u64) = conn
            .query_row(
                "SELECT input_tokens, cache_read_tokens, cache_write_tokens, output_tokens, tool_calls FROM profile_sessions WHERE file_key = ?1",
                [&f.file_key],
                |r| Ok((r.get::<_, i64>(0)? as u64, r.get::<_, i64>(1)? as u64, r.get::<_, i64>(2)? as u64, r.get::<_, i64>(3)? as u64, r.get::<_, i64>(4)? as u64)),
            )
            .unwrap();
        let ok = (r_in + r_cr + r_cw + r_out) == (d_in + d_cr + d_cw + d_out) && r_tools == d_tools;
        println!("  claude  {:<42} size={:>6.1}MB ref_tok={:>11} db_tok={:>11} ref_tools={:>4} db_tools={:>4} {}",
            &f.file_key[..f.file_key.len().min(42)], f.size as f64 / 1e6,
            r_in + r_cr + r_cw + r_out, d_in + d_cr + d_cw + d_out, r_tools, d_tools,
            if ok { "OK" } else { "DIFF" });
        if !ok {
            mismatches.push(format!("claude {} tok={} vs {} tools={} vs {}", f.file_key, r_in + r_cr + r_cw + r_out, d_in + d_cr + d_cw + d_out, r_tools, d_tools));
        }
    }

    // Antigravity independent reference check (10 samples, dedup exact (type, step_index, created_at) replays)
    for f in &sample_agy {
        let mut seen_agy = std::collections::HashSet::new();
        let (mut r_tot, mut r_tools, mut r_prompts) = (0u64, 0u64, 0u64);
        let rdr = BufReader::new(fs::File::open(&f.path).unwrap());
        for line in rdr.lines().map_while(Result::ok) {
            let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
            let st = v.get("type").and_then(Value::as_str).unwrap_or("");
            let idx = v.get("step_index").and_then(Value::as_u64);
            let ts = v.get("created_at").or_else(|| v.get("timestamp")).and_then(Value::as_str).unwrap_or("");
            if let Some(i) = idx {
                if !seen_agy.insert(format!("{st}:{i}:{ts}")) {
                    continue;
                }
            }
            match st {
                "USER_INPUT" | "USER_MESSAGE" => r_prompts += 1,
                "PLANNER_RESPONSE" => {
                    r_tot += v.get("input_tokens").and_then(Value::as_u64).unwrap_or(0)
                        + v.get("cache_read_tokens").and_then(Value::as_u64).unwrap_or(0)
                        + v.get("output_tokens").and_then(Value::as_u64).unwrap_or(0);
                    if let Some(arr) = v.get("tool_calls").and_then(Value::as_array) {
                        r_tools += arr.len() as u64;
                    }
                }
                _ => {}
            }
        }
        let (d_tot, d_tools, d_prompts): (u64, u64, u64) = conn
            .query_row(
                "SELECT input_tokens+cache_read_tokens+cache_write_tokens+output_tokens+thinking_tokens, tool_calls, user_prompts FROM profile_sessions WHERE file_key = ?1",
                [&f.file_key],
                |r| Ok((r.get::<_, i64>(0)? as u64, r.get::<_, i64>(1)? as u64, r.get::<_, i64>(2)? as u64)),
            )
            .unwrap();
        let ok = r_tot == d_tot && r_tools == d_tools && r_prompts == d_prompts;
        println!("  agy     {:<42} size={:>6.1}MB ref_tok={:>11} db_tok={:>11} ref_tools={:>4} db_tools={:>4} ref_up={:>3} db_up={:>3} {}",
            &f.file_key[..f.file_key.len().min(42)], f.size as f64 / 1e6, r_tot, d_tot, r_tools, d_tools, r_prompts, d_prompts,
            if ok { "OK" } else { "DIFF" });
        if !ok {
            mismatches.push(format!("agy {} tok={} vs {} tools={} vs {} prompts={} vs {}", f.file_key, r_tot, d_tot, r_tools, d_tools, r_prompts, d_prompts));
        }
    }

    // Codex independent reference check (10 samples, plain + zst, tracking oversized >2MB lines and dup ordinals)
    for f in &sample_codex {
        let mut r_tok_events = 0u64;
        let mut r_tools = 0u64;
        let mut r_prompts = 0u64;
        let mut r_oversized_u = 0u64;
        let mut r_dup_ord = 0u64;
        let mut seen_ord = std::collections::HashSet::new();
        let reader_box: Box<dyn BufRead> = if f.compressed {
            let file = fs::File::open(&f.path).unwrap();
            Box::new(BufReader::new(zstd::stream::read::Decoder::new(file).unwrap()))
        } else {
            Box::new(BufReader::new(fs::File::open(&f.path).unwrap()))
        };
        for line in reader_box.lines().map_while(Result::ok) {
            let is_over = line.len() > 2 * 1024 * 1024;
            let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
            let t = v.get("type").and_then(Value::as_str).unwrap_or("");
            let p = v.get("payload").unwrap_or(&Value::Null);
            if t == "event_msg" && p.get("type").and_then(Value::as_str) == Some("token_count") {
                r_tok_events += 1;
            } else if t == "response_item" {
                match p.get("type").and_then(Value::as_str).unwrap_or("") {
                    "message" if p.get("role").and_then(Value::as_str) == Some("user") => {
                        if is_over { r_oversized_u += 1; }
                        if let Some(o) = v.get("ordinal").and_then(Value::as_u64) {
                            if !seen_ord.insert(o) { r_dup_ord += 1; continue; }
                        }
                        r_prompts += 1;
                    }
                    "function_call" | "custom_tool_call" => r_tools += 1,
                    _ => {}
                }
            }
        }
        let (d_tot, d_tools, d_prompts): (u64, u64, u64) = conn
            .query_row(
                "SELECT input_tokens+cache_read_tokens+cache_write_tokens+output_tokens+thinking_tokens, tool_calls, user_prompts FROM profile_sessions WHERE file_key = ?1",
                [&f.file_key],
                |r| Ok((r.get::<_, i64>(0)? as u64, r.get::<_, i64>(1)? as u64, r.get::<_, i64>(2)? as u64)),
            )
            .unwrap_or((0, 0, 0));
        let ok = r_tools == d_tools && r_prompts == d_prompts && (r_tok_events == 0 || d_tot > 0);
        println!("  codex   {:<42} size={:>6.1}MB zst={} db_tok={:>11} tok_ev={:>4} ref_tools={:>4} db_tools={:>4} ref_up={:>3} db_up={:>3} over2m_u={} dup_ord={} {}",
            &f.file_key[..f.file_key.len().min(42)], f.size as f64 / 1e6, f.compressed as u8, d_tot, r_tok_events, r_tools, d_tools, r_prompts, d_prompts,
            r_oversized_u, r_dup_ord,
            if ok { "OK" } else { "DIFF" });
        if !ok {
            mismatches.push(format!("codex {} tools={} vs {} prompts={} vs {} over2m_u={} dup_ord={} tok_ev={} db_tok={}", f.file_key, r_tools, d_tools, r_prompts, d_prompts, r_oversized_u, r_dup_ord, r_tok_events, d_tot));
        }
    }

    if !mismatches.is_empty() {
        println!("\nMismatches detected ({}):", mismatches.len());
        for m in &mismatches {
            println!("  - {m}");
        }
    }
    assert!(mismatches.is_empty(), "30-session audit had {} mismatches", mismatches.len());
}

#[test]
#[ignore]
fn bench_real_local_dirs() {
    let tmp = tempdir().unwrap();
    let db_path = tmp.path().join("bench_profiling.sqlite");
    let mut conn = open_db(&db_path).unwrap();

    let mut sys = System::new_all();
    let pid = Pid::from_u32(std::process::id());
    sys.refresh_processes(ProcessesToUpdate::Some(&[pid]), true);

    let mut files = Vec::new();
    files.extend(antigravity_cockpit_tools_lib::profiling_index::codex_adapter::discover_codex_files());
    files.extend(antigravity_cockpit_tools_lib::profiling_index::claude_adapter::discover_claude_files());
    files.extend(antigravity_cockpit_tools_lib::profiling_index::antigravity_adapter::discover_antigravity_transcripts());
    files.extend(discover_disk_agent_files());

    let now_ms = Utc::now().timestamp_millis();
    let hot_cutoff = now_ms - 7 * 86_400_000;
    files.sort_by(|a, b| b.mtime_ms.cmp(&a.mtime_ms));

    println!("=== M1 Real Local Directory Benchmark ===");
    println!("Discovered files total: {}", files.len());
    for ag in ["codex", "claude_manager", "antigravity"] {
        let count = files.iter().filter(|f| f.agent_id == ag).count();
        let mb: f64 = files
            .iter()
            .filter(|f| f.agent_id == ag)
            .map(|f| f.size as f64)
            .sum::<f64>()
            / 1_048_576.0;
        println!("  - {ag}: {count} files ({mb:.1} MB)");
    }

    let cold_start = Instant::now();
    let mut first_batch_reported = false;
    let mut hot_reported = false;
    let mut parsed_cold = 0usize;
    let mut errors_cold = 0usize;
    let mut peak_rss_bytes = 0u64;

    for f in &files {
        let r = match f.agent_id {
            "codex" => index_codex_file_or_record_error(&mut conn, f, ChunkBudget::oneshot(), &[], &ok_auth),
            "claude_manager" => index_claude_file(&mut conn, f, ChunkBudget::oneshot(), &[], &ok_auth),
            "antigravity" => index_antigravity_file(&mut conn, f, ChunkBudget::oneshot(), &[], &ok_auth),
            _ => index_disk_file(&mut conn, f, &[], &ok_auth),
        };
        if r.is_ok() {
            parsed_cold += 1;
        } else {
            errors_cold += 1;
        }
        if !first_batch_reported && parsed_cold == 5 {
            first_batch_reported = true;
            let q0 = query_profiling_index(&conn, &db_path, &default_query("all", 7), true, false, true, None, None).unwrap();
            println!(
                "First-batch (5 files + query) latency: {:.2}s | sessions={:?} tokens={:?}",
                cold_start.elapsed().as_secs_f64(),
                q0.current.sessions.value,
                q0.current.total_tokens.value
            );
        }
        if !hot_reported && f.mtime_ms < hot_cutoff {
            hot_reported = true;
            let hot_elapsed = cold_start.elapsed();
            println!("Phase-1 (7d hot window) latency: {:.2}s ({parsed_cold} files)", hot_elapsed.as_secs_f64());
        }
        if parsed_cold % 25 == 0 {
            sys.refresh_processes(ProcessesToUpdate::Some(&[pid]), true);
            if let Some(p) = sys.process(pid) {
                peak_rss_bytes = peak_rss_bytes.max(p.memory());
            }
        }
    }
    let cold_elapsed = cold_start.elapsed();
    sys.refresh_processes(ProcessesToUpdate::Some(&[pid]), true);
    if let Some(p) = sys.process(pid) {
        peak_rss_bytes = peak_rss_bytes.max(p.memory());
        println!("Process CPU usage (snapshot): {:.1}%", p.cpu_usage());
    }
    println!(
        "Full cold index: {:.2}s | parsed={parsed_cold} errors={errors_cold} | peak RSS={:.1} MB",
        cold_elapsed.as_secs_f64(),
        peak_rss_bytes as f64 / 1_048_576.0
    );

    // Warm incremental re-sync (should skip all unchanged files).
    let warm_start = Instant::now();
    for f in &files {
        let _ = match f.agent_id {
            "codex" => index_codex_file_or_record_error(&mut conn, f, ChunkBudget::oneshot(), &[], &ok_auth),
            "claude_manager" => index_claude_file(&mut conn, f, ChunkBudget::oneshot(), &[], &ok_auth),
            "antigravity" => index_antigravity_file(&mut conn, f, ChunkBudget::oneshot(), &[], &ok_auth),
            _ => index_disk_file(&mut conn, f, &[], &ok_auth),
        };
    }
    let warm_elapsed = warm_start.elapsed();
    println!("Warm re-sync latency: {:.2}ms", warm_elapsed.as_secs_f64() * 1000.0);

    // SQLite / WAL / SHM sizes pre- and post-checkpoint.
    let print_sizes = |label: &str| {
        let sz = |suffix: &str| fs::metadata(format!("{}{}", db_path.display(), suffix)).map(|m| m.len()).unwrap_or(0);
        let main_b = sz("");
        let wal_b = sz("-wal");
        let shm_b = sz("-shm");
        println!(
            "Storage ({label}): main={:.2} MB ({main_b} B) | wal={:.2} MB ({wal_b} B) | shm={:.2} MB ({shm_b} B) | total={:.2} MB",
            main_b as f64 / 1_048_576.0,
            wal_b as f64 / 1_048_576.0,
            shm_b as f64 / 1_048_576.0,
            (main_b + wal_b + shm_b) as f64 / 1_048_576.0
        );
    };
    print_sizes("pre-checkpoint");
    let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
    print_sizes("post-checkpoint");

    // 100-iteration P50 / P95 / P99 / Max query latency sweep.
    println!("\nQuery Latencies (100 iterations each):");
    for ag in ["all", "codex", "claude_manager", "antigravity"] {
        for days in [7u32, 30, 90] {
            let req = default_query(ag, days);
            let mut times = Vec::with_capacity(100);
            let mut last_q = None;
            for _ in 0..100 {
                let t0 = Instant::now();
                let q = query_profiling_index(&conn, &db_path, &req, false, false, true, None, None).unwrap();
                times.push(t0.elapsed().as_secs_f64() * 1000.0);
                last_q = Some(q);
            }
            let q = last_q.unwrap();
            let p50 = percentile_ms(&mut times, 0.50);
            let p95 = percentile_ms(&mut times, 0.95);
            let p99 = percentile_ms(&mut times, 0.99);
            let max = *times.last().unwrap_or(&0.0);
            println!(
                "  agent={ag:<14} range={days:>2}d | P50={p50:>5.2}ms P95={p95:>5.2}ms P99={p99:>5.2}ms Max={max:>5.2}ms | sessions={:?} tokens={:?} tools={:?}",
                q.current.sessions.value,
                q.current.total_tokens.value,
                q.current.tool_calls.value
            );
        }
    }

    // Concurrent WAL writer + reader query latency test.
    let writer_path = db_path.clone();
    let stop = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let stop_w = stop.clone();
    let writer = std::thread::spawn(move || {
        if let Ok(wconn) = open_db(&writer_path) {
            let mut i = 0u64;
            while !stop_w.load(std::sync::atomic::Ordering::Relaxed) {
                let _ = set_state(&wconn, "bench_heartbeat", &i.to_string());
                i += 1;
                std::thread::sleep(Duration::from_millis(5));
            }
        }
    });
    let mut c_times = Vec::with_capacity(60);
    let req_all_90 = default_query("all", 90);
    for _ in 0..60 {
        let t0 = Instant::now();
        let _ = query_profiling_index(&conn, &db_path, &req_all_90, true, false, true, None, None).unwrap();
        c_times.push(t0.elapsed().as_secs_f64() * 1000.0);
    }
    stop.store(true, std::sync::atomic::Ordering::Relaxed);
    let _ = writer.join();
    println!(
        "\nConcurrent WAL write+read (all, 90d, 60 iters): P50={:.2}ms P95={:.2}ms Max={:.2}ms",
        percentile_ms(&mut c_times, 0.50),
        percentile_ms(&mut c_times, 0.95),
        *c_times.last().unwrap_or(&0.0)
    );

    let status = build_index_status(&conn, &db_path, false, false, true, None, None).unwrap();
    println!("\nCoverage Matrix:");
    for a in status.agents {
        println!(
            "  {:<16} files={}/{} fidelity={:?} earliest_ms={} failed={}",
            a.agent_id, a.indexed_files, a.total_files, a.data_fidelity, a.earliest_event_ms.unwrap_or(0), a.failed_files
        );
    }
}

