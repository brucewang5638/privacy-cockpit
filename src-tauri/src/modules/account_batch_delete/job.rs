//! 批量删除的状态和恢复规则。时间由调用方传入，本模块不读写磁盘、不调用客户端。
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Platform {
    Codex,
    Antigravity,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Status {
    Running,
    Paused,
    Completed,
    Failed,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchDeleteStatus {
    job_id: String,
    status: Status,
    total: usize,
    completed: usize,
    failed: usize,
    errors: Vec<DeleteError>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeleteError {
    account_id: String,
    error: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Job {
    status: Status,
    total: usize,
    completed: usize,
    failed: usize,
    errors: Vec<DeleteError>,
    account_ids: Vec<String>,
    next_index: usize,
    #[serde(default)]
    api_service_cleaned: bool,
    created_at: i64,
    updated_at: i64,
    #[serde(skip)]
    worker_running: bool,
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum Next {
    Delete(String),
    Stop {
        notify: bool,
        cleanup: Option<Vec<String>>,
    },
}

impl Job {
    pub(super) fn new(ids: Vec<String>, platform: Platform, now: i64) -> Self {
        let mut seen = HashSet::new();
        let account_ids: Vec<_> = ids
            .into_iter()
            .map(|id| id.trim().to_string())
            .filter(|id| !id.is_empty() && (platform == Platform::Codex || seen.insert(id.clone())))
            .collect();
        let empty = account_ids.is_empty();
        Self {
            status: if empty {
                Status::Completed
            } else {
                Status::Running
            },
            total: account_ids.len(),
            completed: 0,
            failed: 0,
            errors: Vec::new(),
            account_ids,
            next_index: 0,
            api_service_cleaned: false,
            created_at: now,
            updated_at: now,
            worker_running: !empty,
        }
    }

    pub(super) fn is_empty(&self) -> bool {
        self.account_ids.is_empty()
    }

    pub(super) fn status(&self, id: &str) -> BatchDeleteStatus {
        BatchDeleteStatus {
            job_id: id.to_string(),
            status: self.status,
            total: self.total,
            completed: self.completed,
            failed: self.failed,
            errors: self.errors.clone(),
        }
    }

    pub(super) fn recover(&mut self) {
        // 进程退出后不存在存活的执行器。恢复快照只展示进度，等用户显式继续。
        self.worker_running = false;
        if self.status == Status::Running {
            self.status = Status::Paused;
        }
    }

    pub(super) fn pause(&mut self, now: i64) {
        if self.status == Status::Running {
            self.status = Status::Paused;
            self.updated_at = now;
        }
    }

    /// None 表示未改变状态，Some(false) 表示复用尚未退出的执行器。
    pub(super) fn resume(&mut self, now: i64) -> Option<bool> {
        if self.status != Status::Paused {
            return None;
        }
        self.status = Status::Running;
        self.updated_at = now;
        let spawn = !self.worker_running;
        self.worker_running = true;
        Some(spawn)
    }

    pub(super) fn retry_failed(&mut self, now: i64) -> bool {
        if self.worker_running || self.status == Status::Running || self.errors.is_empty() {
            return false;
        }
        // 重试只包含失败账号，按首次失败顺序去重，不能重放已经完成的删除。
        let mut seen = HashSet::new();
        self.account_ids = self
            .errors
            .drain(..)
            .map(|e| e.account_id)
            .filter(|id| seen.insert(id.clone()))
            .collect();
        self.total = self.account_ids.len();
        self.completed = 0;
        self.failed = 0;
        self.next_index = 0;
        self.api_service_cleaned = false;
        self.status = Status::Running;
        self.worker_running = true;
        self.updated_at = now;
        true
    }

    pub(super) fn record(&mut self, account_id: String, result: Result<(), String>, now: i64) {
        self.completed += 1;
        self.next_index += 1;
        if let Err(error) = result {
            self.failed += 1;
            self.errors.push(DeleteError { account_id, error });
        }
        self.updated_at = now;
    }

    pub(super) fn next(&mut self, platform: Platform, now: i64) -> Next {
        let notify = platform == Platform::Antigravity && self.completed > self.failed;
        if self.status == Status::Paused {
            self.updated_at = now;
            self.worker_running = false;
            return Next::Stop {
                notify,
                cleanup: None,
            };
        }
        if let Some(id) = self.account_ids.get(self.next_index) {
            return Next::Delete(id.clone());
        }

        self.status = if self.failed == 0 {
            Status::Completed
        } else {
            Status::Failed
        };
        self.updated_at = now;
        self.worker_running = false;
        // Codex 仅清理成功删除的账号引用，同一轮任务最多清理一次。
        let cleanup = if platform == Platform::Codex && !self.api_service_cleaned {
            self.api_service_cleaned = true;
            let failed: HashSet<_> = self.errors.iter().map(|error| &error.account_id).collect();
            Some(
                self.account_ids
                    .iter()
                    .filter(|id| !failed.contains(*id))
                    .cloned()
                    .collect(),
            )
        } else {
            None
        };
        Next::Stop { notify, cleanup }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use Platform::{Antigravity, Codex};

    #[test]
    fn empty_selection_completes_without_a_worker_or_id() {
        let job = Job::new(vec![" ".into()], Codex, 1);
        assert!(job.is_empty());
        assert!(!job.worker_running);
        assert_eq!(
            serde_json::to_value(job.status("")).unwrap(),
            serde_json::json!({
                "jobId":"", "status":"completed", "total":0, "completed":0, "failed":0, "errors":[]
            })
        );
    }

    #[test]
    fn pause_resume_does_not_start_two_workers() {
        let mut job = Job::new(vec!["a".into()], Codex, 1);
        job.pause(2);
        assert_eq!(job.resume(3), Some(false));
        assert_eq!(job.resume(4), None);
        job.pause(5);
        assert_eq!(
            job.next(Codex, 6),
            Next::Stop {
                notify: false,
                cleanup: None
            }
        );
        assert_eq!(job.resume(7), Some(true));
    }

    #[test]
    fn loaded_snapshot_requires_explicit_resume_and_keeps_the_cursor() {
        let mut job = Job::new(vec!["a".into(), "b".into()], Codex, 1);
        job.record("a".into(), Ok(()), 2);
        let snapshot = serde_json::to_value(job).unwrap();
        assert!(snapshot.get("workerRunning").is_none());
        assert_eq!(snapshot["nextIndex"], 1);
        assert_eq!(snapshot["status"], "running");
        let mut loaded: Job = serde_json::from_value(snapshot).unwrap();
        loaded.recover();
        assert_eq!(loaded.status, Status::Paused);
        assert_eq!(loaded.resume(3), Some(true));
        assert_eq!(loaded.next(Codex, 4), Next::Delete("b".into()));
    }

    #[test]
    fn cleanup_excludes_failures_and_retry_is_unique() {
        let mut job = Job::new(vec!["a".into(), "b".into(), "b".into()], Codex, 1);
        job.record("a".into(), Ok(()), 2);
        for _ in 0..2 {
            job.record("b".into(), Err("busy".into()), 3);
        }
        assert!(!job.retry_failed(4));
        assert_eq!(
            job.next(Codex, 5),
            Next::Stop {
                notify: false,
                cleanup: Some(vec!["a".into()])
            }
        );
        assert_eq!(
            job.next(Codex, 6),
            Next::Stop {
                notify: false,
                cleanup: None
            }
        );
        assert_eq!(job.status, Status::Failed);
        assert!(job.retry_failed(7));
        assert_eq!(job.total, 1);
        assert_eq!(job.completed, 0);
        assert_eq!(job.next(Codex, 8), Next::Delete("b".into()));
        job.record("b".into(), Ok(()), 9);
        assert_eq!(
            job.next(Codex, 10),
            Next::Stop {
                notify: false,
                cleanup: Some(vec!["b".into()])
            }
        );
        assert!(!job.retry_failed(11));
    }

    #[test]
    fn antigravity_deduplicates_and_only_notifies_after_success() {
        for ok in [false, true] {
            let mut job = Job::new(vec![" a ".into(), "a".into()], Antigravity, 1);
            assert_eq!(job.total, 1);
            job.record("a".into(), if ok { Ok(()) } else { Err("busy".into()) }, 2);
            assert_eq!(
                job.next(Antigravity, 3),
                Next::Stop {
                    notify: ok,
                    cleanup: None
                }
            );
        }
    }
}
