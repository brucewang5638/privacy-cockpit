//! 独立测试进程，避免关机标记影响并行运行的其他测试。
use cockpit_core::modules::{app_lifecycle, process_timeout};
use std::{io::ErrorKind, process::Command, time::Duration};

#[test]
fn shared_shutdown_gate_prevents_process_launch() {
    assert!(app_lifecycle::begin_shutdown(|| {}));
    assert!(!app_lifecycle::begin_shutdown(|| panic!("cleanup must run once")));
    let error = process_timeout::output_with_timeout(
        &mut Command::new("fixture-does-not-exist"),
        Duration::from_secs(1),
    )
    .unwrap_err();
    assert_eq!(error.kind(), ErrorKind::Interrupted);
    #[cfg(windows)]
    {
        app_lifecycle::cancel_system_shutdown();
        assert!(app_lifecycle::acquire_process_spawn_guard("fixture").is_ok());
    }
}
