//! 单次 ACP 预热复用现有进程、身份核对与超时逻辑，不注册后台调度器。
use std::future::Future;
use tokio::sync::watch;
#[path = "antigravity_wakeup_acp.rs"]
mod acp;
const WAKEUP_CANCELLED_MESSAGE: &str = "唤醒测试已取消";
#[derive(Debug)]
pub(super) struct WakeupResponse {
    pub reply: String,
}
pub(super) async fn wake(id: &str, prompt: &str) -> Result<WakeupResponse, String> {
    acp::wake(id, "", prompt, None).await
}
fn wakeup_cancelled_error() -> String {
    WAKEUP_CANCELLED_MESSAGE.to_string()
}

async fn await_with_cancel<T, F>(
    cancel_rx: Option<&watch::Receiver<bool>>,
    future: F,
) -> Result<T, String>
where
    F: Future<Output = T>,
{
    if let Some(cancel_rx) = cancel_rx {
        if *cancel_rx.borrow() {
            return Err(wakeup_cancelled_error());
        }

        let mut cancel_rx = cancel_rx.clone();
        tokio::select! {
            result = future => Ok(result),
            changed = cancel_rx.changed() => {
                match changed {
                    Ok(_) if *cancel_rx.borrow() => Err(wakeup_cancelled_error()),
                    Ok(_) => Err(wakeup_cancelled_error()),
                    Err(_) => Err(wakeup_cancelled_error()),
                }
            }
        }
    } else {
        Ok(future.await)
    }
}
