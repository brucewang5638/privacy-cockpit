//! Unified local profiling index coordinator (M1).
//!
//! Coordinates privacy consent gating, hot-data-first prioritized scanning,
//! chunked background execution, pause/resume, historical token cache backfill,
//! and safe index clearing.

pub mod antigravity_adapter;
pub mod claude_adapter;
pub mod codex_adapter;
pub mod disk_adapter;
mod sync_slot;

pub use cockpit_profiling::{pricing, query, schema, state_machine, types};

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::{Mutex, OnceLock};

use chrono::Utc;
use tauri::{AppHandle, Emitter};

use crate::modules::{account, codex_session_usage, privacy_vault};

use self::antigravity_adapter::{
    discover_antigravity_transcripts, index_antigravity_file_with_workspace_or_record_error,
    load_default_antigravity_workspace_map,
};
use self::claude_adapter::{discover_claude_files, index_claude_file_or_record_error};
use self::codex_adapter::{
    backfill_from_codex_usage_db, discover_codex_files, file_mtime_ms,
    index_codex_file_or_record_error, ChunkBudget, DiscoveredFile,
};
use self::disk_adapter::{discover_disk_agent_files, index_disk_file};
use self::query::{build_index_status, query_profiling_index};
use self::schema::{
    get_state, load_pause_windows, open_db, record_consent_paused, record_consent_resumed,
    set_state, PROFILING_DB_FILE,
};
use self::types::{
    ProfilingIndexStatus, ProfilingProgressEvent, ProfilingQueryRequest, ProfilingQueryResponse,
    ProfilingSyncRequest,
};

pub const PROFILING_PROGRESS_EVENT: &str = "profiling:index-progress";
/// Cooldown after a clean sync during which non-forced switches only read the SQLite index.
const SYNC_COOLDOWN_MS: i64 = 45_000;

static SYNC_MUTEX: OnceLock<Mutex<()>> = OnceLock::new();
static SYNC_SLOT: sync_slot::SyncSlot = sync_slot::SyncSlot::new();
static IS_PAUSED: AtomicBool = AtomicBool::new(false);
static ABORT_REQUESTED: AtomicBool = AtomicBool::new(false);
static LAST_CLEAN_SYNC_AT_MS: AtomicI64 = AtomicI64::new(0);
static PRIORITY_AGENT: OnceLock<Mutex<Option<String>>> = OnceLock::new();
static LAST_ERROR: OnceLock<Mutex<Option<String>>> = OnceLock::new();

fn sync_mutex() -> &'static Mutex<()> {
    SYNC_MUTEX.get_or_init(|| Mutex::new(()))
}

fn priority_slot() -> &'static Mutex<Option<String>> {
    PRIORITY_AGENT.get_or_init(|| Mutex::new(None))
}

fn last_error_slot() -> &'static Mutex<Option<String>> {
    LAST_ERROR.get_or_init(|| Mutex::new(None))
}

pub fn default_db_path() -> Result<PathBuf, String> {
    Ok(account::get_data_dir()?.join(PROFILING_DB_FILE))
}

fn check_active_auth() -> Result<(), String> {
    if ABORT_REQUESTED.load(Ordering::Acquire) || IS_PAUSED.load(Ordering::Acquire) {
        return Err("画像索引已暂停。".to_string());
    }
    if crate::modules::app_lifecycle::is_shutdown_started() {
        return Err("应用正在退出，已中止画像索引。".to_string());
    }
    privacy_vault::assert_collection_authorized().map(|_| ())
}

/// Immediately called when the user toggles local usage stats consent.
/// - `false`: aborts any in-flight scan/commit and records `paused_from_ms`.
/// - `true`: closes the open pause window so paused-period records are NOT backfilled.
pub fn notify_consent_changed(enabled: bool) {
    let now_ms = Utc::now().timestamp_millis();
    LAST_CLEAN_SYNC_AT_MS.store(0, Ordering::Release);
    if !enabled {
        ABORT_REQUESTED.store(true, Ordering::Release);
        IS_PAUSED.store(true, Ordering::Release);
    } else {
        ABORT_REQUESTED.store(false, Ordering::Release);
        IS_PAUSED.store(false, Ordering::Release);
    }
    if let Ok(path) = default_db_path() {
        if let Ok(conn) = open_db(&path) {
            let _ = if enabled {
                record_consent_resumed(&conn, now_ms)
            } else {
                record_consent_paused(&conn, now_ms)
            };
        }
    }
}

