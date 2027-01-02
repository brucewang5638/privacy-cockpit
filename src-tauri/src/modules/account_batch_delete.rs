//! Codex 与 Antigravity 共用的批量删除协调器。仅在内存锁内推进状态，磁盘和客户端操作在锁外执行。
mod job;
pub use job::BatchDeleteStatus;
pub(crate) use job::Platform;
use job::{Job, Next};

use crate::modules::{account, codex_account, codex_local_access, logger};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::Duration;

const CODEX_BATCH_DELETE_JOBS_DIR: &str = "codex_batch_delete_jobs";
const ANTIGRAVITY_BATCH_DELETE_JOBS_DIR: &str = "antigravity_batch_delete_jobs";
const ANTIGRAVITY_BATCH_DELETE_PREFIX: &str = "antigravity-delete-";
static JOBS: LazyLock<Mutex<HashMap<String, Job>>> = LazyLock::new(|| Mutex::new(HashMap::new()));
static BATCH_DELETE_SNAPSHOT_LOCK: Mutex<()> = Mutex::new(());

fn now_unix_seconds() -> i64 {
    chrono::Utc::now().timestamp()
}

fn get_batch_delete_jobs_dir(job_id: &str) -> PathBuf {
    let data_dir = account::get_data_dir()
        .or_else(|_| account::resolve_data_dir())
        .unwrap_or_else(|_| crate::modules::data_paths::fallback_data_dir());
    data_dir.join(if job_id.starts_with(ANTIGRAVITY_BATCH_DELETE_PREFIX) {
        ANTIGRAVITY_BATCH_DELETE_JOBS_DIR
    } else {
        CODEX_BATCH_DELETE_JOBS_DIR
    })
}

fn sanitize_codex_batch_delete_job_id(job_id: &str) -> Result<String, String> {
    let trimmed = job_id.trim();
    if trimmed.is_empty() {
        return Err("批量删除任务 ID 为空".to_string());
    }
    if !trimmed
        .chars()
        .all(|ch| ch.is_ascii_alphanumeric() || ch == '-' || ch == '_')
    {
        return Err("批量删除任务 ID 不合法".to_string());
    }
    Ok(trimmed.to_string())
}

fn codex_batch_delete_job_snapshot_path(job_id: &str) -> Result<PathBuf, String> {
    let safe_id = sanitize_codex_batch_delete_job_id(job_id)?;
    Ok(get_batch_delete_jobs_dir(&safe_id).join(format!("{}.json", safe_id)))
}

fn ensure_codex_batch_delete_jobs_dir(path: &Path) -> Result<(), String> {
    if path.is_dir() {
        return Ok(());
    }
    if path.exists() {
        return Err(format!(
            "创建 Codex 批量删除任务目录失败: path={} 不是目录",
            path.display()
        ));
    }
    fs::create_dir(path).map_err(|error| {
        format!(
            "创建 Codex 批量删除任务目录失败: path={}, error={}",
            path.display(),
            error
        )
    })
}

fn save_codex_batch_delete_job_snapshot(job_id: &str, job: &Job) -> Result<(), String> {
    let path = codex_batch_delete_job_snapshot_path(job_id)?;
    if let Some(parent) = path.parent() {
        ensure_codex_batch_delete_jobs_dir(parent)?;
    }
    let content = serde_json::to_string_pretty(job)
        .map_err(|error| format!("序列化 Codex 批量删除任务失败: {}", error))?;
    let tmp_path = path.with_extension("json.tmp");
    fs::write(&tmp_path, content).map_err(|error| {
        format!(
            "写入 Codex 批量删除任务快照失败: path={}, error={}",
            tmp_path.display(),
            error
        )
    })?;
    fs::rename(&tmp_path, &path).map_err(|error| {
        let _ = fs::remove_file(&tmp_path);
        format!(
            "更新 Codex 批量删除任务快照失败: path={}, error={}",
            path.display(),
            error
        )
    })
}

fn save_codex_batch_delete_job_snapshot_best_effort(job_id: &str, job: &Job) {
    if let Err(error) = save_codex_batch_delete_job_snapshot(job_id, job) {
        logger::log_warn(&format!(
            "[Codex Batch Delete] 保存任务快照失败: job_id={}, error={}",
            job_id, error
        ));
    }
}

fn load_codex_batch_delete_job_snapshot(job_id: &str) -> Result<Option<Job>, String> {
    let path = codex_batch_delete_job_snapshot_path(job_id)?;
    if !path.exists() {
        return Ok(None);
    }
    let content = fs::read_to_string(&path).map_err(|error| {
        format!(
            "读取 Codex 批量删除任务快照失败: path={}, error={}",
            path.display(),
            error
        )
    })?;
    let mut job: Job = serde_json::from_str(&content).map_err(|error| {
        format!(
            "解析 Codex 批量删除任务快照失败: path={}, error={}",
            path.display(),
            error
        )
    })?;
    job.recover();
    Ok(Some(job))
}

