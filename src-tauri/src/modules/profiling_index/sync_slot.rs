//! 调度方先占位，再把所有权交给工作线程。线程启动失败或提前退出也会归还名额。
use std::sync::atomic::{AtomicBool, Ordering};

#[derive(Default)]
pub(super) struct SyncSlot(AtomicBool);

pub(super) struct Reservation<'a>(&'a AtomicBool);

impl SyncSlot {
    pub(super) const fn new() -> Self {
        Self(AtomicBool::new(false))
    }

    pub(super) fn busy(&self) -> bool {
        self.0.load(Ordering::Acquire)
    }

    pub(super) fn reserve(&self) -> Option<Reservation<'_>> {
        self.0
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .ok()
            .map(|_| Reservation(&self.0))
    }
}

impl Drop for Reservation<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{sync::Barrier, thread};

    #[test]
    fn concurrent_requests_reserve_exactly_one_worker() {
        let slot = SyncSlot::new();
        let barrier = Barrier::new(16);
        let count = thread::scope(|scope| {
            let threads: Vec<_> = (0..16)
                .map(|_| {
                    scope.spawn(|| {
                        barrier.wait();
                        let reservation = slot.reserve();
                        // 等所有请求都尝试过才释放，避免把先后两次合法运行当作并发。
                        barrier.wait();
                        reservation.is_some()
                    })
                })
                .collect();
            threads
                .into_iter()
                .map(|t| t.join().unwrap())
                .filter(|won| *won)
                .count()
        });
        assert_eq!(count, 1);
        assert!(!slot.busy());
        assert!(slot.reserve().is_some());
    }

    #[test]
    fn unscheduled_and_aborted_workers_release_the_slot() {
        let slot = SyncSlot::new();
        let reservation = slot.reserve().unwrap();
        let worker = move || drop(reservation);
        assert!(slot.busy());
        drop(worker);
        let result = std::panic::catch_unwind(|| {
            let _reservation = slot.reserve().unwrap();
            panic!("worker aborted");
        });
        assert!(result.is_err());
        assert!(slot.reserve().is_some());
    }
}