pub fn pause_sync() {
    IS_PAUSED.store(true, Ordering::Release);
    ABORT_REQUESTED.store(true, Ordering::Release);
}

fn is_sqlite_corruption_error(message: &str) -> bool {
    let lower = message.to_ascii_lowercase();
    lower.contains("not a database")
        || lower.contains("malformed")
        || lower.contains("corrupt")
        || lower.contains("file is encrypted")
}

fn remove_index_files_checked(path: &Path) -> Result<(), String> {
    for suffix in ["", "-wal", "-shm"] {
        let p = PathBuf::from(format!("{}{}", path.display(), suffix));
        match std::fs::remove_file(&p) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => {
                return Err(format!("删除画像索引文件失败 ({}): {e}", p.display()));
            }
        }
    }
    Ok(())
}

pub fn clear_index_at(path: &Path) -> Result<(), String> {
    struct PauseGuard;
    impl Drop for PauseGuard {
        fn drop(&mut self) {
            IS_PAUSED.store(false, Ordering::Release);
            ABORT_REQUESTED.store(false, Ordering::Release);
        }
    }

    ABORT_REQUESTED.store(true, Ordering::Release);
    IS_PAUSED.store(true, Ordering::Release);
    let _pause_guard = PauseGuard;
    let _guard = sync_mutex().lock().unwrap_or_else(|e| e.into_inner());

    if path.exists() {
        if path.is_dir() {
            return Err(format!("画像索引路径异常（目标是目录）: {}", path.display()));
        }
        let clear_res = open_db(path)
            .and_then(|mut conn| schema::clear_derived_index_preserving_consent(&mut conn));
        if let Err(err) = clear_res {
            if is_sqlite_corruption_error(&err) {
                remove_index_files_checked(path)?;
            } else {
                return Err(err);
            }
        }
    }

    LAST_CLEAN_SYNC_AT_MS.store(0, Ordering::Release);
    if let Ok(mut e) = last_error_slot().lock() {
        *e = None;
    }
    Ok(())
}

pub fn clear_index() -> Result<(), String> {
    let path = default_db_path()?;
    clear_index_at(&path)
}

pub fn get_index_status() -> Result<ProfilingIndexStatus, String> {
    let path = default_db_path()?;
    let conn = open_db(&path)?;
    let authorized = privacy_vault::assert_collection_authorized().is_ok();
    let prio = priority_slot().lock().ok().and_then(|g| g.clone());
    let err = last_error_slot().lock().ok().and_then(|g| g.clone());
    build_index_status(
        &conn,
        &path,
        SYNC_SLOT.busy(),
        IS_PAUSED.load(Ordering::Acquire),
        authorized,
        prio,
        err,
    )
}

pub fn query_index(req: ProfilingQueryRequest) -> Result<ProfilingQueryResponse, String> {
    privacy_vault::assert_collection_authorized()?;
    let path = default_db_path()?;
    let conn = open_db(&path)?;
    let authorized = true;
    let prio = priority_slot().lock().ok().and_then(|g| g.clone());
    let err = last_error_slot().lock().ok().and_then(|g| g.clone());
    query_profiling_index(
        &conn,
        &path,
        &req,
        SYNC_SLOT.busy(),
        IS_PAUSED.load(Ordering::Acquire),
        authorized,
        prio,
        err,
    )
}

fn prioritize_and_sort(files: &mut [DiscoveredFile], priority_agent: Option<&str>) {
    let now_ms = Utc::now().timestamp_millis();
    let hot_cutoff = now_ms - 7 * 86_400_000;
    let warm_cutoff = now_ms - 30 * 86_400_000;
    files.sort_by(|a, b| {
        let a_prio = priority_agent.is_some_and(|p| a.agent_id == p);
        let b_prio = priority_agent.is_some_and(|p| b.agent_id == p);
        let tier = |f: &DiscoveredFile, prio: bool| {
            let t = if f.mtime_ms >= hot_cutoff {
                0
            } else if f.mtime_ms >= warm_cutoff {
                1
            } else {
                2
            };
            (if prio { 0 } else { 1 }, t)
        };
        tier(a, a_prio)
            .cmp(&tier(b, b_prio))
            .then_with(|| b.mtime_ms.cmp(&a.mtime_ms))
    });
}

