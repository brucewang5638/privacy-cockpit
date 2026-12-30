use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, SystemTime};

use privacy_cockpit_core::privacy_fingerprint::{
    try_list_profiles_at, upsert_generated_profile_at, FINGERPRINT_PROFILES_FILE,
};
use tempfile::tempdir;

const ENV_LOCK_PATH: &str = "PC_TEST_HOLD_LOCK_PATH";

fn child_hold_lock_if_requested() -> bool {
    let Ok(lock_path_str) = std::env::var(ENV_LOCK_PATH) else {
        return false;
    };
    let lock_path = PathBuf::from(lock_path_str);
    let mut file = OpenOptions::new()
        .create(true)
        .read(true)
        .write(true)
        .truncate(false)
        .open(&lock_path)
        .expect("child open lockfile");
    file.try_lock().expect("child acquire OS file lock");
    let _ = writeln!(file, "pid={}", std::process::id());
    let _ = file.flush();
    println!("LOCK_HELD");
    std::io::stdout().flush().expect("flush stdout");

    // Stay alive holding the OS lock until killed or stdin closed.
    let mut buf = String::new();
    let _ = std::io::stdin().read_line(&mut buf);
    true
}

#[test]
fn lock_helper_entry() {
    let _ = child_hold_lock_if_requested();
}

fn spawn_lock_holder(lock_path: &Path) -> std::process::Child {
    let exe = std::env::current_exe().expect("current_exe");
    let mut child = Command::new(exe)
        .arg("--exact")
        .arg("lock_helper_entry")
        .arg("--nocapture")
        .env(ENV_LOCK_PATH, lock_path)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit())
        .spawn()
        .expect("spawn lock holder child");

    let stdout = child.stdout.take().expect("child stdout");
    let mut reader = BufReader::new(stdout);
    let mut line = String::new();
    let mut saw_lock = false;
    let mut seen = Vec::new();
    while reader.read_line(&mut line).expect("read child stdout") > 0 {
        if line.contains("LOCK_HELD") {
            saw_lock = true;
            break;
        }
        seen.push(line.clone());
        line.clear();
    }
    assert!(
        saw_lock,
        "expected child to report LOCK_HELD, got lines: {seen:?}"
    );
    child
}

#[test]
fn os_lock_blocks_live_holder_even_when_mtime_is_old_and_releases_on_kill() {
    let dir = tempdir().expect("tempdir");
    let archive_path = dir.path().join(FINGERPRINT_PROFILES_FILE);
    let lock_path = dir.path().join(format!("{FINGERPRINT_PROFILES_FILE}.lock"));

    // Seed an existing account profile so we verify zero data loss after crash recovery.
    upsert_generated_profile_at(&archive_path, "codex", "seed-acc", "Seed Account")
        .expect("seed initial profile");
    assert_eq!(try_list_profiles_at(&archive_path).expect("read seed").len(), 1);

    // Spawn a separate OS process that acquires the exclusive kernel lock.
    let mut child = spawn_lock_holder(&lock_path);

    // Backdate the lockfile mtime by 120 seconds (> legacy 30s stale threshold).
    let old_time = SystemTime::now() - Duration::from_secs(120);
    let lock_file = OpenOptions::new().write(true).open(&lock_path).ok();
    if let Some(f) = lock_file {
        let _ = f.set_modified(old_time);
    } else if let Ok(f) = fs::File::open(&lock_path) {
        let _ = f.set_modified(old_time);
    }

    // Because the holder process is STILL alive, parent MUST fail closed and NOT steal the lock.
    let err = upsert_generated_profile_at(&archive_path, "codex", "contended", "Contended")
        .expect_err("live OS lock holder must block concurrent writer even if mtime > 30s");
    assert!(
        err.contains("其他进程写入"),
        "unexpected error message: {err}"
    );
    assert_eq!(
        try_list_profiles_at(&archive_path).expect("seed preserved").len(),
        1,
        "existing archive must remain untouched while blocked"
    );

    // Abruptly terminate the child process (simulating crash / SIGKILL / taskkill).
    child.kill().expect("kill child lock holder");
    let _ = child.wait().expect("wait killed child");

    // Kernel must immediately release the lock without waiting 30 seconds.
    upsert_generated_profile_at(&archive_path, "codex", "after-crash", "After Crash")
        .expect("lock must be released immediately after holder process exits");
    let saved = try_list_profiles_at(&archive_path).expect("read after crash");
    assert_eq!(saved.len(), 2);
    assert!(saved.iter().any(|p| p.account_key == "codex:seed-acc"));
    assert!(saved.iter().any(|p| p.account_key == "codex:after-crash"));
}
