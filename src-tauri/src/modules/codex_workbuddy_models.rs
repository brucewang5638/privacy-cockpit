//! 并发刷新共享同一任务的回归用例。
use std::{collections::HashMap, future::Future, sync::{LazyLock, Mutex}};
use tokio::sync::watch;

type RefreshResult = Result<(), String>;
type RefreshReceiver = watch::Receiver<Option<RefreshResult>>;

static REFRESHES: LazyLock<Mutex<HashMap<String, RefreshReceiver>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

struct RefreshSlot(String);

impl Drop for RefreshSlot {
    fn drop(&mut self) {
        REFRESHES
            .lock()
            .unwrap_or_else(|err| err.into_inner())
            .remove(&self.0);
    }
}

fn start_refresh(
    account_id: String,
    work: impl Future<Output = RefreshResult> + Send + 'static,
) -> RefreshReceiver {
    let mut refreshes = REFRESHES.lock().unwrap_or_else(|err| err.into_inner());
    if let Some(existing) = refreshes.get(&account_id) {
        return existing.clone();
    }
    let (sender, receiver) = watch::channel(None);
    refreshes.insert(account_id.clone(), receiver.clone());
    drop(refreshes);
    let slot = RefreshSlot(account_id);
    tokio::spawn(async move {
        let result = work.await;
        drop(slot);
        sender.send_replace(Some(result));
    });
    receiver
}

mod tests {
    use super::*;
    use tokio::sync::oneshot;

    #[tokio::test]
    async fn workbuddy_refresh_shares_in_flight_failure_and_can_retry() {
        let id = "workbuddy-refresh-test".to_string();
        let (release, wait) = oneshot::channel();
        let background = start_refresh(id.clone(), async {
            wait.await.unwrap();
            Err("fixture-fetch-failed".into())
        });
        let mut manual = start_refresh(id.clone(), async {
            panic!("concurrent refresh must share the active probe");
        });
        drop(background);
        assert!(manual.borrow().is_none());
        release.send(()).unwrap();
        assert_eq!(
            manual.wait_for(Option::is_some).await.unwrap().as_ref(),
            Some(&Err("fixture-fetch-failed".into()))
        );

        let mut retry = start_refresh(id, async { Ok(()) });
        assert_eq!(
            retry.wait_for(Option::is_some).await.unwrap().as_ref(),
            Some(&Ok(()))
        );
    }
}
