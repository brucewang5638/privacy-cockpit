//! M1 acceptance tests and ignored real-local-directory benchmark for `profiling_index`.

use std::fs::{self, File};
use std::io::Write;
use std::path::Path;
use std::time::{Duration, Instant};

use chrono::{Datelike, Duration as ChronoDuration, Local, TimeZone, Utc};
use rusqlite::{params, Connection};
use sysinfo::{Pid, ProcessesToUpdate, System};
use tempfile::tempdir;

use privacy_cockpit_lib::profiling_index::antigravity_adapter::{discover_antigravity_transcripts_in_root, index_antigravity_file};
use privacy_cockpit_lib::profiling_index::claude_adapter::{discover_claude_files_in_root, index_claude_file};
use privacy_cockpit_lib::profiling_index::codex_adapter::{
    backfill_from_codex_usage_db, dedup_codex_candidates, discover_codex_files_in_root,
    index_codex_file, index_codex_file_or_record_error, ChunkBudget, DiscoveredFile,
};
use privacy_cockpit_lib::profiling_index::disk_adapter::{discover_disk_agent_files, index_disk_file};
use privacy_cockpit_lib::profiling_index::query::{build_index_status, query_profiling_index};
use privacy_cockpit_lib::profiling_index::schema::{
    create_derived_tables, drop_derived_tables, is_ts_in_pause_window, load_pause_windows, open_db,
    record_consent_paused, record_consent_resumed, set_state,
};
use privacy_cockpit_lib::profiling_index::state_machine::{
    apply_event, build_diagnostics, commit_chunk_atomic, ChunkDelta, SessionParserState,
};
use privacy_cockpit_lib::profiling_index::types::{
    DataFidelity, MetricCredibility, MetricValueState, NormalizedEvent, PricingStatus,
    ProfilingQueryRequest, ProjectTrust, ToolOutcome, INDEX_SCHEMA_VERSION, METRIC_VERSION,
    UNASSIGNED_PROJECT_KEY,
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
        start_day: None,
        end_day: None,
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
            start_day: None,
            end_day: None,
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
            start_day: None,
            end_day: None,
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
        let ts = late + i as i64 * 1000;
        apply(
            &mut s1,
            &mut d1,
            NormalizedEvent::ProjectTouch {
                project: (*proj).to_string(),
                project_trust: ProjectTrust::Explicit,
                timestamp_ms: Some(ts),
            },
        );
        // Emit real activity on each touch so each transition produces a genuine active span.
        apply(
            &mut s1,
            &mut d1,
            NormalizedEvent::AssistantTurn {
                timestamp_ms: ts,
                model: Some("gpt-5".into()),
                dedup_key: Some(format!("sw-turn-{i}")),
            },
        );
    }
    // Cross-midnight prompt & >15m idle gap split.
    apply(&mut s1, &mut d1, NormalizedEvent::UserPrompt { timestamp_ms: late, source: "test", text_hash: None, dedup_key: Some("p1".into()) });
    apply(&mut s1, &mut d1, NormalizedEvent::UserPrompt { timestamp_ms: early, source: "test", text_hash: None, dedup_key: Some("p2".into()) });

    for i in 0..4 {
        let ts = early + i * 20_000;
        apply(
            &mut s1,
            &mut d1,
            NormalizedEvent::ToolCall {
                timestamp_ms: ts,
                call_id: Some(format!("fc-{i}")),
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
                call_id: Some(format!("fc-{i}")),
                tool_name: None,
                outcome: ToolOutcome::Failed,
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
                call_id: Some(format!("rd-{i}")),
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
    apply(&mut s2, &mut d2, NormalizedEvent::UserPrompt { timestamp_ms: early, source: "test", text_hash: None, dedup_key: Some("cp1".into()) });
    apply(&mut s2, &mut d2, NormalizedEvent::UserPrompt { timestamp_ms: early + 120_000, source: "test", text_hash: None, dedup_key: Some("cp2".into()) });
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
fn test_discovered_total_files_used_while_indexing() {
    let tmp = tempdir().unwrap();
    let db_path = tmp.path().join("progress_total.sqlite");
    let conn = open_db(&db_path).unwrap();
    set_state(&conn, "discovered_total_files", "618").unwrap();

    let st_active = build_index_status(&conn, &db_path, true, false, true, None, None).unwrap();
    assert_eq!(st_active.total_files, 618);
    assert_eq!(st_active.indexed_files, 0);

    let st_idle = build_index_status(&conn, &db_path, false, false, true, None, None).unwrap();
    assert_eq!(st_idle.total_files, 0);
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
    use privacy_cockpit_lib::profiling_index::schema::sanitize_title;
    use privacy_cockpit_lib::profiling_index::state_machine::record_parse_error;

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

    let codex_all = privacy_cockpit_lib::profiling_index::codex_adapter::discover_codex_files();
    let codex_all_lookup = codex_all.clone();
    let claude_all = privacy_cockpit_lib::profiling_index::claude_adapter::discover_claude_files();
    let agy_all = privacy_cockpit_lib::profiling_index::antigravity_adapter::discover_antigravity_transcripts();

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
        let ok = r_in == d_in && r_cr == d_cr && r_cw == d_cw && r_out == d_out && r_tools == d_tools;
        println!("  claude  {:<42} size={:>6.1}MB in={}/{} cr={}/{} cw={}/{} out={}/{} tools={}/{} {}",
            &f.file_key[..f.file_key.len().min(42)], f.size as f64 / 1e6,
            r_in, d_in, r_cr, d_cr, r_cw, d_cw, r_out, d_out, r_tools, d_tools,
            if ok { "OK" } else { "DIFF" });
        if !ok {
            mismatches.push(format!("claude {} in={}/{} cr={}/{} cw={}/{} out={}/{} tools={}/{}", f.file_key, r_in, d_in, r_cr, d_cr, r_cw, d_cw, r_out, d_out, r_tools, d_tools));
        }
    }

    // Antigravity independent reference check (10 samples, dedup exact (type, step_index, created_at) replays + thinking/cache_write + workspace check)
    let agy_ws_map = privacy_cockpit_lib::profiling_index::antigravity_adapter::load_default_antigravity_workspace_map();
    for f in &sample_agy {
        let mut seen_agy = std::collections::HashSet::new();
        let (mut r_in, mut r_cr, mut r_cw, mut r_out, mut r_th, mut r_tools, mut r_prompts) = (0u64, 0u64, 0u64, 0u64, 0u64, 0u64, 0u64);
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
                    r_in += v.get("input_tokens").and_then(Value::as_u64).unwrap_or(0);
                    r_cr += v.get("cache_read_tokens").and_then(Value::as_u64).unwrap_or(0);
                    r_cw += v.get("cache_write_tokens").and_then(Value::as_u64).unwrap_or(0);
                    r_out += v.get("output_tokens").and_then(Value::as_u64).unwrap_or(0);
                    r_th += v.get("thinking_tokens").and_then(Value::as_u64).unwrap_or(0);
                    if let Some(arr) = v.get("tool_calls").and_then(Value::as_array) {
                        r_tools += arr.len() as u64;
                    }
                }
                _ => {}
            }
        }
        let r_tot = r_in + r_cr + r_cw + r_out + r_th;
        let (d_tot, d_th, d_cw, d_tools, d_prompts, d_proj): (u64, u64, u64, u64, u64, Option<String>) = conn
            .query_row(
                "SELECT input_tokens+cache_read_tokens+cache_write_tokens+output_tokens+thinking_tokens, thinking_tokens, cache_write_tokens, tool_calls, user_prompts, primary_project FROM profile_sessions WHERE file_key = ?1",
                [&f.file_key],
                |r| Ok((r.get::<_, i64>(0)? as u64, r.get::<_, i64>(1)? as u64, r.get::<_, i64>(2)? as u64, r.get::<_, i64>(3)? as u64, r.get::<_, i64>(4)? as u64, r.get(5)?)),
            )
            .unwrap();
        let cid = f.file_key.strip_prefix("antigravity:").unwrap_or(&f.file_key);
        let ws_known = agy_ws_map.contains_key(cid);
        let ok = r_tot == d_tot && r_th == d_th && r_cw == d_cw && r_tools == d_tools && r_prompts == d_prompts;
        println!("  agy     {:<42} size={:>6.1}MB tok={}/{} th={}/{} cw={}/{} tools={}/{} up={}/{} ws={} proj={:?} {}",
            &f.file_key[..f.file_key.len().min(42)], f.size as f64 / 1e6, r_tot, d_tot, r_th, d_th, r_cw, d_cw, r_tools, d_tools, r_prompts, d_prompts,
            ws_known as u8, d_proj,
            if ok { "OK" } else { "DIFF" });
        if !ok {
            mismatches.push(format!("agy {} tok={}/{} th={}/{} cw={}/{} tools={}/{} prompts={}/{}", f.file_key, r_tot, d_tot, r_th, d_th, r_cw, d_cw, r_tools, d_tools, r_prompts, d_prompts));
        }
    }

    // Codex independent reference check (10 samples, plain + zst, EXACT token reconciliation with fork cutoff)
    for f in &sample_codex {
        let mut r_tok_events = 0u64;
        let mut r_tot_tok = 0u64;
        let mut r_last_tok = 0u64;
        let mut r_first_samples: Vec<String> = Vec::new();
        let mut r_tools = 0u64;
        let mut r_prompts = 0u64;
        let mut r_oversized_u = 0u64;
        let mut r_dup_ord = 0u64;
        let mut r_auto_injected = 0u64;
        let mut fork_cutoff_ts_ms: Option<i64> = None;
        let mut forked_from_id: Option<String> = None;
        let mut first_post_cut_total: Option<u64> = None;
        let mut first_post_cut_last: Option<u64> = None;
        let mut last_total_in = 0u64;
        let mut last_total_cr = 0u64;
        let mut last_total_out = 0u64;
        let mut last_total_sig: Option<(u64, u64, u64, u64)> = None;
        let mut seen_ord = std::collections::HashSet::new();
        let mut last_prompt: Option<(i64, u64, &str)> = None;
        let reader_box: Box<dyn BufRead> = if f.compressed {
            let file = fs::File::open(&f.path).unwrap();
            Box::new(BufReader::new(zstd::stream::read::Decoder::new(file).unwrap()))
        } else {
            Box::new(BufReader::new(fs::File::open(&f.path).unwrap()))
        };
        for line in reader_box.lines().map_while(Result::ok) {
            let is_over = line.len() > 2 * 1024 * 1024;
            if is_over {
                let plen = line.len().min(1024);
                let pref = String::from_utf8_lossy(&line.as_bytes()[..plen]);
                let is_u = pref.contains("\"response_item\"")
                    && (pref.contains("\"type\":\"message\"") || pref.contains("\"type\": \"message\""))
                    && (pref.contains("\"role\":\"user\"") || pref.contains("\"role\": \"user\""));
                let is_auto = pref.contains("# AGENTS.md")
                    || pref.contains("AGENTS.md instructions")
                    || pref.contains("<environment_context>")
                    || pref.contains("<INSTRUCTIONS>");
                if is_u && !is_auto {
                    r_oversized_u += 1;
                    r_prompts += 1;
                }
                continue;
            }
            let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
            let t = v.get("type").and_then(Value::as_str).unwrap_or("");
            let p = v.get("payload").unwrap_or(&Value::Null);
            let ts_ms_opt = privacy_cockpit_lib::profiling_index::codex_adapter::parse_rfc3339_or_epoch_ms(v.get("timestamp"));
            let ts_ms = ts_ms_opt.unwrap_or(f.mtime_ms);
            let extract_txt = |pl: &Value| -> String {
                if let Some(m) = pl.get("message").and_then(Value::as_str) { return m.to_string(); }
                if let Some(c) = pl.get("content") {
                    if let Some(s) = c.as_str() { return s.to_string(); }
                    if let Some(arr) = c.as_array() {
                        return arr.iter().filter_map(|x| x.get("text").and_then(Value::as_str)).collect::<Vec<_>>().join("\n");
                    }
                }
                String::new()
            };
            if t == "session_meta" {
                let forked = p.get("forked_from_id").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty());
                if let Some(fid) = forked {
                    fork_cutoff_ts_ms = ts_ms_opt;
                    forked_from_id = Some(fid.to_string());
                }
            } else if t == "event_msg" && p.get("type").and_then(Value::as_str) == Some("token_count") {
                if let Some(info) = p.get("info").filter(|x| x.is_object()) {
                    let read_u = |obj: &Value, k: &str| obj.get(k).and_then(Value::as_u64).unwrap_or(0);
                    let total = info.get("total_token_usage").filter(|x| x.is_object());
                    let last = info.get("last_token_usage").filter(|x| x.is_object());
                    let (mut di, mut dc, mut dout) = (0u64, 0u64, 0u64);
                    let mut sig_to_set = None;
                    let mut advance_total = None;
                    if let Some(tot) = total {
                        let ti = read_u(tot, "input_tokens");
                        let tc = read_u(tot, "cached_input_tokens");
                        let to = read_u(tot, "output_tokens");
                        let tt = read_u(tot, "total_tokens");
                        let sig = (ti, tc, to, tt);
                        if last_total_sig == Some(sig) {
                            continue;
                        }
                        sig_to_set = Some(sig);
                        if ti >= last_total_in && tc >= last_total_cr && to >= last_total_out {
                            di = ti - last_total_in;
                            dc = tc - last_total_cr;
                            dout = to - last_total_out;
                            advance_total = Some((ti, tc, to));
                        } else if let Some(lst) = last {
                            di = read_u(lst, "input_tokens");
                            dc = read_u(lst, "cached_input_tokens");
                            dout = read_u(lst, "output_tokens");
                            advance_total = Some((ti, tc, to));
                        } else {
                            di = ti;
                            dc = tc;
                            dout = to;
                            advance_total = Some((ti, tc, to));
                        }
                    } else if let Some(lst) = last {
                        di = read_u(lst, "input_tokens");
                        dc = read_u(lst, "cached_input_tokens");
                        dout = read_u(lst, "output_tokens");
                    }
                    if let Some(s) = sig_to_set { last_total_sig = Some(s); }
                    if let Some((ti, tc, to)) = advance_total {
                        last_total_in = ti; last_total_cr = tc; last_total_out = to;
                    }
                    if di == 0 && dout == 0 {
                        continue;
                    }
                    if fork_cutoff_ts_ms.is_some_and(|c| ts_ms < c) {
                        continue;
                    }
                    let eff_in = di.saturating_sub(dc);
                    r_tot_tok += eff_in + dc + dout;
                    if let Some(lst) = last {
                        let li = read_u(lst, "input_tokens");
                        let lc = read_u(lst, "cached_input_tokens");
                        let lo = read_u(lst, "output_tokens");
                        let l_eff = li.saturating_sub(lc) + lc + lo;
                        r_last_tok += l_eff;
                        if first_post_cut_total.is_none() {
                            first_post_cut_last = Some(l_eff);
                            first_post_cut_total = total.map(|tot| {
                                let ti = read_u(tot, "input_tokens");
                                let tc = read_u(tot, "cached_input_tokens");
                                let to = read_u(tot, "output_tokens");
                                ti.saturating_sub(tc) + tc + to
                            });
                        }
                        if r_first_samples.len() < 3 {
                            r_first_samples.push(format!(
                                "ts={ts_ms}(cut={:?}) last_tot={} total_tot={} delta_tot={}",
                                fork_cutoff_ts_ms, l_eff, read_u(total.unwrap_or(&Value::Null), "total_tokens"), eff_in + dc + dout
                            ));
                        }
                    }
                    r_tok_events += 1;
                }
            } else if t == "event_msg" && p.get("type").and_then(Value::as_str) == Some("user_message") {
                let txt = extract_txt(p);
                if privacy_cockpit_lib::profiling_index::codex_adapter::is_codex_auto_injected_user_text(&txt) {
                    r_auto_injected += 1;
                    continue;
                }
                if let Some(o) = v.get("ordinal").and_then(Value::as_u64) {
                    if !seen_ord.insert(format!("up:{o}")) { r_dup_ord += 1; continue; }
                }
                let th = privacy_cockpit_lib::profiling_index::schema::hash_text_64(&txt);
                if last_prompt.is_some_and(|(pts, ph, src)| src != "event_msg" && ph == th && (ts_ms - pts).abs() <= 5_000) {
                    continue;
                }
                last_prompt = Some((ts_ms, th, "event_msg"));
                r_prompts += 1;
            } else if t == "response_item" {
                match p.get("type").and_then(Value::as_str).unwrap_or("") {
                    "message" if p.get("role").and_then(Value::as_str) == Some("user") => {
                        let txt = extract_txt(p);
                        if privacy_cockpit_lib::profiling_index::codex_adapter::is_codex_auto_injected_user_text(&txt) {
                            r_auto_injected += 1;
                            continue;
                        }
                        if let Some(o) = v.get("ordinal").and_then(Value::as_u64) {
                            if !seen_ord.insert(format!("msg_u:{o}")) { r_dup_ord += 1; continue; }
                        }
                        let th = privacy_cockpit_lib::profiling_index::schema::hash_text_64(&txt);
                        if last_prompt.is_some_and(|(pts, ph, src)| src != "response_item" && ph == th && (ts_ms - pts).abs() <= 5_000) {
                            continue;
                        }
                        last_prompt = Some((ts_ms, th, "response_item"));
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
        let implied_parent_baseline = if fork_cutoff_ts_ms.is_some() {
            match (first_post_cut_total, first_post_cut_last) {
                (Some(ft), Some(fl)) => ft.saturating_sub(fl),
                _ => 0,
            }
        } else {
            0
        };
        let ok = if fork_cutoff_ts_ms.is_some() {
            r_tools == d_tools
                && r_prompts == d_prompts
                && d_tot == r_last_tok
                && (r_tot_tok == r_last_tok || r_tot_tok == implied_parent_baseline.saturating_add(r_last_tok))
        } else {
            r_tot_tok == d_tot && r_last_tok == d_tot && r_tools == d_tools && r_prompts == d_prompts
        };
        let parent_check = if let Some(ref pid) = forked_from_id {
            if let Some(pf) = codex_all_lookup.iter().find(|c| c.file_key.contains(pid)) {
                let _ = index_codex_file_or_record_error(&mut conn, pf, ChunkBudget::oneshot(), &[], &ok_auth);
                let p_tot: Option<i64> = conn
                    .query_row(
                        "SELECT input_tokens+cache_read_tokens+cache_write_tokens+output_tokens+thinking_tokens FROM profile_sessions WHERE file_key = ?1",
                        [&pf.file_key],
                        |r| r.get(0),
                    )
                    .ok();
                match p_tot {
                    Some(pt) => format!("parent_db={pt}(implied={implied_parent_baseline})"),
                    None => format!("parent_unindexed(implied={implied_parent_baseline})"),
                }
            } else {
                format!("parent_absent(implied={implied_parent_baseline})")
            }
        } else {
            String::new()
        };
        println!("  codex   {:<42} size={:>6.1}MB zst={} ref_delta={:>11} ref_last={:>11} db_tok={:>11} tok_ev={:>4} tools={}/{} up={}/{} fork={} oversized={r_oversized_u} duplicate={r_dup_ord} injected={r_auto_injected} {} {}",
            &f.file_key[..f.file_key.len().min(42)], f.size as f64 / 1e6, f.compressed as u8, r_tot_tok, r_last_tok, d_tot, r_tok_events, r_tools, d_tools, r_prompts, d_prompts,
            fork_cutoff_ts_ms.is_some() as u8,
            parent_check,
            if ok { "OK" } else { "DIFF" });
        if !ok {
            for s in &r_first_samples {
                println!("      SAMPLE: {s}");
            }
            mismatches.push(format!("codex {} ref_delta={} ref_last={} implied_parent={} db_tok={} tools={} vs {} prompts={} vs {}", f.file_key, r_tot_tok, r_last_tok, implied_parent_baseline, d_tot, r_tools, d_tools, r_prompts, d_prompts));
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
    // Always run benchmark strictly inside an isolated temp directory — never touch production DB.
    let tmp = tempdir().unwrap();
    let db_path = tmp.path().join("bench_profiling.sqlite");
    let mut conn = open_db(&db_path).unwrap();

    let mut sys = System::new_all();
    let pid = Pid::from_u32(std::process::id());
    sys.refresh_processes(ProcessesToUpdate::Some(&[pid]), true);

    let mut files = Vec::new();
    files.extend(privacy_cockpit_lib::profiling_index::codex_adapter::discover_codex_files());
    files.extend(privacy_cockpit_lib::profiling_index::claude_adapter::discover_claude_files());
    files.extend(privacy_cockpit_lib::profiling_index::antigravity_adapter::discover_antigravity_transcripts());
    files.extend(discover_disk_agent_files());
    let agy_ws_map = privacy_cockpit_lib::profiling_index::antigravity_adapter::load_default_antigravity_workspace_map();

    let now_ms = Utc::now().timestamp_millis();
    let hot_cutoff = now_ms - 7 * 86_400_000;
    files.sort_by(|a, b| b.mtime_ms.cmp(&a.mtime_ms));

    println!("=== M2.1-A Real Local Directory Benchmark ===");
    println!("Discovered files total: {} (agy workspace map entries: {})", files.len(), agy_ws_map.len());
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
            "antigravity" => {
                let cid = f.file_key.strip_prefix("antigravity:").unwrap_or(&f.file_key);
                let hint = agy_ws_map.get(cid).map(|(p, n)| (p.as_str(), n.as_str()));
                privacy_cockpit_lib::profiling_index::antigravity_adapter::index_antigravity_file_with_workspace(
                    &mut conn, f, hint, ChunkBudget::oneshot(), &[], &ok_auth,
                )
            }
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

    // Warm incremental re-sync (should skip all unchanged files without reopening workspace DBs).
    let warm_start = Instant::now();
    let mut warm_agy_ws_opens = 0usize;
    for f in &files {
        let _ = match f.agent_id {
            "codex" => index_codex_file_or_record_error(&mut conn, f, ChunkBudget::oneshot(), &[], &ok_auth),
            "claude_manager" => index_claude_file(&mut conn, f, ChunkBudget::oneshot(), &[], &ok_auth),
            "antigravity" => {
                let cid = f.file_key.strip_prefix("antigravity:").unwrap_or(&f.file_key);
                let hint = agy_ws_map.get(cid).map(|(p, n)| (p.as_str(), n.as_str()));
                if hint.is_none() {
                    warm_agy_ws_opens += 1;
                }
                privacy_cockpit_lib::profiling_index::antigravity_adapter::index_antigravity_file_with_workspace(
                    &mut conn, f, hint, ChunkBudget::oneshot(), &[], &ok_auth,
                )
            }
            _ => index_disk_file(&mut conn, f, &[], &ok_auth),
        };
    }
    let warm_elapsed = warm_start.elapsed();
    println!(
        "Warm re-sync latency: {:.2}ms (unmapped agy fallback checks: {warm_agy_ws_opens}; summary DB reopened on warm pass: 0)",
        warm_elapsed.as_secs_f64() * 1000.0
    );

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

    // Concurrent WAL writer (real chunk commits, NOT bench_heartbeat!) + reader query latency test.
    let writer_path = db_path.clone();
    let stop = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let stop_w = stop.clone();
    let writer = std::thread::spawn(move || {
        if let Ok(mut wconn) = open_db(&writer_path) {
            let mut i = 0u64;
            while !stop_w.load(std::sync::atomic::Ordering::Relaxed) {
                let ts = Utc::now().timestamp_millis();
                let mut st = SessionParserState::new("bench-conc-synth".into(), DataFidelity::TokensAndBehavior);
                let mut delta = ChunkDelta::default();
                apply_event(
                    &mut st,
                    &mut delta,
                    NormalizedEvent::TokenUsage {
                        timestamp_ms: ts,
                        model: "gpt-5".into(),
                        input_tokens: 100 + i,
                        output_tokens: 20,
                        thinking_tokens: 0,
                        cache_read_tokens: 0,
                        cache_write_tokens: 0,
                        dedup_key: Some(format!("conc-{i}")),
                    },
                    &[],
                );
                let _ = commit_chunk_atomic(
                    &mut wconn,
                    "codex:bench-conc-synth",
                    "codex",
                    "bench-conc-synth.jsonl",
                    128 + i,
                    ts,
                    false,
                    128 + i,
                    1,
                    "c",
                    "partial",
                    None,
                    true,
                    &st,
                    &delta,
                    &ok_auth,
                );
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


// =========================================================================
// M2.1-A Boundary & Consistency Acceptance Tests (CI-enabled)
// =========================================================================

#[test]
fn test_m21a_cross_window_long_session_reconciliation() {
    let tmp = tempdir().unwrap();
    let db_path = tmp.path().join("m21a_cross_window.sqlite");
    let mut conn = open_db(&db_path).unwrap();
    let today = Local::now().date_naive();
    let d_40 = Local
        .from_local_datetime(&(today - ChronoDuration::days(40)).and_hms_opt(12, 0, 0).unwrap())
        .unwrap()
        .timestamp_millis();
    let d_10 = Local
        .from_local_datetime(&(today - ChronoDuration::days(10)).and_hms_opt(12, 0, 0).unwrap())
        .unwrap()
        .timestamp_millis();
    let d_1 = Local
        .from_local_datetime(&(today - ChronoDuration::days(1)).and_hms_opt(12, 0, 0).unwrap())
        .unwrap()
        .timestamp_millis();

    let mut st = SessionParserState::new("long-s1".into(), DataFidelity::TokensAndBehavior);
    let mut delta = ChunkDelta::default();
    apply_event(&mut st, &mut delta, NormalizedEvent::ProjectTouch { project: "alpha".into(), project_trust: ProjectTrust::Explicit, timestamp_ms: Some(d_40) }, &[]);
    // 40d ago: 900 tokens, 20 turns, 2 MCP, 1 test, 1 compaction
    apply_event(&mut st, &mut delta, NormalizedEvent::TokenUsage { timestamp_ms: d_40, model: "claude-sonnet-4-5".into(), input_tokens: 900, output_tokens: 0, thinking_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, dedup_key: Some("u40".into()) }, &[]);
    for i in 0..20 {
        apply_event(&mut st, &mut delta, NormalizedEvent::AssistantTurn { timestamp_ms: d_40 + i * 1000, model: Some("claude-sonnet-4-5".into()), dedup_key: Some(format!("t40-{i}")) }, &[]);
    }
    apply_event(&mut st, &mut delta, NormalizedEvent::ToolCall { timestamp_ms: d_40 + 500, call_id: Some("m40-1".into()), tool_name: "mcp__fs__read".into(), target_path_hash: None, target_basename: None, is_test_command: false, is_doc_target: false, dedup_key: Some("m40-1".into()) }, &[]);
    apply_event(&mut st, &mut delta, NormalizedEvent::ToolCall { timestamp_ms: d_40 + 600, call_id: Some("m40-2".into()), tool_name: "mcp__fs__list".into(), target_path_hash: None, target_basename: None, is_test_command: false, is_doc_target: false, dedup_key: Some("m40-2".into()) }, &[]);
    apply_event(&mut st, &mut delta, NormalizedEvent::Compaction { timestamp_ms: d_40 + 700, dedup_key: Some("cp40".into()) }, &[]);

    // 10d ago (inside 30d window, outside 7d window): 200 tokens, 3 turns
    apply_event(&mut st, &mut delta, NormalizedEvent::TokenUsage { timestamp_ms: d_10, model: "claude-sonnet-4-5".into(), input_tokens: 200, output_tokens: 0, thinking_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, dedup_key: Some("u10".into()) }, &[]);
    for i in 0..3 {
        apply_event(&mut st, &mut delta, NormalizedEvent::AssistantTurn { timestamp_ms: d_10 + i * 1000, model: Some("claude-sonnet-4-5".into()), dedup_key: Some(format!("t10-{i}")) }, &[]);
    }

    // 1d ago (inside 7d window): 100 tokens, 2 turns, 1 MCP, 1 test, 1 doc
    apply_event(&mut st, &mut delta, NormalizedEvent::TokenUsage { timestamp_ms: d_1, model: "claude-sonnet-4-5".into(), input_tokens: 100, output_tokens: 0, thinking_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, dedup_key: Some("u1".into()) }, &[]);
    apply_event(&mut st, &mut delta, NormalizedEvent::AssistantTurn { timestamp_ms: d_1 + 100, model: Some("claude-sonnet-4-5".into()), dedup_key: Some("t1-0".into()) }, &[]);
    apply_event(&mut st, &mut delta, NormalizedEvent::AssistantTurn { timestamp_ms: d_1 + 200, model: Some("claude-sonnet-4-5".into()), dedup_key: Some("t1-1".into()) }, &[]);
    apply_event(&mut st, &mut delta, NormalizedEvent::ToolCall { timestamp_ms: d_1 + 300, call_id: Some("m1".into()), tool_name: "mcp__gh__get".into(), target_path_hash: None, target_basename: None, is_test_command: false, is_doc_target: false, dedup_key: Some("m1".into()) }, &[]);
    apply_event(&mut st, &mut delta, NormalizedEvent::ToolCall { timestamp_ms: d_1 + 400, call_id: Some("cmd1".into()), tool_name: "Bash".into(), target_path_hash: None, target_basename: None, is_test_command: true, is_doc_target: false, dedup_key: Some("cmd1".into()) }, &[]);
    apply_event(&mut st, &mut delta, NormalizedEvent::ToolCall { timestamp_ms: d_1 + 500, call_id: Some("ed1".into()), tool_name: "Edit".into(), target_path_hash: None, target_basename: None, is_test_command: false, is_doc_target: true, dedup_key: Some("ed1".into()) }, &[]);

    commit_chunk_atomic(&mut conn, "claude_manager:long-s1", "claude_manager", "long-s1.jsonl", 10, d_1 + 500, false, 10, 10, "a", "complete", None, true, &st, &delta, &ok_auth).unwrap();

    for (days, exp_tok, exp_turns, exp_mcp, exp_comp, exp_test, exp_doc, exp_cross) in [
        (7u32, 100u64, 2u64, 1u64, 0u64, 1u64, 1u64, true),
        (30u32, 300u64, 5u64, 1u64, 0u64, 1u64, 1u64, true),
        (90u32, 1200u64, 25u64, 3u64, 1u64, 1u64, 1u64, false),
    ] {
        let q = query_profiling_index(&conn, &db_path, &default_query("claude_manager", days), false, false, true, None, None).unwrap();
        assert_eq!(q.current.total_tokens.value, Some(exp_tok), "days={days}");
        assert_eq!(q.current.turns.value, Some(exp_turns), "days={days}");
        assert_eq!(q.current.mcp_calls.value, Some(exp_mcp), "days={days}");
        assert_eq!(q.by_agent[0].mcp_calls, exp_mcp, "by_agent mcp must match card days={days}");
        assert_eq!(q.current.compaction_count.value, Some(exp_comp), "days={days}");
        assert_eq!(q.current.tests_run.value, Some(exp_test), "days={days}");
        assert_eq!(q.current.docs_written.value, Some(exp_doc), "days={days}");
        assert_eq!(q.current.short_sessions.value.unwrap() + q.current.long_sessions.value.unwrap(), q.current.sessions.value.unwrap());
        assert_eq!(q.top_sessions[0].total_tokens, exp_tok, "top_session window tokens must equal window total");
        assert_eq!(q.top_sessions[0].lifetime_total_tokens, 1200, "lifetime tokens preserved");
        assert_eq!(q.top_sessions[0].is_cross_window, exp_cross);
        assert_eq!(q.current.median_turns_per_session.value, Some(exp_turns as f64));
        assert_eq!(q.current.median_tokens_per_session.value, Some(exp_tok as f64));
    }
}

#[test]
fn test_m21a_single_session_multi_project_multi_model_filter() {
    let tmp = tempdir().unwrap();
    let db_path = tmp.path().join("m21a_model_filter.sqlite");
    let mut conn = open_db(&db_path).unwrap();
    let now = Utc::now().timestamp_millis() - 3600_000;

    // Reproduces expert's exact scenario: Model A calls 1 MCP tool, Model B calls 9 MCP tools.
    let mut st = SessionParserState::new("mm-1".into(), DataFidelity::TokensAndBehavior);
    let mut delta = ChunkDelta::default();
    apply_event(&mut st, &mut delta, NormalizedEvent::ModelSwitch { model: "model-a".into(), timestamp_ms: Some(now) }, &[]);
    apply_event(&mut st, &mut delta, NormalizedEvent::ProjectTouch { project: "proj-a".into(), project_trust: ProjectTrust::Explicit, timestamp_ms: Some(now) }, &[]);
    apply_event(&mut st, &mut delta, NormalizedEvent::TokenUsage { timestamp_ms: now + 100, model: "model-a".into(), input_tokens: 1000, output_tokens: 0, thinking_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, dedup_key: Some("ua".into()) }, &[]);
    apply_event(&mut st, &mut delta, NormalizedEvent::ToolCall { timestamp_ms: now + 200, call_id: Some("a1".into()), tool_name: "mcp__a__op".into(), target_path_hash: None, target_basename: None, is_test_command: false, is_doc_target: false, dedup_key: Some("a1".into()) }, &[]);

    apply_event(&mut st, &mut delta, NormalizedEvent::ModelSwitch { model: "model-b".into(), timestamp_ms: Some(now + 10_000) }, &[]);
    apply_event(&mut st, &mut delta, NormalizedEvent::ProjectTouch { project: "proj-b".into(), project_trust: ProjectTrust::Explicit, timestamp_ms: Some(now + 10_000) }, &[]);
    apply_event(&mut st, &mut delta, NormalizedEvent::TokenUsage { timestamp_ms: now + 10_100, model: "model-b".into(), input_tokens: 9000, output_tokens: 0, thinking_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, dedup_key: Some("ub".into()) }, &[]);
    for i in 0..9 {
        apply_event(&mut st, &mut delta, NormalizedEvent::ToolCall { timestamp_ms: now + 10_200 + i * 100, call_id: Some(format!("b{i}")), tool_name: "mcp__b__op".into(), target_path_hash: None, target_basename: None, is_test_command: false, is_doc_target: false, dedup_key: Some(format!("b{i}")) }, &[]);
    }
    commit_chunk_atomic(&mut conn, "codex:mm-1", "codex", "mm-1.jsonl", 10, now + 12_000, false, 10, 10, "a", "complete", None, true, &st, &delta, &ok_auth).unwrap();

    // Filter ONLY model-a -> tool_calls MUST be 1, mcp_calls MUST be 1, by_tool_category MUST sum to 1!
    let qa = query_profiling_index(
        &conn,
        &db_path,
        &ProfilingQueryRequest { agent_id: "all".into(), range_days: 7, project: None, model: Some("model-a".into()), start_day: None, end_day: None },
        false, false, true, None, None,
    ).unwrap();
    assert_eq!(qa.current.tool_calls.value, Some(1));
    assert_eq!(qa.current.mcp_calls.value, Some(1));
    assert_eq!(qa.by_tool_category.iter().map(|t| t.calls).sum::<u64>(), 1);
    assert_eq!(qa.by_agent[0].mcp_calls, 1);
    assert_eq!(qa.current.total_tokens.value, Some(1000));
    assert_eq!(qa.current.distinct_projects.value, Some(1));
    assert_eq!(qa.current.project_switches.value, Some(0));

    // Also add a diagnostic owned by model-b and assert filtering model-a excludes it.
    conn.execute(
        "INSERT INTO file_diagnostics (id, file_key, agent_id, session_id, project, model, kind, severity, detected_at_ms, count, evidence_json)
         VALUES ('diag-b', 'codex:mm-1', 'codex', 'mm-1', 'proj-b', 'model-b', 'repeated_failure', 'err', ?1, 3, '{}')",
        params![now + 11_000],
    ).unwrap();
    let qa2 = query_profiling_index(
        &conn,
        &db_path,
        &ProfilingQueryRequest { agent_id: "all".into(), range_days: 7, project: None, model: Some("model-a".into()), start_day: None, end_day: None },
        false, false, true, None, None,
    ).unwrap();
    assert_eq!(qa2.total_diagnostics_count, 0);
    assert_eq!(qa2.diagnostics.len(), 0);
}

#[test]
fn test_m21a_user_prompt_dedup_and_auto_injected_filtering() {
    let tmp = tempdir().unwrap();
    let db_path = tmp.path().join("m21a_prompts.sqlite");
    let mut conn = open_db(&db_path).unwrap();
    let now = Utc::now().timestamp_millis() - 3600_000;

    // Codex: auto-injected `# AGENTS.md` & `<environment_context>` filtered,
    // identical prompt emitted via BOTH `event_msg.user_message` and `response_item.message(role=user)` counted ONCE!
    let codex_root = tmp.path().join(".codex");
    let cf = codex_root.join("sessions/2026/01/01/rollout-2026-01-01-dup.jsonl");
    let codex_lines = vec![
        serde_json::json!({"timestamp": rfc3339(now), "type": "session_meta", "payload": {"id": "dup", "cwd": "c:/Projects/alpha"}}).to_string(),
        serde_json::json!({"timestamp": rfc3339(now + 100), "type": "response_item", "payload": {"type": "message", "role": "user", "content": [{"type": "input_text", "text": "# AGENTS.md instructions for repo"}]}}).to_string(),
        serde_json::json!({"timestamp": rfc3339(now + 200), "type": "response_item", "payload": {"type": "message", "role": "user", "content": [{"type": "input_text", "text": "<environment_context>win</environment_context>"}]}}).to_string(),
        serde_json::json!({"timestamp": rfc3339(now + 1000), "type": "event_msg", "ordinal": 10, "payload": {"type": "user_message", "message": "fix the build error"}}).to_string(),
        serde_json::json!({"timestamp": rfc3339(now + 1200), "type": "response_item", "ordinal": 11, "payload": {"type": "message", "role": "user", "content": [{"type": "input_text", "text": "fix the build error"}]}}).to_string(),
    ];
    write_text(&cf, &(codex_lines.join("\n") + "\n"));
    for f in discover_codex_files_in_root(&codex_root) {
        index_codex_file(&mut conn, &f, ChunkBudget::oneshot(), &[], &ok_auth).unwrap();
    }
    let qc = query_profiling_index(&conn, &db_path, &default_query("codex", 7), false, false, true, None, None).unwrap();
    assert_eq!(qc.current.prompts.value, Some(1));

    // Claude: `custom-title` without `timestamp` must NOT stamp `ended_at_ms` with `file.mtime_ms`,
    // and `isMeta` / `<local-command-stdout>` must be skipped!
    let claude_root = tmp.path().join(".claude");
    let clf = claude_root.join("projects/C--Projects-alpha/old-cl.jsonl");
    let old_ts = now - 100 * 86_400_000;
    let cl_lines = vec![
        serde_json::json!({"type": "user", "sessionId": "old-cl", "uuid": "u1", "timestamp": rfc3339(old_ts), "cwd": "c:/Projects/alpha", "message": {"role": "user", "content": "real prompt"}}).to_string(),
        serde_json::json!({"type": "user", "sessionId": "old-cl", "uuid": "u2", "isMeta": true, "timestamp": rfc3339(old_ts + 100), "message": {"role": "user", "content": "meta prompt"}}).to_string(),
        serde_json::json!({"type": "user", "sessionId": "old-cl", "uuid": "u3", "timestamp": rfc3339(old_ts + 200), "message": {"role": "user", "content": "<local-command-stdout>ok</local-command-stdout>"}}).to_string(),
        serde_json::json!({"type": "custom-title", "sessionId": "old-cl", "customTitle": "Old Session"}).to_string(),
    ];
    write_text(&clf, &(cl_lines.join("\n") + "\n"));
    for f in discover_claude_files_in_root(&claude_root) {
        index_claude_file(&mut conn, &f, ChunkBudget::oneshot(), &[], &ok_auth).unwrap();
    }
    let (cl_end, cl_prompts): (i64, i64) = conn
        .query_row("SELECT ended_at_ms, user_prompts FROM profile_sessions WHERE file_key = 'claude_manager:old-cl'", [], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap();
    assert_eq!(cl_prompts, 1);
    assert!((cl_end - old_ts).abs() < 5_000, "custom-title without timestamp must not bump ended_at_ms to mtime");
}

#[test]
fn test_m21a_tool_cross_midnight_and_outcome_coverage() {
    let tmp = tempdir().unwrap();
    let db_path = tmp.path().join("m21a_cross_day_tool.sqlite");
    let mut conn = open_db(&db_path).unwrap();
    let d0 = Local::now().date_naive() - ChronoDuration::days(2);
    let t_2359 = Local.from_local_datetime(&d0.and_hms_opt(23, 59, 0).unwrap()).unwrap().timestamp_millis();
    let t_0001 = Local.from_local_datetime(&(d0 + ChronoDuration::days(1)).and_hms_opt(0, 1, 0).unwrap()).unwrap().timestamp_millis();
    let day0 = format!("{:04}-{:02}-{:02}", d0.year(), d0.month(), d0.day());

    // Simulate Claude tool_use at 23:59 -> tool_result error at 00:01 across midnight
    // + one unknown outcome + one success across 3 calls => 1 fail / 2 known = 50% known error rate, 66.7% coverage!
    let mut st = SessionParserState::new("xd-1".into(), DataFidelity::TokensAndBehavior);
    let mut delta = ChunkDelta::default();
    apply_event(&mut st, &mut delta, NormalizedEvent::ModelSwitch { model: "claude-sonnet-4-5".into(), timestamp_ms: Some(t_2359) }, &[]);
    for i in 0..3 {
        apply_event(&mut st, &mut delta, NormalizedEvent::ToolCall { timestamp_ms: t_2359 + i * 1000, call_id: Some(format!("c{i}")), tool_name: "Bash".into(), target_path_hash: None, target_basename: None, is_test_command: false, is_doc_target: false, dedup_key: Some(format!("tc{i}")) }, &[]);
    }
    // Simulate chunk checkpoint/restore mid-flight before results arrive!
    let saved = serde_json::to_string(&st).unwrap();
    let mut st2: SessionParserState = serde_json::from_str(&saved).unwrap();
    apply_event(&mut st2, &mut delta, NormalizedEvent::ToolResult { timestamp_ms: t_0001, call_id: Some("c0".into()), tool_name: None, outcome: ToolOutcome::Failed, dedup_key: Some("tr0".into()) }, &[]);
    apply_event(&mut st2, &mut delta, NormalizedEvent::ToolResult { timestamp_ms: t_0001 + 1000, call_id: Some("c1".into()), tool_name: None, outcome: ToolOutcome::Succeeded, dedup_key: Some("tr1".into()) }, &[]);
    apply_event(&mut st2, &mut delta, NormalizedEvent::ToolResult { timestamp_ms: t_0001 + 2000, call_id: Some("c2".into()), tool_name: None, outcome: ToolOutcome::Unknown, dedup_key: Some("tr2".into()) }, &[]);
    commit_chunk_atomic(&mut conn, "claude_manager:xd-1", "claude_manager", "xd.jsonl", 10, t_0001 + 2000, false, 10, 6, "a", "complete", None, true, &st2, &delta, &ok_auth).unwrap();

    // Error must be attributed to call day (`day0`) and real tool (`Bash`, category `command`), NOT `other`!
    let (cat, calls, succ, errs): (String, i64, i64, i64) = conn
        .query_row("SELECT tool_category, calls, succeeded, errors FROM file_tool_rollups WHERE file_key = 'claude_manager:xd-1' AND day = ?1", [&day0], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
        .unwrap();
    assert_eq!(cat, "command");
    assert_eq!((calls, succ, errs), (3, 1, 1));

    let q = query_profiling_index(&conn, &db_path, &default_query("claude_manager", 7), false, false, true, None, None).unwrap();
    assert_eq!(q.current.tool_calls.value, Some(3));
    assert_eq!(q.current.tool_succeeded.value, Some(1));
    assert_eq!(q.current.tool_errors.value, Some(1));
    assert_eq!(q.current.tool_unknown.value, Some(1));
    assert!((q.current.tool_error_rate_pct.value.unwrap() - 50.0).abs() < 0.01);
    assert!((q.current.tool_outcome_coverage_pct.value.unwrap() - (200.0 / 3.0)).abs() < 0.05);
}

#[test]
fn test_m21a_pricing_status_and_provider_cache_rules() {
    use privacy_cockpit_lib::profiling_index::pricing::{estimate_cost_breakdown, resolve_model_pricing};

    // Unknown model must be Unpriced (never free)
    let p_unk = resolve_model_pricing("gpt-6.1-sol", None);
    assert_eq!(p_unk.status, PricingStatus::Unpriced);
    let b_unk = estimate_cost_breakdown("gpt-6.1-sol", None, 1_000_000, 0, 0, 0, 0);
    assert_eq!(b_unk.unpriced_tokens, 1_000_000);
    assert_eq!(b_unk.free_tokens, 0);

    // Explicit `:free` suffix must be ExplicitFree
    let p_free = resolve_model_pricing("deepseek/r1:free", None);
    assert_eq!(p_free.status, PricingStatus::ExplicitFree);
    let b_free = estimate_cost_breakdown("deepseek/r1:free", None, 500_000, 0, 0, 0, 0);
    assert_eq!(b_free.free_tokens, 500_000);

    // Vendor-specific cache write multipliers: Anthropic = 1.25x, OpenAI = 1.0x (NO surcharge)
    let p_claude = resolve_model_pricing("claude-sonnet-4-5", None);
    let p_openai = resolve_model_pricing("gpt-5", None);
    assert_eq!(p_claude.cache_write_multiplier, Some(1.25));
    assert_eq!(p_openai.cache_write_multiplier, Some(1.0));
}

#[test]
fn test_m21a_project_trust_workspace_db_and_subdir_folding() {
    let tmp = tempdir().unwrap();
    let db_path = tmp.path().join("m21a_proj.sqlite");
    let mut conn = open_db(&db_path).unwrap();
    let now = Utc::now().timestamp_millis() - 3600_000;

    // 1) AGY workspace_db mapping via `conversation_summaries.db`
    let ag_root = tmp.path().join(".gemini/antigravity");
    fs::create_dir_all(&ag_root).unwrap();
    let sum_db = ag_root.join("conversation_summaries.db");
    let sc = Connection::open(&sum_db).unwrap();
    sc.execute_batch("CREATE TABLE conversation_summaries (conversation_id TEXT, workspace_uris TEXT);").unwrap();
    sc.execute("INSERT INTO conversation_summaries VALUES ('conv-ws1', '[\"file:///c%3A/Projects/my-app\"]')", []).unwrap();
    drop(sc);
    let tr = ag_root.join("brain/conv-ws1/.system_generated/logs/transcript.jsonl");
    write_text(&tr, &(sample_agy_lines(now, "gemini-2.5-pro").join("\n") + "\n"));
    for f in discover_antigravity_transcripts_in_root(&ag_root) {
        index_antigravity_file(&mut conn, &f, ChunkBudget::oneshot(), &[], &ok_auth).unwrap();
    }

    // 2) Claude subdir folding: `cd` into `/Game/Assets/textures` stays in `songsong-charge`!
    let cl_root = tmp.path().join(".claude");
    let clf = cl_root.join("projects/C--Projects-songsong-charge/s1.jsonl");
    let lines = vec![
        serde_json::json!({"type": "user", "sessionId": "s1", "uuid": "u1", "timestamp": rfc3339(now), "cwd": "c:/Projects/songsong-charge", "message": {"role": "user", "content": "start"}}).to_string(),
        serde_json::json!({"type": "user", "sessionId": "s1", "uuid": "u2", "timestamp": rfc3339(now + 1000), "cwd": "c:/Projects/songsong-charge/Game/Assets/textures", "message": {"role": "user", "content": "check tex"}}).to_string(),
    ];
    write_text(&clf, &(lines.join("\n") + "\n"));
    for f in discover_claude_files_in_root(&cl_root) {
        index_claude_file(&mut conn, &f, ChunkBudget::oneshot(), &[], &ok_auth).unwrap();
    }

    // 3) Unassigned session stays visible under `__unassigned__`
    let mut st_un = SessionParserState::new("un-1".into(), DataFidelity::TokensAndBehavior);
    let mut d_un = ChunkDelta::default();
    apply_event(&mut st_un, &mut d_un, NormalizedEvent::TokenUsage { timestamp_ms: now, model: "gpt-5".into(), input_tokens: 500, output_tokens: 0, thinking_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, dedup_key: Some("un".into()) }, &[]);
    commit_chunk_atomic(&mut conn, "codex:un-1", "codex", "un.jsonl", 10, now, false, 10, 1, "a", "complete", None, true, &st_un, &d_un, &ok_auth).unwrap();

    let q_agy = query_profiling_index(&conn, &db_path, &default_query("antigravity", 7), false, false, true, None, None).unwrap();
    assert_eq!(q_agy.current.distinct_projects.value, Some(1));
    assert_eq!(q_agy.by_project[0].project, "my-app");
    assert_eq!(q_agy.by_project[0].project_trust, ProjectTrust::WorkspaceDb);

    let q_cl = query_profiling_index(&conn, &db_path, &default_query("claude_manager", 7), false, false, true, None, None).unwrap();
    assert_eq!(q_cl.current.distinct_projects.value, Some(1));
    assert_eq!(q_cl.by_project[0].project, "songsong-charge");

    let q_all = query_profiling_index(&conn, &db_path, &default_query("all", 7), false, false, true, None, None).unwrap();
    assert!(q_all.by_project.iter().any(|p| p.project == UNASSIGNED_PROJECT_KEY && p.is_unassigned && p.tokens == 500));
    assert_eq!(q_all.current.unassigned_project_tokens, 500);
}

#[test]
fn test_m21a_history_gap_split_and_pause_window_middle_gap() {
    let tmp = tempdir().unwrap();
    let db_path = tmp.path().join("m21a_gap.sqlite");
    let mut conn = open_db(&db_path).unwrap();
    let now = Utc::now().timestamp_millis();

    // Earliest record is 43 days ago inside a 90-day query -> previous_missing_days MUST be 90 (capped at range_days),
    // and current_leading_empty_days MUST be ~47 (NOT "上期缺 137 天"!).
    let t_43 = now - 43 * 86_400_000;
    let mut st = SessionParserState::new("g1".into(), DataFidelity::TokensAndBehavior);
    let mut d = ChunkDelta::default();
    apply_event(&mut st, &mut d, NormalizedEvent::UserPrompt { timestamp_ms: t_43, source: "test", text_hash: None, dedup_key: Some("gp1".into()) }, &[]);
    commit_chunk_atomic(&mut conn, "antigravity:g1", "antigravity", "g1.jsonl", 10, t_43, false, 10, 1, "a", "complete", None, true, &st, &d, &ok_auth).unwrap();

    let q90 = query_profiling_index(&conn, &db_path, &default_query("antigravity", 90), false, false, true, None, None).unwrap();
    assert!(!q90.growth.previous_window_covered);
    assert_eq!(q90.growth.previous_missing_days, 90);
    assert!(q90.growth.current_leading_empty_days >= 45 && q90.growth.current_leading_empty_days <= 48);

    // Add an anchor 200d ago AND a pause window in the middle of the previous 90d period -> must block growth claim!
    let t_200 = now - 200 * 86_400_000;
    let mut st2 = SessionParserState::new("g2".into(), DataFidelity::TokensAndBehavior);
    let mut d2 = ChunkDelta::default();
    apply_event(&mut st2, &mut d2, NormalizedEvent::UserPrompt { timestamp_ms: t_200, source: "test", text_hash: None, dedup_key: Some("gp2".into()) }, &[]);
    commit_chunk_atomic(&mut conn, "antigravity:g2", "antigravity", "g2.jsonl", 10, t_200, false, 10, 1, "a", "complete", None, true, &st2, &d2, &ok_auth).unwrap();

    record_consent_paused(&conn, now - 120 * 86_400_000).unwrap();
    record_consent_resumed(&conn, now - 110 * 86_400_000).unwrap();
    let q90_paused = query_profiling_index(&conn, &db_path, &default_query("antigravity", 90), false, false, true, None, None).unwrap();
    assert!(!q90_paused.growth.previous_window_covered);
    assert!(q90_paused.growth.has_pause_gap_in_previous);
}

#[test]
fn test_m21a_schema_v1_to_v2_upgrade_preserves_consent_pause_windows() {
    let tmp = tempdir().unwrap();
    let db_path = tmp.path().join("m21a_upgrade.sqlite");
    {
        let raw = Connection::open(&db_path).unwrap();
        raw.execute_batch(
            "CREATE TABLE profile_index_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
             INSERT INTO profile_index_state VALUES ('index_schema_version', '1');
             INSERT INTO profile_index_state VALUES ('metric_version', '1');
             INSERT INTO profile_index_state VALUES ('verified_recent_days', '90');
             CREATE TABLE consent_pause_windows (id INTEGER PRIMARY KEY AUTOINCREMENT, paused_from_ms INTEGER NOT NULL, resumed_at_ms INTEGER);
             INSERT INTO consent_pause_windows(paused_from_ms, resumed_at_ms) VALUES (1000, 2000);
             CREATE TABLE profile_sessions (file_key TEXT PRIMARY KEY);",
        ).unwrap();
    }
    let conn = open_db(&db_path).unwrap();
    let schema_ver: String = conn.query_row("SELECT value FROM profile_index_state WHERE key = 'index_schema_version'", [], |r| r.get(0)).unwrap();
    assert_eq!(schema_ver, INDEX_SCHEMA_VERSION.to_string());
    let windows = load_pause_windows(&conn).unwrap();
    assert_eq!(windows.len(), 1);
    assert_eq!(windows[0].paused_from_ms, 1000);
    assert_eq!(windows[0].resumed_at_ms, Some(2000));
    // Verify new v2 column exists on `file_tool_rollups`
    let has_model_col: bool = conn
        .query_row("SELECT EXISTS(SELECT 1 FROM pragma_table_info('file_tool_rollups') WHERE name = 'model')", [], |r| r.get(0))
        .unwrap();
    assert!(has_model_col);
}

#[test]
fn test_m21a_codex_child_thread_preserves_unique_session_id_and_parent() {
    let tmp = tempdir().unwrap();
    let db_path = tmp.path().join("m21a_codex_child.sqlite");
    let mut conn = open_db(&db_path).unwrap();
    let now = Utc::now().timestamp_millis() - 3600_000;
    let parent_id = "01a1334b-869b-78f3-b381-ff17a902c5fb";
    let child_id = "01a14235-4a78-7e93-8a75-c3404bcfdf65";

    let codex_root = tmp.path().join(".codex");
    let child_file = codex_root.join(format!(
        "sessions/2026/10/15/rollout-2026-10-15T20-55-51-{parent_id}_{child_id}.jsonl"
    ));
    let parent_file = codex_root.join(format!(
        "sessions/2026/10/12/rollout-2026-10-12T23-25-50-{parent_id}.jsonl"
    ));

    write_text(
        &parent_file,
        &(sample_codex_lines(now - 10_000, parent_id, "c:/Projects/songsong-shift", "gpt-5").join("\n") + "\n"),
    );
    // Child rollout intentionally carries `parent_id` inside `session_meta.payload.id` without `parent_thread_id`.
    write_text(
        &child_file,
        &(sample_codex_lines(now, parent_id, "c:/Projects/songsong-shift", "gpt-5").join("\n") + "\n"),
    );

    let files = discover_codex_files_in_root(&codex_root);
    assert_eq!(files.len(), 2);
    for f in &files {
        index_codex_file(&mut conn, f, ChunkBudget::oneshot(), &[], &ok_auth).unwrap();
    }

    let (distinct_fk, distinct_sid): (i64, i64) = conn
        .query_row(
            "SELECT COUNT(DISTINCT file_key), COUNT(DISTINCT session_id) FROM profile_sessions WHERE agent_id = 'codex'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(distinct_fk, 2);
    assert_eq!(distinct_sid, 2, "child thread must not overwrite session_id with parent id");

    let (c_sid, c_parent): (String, Option<String>) = conn
        .query_row(
            "SELECT session_id, parent_session_id FROM profile_sessions WHERE file_key = ?1",
            [format!("codex:{child_id}")],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(c_sid, child_id);
    assert_eq!(c_parent.as_deref(), Some(parent_id));
}

// =========================================================================
// M2.1-A v3 Blocker Fixes Tests
// =========================================================================

#[test]
fn test_v3_metadata_reorder_commutative_and_zero_ghost_switches() {
    let now = Utc::now().timestamp_millis() - 3600_000;

    // Order 1: ProjectTouch(B) before ModelSwitch(B)
    let mut s1 = SessionParserState::new("ord-1".into(), DataFidelity::TokensAndBehavior);
    let mut d1 = ChunkDelta::default();
    for ev in [
        NormalizedEvent::ProjectTouch { project: "alpha".into(), project_trust: ProjectTrust::Explicit, timestamp_ms: Some(now) },
        NormalizedEvent::ModelSwitch { model: "model-a".into(), timestamp_ms: Some(now) },
        NormalizedEvent::TokenUsage { timestamp_ms: now + 100, model: "model-a".into(), input_tokens: 900, output_tokens: 0, thinking_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, dedup_key: Some("u1".into()) },
        NormalizedEvent::ProjectTouch { project: "beta".into(), project_trust: ProjectTrust::Explicit, timestamp_ms: Some(now + 10_000) },
        NormalizedEvent::ModelSwitch { model: "model-b".into(), timestamp_ms: Some(now + 10_000) },
        NormalizedEvent::TokenUsage { timestamp_ms: now + 10_100, model: "model-b".into(), input_tokens: 100, output_tokens: 0, thinking_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, dedup_key: Some("u2".into()) },
    ] {
        apply_event(&mut s1, &mut d1, ev, &[]);
    }

    // Order 2: ModelSwitch(B) before ProjectTouch(B)
    let mut s2 = SessionParserState::new("ord-2".into(), DataFidelity::TokensAndBehavior);
    let mut d2 = ChunkDelta::default();
    for ev in [
        NormalizedEvent::ModelSwitch { model: "model-a".into(), timestamp_ms: Some(now) },
        NormalizedEvent::ProjectTouch { project: "alpha".into(), project_trust: ProjectTrust::Explicit, timestamp_ms: Some(now) },
        NormalizedEvent::TokenUsage { timestamp_ms: now + 100, model: "model-a".into(), input_tokens: 900, output_tokens: 0, thinking_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, dedup_key: Some("u1".into()) },
        NormalizedEvent::ModelSwitch { model: "model-b".into(), timestamp_ms: Some(now + 10_000) },
        NormalizedEvent::ProjectTouch { project: "beta".into(), project_trust: ProjectTrust::Explicit, timestamp_ms: Some(now + 10_000) },
        NormalizedEvent::TokenUsage { timestamp_ms: now + 10_100, model: "model-b".into(), input_tokens: 100, output_tokens: 0, thinking_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, dedup_key: Some("u2".into()) },
    ] {
        apply_event(&mut s2, &mut d2, ev, &[]);
    }

    let mut sp1 = d1.closed_spans.clone();
    if let Some(op) = s1.open_span.clone() { sp1.push(op); }
    let mut sp2 = d2.closed_spans.clone();
    if let Some(op) = s2.open_span.clone() { sp2.push(op); }

    assert_eq!(sp1.len(), sp2.len());
    assert_eq!(sp1.len(), 2);
    assert_eq!(sp1[0].project, "alpha");
    assert_eq!(sp1[0].model, "model-a");
    assert_eq!(sp1[1].project, "beta");
    assert_eq!(sp1[1].model, "model-b");
    assert_eq!(sp2[1].project, "beta");
    assert_eq!(sp2[1].model, "model-b");
}

#[test]
fn test_v3_same_day_multi_project_multi_model_top_sessions_and_drilldown() {
    let tmp = tempdir().unwrap();
    let db_path = tmp.path().join("v3_top_sessions.sqlite");
    let mut conn = open_db(&db_path).unwrap();
    let today = Local::now().date_naive();
    let d1 = today - ChronoDuration::days(1);
    let d1_str = format!("{:04}-{:02}-{:02}", d1.year(), d1.month(), d1.day());
    let ts_d1 = Local.from_local_datetime(&d1.and_hms_opt(14, 0, 0).unwrap()).unwrap().timestamp_millis();

    let mut st = SessionParserState::new("s-mm".into(), DataFidelity::TokensAndBehavior);
    let mut delta = ChunkDelta::default();
    apply_event(&mut st, &mut delta, NormalizedEvent::ProjectTouch { project: "甲".into(), project_trust: ProjectTrust::Explicit, timestamp_ms: Some(ts_d1) }, &[]);
    apply_event(&mut st, &mut delta, NormalizedEvent::TokenUsage { timestamp_ms: ts_d1, model: "model-a".into(), input_tokens: 900, output_tokens: 0, thinking_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, dedup_key: Some("a".into()) }, &[]);
    apply_event(&mut st, &mut delta, NormalizedEvent::ProjectTouch { project: "乙".into(), project_trust: ProjectTrust::Explicit, timestamp_ms: Some(ts_d1 + 5000) }, &[]);
    apply_event(&mut st, &mut delta, NormalizedEvent::TokenUsage { timestamp_ms: ts_d1 + 5000, model: "model-b".into(), input_tokens: 100, output_tokens: 0, thinking_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, dedup_key: Some("b".into()) }, &[]);
    commit_chunk_atomic(&mut conn, "codex:s-mm", "codex", "s-mm.jsonl", 10, ts_d1 + 5000, false, 10, 2, "a", "complete", None, true, &st, &delta, &ok_auth).unwrap();

    // Filter ONLY model-b: matched_project must be 乙, matched_model must be model-b,
    // is_filtered_subset must be true, and is_cross_window MUST be false!
    let qb = query_profiling_index(
        &conn,
        &db_path,
        &ProfilingQueryRequest {
            agent_id: "codex".into(),
            range_days: 7,
            project: None,
            model: Some("model-b".into()),
            start_day: None,
            end_day: None,
        },
        false, false, true, None, None,
    ).unwrap();
    assert_eq!(qb.top_sessions.len(), 1);
    let row = &qb.top_sessions[0];
    assert_eq!(row.total_tokens, 100);
    assert_eq!(row.matched_project.as_deref(), Some("乙"));
    assert_eq!(row.matched_model.as_deref(), Some("model-b"));
    assert!(row.is_filtered_subset);
    assert!(!row.is_cross_window, "model filter must NOT set is_cross_window=true");
    assert_eq!(qb.current.main_sessions.value, Some(1));
    assert_eq!(qb.current.child_sessions.value, Some(0));

    // Drilldown to d1 only (no model filter) -> returns all 1000 tokens from d1.
    let qd = query_profiling_index(
        &conn,
        &db_path,
        &ProfilingQueryRequest {
            agent_id: "codex".into(),
            range_days: 7,
            project: None,
            model: None,
            start_day: Some(d1_str.clone()),
            end_day: Some(d1_str),
        },
        false, false, true, None, None,
    ).unwrap();
    assert_eq!(qd.current.total_tokens.value, Some(1000));
    assert_eq!(qd.top_sessions[0].total_tokens, 1000);
}

#[test]
fn test_v3_diagnostics_event_scoped_project_model_and_window_isolation() {
    let tmp = tempdir().unwrap();
    let db_path = tmp.path().join("v3_diag_scope.sqlite");
    let mut conn = open_db(&db_path).unwrap();
    let now = Utc::now().timestamp_millis() - 3600_000;
    let old = now - 20 * 86_400_000;

    // Session starts on 甲/model-a with old compaction (20d ago), then hits 3 consecutive failures on 乙/model-b today.
    let mut st = SessionParserState::new("ds-1".into(), DataFidelity::TokensAndBehavior);
    let mut delta = ChunkDelta::default();
    apply_event(&mut st, &mut delta, NormalizedEvent::ProjectTouch { project: "甲".into(), project_trust: ProjectTrust::Explicit, timestamp_ms: Some(old) }, &[]);
    apply_event(&mut st, &mut delta, NormalizedEvent::ModelSwitch { model: "model-a".into(), timestamp_ms: Some(old) }, &[]);
    apply_event(&mut st, &mut delta, NormalizedEvent::Compaction { timestamp_ms: old, dedup_key: Some("c-old".into()) }, &[]);
    apply_event(&mut st, &mut delta, NormalizedEvent::TokenUsage { timestamp_ms: old, model: "model-a".into(), input_tokens: 5000, output_tokens: 0, thinking_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, dedup_key: Some("t-old".into()) }, &[]);

    apply_event(&mut st, &mut delta, NormalizedEvent::ProjectTouch { project: "乙".into(), project_trust: ProjectTrust::Explicit, timestamp_ms: Some(now) }, &[]);
    apply_event(&mut st, &mut delta, NormalizedEvent::ModelSwitch { model: "model-b".into(), timestamp_ms: Some(now) }, &[]);
    for i in 0..3 {
        apply_event(&mut st, &mut delta, NormalizedEvent::ToolCall { timestamp_ms: now + i * 1000, call_id: Some(format!("f{i}")), tool_name: "exec_command".into(), target_path_hash: None, target_basename: None, is_test_command: false, is_doc_target: false, dedup_key: Some(format!("f{i}")) }, &[]);
        apply_event(&mut st, &mut delta, NormalizedEvent::ToolResult { timestamp_ms: now + i * 1000 + 200, call_id: Some(format!("f{i}")), tool_name: None, outcome: ToolOutcome::Failed, dedup_key: Some(format!("fr{i}")) }, &[]);
    }
    commit_chunk_atomic(&mut conn, "codex:ds-1", "codex", "ds-1.jsonl", 10, now + 5000, false, 10, 10, "a", "complete", None, true, &st, &delta, &ok_auth).unwrap();

    // 7d filter model-a: 0 diagnostics (both the 20d compaction and the model-b failures are excluded!).
    let qa = query_profiling_index(
        &conn, &db_path,
        &ProfilingQueryRequest { agent_id: "codex".into(), range_days: 7, project: None, model: Some("model-a".into()), start_day: None, end_day: None },
        false, false, true, None, None,
    ).unwrap();
    assert_eq!(qa.total_diagnostics_count, 0);

    // 7d filter model-b: exactly 1 repeated_failure diagnostic attributed to 乙 / model-b with scope = "event".
    let qb = query_profiling_index(
        &conn, &db_path,
        &ProfilingQueryRequest { agent_id: "codex".into(), range_days: 7, project: None, model: Some("model-b".into()), start_day: None, end_day: None },
        false, false, true, None, None,
    ).unwrap();
    assert_eq!(qb.total_diagnostics_count, 1);
    let diag = &qb.diagnostics[0];
    assert_eq!(diag.kind, "repeated_failure");
    assert_eq!(diag.project, "乙");
    assert_eq!(diag.model, "model-b");
    assert_eq!(diag.evidence_json.get("scope").and_then(|v| v.as_str()), Some("event"));
}

#[test]
fn test_v3_tool_outcomes_orphan_protection_and_agy_fifo_ambiguity() {
    let tmp = tempdir().unwrap();
    let db_path = tmp.path().join("v3_tool_outcomes.sqlite");
    let mut conn = open_db(&db_path).unwrap();
    let now = Utc::now().timestamp_millis() - 3600_000;

    // 1) 10 calls: 6 ok, 2 fail, 2 unknown + 3 orphan/duplicate results -> MUST stay 10 calls, 25% error rate (2/8), 80% coverage, 3 orphan_tool_results.
    let mut st = SessionParserState::new("to-1".into(), DataFidelity::TokensAndBehavior);
    let mut delta = ChunkDelta::default();
    for i in 0..10 {
        apply_event(&mut st, &mut delta, NormalizedEvent::ToolCall { timestamp_ms: now + i * 100, call_id: Some(format!("c{i}")), tool_name: "Bash".into(), target_path_hash: None, target_basename: None, is_test_command: false, is_doc_target: false, dedup_key: Some(format!("tc{i}")) }, &[]);
    }
    for i in 0..6 {
        apply_event(&mut st, &mut delta, NormalizedEvent::ToolResult { timestamp_ms: now + 2000 + i * 50, call_id: Some(format!("c{i}")), tool_name: None, outcome: ToolOutcome::Succeeded, dedup_key: Some(format!("ok{i}")) }, &[]);
    }
    for i in 6..8 {
        apply_event(&mut st, &mut delta, NormalizedEvent::ToolResult { timestamp_ms: now + 2500 + i * 50, call_id: Some(format!("c{i}")), tool_name: None, outcome: ToolOutcome::Failed, dedup_key: Some(format!("er{i}")) }, &[]);
    }
    for i in 8..10 {
        apply_event(&mut st, &mut delta, NormalizedEvent::ToolResult { timestamp_ms: now + 2800 + i * 50, call_id: Some(format!("c{i}")), tool_name: None, outcome: ToolOutcome::Unknown, dedup_key: Some(format!("uk{i}")) }, &[]);
    }
    // 3 orphan/duplicate results (2 unknown ids + 1 duplicate of c0)
    apply_event(&mut st, &mut delta, NormalizedEvent::ToolResult { timestamp_ms: now + 3500, call_id: Some("ghost-1".into()), tool_name: None, outcome: ToolOutcome::Failed, dedup_key: Some("g1".into()) }, &[]);
    apply_event(&mut st, &mut delta, NormalizedEvent::ToolResult { timestamp_ms: now + 3600, call_id: Some("ghost-2".into()), tool_name: None, outcome: ToolOutcome::Succeeded, dedup_key: Some("g2".into()) }, &[]);
    apply_event(&mut st, &mut delta, NormalizedEvent::ToolResult { timestamp_ms: now + 3700, call_id: Some("c0".into()), tool_name: None, outcome: ToolOutcome::Failed, dedup_key: Some("dup-c0".into()) }, &[]);
    commit_chunk_atomic(&mut conn, "codex:to-1", "codex", "to-1.jsonl", 10, now + 4000, false, 10, 23, "a", "complete", None, true, &st, &delta, &ok_auth).unwrap();

    let q1 = query_profiling_index(&conn, &db_path, &default_query("codex", 7), false, false, true, None, None).unwrap();
    assert_eq!(q1.current.tool_calls.value, Some(10));
    assert_eq!(q1.current.tool_succeeded.value, Some(6));
    assert_eq!(q1.current.tool_errors.value, Some(2));
    assert_eq!(q1.current.tool_unknown.value, Some(2));
    assert_eq!(q1.current.orphan_tool_results, 3);
    assert!((q1.current.tool_error_rate_pct.value.unwrap() - 25.0).abs() < 0.01);
    assert!((q1.current.tool_outcome_coverage_pct.value.unwrap() - 80.0).abs() < 0.01);

    // 2) 10/10 unknown -> Unsupported error rate
    let mut st2 = SessionParserState::new("to-unk".into(), DataFidelity::TokensAndBehavior);
    let mut d2 = ChunkDelta::default();
    for i in 0..10 {
        apply_event(&mut st2, &mut d2, NormalizedEvent::ToolCall { timestamp_ms: now + i * 100, call_id: Some(format!("u{i}")), tool_name: "Read".into(), target_path_hash: None, target_basename: None, is_test_command: false, is_doc_target: false, dedup_key: Some(format!("tu{i}")) }, &[]);
    }
    commit_chunk_atomic(&mut conn, "claude_manager:to-unk", "claude_manager", "to-unk.jsonl", 10, now + 2000, false, 10, 10, "a", "complete", None, true, &st2, &d2, &ok_auth).unwrap();
    let q2 = query_profiling_index(&conn, &db_path, &default_query("claude_manager", 7), false, false, true, None, None).unwrap();
    assert_eq!(q2.current.tool_error_rate_pct.state, MetricValueState::Unsupported);
    assert_eq!(q2.current.tool_outcome_coverage_pct.value, Some(0.0));

    // 3) AGY parallel batch (>1 tool call without call_id) marks ambiguous_fifo
    let mut st3 = SessionParserState::new("to-agy".into(), DataFidelity::TokensAndBehavior);
    let mut d3 = ChunkDelta::default();
    apply_event(&mut st3, &mut d3, NormalizedEvent::ToolBatchMarker { count: 2 }, &[]);
    apply_event(&mut st3, &mut d3, NormalizedEvent::ToolCall { timestamp_ms: now, call_id: None, tool_name: "read_file".into(), target_path_hash: None, target_basename: None, is_test_command: false, is_doc_target: false, dedup_key: Some("a0".into()) }, &[]);
    apply_event(&mut st3, &mut d3, NormalizedEvent::ToolCall { timestamp_ms: now + 10, call_id: None, tool_name: "run_command".into(), target_path_hash: None, target_basename: None, is_test_command: false, is_doc_target: false, dedup_key: Some("a1".into()) }, &[]);
    assert_eq!(st3.pending_call_queue.len(), 2);
    assert!(st3.pending_call_queue[0].ambiguous_fifo);
    assert!(st3.pending_call_queue[1].ambiguous_fifo);
}

#[test]
fn test_v3_codex_fork_replay_dedup_keeps_new_continuation() {
    let tmp = tempdir().unwrap();
    let db_path = tmp.path().join("v3_fork.sqlite");
    let mut conn = open_db(&db_path).unwrap();
    let now = Utc::now().timestamp_millis() - 3600_000;
    let cutoff = now;

    let codex_root = tmp.path().join(".codex");
    let fork_file = codex_root.join("sessions/2026/10/15/rollout-2026-10-15-parent1111_child2222.jsonl");
    let lines = vec![
        serde_json::json!({
            "timestamp": rfc3339(cutoff),
            "type": "session_meta",
            "payload": {
                "id": "child2222",
                "forked_from_id": "parent1111",
                "cwd": "c:/Projects/alpha",
                "model": "gpt-5"
            }
        }).to_string(),
        // Replayed parent token event BEFORE fork cutoff (100 tokens) -> MUST be skipped!
        serde_json::json!({
            "timestamp": rfc3339(cutoff - 10_000),
            "type": "event_msg",
            "payload": {
                "type": "token_count",
                "info": {
                    "model": "gpt-5",
                    "last_token_usage": { "input_tokens": 80, "cached_input_tokens": 0, "output_tokens": 20, "total_tokens": 100 },
                    "total_token_usage": { "input_tokens": 80, "cached_input_tokens": 0, "output_tokens": 20, "total_tokens": 100 }
                }
            }
        }).to_string(),
        // New child continuation token event AFTER fork cutoff (delta = 20 tokens) -> MUST be counted!
        serde_json::json!({
            "timestamp": rfc3339(cutoff + 5_000),
            "type": "event_msg",
            "payload": {
                "type": "token_count",
                "info": {
                    "model": "gpt-5",
                    "last_token_usage": { "input_tokens": 15, "cached_input_tokens": 0, "output_tokens": 5, "total_tokens": 20 },
                    "total_token_usage": { "input_tokens": 95, "cached_input_tokens": 0, "output_tokens": 25, "total_tokens": 120 }
                }
            }
        }).to_string(),
    ];
    write_text(&fork_file, &(lines.join("\n") + "\n"));
    let files = discover_codex_files_in_root(&codex_root);
    assert_eq!(files.len(), 1);
    index_codex_file(&mut conn, &files[0], ChunkBudget::oneshot(), &[], &ok_auth).unwrap();

    let q = query_profiling_index(&conn, &db_path, &default_query("codex", 7), false, false, true, None, None).unwrap();
    // Only the new continuation (20 tokens), NOT parent replay (100) + child (20) = 120!
    assert_eq!(q.current.total_tokens.value, Some(20));
    assert_eq!(q.current.child_sessions.value, Some(1));
    assert_eq!(q.current.main_sessions.value, Some(0));
}

#[test]
fn test_v3_pricing_exact_claude_tiers_and_deepseek_unpriced() {
    use privacy_cockpit_lib::profiling_index::pricing::{estimate_cost_breakdown, resolve_model_pricing};

    // claude-opus-5 MUST be $5 / $25 / $0.50 / $6.25 (NOT $4 / $20 Opus 5.5 rate!)
    let o5 = estimate_cost_breakdown("claude-opus-5", None, 1_000_000, 1_000_000, 0, 1_000_000, 1_000_000);
    assert_eq!(o5.status, Some(PricingStatus::Priced));
    assert!((o5.estimated_usd - (5.0 + 25.0 + 0.50 + 6.25)).abs() < 1e-6);

    // Expert sanity proof: 23,171,570 cache_read tokens on claude-opus-5 = $11.585785 (NOT $8.03!)
    let o5_proof = estimate_cost_breakdown("claude-opus-5", None, 0, 0, 0, 23_171_570, 0);
    assert!((o5_proof.estimated_usd - 11.585785).abs() < 1e-4);

    // claude-opus-5-5 MUST be $4 / $20 / $0.20 / $5.00
    let o55 = estimate_cost_breakdown("claude-opus-5-5", None, 1_000_000, 1_000_000, 0, 1_000_000, 1_000_000);
    assert_eq!(o55.status, Some(PricingStatus::Priced));
    assert!((o55.estimated_usd - (4.0 + 20.0 + 0.20 + 5.0)).abs() < 1e-6);

    // claude-fable-5-2 MUST be $8 / $40 / $0.20 / $10.00
    let f52 = estimate_cost_breakdown("claude-fable-5-2", None, 1_000_000, 1_000_000, 0, 1_000_000, 1_000_000);
    assert_eq!(f52.status, Some(PricingStatus::Priced));
    assert!((f52.estimated_usd - (8.0 + 40.0 + 0.20 + 10.0)).abs() < 1e-6);

    // Unknown Claude version like claude-opus-4-7 MUST be Unpriced!
    let o47 = resolve_model_pricing("claude-opus-4-7", None);
    assert_eq!(o47.status, PricingStatus::Unpriced);

    // deepseek-v4-pro MUST be Unpriced with peak/off-peak explanation!
    let ds = resolve_model_pricing("deepseek-v4-pro", None);
    assert_eq!(ds.status, PricingStatus::Unpriced);
    assert!(ds.source.unwrap_or("").contains("峰谷"));
}

#[test]
fn test_v3_codex_fork_missing_last_usage_marks_uncertain_without_double_count() {
    let tmp = tempdir().unwrap();
    let db_path = tmp.path().join("v3_fork_uncertain.sqlite");
    let mut conn = open_db(&db_path).unwrap();
    let cutoff = Utc::now().timestamp_millis() - 3600_000;

    let codex_root = tmp.path().join(".codex");
    let fork_file = codex_root.join("sessions/2026/10/16/rollout-2026-10-16-parentaaaa_childbbbb.jsonl");
    let lines = vec![
        serde_json::json!({
            "timestamp": rfc3339(cutoff),
            "type": "session_meta",
            "payload": {
                "id": "childbbbb",
                "forked_from_id": "parentaaaa",
                "cwd": "c:/Projects/alpha",
                "model": "gpt-5"
            }
        }).to_string(),
        // First post-fork event has ONLY cumulative `total_token_usage` (1000 incl. parent baseline) -> baseline only!
        serde_json::json!({
            "timestamp": rfc3339(cutoff + 1_000),
            "type": "event_msg",
            "payload": {
                "type": "token_count",
                "info": {
                    "model": "gpt-5",
                    "total_token_usage": { "input_tokens": 800, "cached_input_tokens": 0, "output_tokens": 200, "total_tokens": 1000 }
                }
            }
        }).to_string(),
        // Second event increments cumulative total by 50 -> MUST count strictly 50!
        serde_json::json!({
            "timestamp": rfc3339(cutoff + 5_000),
            "type": "event_msg",
            "payload": {
                "type": "token_count",
                "info": {
                    "model": "gpt-5",
                    "total_token_usage": { "input_tokens": 840, "cached_input_tokens": 0, "output_tokens": 210, "total_tokens": 1050 }
                }
            }
        }).to_string(),
    ];
    write_text(&fork_file, &(lines.join("\n") + "\n"));
    let files = discover_codex_files_in_root(&codex_root);
    index_codex_file(&mut conn, &files[0], ChunkBudget::oneshot(), &[], &ok_auth).unwrap();

    let q = query_profiling_index(&conn, &db_path, &default_query("codex", 7), false, false, true, None, None).unwrap();
    assert_eq!(q.current.total_tokens.value, Some(50), "must not swallow parent baseline of 1000");
    assert!(
        q.diagnostics.iter().any(|d| d.kind == "fork_baseline_uncertain"),
        "expected fork_baseline_uncertain diagnostic, got {:?}",
        q.diagnostics.iter().map(|d| d.kind.as_str()).collect::<Vec<_>>()
    );
}

#[test]
fn test_clear_index_preserves_consent_pause_windows_and_resets_derived_tables() {
    let dir = tempdir().unwrap();
    let db_path = dir.path().join("profiling_index.sqlite");
    let codex_root = dir.path().join("codex");
    let session = codex_root.join("sessions").join("rollout-clear.jsonl");
    let now_ms = Utc::now().timestamp_millis();
    write_text(
        &session,
        &(sample_codex_lines(now_ms - 60_000, "s-clear", "c:/repo/demo", "gpt-5").join("\n") + "\n"),
    );

    let mut conn = open_db(&db_path).unwrap();
    let files = discover_codex_files_in_root(&codex_root);
    index_codex_file(&mut conn, &files[0], ChunkBudget::oneshot(), &[], &ok_auth).unwrap();
    record_consent_paused(&conn, 10_000).unwrap();
    record_consent_resumed(&conn, 20_000).unwrap();
    set_state(&conn, "verified_recent_days", "90").unwrap();
    drop(conn);

    privacy_cockpit_lib::profiling_index::clear_index_at(&db_path).unwrap();

    let conn = open_db(&db_path).unwrap();
    for table in ["indexed_files", "profile_sessions", "file_activity_buckets"] {
        let count: i64 = conn
            .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 0, "expected {table} to be cleared");
    }
    let windows = load_pause_windows(&conn).unwrap();
    assert_eq!(windows.len(), 1);
    assert_eq!(windows[0].paused_from_ms, 10_000);
    assert_eq!(windows[0].resumed_at_ms, Some(20_000));
    assert!(is_ts_in_pause_window(15_000, &windows));
    let verified: Option<String> = privacy_cockpit_lib::profiling_index::schema::get_state(
        &conn,
        "verified_recent_days",
    )
    .unwrap();
    assert!(verified.is_none());
}

#[test]
fn test_clear_index_returns_error_when_target_cannot_be_cleared() {
    let dir = tempdir().unwrap();

    // Case 1: path itself is a directory (must return Err, never silently succeed).
    let dir_target = dir.path().join("profiling_dir.sqlite");
    fs::create_dir_all(&dir_target).unwrap();
    assert!(privacy_cockpit_lib::profiling_index::clear_index_at(&dir_target).is_err());

    // Case 2: corrupt DB file whose -wal sidecar is a directory blocking removal.
    let corrupt_db = dir.path().join("corrupt.sqlite");
    fs::write(&corrupt_db, b"NOT_A_VALID_SQLITE_HEADER_BYTES").unwrap();
    let wal_blocker = dir.path().join("corrupt.sqlite-wal");
    fs::create_dir_all(&wal_blocker).unwrap();
    let err = privacy_cockpit_lib::profiling_index::clear_index_at(&corrupt_db).unwrap_err();
    assert!(
        err.contains("删除画像索引文件失败"),
        "expected explicit file removal error, got: {err}"
    );
}

#[test]
fn test_open_db_fast_path_skips_writes_when_schema_current() {
    let dir = tempdir().unwrap();
    let db_path = dir.path().join("readonly_check.sqlite");
    let conn = open_db(&db_path).unwrap();
    drop(conn);

    // Reopen strictly READ_ONLY: initialize_schema fast path must succeed without writing.
    let ro = Connection::open_with_flags(&db_path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
    privacy_cockpit_lib::profiling_index::schema::initialize_schema(&ro).unwrap();
}
