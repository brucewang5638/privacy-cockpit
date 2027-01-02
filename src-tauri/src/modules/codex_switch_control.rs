//! 账号切换的取消信号、自动切换延期原因与刷新合并。这里只管理状态，不写入账号或启动客户端。
use std::{
    collections::HashSet,
    sync::{
        atomic::{AtomicU8, Ordering},
        LazyLock, Mutex,
    },
};

const POST_REFRESH_RUNNING: u8 = 1;
const POST_REFRESH_PENDING: u8 = 2;
static CODEX_POST_REFRESH_STATE: AtomicU8 = AtomicU8::new(0);
pub(crate) const CODEX_AUTO_SWITCH_WAITING_FOR_IDLE: &str = "CODEX_AUTO_SWITCH_WAITING_FOR_IDLE";
pub(crate) const CODEX_AUTO_SWITCH_SELECTION_CHANGED: &str = "CODEX_AUTO_SWITCH_SELECTION_CHANGED";

pub(crate) struct CodexPostRefreshRun<'a> {
    state: &'a AtomicU8,
    owns_worker: bool,
}

impl<'a> CodexPostRefreshRun<'a> {
    fn request(state: &'a AtomicU8) -> Option<Self> {
        let previous = state.fetch_or(
            POST_REFRESH_RUNNING | POST_REFRESH_PENDING,
            Ordering::AcqRel,
        );
        (previous & POST_REFRESH_RUNNING == 0).then(|| Self {
            state,
            owns_worker: true,
        })
    }

    pub(crate) async fn drain<F, Fut>(mut self, mut check: F)
    where
        F: FnMut() -> Fut,
        Fut: std::future::Future<Output = ()>,
    {
        loop {
            // 此前合并的刷新请求由本轮快照覆盖。
            self.state
                .fetch_and(!POST_REFRESH_PENDING, Ordering::AcqRel);
            check().await;
            // 检查期间再次收到刷新时必须重读，不能直接释放执行权。
            if self
                .state
                .compare_exchange(POST_REFRESH_RUNNING, 0, Ordering::AcqRel, Ordering::Acquire)
                .is_ok()
            {
                self.owns_worker = false;
                return;
            }
        }
    }
}

impl Drop for CodexPostRefreshRun<'_> {
    fn drop(&mut self) {
        if self.owns_worker {
            self.state.store(0, Ordering::Release);
        }
    }
}

static CODEX_SWITCH_CANCEL_REQUESTS: LazyLock<Mutex<HashSet<String>>> =
    LazyLock::new(|| Mutex::new(HashSet::new()));
pub(crate) fn request_codex_switch_cancel(account_id: &str) {
    CODEX_SWITCH_CANCEL_REQUESTS
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .insert(account_id.to_string());
}

pub(crate) fn clear_codex_switch_cancel(account_id: &str) {
    CODEX_SWITCH_CANCEL_REQUESTS
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .remove(account_id);
}

pub(crate) fn ensure_codex_switch_not_cancelled(account_id: &str) -> Result<(), String> {
    if CODEX_SWITCH_CANCEL_REQUESTS
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .contains(account_id)
    {
        Err("CODEX_START_CANCELLED".to_string())
    } else {
        Ok(())
    }
}

pub(crate) fn is_deferred_auto_switch(error: &str) -> bool {
    matches!(
        error,
        CODEX_AUTO_SWITCH_WAITING_FOR_IDLE | CODEX_AUTO_SWITCH_SELECTION_CHANGED
    )
}

pub(crate) fn request_post_refresh() -> Option<CodexPostRefreshRun<'static>> {
    CodexPostRefreshRun::request(&CODEX_POST_REFRESH_STATE)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cancellation_cannot_cross_accounts() {
        request_codex_switch_cancel("cancel-a");
        assert_eq!(
            ensure_codex_switch_not_cancelled("cancel-a").unwrap_err(),
            "CODEX_START_CANCELLED"
        );
        assert!(ensure_codex_switch_not_cancelled("cancel-b").is_ok());
        clear_codex_switch_cancel("cancel-a");
        assert!(ensure_codex_switch_not_cancelled("cancel-a").is_ok());
    }
    #[test]
    fn a_dropped_worker_releases_its_claim() {
        let state = AtomicU8::new(0);
        let claim = CodexPostRefreshRun::request(&state).unwrap();
        assert!(CodexPostRefreshRun::request(&state).is_none());
        drop(claim);
        assert!(CodexPostRefreshRun::request(&state).is_some());
        assert!(is_deferred_auto_switch(CODEX_AUTO_SWITCH_WAITING_FOR_IDLE));
        assert!(is_deferred_auto_switch(CODEX_AUTO_SWITCH_SELECTION_CHANGED));
        assert!(!is_deferred_auto_switch("permission denied"));
    }
    #[tokio::test]
    async fn checks_repeat_once_when_refreshes_arrive_during_a_run() {
        let state = AtomicU8::new(0);
        let mut runs = 0;
        CodexPostRefreshRun::request(&state)
            .unwrap()
            .drain(|| {
                runs += 1;
                if runs == 1 {
                    for _ in 0..8 {
                        assert!(CodexPostRefreshRun::request(&state).is_none());
                    }
                }
                std::future::ready(())
            })
            .await;
        assert_eq!(runs, 2);
        assert_eq!(state.load(Ordering::Acquire), 0);
    }
}