fn remove_codex_batch_delete_job_snapshot(job_id: &str) {
    if let Ok(path) = codex_batch_delete_job_snapshot_path(job_id) {
        let _ = fs::remove_file(path);
    }
}

fn ensure_codex_batch_delete_job_loaded(job_id: &str) -> Result<(), String> {
    {
        let jobs = JOBS.lock().unwrap_or_else(|e| e.into_inner());
        if jobs.contains_key(job_id) {
            return Ok(());
        }
    }
    let _snapshot_lock = BATCH_DELETE_SNAPSHOT_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if JOBS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .contains_key(job_id)
    {
        return Ok(());
    }
    let Some(job) = load_codex_batch_delete_job_snapshot(job_id)? else {
        return Err("批量删除任务不存在".to_string());
    };
    let mut jobs = JOBS.lock().unwrap_or_else(|e| e.into_inner());
    jobs.entry(job_id.to_string()).or_insert(job);
    Ok(())
}

pub(crate) fn status(job_id: &str) -> Result<BatchDeleteStatus, String> {
    ensure_codex_batch_delete_job_loaded(job_id)?;
    let jobs = JOBS.lock().unwrap_or_else(|e| e.into_inner());
    let job = jobs
        .get(job_id)
        .ok_or_else(|| "批量删除任务不存在".to_string())?;
    Ok(job.status(job_id))
}

async fn run_account_pool_cleanup_best_effort<F>(
    scope: &str,
    account_count: usize,
    timeout: Duration,
    cleanup: F,
) where
    F: std::future::Future<Output = Result<(), String>>,
{
    if account_count == 0 {
        return;
    }
    match tokio::time::timeout(timeout, cleanup).await {
        Ok(Ok(())) => {}
        Ok(Err(error)) => {
            logger::log_warn(&format!(
                "[Codex Delete] 删除前移除 API 服务账号池引用失败，继续删除本地账号: scope={}, account_count={}, error={}",
                scope,
                account_count,
                error
            ));
        }
        Err(_) => {
            logger::log_warn(&format!(
                "[Codex Delete] 删除前移除 API 服务账号池引用超时，继续删除本地账号: scope={}, account_count={}",
                scope,
                account_count
            ));
        }
    }
}

async fn cleanup_accounts_from_api_service_best_effort(scope: &str, account_ids: &[String]) {
    run_account_pool_cleanup_best_effort(
        scope,
        account_ids.len(),
        Duration::from_secs(5),
        codex_local_access::remove_deleted_accounts_from_local_access_pool(account_ids),
    )
    .await;
}

pub(crate) fn cleanup_after_delete(scope: String, account_ids: Vec<String>) {
    if account_ids.is_empty() {
        return;
    }
    tauri::async_runtime::spawn(async move {
        cleanup_accounts_from_api_service_best_effort(&scope, &account_ids).await;
    });
}

async fn run_codex_batch_delete_job(job_id: String) {
    let platform = if job_id.starts_with(ANTIGRAVITY_BATCH_DELETE_PREFIX) {
        Platform::Antigravity
    } else {
        Platform::Codex
    };
    let antigravity = platform == Platform::Antigravity;
    loop {
        let next = {
            let mut jobs = JOBS.lock().unwrap_or_else(|e| e.into_inner());
            let Some(job) = jobs.get_mut(&job_id) else {
                return;
            };
            job.next(platform, now_unix_seconds())
        };
        let next_account_id = match next {
            Next::Delete(id) => id,
            Next::Stop { notify, cleanup } => {
                persist_batch_delete_progress(&job_id).await;
                if notify {
                    crate::modules::websocket::broadcast_data_changed("accounts_deleted");
                }
                if let Some(account_ids) = cleanup {
                    cleanup_after_delete(format!("batch_job:{job_id}"), account_ids);
                }
                return;
            }
        };
        let remove_account_id = next_account_id.clone();
        let result = tauri::async_runtime::spawn_blocking(move || {
            if antigravity {
                account::delete_accounts(&[remove_account_id])
            } else {
                codex_account::remove_account(&remove_account_id)
            }
        })
        .await
        .map_err(|error| format!("批量删除后台任务失败: {}", error))
        .and_then(|result| result);

        if result.is_ok() && !antigravity {
            let account_id = next_account_id.clone();
            if let Err(error) =
                crate::modules::wakeup_rules::remove_deleted_accounts_from_tasks(std::slice::from_ref(&account_id))
                    .await
            {
                logger::log_warn(&format!(
                    "[Codex Batch Delete] 清理唤醒任务账号引用失败: job_id={}, account_id={}, error={}",
                    job_id, account_id, error
                ));
            }
        }

        {
            let mut jobs = JOBS.lock().unwrap_or_else(|e| e.into_inner());
            let Some(job) = jobs.get_mut(&job_id) else {
                return;
            };
            job.record(next_account_id, result, now_unix_seconds());
        }
        persist_batch_delete_progress(&job_id).await;
        tokio::task::yield_now().await;
    }
}

