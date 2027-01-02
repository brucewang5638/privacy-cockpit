//! 启动占位和取消按实例 ID 隔离。只有守卫释放占位，取消信号不能提前放行下一次启动。
use std::{
    collections::HashSet,
    sync::{Mutex, OnceLock},
};

static CODEX_INSTANCE_STARTS_IN_PROGRESS: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
static CODEX_INSTANCE_START_CANCEL_REQUESTS: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();

pub(crate) fn request_codex_instance_start_cancel(instance_id: &str) {
    CODEX_INSTANCE_START_CANCEL_REQUESTS
        .get_or_init(|| Mutex::new(HashSet::new()))
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .insert(instance_id.to_string());
}

pub(crate) fn clear_codex_instance_start_cancel(instance_id: &str) {
    CODEX_INSTANCE_START_CANCEL_REQUESTS
        .get_or_init(|| Mutex::new(HashSet::new()))
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .remove(instance_id);
}

pub(crate) fn codex_instance_start_cancelled(instance_id: &str) -> bool {
    CODEX_INSTANCE_START_CANCEL_REQUESTS
        .get_or_init(|| Mutex::new(HashSet::new()))
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .contains(instance_id)
}

pub(crate) fn ensure_codex_instance_start_not_cancelled(instance_id: &str) -> Result<(), String> {
    if codex_instance_start_cancelled(instance_id) {
        Err("CODEX_START_CANCELLED".to_string())
    } else {
        Ok(())
    }
}

#[derive(Debug)]
pub(crate) struct CodexInstanceStartGuard {
    instance_id: String,
}

impl CodexInstanceStartGuard {
    pub(crate) fn acquire(instance_id: &str) -> Result<Self, String> {
        let starts = CODEX_INSTANCE_STARTS_IN_PROGRESS.get_or_init(|| Mutex::new(HashSet::new()));
        let mut starts = starts.lock().unwrap_or_else(|error| error.into_inner());
        if !starts.insert(instance_id.to_string()) {
            return Err("该 Codex 实例正在启动，请稍候".to_string());
        }
        Ok(Self {
            instance_id: instance_id.to_string(),
        })
    }
}

impl Drop for CodexInstanceStartGuard {
    fn drop(&mut self) {
        let starts = CODEX_INSTANCE_STARTS_IN_PROGRESS.get_or_init(|| Mutex::new(HashSet::new()));
        starts
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .remove(&self.instance_id);
    }
}

/// 该实例是否正在启动流程中。
///
/// 启动过程内部会先停止旧网关再重新接管，后台监控不能在这段时间释放网关。
pub(crate) fn codex_instance_start_in_progress(instance_id: &str) -> bool {
    CODEX_INSTANCE_STARTS_IN_PROGRESS
        .get_or_init(|| Mutex::new(HashSet::new()))
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .contains(instance_id)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cancellation_is_not_permission_to_start_again() {
        let id = "cancel-fixture";
        let guard = CodexInstanceStartGuard::acquire(id).unwrap();
        request_codex_instance_start_cancel(id);
        assert!(codex_instance_start_in_progress(id));
        assert!(CodexInstanceStartGuard::acquire(id).is_err());
        assert_eq!(
            ensure_codex_instance_start_not_cancelled(id).unwrap_err(),
            "CODEX_START_CANCELLED"
        );
        clear_codex_instance_start_cancel(id);
        assert!(ensure_codex_instance_start_not_cancelled(id).is_ok());
        drop(guard);
        assert!(!codex_instance_start_in_progress(id));
    }
    #[test]
    fn only_one_concurrent_start_owns_the_instance() {
        use std::sync::{Arc, Barrier};
        let gate = Arc::new(Barrier::new(8));
        let workers: Vec<_> = (0..8)
            .map(|_| {
                let gate = gate.clone();
                std::thread::spawn(move || {
                    let claim = CodexInstanceStartGuard::acquire("parallel-fixture");
                    gate.wait();
                    claim.is_ok()
                })
            })
            .collect();
        let count = workers
            .into_iter()
            .map(|w| w.join().unwrap())
            .filter(|ok| *ok)
            .count();
        assert_eq!(count, 1);
        assert!(CodexInstanceStartGuard::acquire("parallel-fixture").is_ok());
    }
}