fn emit_progress(app: Option<&AppHandle>, db_path: &Path, phase: &str, current_agent: Option<&str>, processed: usize) {
    let Some(handle) = app else { return };
    if let Ok(conn) = open_db(db_path) {
        let prio = priority_slot().lock().ok().and_then(|g| g.clone());
        let err = last_error_slot().lock().ok().and_then(|g| g.clone());
        if let Ok(status) = build_index_status(
            &conn,
            db_path,
            SYNC_SLOT.busy(),
            IS_PAUSED.load(Ordering::Acquire),
            privacy_vault::assert_collection_authorized().is_ok(),
            prio,
            err,
        ) {
            let _ = handle.emit(
                PROFILING_PROGRESS_EVENT,
                ProfilingProgressEvent {
                    status,
                    phase: phase.to_string(),
                    current_agent: current_agent.map(str::to_string),
                    processed_in_run: processed,
                },
            );
        }
    }
}

/// Starts or reprioritizes the incremental background profiling sync.
pub fn start_index_sync(
    app: Option<AppHandle>,
    req: ProfilingSyncRequest,
) -> Result<ProfilingIndexStatus, String> {
    privacy_vault::assert_collection_authorized()?;
    IS_PAUSED.store(false, Ordering::Release);
    ABORT_REQUESTED.store(false, Ordering::Release);

    if let Ok(mut p) = priority_slot().lock() {
        *p = req.priority_agent.clone().filter(|s| !s.is_empty() && s != "all");
    }

    let rebuild = req.rebuild;
    let mut status = get_index_status()?;
    if status.is_indexing {
        return Ok(status);
    }
    if !rebuild && !req.force {
        let last_clean = LAST_CLEAN_SYNC_AT_MS.load(Ordering::Acquire);
        let now_ms = Utc::now().timestamp_millis();
        let req_days = req.range_days.unwrap_or(30);
        if last_clean > 0
            && now_ms.saturating_sub(last_clean) < SYNC_COOLDOWN_MS
            && status.partial_files == 0
            && status.deferred_files == 0
            && status.failed_files == 0
            && status.verified_recent_days >= req_days
        {
            return Ok(status);
        }
    }
    // 冷却检查不占用名额，避免吞掉并发的强制刷新。只有原子占位成功才可启动线程。
    let Some(reservation) = SYNC_SLOT.reserve() else {
        return get_index_status();
    };
    status.is_indexing = true;
    std::thread::Builder::new()
        .name("profiling-indexer".into())
        .spawn(move || {
            let _ = run_sync_blocking(app.as_ref(), rebuild, reservation);
        })
        .map_err(|e| format!("无法启动画像索引线程: {e}"))?;
    Ok(status)
}

