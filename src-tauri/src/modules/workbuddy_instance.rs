use std::path::PathBuf;
use std::sync::Mutex;

use chrono::Utc;

use crate::models::{DefaultInstanceSettings, InstanceProfile, InstanceStore};
use crate::modules;
use crate::modules::instance::InstanceDefaults;
use crate::modules::instance_store;


static WORKBUDDY_INSTANCE_STORE_LOCK: std::sync::LazyLock<Mutex<()>> =
    std::sync::LazyLock::new(|| Mutex::new(()));

const WORKBUDDY_INSTANCES_FILE: &str = "workbuddy_instances.json";

fn instances_path() -> Result<PathBuf, String> {
    let data_dir = modules::account::get_data_dir()?;
    Ok(data_dir.join(WORKBUDDY_INSTANCES_FILE))
}

pub fn load_instance_store() -> Result<InstanceStore, String> {
    let path = instances_path()?;
    instance_store::load_instance_store(&path, WORKBUDDY_INSTANCES_FILE)
}

pub fn save_instance_store(store: &InstanceStore) -> Result<(), String> {
    let path = instances_path()?;
    instance_store::save_instance_store(&path, WORKBUDDY_INSTANCES_FILE, store)
}

pub fn load_default_settings() -> Result<DefaultInstanceSettings, String> {
    let store = load_instance_store()?;
    Ok(store.default_settings)
}

pub fn update_default_settings(
    bind_account_id: Option<Option<String>>,
    extra_args: Option<String>,
    follow_local_account: Option<bool>,
) -> Result<DefaultInstanceSettings, String> {
    let _lock = WORKBUDDY_INSTANCE_STORE_LOCK
        .lock()
        .map_err(|_| "无法获取实例锁")?;
    let mut store = load_instance_store()?;
    let settings = &mut store.default_settings;

    if follow_local_account == Some(true) {
        settings.follow_local_account = false;
    }

    if let Some(bind) = bind_account_id {
        settings.bind_account_id = bind;
        settings.follow_local_account = false;
    }

    if let Some(args) = extra_args {
        settings.extra_args = args.trim().to_string();
    }

    let updated = settings.clone();
    save_instance_store(&store)?;
    Ok(updated)
}

/// Official WorkBuddy config root (`dataFolderName`).
/// Desktop sets `WORKBUDDY_CONFIG_DIR` to this directory (default `~/.workbuddy`).
pub fn get_default_workbuddy_config_dir() -> Result<PathBuf, String> {
    let home = dirs::home_dir().ok_or("无法获取用户主目录")?;
    Ok(home.join(".workbuddy"))
}

/// Electron `userData` path used by official WorkBuddy.
///
/// Official main process does:
/// `app.setPath("userData", WORKBUDDY_USER_DATA_DIR || join(WORKBUDDY_CONFIG_DIR, "app"))`
/// so the real default is `~/.workbuddy/app`, **not** `~/Library/Application Support/WorkBuddy`.
pub fn get_default_workbuddy_user_data_dir() -> Result<PathBuf, String> {
    if let Some(path) = modules::workbuddy_account::get_default_workbuddy_data_dir() {
        return Ok(path);
    }
    Ok(get_default_workbuddy_config_dir()?.join("app"))
}

/// Resolve `(config_dir, electron_user_data_dir)` for an instance path.
///
/// - Path ending with `app` → treat as Electron userData; config is parent.
/// - Otherwise treat as `WORKBUDDY_CONFIG_DIR`; Electron userData is `{path}/app`.
pub fn resolve_workbuddy_runtime_dirs(user_data_dir: &str) -> Result<(PathBuf, PathBuf), String> {
    let raw = user_data_dir.trim();
    if raw.is_empty() {
        return Err("实例目录为空".to_string());
    }
    let path = PathBuf::from(raw);
    let is_app_leaf = path
        .file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| name.eq_ignore_ascii_case("app"));

    if is_app_leaf {
        let config_dir = path
            .parent()
            .filter(|parent| !parent.as_os_str().is_empty())
            .map(PathBuf::from)
            .ok_or_else(|| "无法从 Electron 目录推导 WorkBuddy 配置目录".to_string())?;
        return Ok((config_dir, path));
    }

    Ok((path.clone(), path.join("app")))
}

pub fn get_default_instances_root_dir() -> Result<PathBuf, String> {
    crate::modules::data_paths::managed_instances_root_dir("workbuddy")
}

pub fn get_instance_defaults() -> Result<InstanceDefaults, String> {
    let root_dir = get_default_instances_root_dir()?;
    let default_user_data_dir = get_default_workbuddy_user_data_dir()?;
    Ok(InstanceDefaults {
        root_dir: root_dir.to_string_lossy().to_string(),
        default_user_data_dir: default_user_data_dir.to_string_lossy().to_string(),
    })
}

pub fn update_instance_after_start(instance_id: &str, pid: u32) -> Result<InstanceProfile, String> {
    let _lock = WORKBUDDY_INSTANCE_STORE_LOCK
        .lock()
        .map_err(|_| "无法获取实例锁")?;
    let mut store = load_instance_store()?;
    let mut updated = None;
    for instance in &mut store.instances {
        if instance.id == instance_id {
            instance.last_launched_at = Some(Utc::now().timestamp_millis());
            instance.last_pid = Some(pid);
            updated = Some(instance.clone());
            break;
        }
    }
    let updated = updated.ok_or("实例不存在")?;
    instance_store::record_process_state(WORKBUDDY_INSTANCES_FILE, save_instance_store(&store));
    Ok(updated)
}

pub fn update_instance_pid(instance_id: &str, pid: Option<u32>) -> Result<InstanceProfile, String> {
    let _lock = WORKBUDDY_INSTANCE_STORE_LOCK
        .lock()
        .map_err(|_| "无法获取实例锁")?;
    let mut store = load_instance_store()?;
    let mut updated = None;
    for instance in &mut store.instances {
        if instance.id == instance_id {
            instance.last_pid = pid;
            updated = Some(instance.clone());
            break;
        }
    }
    let updated = updated.ok_or("实例不存在")?;
    instance_store::record_process_state(WORKBUDDY_INSTANCES_FILE, save_instance_store(&store));
    Ok(updated)
}

pub fn update_default_pid(pid: Option<u32>) -> Result<DefaultInstanceSettings, String> {
    let _lock = WORKBUDDY_INSTANCE_STORE_LOCK
        .lock()
        .map_err(|_| "无法获取实例锁")?;
    let mut store = load_instance_store()?;
    store.default_settings.last_pid = pid;
    let updated = store.default_settings.clone();
    instance_store::record_process_state(WORKBUDDY_INSTANCES_FILE, save_instance_store(&store));
    Ok(updated)
}

pub fn clear_all_pids() -> Result<(), String> {
    let _lock = WORKBUDDY_INSTANCE_STORE_LOCK
        .lock()
        .map_err(|_| "无法获取实例锁")?;
    let mut store = load_instance_store()?;
    store.default_settings.last_pid = None;
    for instance in &mut store.instances {
        instance.last_pid = None;
    }
    save_instance_store(&store)?;
    Ok(())
}