fn persist_current_batch_delete_job(job_id: &str) {
    // 先取得磁盘锁再读最新状态，防止排队写入的旧快照撤销暂停或重新创建已清除任务。
    let _snapshot_lock = BATCH_DELETE_SNAPSHOT_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let snapshot = JOBS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(job_id)
        .cloned();
    if let Some(snapshot) = snapshot {
        save_codex_batch_delete_job_snapshot_best_effort(job_id, &snapshot);
    }
}

async fn persist_batch_delete_progress(job_id: &str) {
    let job_id = job_id.to_owned();
    let _ = tauri::async_runtime::spawn_blocking(move || persist_current_batch_delete_job(&job_id))
        .await;
}

pub(crate) fn start(
    account_ids: Vec<String>,
    platform: Platform,
) -> Result<BatchDeleteStatus, String> {
    let job = Job::new(account_ids, platform, now_unix_seconds());
    if job.is_empty() {
        return Ok(job.status(""));
    }
    let platform = match platform {
        Platform::Codex => "codex",
        Platform::Antigravity => "antigravity",
    };
    let job_id = format!("{platform}-delete-{}", uuid::Uuid::new_v4());
    // 任务快照用于崩溃恢复，但不能阻断实际删除。某些 Windows 数据目录位于
    // junction/reparse point 下时，创建新目录可能返回 ERROR_UNTRUSTED_MOUNT_POINT。
    {
        let mut jobs = JOBS.lock().unwrap_or_else(|e| e.into_inner());
        jobs.insert(job_id.clone(), job);
    }
    persist_current_batch_delete_job(&job_id);
    let task_job_id = job_id.clone();
    tauri::async_runtime::spawn(async move {
        run_codex_batch_delete_job(task_job_id).await;
    });

    status(&job_id)
}

pub(crate) fn resume(job_id: &str) -> Result<BatchDeleteStatus, String> {
    ensure_codex_batch_delete_job_loaded(job_id)?;
    let should_spawn = {
        let mut jobs = JOBS.lock().unwrap_or_else(|e| e.into_inner());
        let job = jobs
            .get_mut(job_id)
            .ok_or_else(|| "批量删除任务不存在".to_string())?;
        let Some(spawn) = job.resume(now_unix_seconds()) else {
            return Ok(job.status(job_id));
        };
        spawn
    };
    persist_current_batch_delete_job(job_id);
    if should_spawn {
        let task_job_id = job_id.to_string();
        tauri::async_runtime::spawn(async move {
            run_codex_batch_delete_job(task_job_id).await;
        });
    }
    status(job_id)
}

pub(crate) fn pause(job_id: &str) -> Result<BatchDeleteStatus, String> {
    ensure_codex_batch_delete_job_loaded(job_id)?;
    let snapshot = {
        let mut jobs = JOBS.lock().unwrap_or_else(|e| e.into_inner());
        let job = jobs
            .get_mut(job_id)
            .ok_or_else(|| "批量删除任务不存在".to_string())?;
        job.pause(now_unix_seconds());
        job.status(job_id)
    };
    persist_current_batch_delete_job(job_id);
    Ok(snapshot)
}

pub(crate) fn retry_failed(job_id: &str) -> Result<BatchDeleteStatus, String> {
    ensure_codex_batch_delete_job_loaded(job_id)?;
    {
        let mut jobs = JOBS.lock().unwrap_or_else(|e| e.into_inner());
        let job = jobs
            .get_mut(job_id)
            .ok_or_else(|| "批量删除任务不存在".to_string())?;
        if !job.retry_failed(now_unix_seconds()) {
            return Ok(job.status(job_id));
        }
    }
    persist_current_batch_delete_job(job_id);
    let task_job_id = job_id.to_string();
    tauri::async_runtime::spawn(async move {
        run_codex_batch_delete_job(task_job_id).await;
    });
    status(job_id)
}

pub(crate) fn clear(job_id: &str) {
    let _snapshot_lock = BATCH_DELETE_SNAPSHOT_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    {
        let mut jobs = JOBS.lock().unwrap_or_else(|e| e.into_inner());
        jobs.remove(job_id);
    }
    remove_codex_batch_delete_job_snapshot(job_id);
}