fn run_sync_blocking(
    app: Option<&AppHandle>,
    rebuild: bool,
    reservation: sync_slot::Reservation<'_>,
) -> Result<(), String> {
    let _guard = sync_mutex()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    // 等待清理任务期间授权可能发生变化。
    check_active_auth()?;
    if let Ok(mut e) = last_error_slot().lock() {
        *e = None;
    }

    let db_path = default_db_path()?;
    let mut processed = 0usize;
    let res = (|| -> Result<(), String> {
        let mut conn = open_db(&db_path)?;
        if rebuild {
            let pause_windows = load_pause_windows(&conn)?;
            schema::drop_derived_tables(&conn)?;
            schema::create_derived_tables(&conn)?;
            let _ = pause_windows;
        }
        let pause_windows = load_pause_windows(&conn)?;

        let mut files = Vec::new();
        files.extend(discover_codex_files());
        files.extend(discover_claude_files());
        files.extend(discover_antigravity_transcripts());
        files.extend(discover_disk_agent_files());

        let agy_ws_map = load_default_antigravity_workspace_map();

        let prio = priority_slot().lock().ok().and_then(|g| g.clone());
        prioritize_and_sort(&mut files, prio.as_deref());

        let now_ms = Utc::now().timestamp_millis();
        let mut hot_done = false;
        let hot_cutoff = now_ms - 7 * 86_400_000;

        let _ = set_state(&conn, "discovered_total_files", &files.len().to_string());
        emit_progress(app, &db_path, "discovering", None, 0);

        // Historical backfill from existing Codex token DB (skip when source DB size & mtime unchanged).
        if let Ok(codex_db) = codex_session_usage::default_codex_usage_db_path() {
            if let Ok(meta) = std::fs::metadata(&codex_db) {
                let src_size = meta.len().to_string();
                let src_mtime = file_mtime_ms(&meta).to_string();
                let prev_size = get_state(&conn, "codex_backfill_src_size").ok().flatten();
                let prev_mtime = get_state(&conn, "codex_backfill_src_mtime_ms").ok().flatten();
                let needs_backfill = rebuild
                    || prev_size.as_deref() != Some(src_size.as_str())
                    || prev_mtime.as_deref() != Some(src_mtime.as_str());
                if needs_backfill {
                    if backfill_from_codex_usage_db(&mut conn, &codex_db, &pause_windows, &check_active_auth).is_ok() {
                        let _ = set_state(&conn, "codex_backfill_src_size", &src_size);
                        let _ = set_state(&conn, "codex_backfill_src_mtime_ms", &src_mtime);
                    }
                }
            }
        }

        for file in &files {
            check_active_auth()?;
            let budget = ChunkBudget::background();
            loop {
                check_active_auth()?;
                let r = match file.agent_id {
                    "codex" => index_codex_file_or_record_error(&mut conn, file, budget.clone(), &pause_windows, &check_active_auth),
                    "claude_manager" => index_claude_file_or_record_error(&mut conn, file, budget.clone(), &pause_windows, &check_active_auth),
                    "antigravity" => {
                        let conv_id = file
                            .file_key
                            .strip_prefix("antigravity:")
                            .unwrap_or(&file.file_key);
                        let hint = agy_ws_map
                            .get(conv_id)
                            .map(|(p, n)| (p.as_str(), n.as_str()));
                        index_antigravity_file_with_workspace_or_record_error(
                            &mut conn,
                            file,
                            hint,
                            budget.clone(),
                            &pause_windows,
                            &check_active_auth,
                        )
                    }
                    _ => index_disk_file(&mut conn, file, &pause_windows, &check_active_auth),
                };
                match r {
                    Ok(true) => break,
                    Ok(false) => {
                        // Yield briefly between chunks so UI & other SQLite readers stay responsive.
                        std::thread::sleep(std::time::Duration::from_millis(12));
                    }
                    Err(e) => {
                        if check_active_auth().is_err() {
                            return Err(e);
                        }
                        break;
                    }
                }
            }
            processed += 1;
            if processed == 1 || processed == 3 || processed == 5 {
                let _ = set_state(&conn, "last_updated_at_ms", &Utc::now().timestamp_millis().to_string());
                emit_progress(app, &db_path, "first_batch", Some(file.agent_id), processed);
            } else if !hot_done && file.mtime_ms < hot_cutoff {
                hot_done = true;
                let _ = set_state(&conn, "verified_recent_days", "7");
                let _ = set_state(&conn, "last_updated_at_ms", &Utc::now().timestamp_millis().to_string());
                emit_progress(app, &db_path, "hot_complete", Some(file.agent_id), processed);
            } else if processed % 8 == 0 {
                let _ = set_state(&conn, "last_updated_at_ms", &Utc::now().timestamp_millis().to_string());
                emit_progress(app, &db_path, "indexing", Some(file.agent_id), processed);
            }
        }

        let _ = set_state(&conn, "discovered_total_files", "0");
        // Scan-progress marker only (indicates files discovered up to 90d were visited;
        // NOT a guarantee of complete historical coverage for growth comparisons).
        let _ = set_state(&conn, "verified_recent_days", "90");
        let _ = set_state(&conn, "last_updated_at_ms", &Utc::now().timestamp_millis().to_string());
        LAST_CLEAN_SYNC_AT_MS.store(Utc::now().timestamp_millis(), Ordering::Release);
        Ok(())
    })();

    if let Err(ref e) = res {
        if let Ok(db_path) = default_db_path() {
            if let Ok(conn) = open_db(&db_path) {
                let _ = set_state(&conn, "discovered_total_files", "0");
            }
        }
        if let Ok(mut slot) = last_error_slot().lock() {
            *slot = Some(e.clone());
        }
    }
    drop(reservation);
    res?;
    emit_progress(app, &db_path, "complete", None, processed);
    Ok(())
}
