//! 所有子进程共用关机标记和同一把锁，避免检查后、启动前发生关机。
//! CLI 不调用 begin_shutdown，桌面端在切换状态后同步清理隧道。
use std::io::{Error, ErrorKind};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard};

static SHUTDOWN_STARTED: AtomicBool = AtomicBool::new(false);
static PROCESS_SPAWN_LOCK: Mutex<()> = Mutex::new(());

pub struct ProcessSpawnGuard {
    _guard: MutexGuard<'static, ()>,
}

fn lock_process_spawn() -> MutexGuard<'static, ()> {
    PROCESS_SPAWN_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

pub fn is_shutdown_started() -> bool {
    SHUTDOWN_STARTED.load(Ordering::SeqCst)
}

pub fn begin_shutdown(cleanup: impl FnOnce()) -> bool {
    let _spawn_guard = lock_process_spawn();
    let first = !SHUTDOWN_STARTED.swap(true, Ordering::SeqCst);
    if first {
        cleanup();
    }
    first
}

#[cfg(target_os = "windows")]
pub fn cancel_system_shutdown() {
    let _spawn_guard = lock_process_spawn();
    SHUTDOWN_STARTED.store(false, Ordering::SeqCst);
}

pub fn acquire_process_spawn_guard(program: &str) -> std::io::Result<ProcessSpawnGuard> {
    let guard = lock_process_spawn();
    if is_shutdown_started() {
        return Err(Error::new(
            ErrorKind::Interrupted,
            format!("系统正在关闭，已取消启动 {}", program),
        ));
    }
    Ok(ProcessSpawnGuard { _guard: guard })
}
