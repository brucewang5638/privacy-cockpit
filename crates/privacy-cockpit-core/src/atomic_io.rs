//! Self-contained crash-safe atomic file writer with per-path mutex serialization.

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

static WRITE_LOCKS: OnceLock<Mutex<HashMap<PathBuf, Arc<Mutex<()>>>>> = OnceLock::new();

fn path_write_lock(path: &Path) -> Result<Arc<Mutex<()>>, String> {
    let key = path.to_path_buf();
    let map = WRITE_LOCKS.get_or_init(|| Mutex::new(HashMap::new()));
    let mut guard = map
        .lock()
        .map_err(|_| "文件写入锁表已损坏".to_string())?;
    Ok(guard
        .entry(key)
        .or_insert_with(|| Arc::new(Mutex::new(())))
        .clone())
}

fn build_temp_file_path(parent: &Path, target: &Path) -> PathBuf {
    let name = target
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("file");
    let pid = std::process::id();
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    parent.join(format!(".{name}.{pid}.{nanos}.atomic.tmp"))
}

pub fn write_bytes_atomic(path: &Path, content: &[u8]) -> Result<(), String> {
    let lock = path_write_lock(path)?;
    let _guard = lock.lock().map_err(|_| "文件写入锁已损坏".to_string())?;
    let parent = path.parent().ok_or("无法定位目标目录")?;
    fs::create_dir_all(parent)
        .map_err(|e| format!("创建目录失败 {}: {e}", parent.display()))?;

    let temp_path = build_temp_file_path(parent, path);
    let write_res = (|| -> Result<(), String> {
        let mut file = File::create(&temp_path)
            .map_err(|e| format!("创建临时文件失败 {}: {e}", temp_path.display()))?;
        file.write_all(content)
            .map_err(|e| format!("写入临时文件失败 {}: {e}", temp_path.display()))?;
        file.sync_all()
            .map_err(|e| format!("刷新临时文件失败 {}: {e}", temp_path.display()))?;
        Ok(())
    })();

    if let Err(err) = write_res {
        let _ = fs::remove_file(&temp_path);
        return Err(err);
    }

    if let Err(err) = fs::rename(&temp_path, path) {
        let _ = fs::remove_file(&temp_path);
        return Err(format!("替换文件失败 {}: {err}", path.display()));
    }
    Ok(())
}
