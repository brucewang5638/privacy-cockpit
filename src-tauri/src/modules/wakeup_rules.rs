//! 唤醒规则的本地存储。导入和读取只处理配置，绝不启动任务或发送请求。
use crate::modules::{account, atomic_write};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

static WRITES: Mutex<()> = Mutex::new(());
const AGY: &str = "antigravity_wakeup_rules.json";
const CODEX: &str = "codex_wakeup_rules.json";
const HISTORY: &str = "codex_warmup_results.json";

#[derive(Default, Deserialize, Serialize, Debug)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct Rules {
    pub enabled: bool,
    pub tasks: Vec<Value>,
    pub rules_revision: u64,
    pub model_presets: Vec<Value>,
    pub model_preset_migrations: Vec<String>,
}

impl Rules {
    fn replace(&mut self, next: Rules, expected: Option<u64>) -> Result<(), String> {
        if expected.is_some_and(|revision| revision != self.rules_revision) {
            return Err("唤醒规则已变更，请重新读取后重试".into());
        }
        let mut ids = std::collections::HashSet::new();
        for task in &next.tasks {
            let id = task["id"].as_str().unwrap_or_default().trim();
            if id.is_empty() || !ids.insert(id) || !task["schedule"].is_object() {
                return Err("唤醒任务缺少标识、标识重复或计划无效".into());
            }
        }
        let rules_revision = self
            .rules_revision
            .checked_add(1)
            .ok_or("唤醒规则版本超限")?;
        *self = Rules {
            rules_revision,
            ..next
        };
        Ok(())
    }

    fn forget(&mut self, ids: &[String]) -> bool {
        let mut changed = false;
        for task in &mut self.tasks {
            if let Some(accounts) = task.get_mut("accountIds").and_then(Value::as_array_mut) {
                let before = accounts.len();
                accounts.retain(|id| !ids.iter().any(|s| id.as_str() == Some(s)));
                if before != accounts.len() {
                    changed = true;
                    if accounts.is_empty() {
                        // 不允许把最后一个账号的删除解释为“选择全部账号”。
                        task["enabled"] = json!(false);
                    }
                    task.as_object_mut().unwrap().remove("staggerProgress");
                }
            }
        }
        changed
    }
}

fn read<T: serde::de::DeserializeOwned + Default>(path: &Path) -> Result<T, String> {
    match std::fs::read(path) {
        Ok(bytes) => {
            serde_json::from_slice(&bytes).map_err(|_| "本地唤醒数据损坏，已保留原文件".into())
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(T::default()),
        Err(e) => Err(format!("读取本地唤醒数据失败: {}", e.kind())),
    }
}
fn save(path: &Path, data: &impl Serialize) -> Result<(), String> {
    atomic_write::write_secret_string_atomic(
        path,
        &serde_json::to_string(data).map_err(|e| e.to_string())?,
    )
}
fn path(file: &str) -> Result<PathBuf, String> {
    Ok(account::get_data_dir()?.join(file))
}
fn change(file: &str, f: impl FnOnce(&mut Rules) -> Result<bool, String>) -> Result<Rules, String> {
    let _guard = WRITES.lock().map_err(|_| "唤醒配置锁不可用")?;
    let file = path(file)?;
    let mut value = read(&file)?;
    if f(&mut value)? {
        save(&file, &value)?;
    }
    Ok(value)
}
pub(crate) fn antigravity(initial: Option<Rules>) -> Result<Rules, String> {
    change(AGY, |state| {
        if state.rules_revision == 0 {
            if let Some(initial) = initial {
                state.replace(initial, None)?;
                return Ok(true);
            }
        }
        Ok(false)
    })
}
pub(crate) fn save_antigravity(next: Rules, revision: Option<u64>) -> Result<Rules, String> {
    change(AGY, |state| state.replace(next, revision).map(|_| true))
}
pub(crate) fn codex() -> Result<Rules, String> {
    read(&path(CODEX)?)
}
pub(crate) fn save_codex(next: Rules) -> Result<Rules, String> {
    change(CODEX, |state| state.replace(next, None).map(|_| true))
}
pub(crate) async fn remove_deleted_accounts_from_tasks(ids: &[String]) -> Result<(), String> {
    let ids = ids.to_vec();
    tokio::task::spawn_blocking(move || forget(&ids))
        .await
        .map_err(|e| e.to_string())?
}
fn forget(ids: &[String]) -> Result<(), String> {
    change(CODEX, |state| Ok(state.forget(ids))).map(|_| ())
}
pub(crate) fn cancel_stagger(id: &str) -> Result<Rules, String> {
    change(CODEX, |state| {
        let task = state
            .tasks
            .iter_mut()
            .find(|t| t["id"] == id)
            .ok_or("找不到唤醒任务")?;
        Ok(task
            .as_object_mut()
            .ok_or("任务格式错误")?
            .remove("staggerProgress")
            .is_some())
    })
}
pub(crate) fn results() -> Result<Vec<Value>, String> {
    read(&path(HISTORY)?)
}
pub(crate) fn append_results(mut batch: Vec<Value>) -> Result<(), String> {
    let _guard = WRITES.lock().map_err(|_| "预热记录锁不可用")?;
    batch.extend(results()?);
    batch.truncate(200);
    save(&path(HISTORY)?, &batch)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn sample() -> Rules {
        Rules {
            enabled: true,
            tasks: vec![
                json!({"id":"a","enabled":true,"schedule":{},"accountIds":["one","two"],"staggerProgress":{}}),
            ],
            ..Default::default()
        }
    }
    #[test]
    fn conflicting_and_invalid_changes_do_not_overwrite_rules() {
        let mut saved = Rules::default();
        saved.replace(sample(), Some(0)).unwrap();
        assert!(saved.replace(Rules::default(), Some(0)).is_err());
        let mut duplicate = sample();
        duplicate.tasks.push(duplicate.tasks[0].clone());
        assert!(saved.replace(duplicate, Some(1)).is_err());
        assert_eq!(saved.rules_revision, 1);
        assert_eq!(saved.tasks.len(), 1);
    }
    #[test]
    fn removing_the_last_account_disables_the_task() {
        let mut saved = sample();
        assert!(!saved.forget(&["unknown".into()]));
        assert!(saved.forget(&["one".into()]));
        assert_eq!(saved.tasks[0]["enabled"], true);
        assert!(saved.tasks[0].get("staggerProgress").is_none());
        saved.forget(&["two".into()]);
        assert_eq!(saved.tasks[0]["enabled"], false);
    }
    #[test]
    fn settings_roundtrip_preserves_schedule_and_rejects_corruption() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("fixture.json");
        save(&file, &sample()).unwrap();
        assert_eq!(read::<Rules>(&file).unwrap().tasks, sample().tasks);
        std::fs::write(&file, "{").unwrap();
        assert!(read::<Rules>(&file).is_err());
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "{");
    }
}
