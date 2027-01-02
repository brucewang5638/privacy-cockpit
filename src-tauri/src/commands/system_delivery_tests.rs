//! 本机验收把两台“电脑”分成不同进程，避免静态缓存和真实账号目录影响结果。
use super::{backup_json_from_zip_bytes, build_auto_backup_zip_bytes, build_stored_zip};
use crate::modules::{account, claude_account, codex_account, config, webdav_sync};
use serde_json::{json, Value};
use std::{env, fs, path::PathBuf};

#[test]
fn reject_corrupt_snapshot_even_when_json_is_still_valid() {
    let mut bytes =
        build_auto_backup_zip_bytes("cockpit_manual_backup_test.json", r#"{"item":"first"}"#)
            .unwrap();
    assert_eq!(
        backup_json_from_zip_bytes(&bytes).unwrap(),
        r#"{"item":"first"}"#
    );
    let offset = bytes
        .windows(5)
        .position(|chunk| chunk == b"first")
        .unwrap();
    bytes[offset] = b'w';
    assert!(backup_json_from_zip_bytes(&bytes).is_err());
}

#[test]
fn reject_incomplete_or_ambiguous_snapshot() {
    let entry = ("backup.json".to_owned(), b"{}".to_vec());
    let mut bytes = build_stored_zip(vec![entry.clone()]).unwrap();
    bytes.truncate(bytes.len() - 12);
    assert!(backup_json_from_zip_bytes(&bytes).is_err());
    let repeated = build_stored_zip(vec![entry.clone(), entry]).unwrap();
    assert!(backup_json_from_zip_bytes(&repeated).is_err());
}

// 只由验证脚本显式触发，所有请求和测试文件固定在临时目录与回环服务内。
#[tokio::test]
#[ignore = "由 scripts/verify-desktop-transfer.cjs 在隔离子进程中启动"]
async fn isolated_transfer_step() {
    let root = PathBuf::from(env::var_os("COCKPIT_TRANSFER_TEST_ROOT").unwrap());
    assert!(root
        .file_name()
        .unwrap()
        .to_str()
        .unwrap()
        .starts_with("cockpit-delivery-"));
    assert!(root.join("fixture-only").is_file());
    let store = env::current_dir().unwrap();
    assert_eq!(store.parent().unwrap(), root);
    assert_eq!(
        PathBuf::from(env::var_os("COCKPIT_TOOLS_DATA_DIR").unwrap()),
        store
    );
    assert_eq!(account::get_data_dir().unwrap(), store);
    let request: Value =
        serde_json::from_slice(&fs::read(store.join("step.json")).unwrap()).unwrap();
    let id = request["id"].as_str().unwrap_or_default();
    let text = request["text"].as_str().unwrap_or_default();
    let claude = request["platform"] == "claude_manager";
    let result = match request["action"].as_str().unwrap() {
        "import" if claude => {
            let rows = claude_account::import_from_json(text).unwrap();
            assert!(rows.failed.is_empty());
            assert_eq!(rows.imported.len(), 1);
            json!(rows.imported[0].id)
        }
        "import" => {
            let rows = codex_account::import_from_json(text).await.unwrap();
            assert_eq!(rows.len(), 1);
            json!(rows[0].id)
        }
        "export" if claude => json!(claude_account::export_accounts(&[id.into()]).unwrap().json),
        "export" => json!(codex_account::export_accounts(&[id.into()]).unwrap().json),
        "metadata" => {
            let tags: Vec<String> = serde_json::from_value(request["tags"].clone()).unwrap();
            if claude {
                claude_account::update_account_tags(id, tags).unwrap();
                claude_account::update_account_note(id, Some(text)).unwrap();
            } else {
                let mut row = codex_account::update_account_tags(id, tags).unwrap();
                row.account_note = Some(text.into());
                codex_account::save_account(&row).unwrap();
            }
            Value::Null
        }
        "load_account_group_snapshot"
        | "save_codex_account_groups"
        | "save_platform_account_groups" => {
            let platform = if claude { "claude_manager" } else { "codex" }.to_string();
            if request["action"] == "load_account_group_snapshot" {
                json!(
                    crate::commands::account::load_account_group_snapshot(platform)
                        .await
                        .unwrap()
                )
            } else {
                json!(crate::commands::account::save_platform_account_groups(
                    platform,
                    request["data"].as_str().unwrap().to_string(),
                    request["expectedRevision"].as_u64(),
                )
                .await
                .unwrap())
            }
        }
        "seed-config" => {
            // 只在上述已确认的临时用户目录生成完整配置，保留 Rust 的真实默认值和字段类型。
            assert_eq!(
                config::get_user_config_path().unwrap().parent(),
                Some(store.as_path())
            );
            let mut values = serde_json::to_value(config::UserConfig::default()).unwrap();
            values
                .as_object_mut()
                .unwrap()
                .extend(request["config"].as_object().unwrap().clone());
            let initial: config::UserConfig = serde_json::from_value(values).unwrap();
            config::patch_user_config(|current| {
                *current = initial;
                Ok(())
            })
            .unwrap();
            Value::Null
        }
        "read-config" => {
            assert!(config::get_user_config_path().unwrap().is_file());
            // 每次调用都是新进程，不能用上一次写入后的内存缓存通过断言。
            json!(crate::commands::data_transfer::data_transfer_get_user_config().unwrap())
        }
        "restore-config" => {
            let incoming = serde_json::from_value(request["config"].clone()).unwrap();
            crate::commands::data_transfer::apply_isolated_backup_config(incoming).unwrap();
            Value::Null
        }
        "reject-missing-code" => {
            let missing = "absent-test-account";
            assert!(claude_account::load_account(missing).is_none());
            json!(
                claude_account::inject_to_claude_config(missing, Some(&store.join("code")))
                    .is_err()
            )
        }
        "switch-code" => {
            let row = claude_account::load_account(id).unwrap();
            assert!(row
                .api_key
                .as_deref()
                .unwrap()
                .starts_with("sk-ant-test-only-"));
            claude_account::inject_to_claude_config(id, Some(&store.join("code"))).unwrap();
            Value::Null
        }
        "interrupt-dav" => {
            let port = u16::try_from(request["port"].as_u64().unwrap()).unwrap();
            let file = "cockpit_auto_backup_full_interrupted.json";
            let url = format!("http://127.0.0.1:{port}/");
            super::save_webdav_sync_settings(
                true,
                url,
                "fixture".into(),
                Some("test-only".into()),
                None,
                "pause".into(),
                7,
            )
            .unwrap();
            assert!(super::get_auto_backup_dir_path()
                .unwrap()
                .starts_with(&store));
            super::write_managed_backup_file(file.into(), "{}".into()).unwrap();

            // 服务端收到请求后暂不回复，在同一个应用进程保存设置，避免依赖固定延时。
            let gate = root.join("waiting");
            let change = request["change"].as_str().unwrap();
            let operation = async {
                if change == "read-dir" {
                    super::read_webdav_backup_file(file.replace(".json", ".zip"))
                        .await
                        .map(|_| ())
                } else {
                    super::upload_auto_backup_to_webdav(file.into())
                        .await
                        .map(|_| ())
                }
            };
            tokio::pin!(operation);
            tokio::select! {
                _ = &mut operation => panic!("未到达预期 WebDAV 请求"),
                _ = tokio::time::timeout(std::time::Duration::from_secs(10), async {
                    while !gate.exists() {
                        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
                    }
                }) => assert!(gate.exists()),
            }
            config::patch_user_config(|current| {
                match change {
                    "network" => current.external_network_enabled = false,
                    "sync" | "restart" => current.webdav_sync_enabled = false,
                    "retention" => current.webdav_sync_retention_days = 365,
                    "unrelated" => current.language = "en".into(),
                    "allowlist" => current.webdav_allowed_domains = "example.invalid".into(),
                    "directory" | "read-dir" => current.webdav_sync_remote_dir = "different".into(),
                    _ => panic!("未知测试变更"),
                }
                Ok(())
            })
            .unwrap();
            if change == "restart" {
                config::patch_user_config(|current| {
                    current.webdav_sync_enabled = true;
                    Ok(())
                })
                .unwrap();
            }
            if change == "network" {
                assert!(!config::get_user_config().external_network_enabled);
            }
            fs::remove_file(gate).unwrap();
            json!({ "stopped": operation.await.is_err(), "local": super::read_auto_backup_file(file.into()).unwrap() == "{}" })
        }
        operation @ ("upload" | "read" | "reject" | "cleanup" | "denied") => {
            let port = u16::try_from(request["port"].as_u64().unwrap()).unwrap();
            let password = if operation == "denied" {
                "wrong"
            } else {
                "test-only"
            };
            let settings = webdav_sync::connection_from_parts(
                &format!("http://127.0.0.1:{port}/"),
                "fixture",
                password,
                "roundtrip/工作台 备份",
                config::WebdavRevision::Isolated,
            )
            .unwrap();
            let client = webdav_sync::WebdavSyncClient::new(&settings).unwrap();
            let file = "cockpit_manual_backup_full_roundtrip.zip";
            if operation == "denied" {
                assert!(client.list_remote_backups().await.is_err());
                Value::Null
            } else if operation == "upload" {
                let bytes =
                    build_auto_backup_zip_bytes("cockpit_manual_backup_full_roundtrip.json", text)
                        .unwrap();
                client.upload_backup_bytes(file, bytes).await.unwrap();
                Value::Null
            } else if operation == "read" || operation == "reject" {
                let files = client.list_remote_backups().await.unwrap();
                assert_eq!(files.len(), 1);
                assert_eq!(files[0].file_name, file);
                let bytes = client.read_remote_backup_bytes(file).await.unwrap();
                assert_eq!(bytes.len() as u64, files[0].size_bytes);
                let snapshot = backup_json_from_zip_bytes(&bytes);
                if operation == "reject" {
                    assert!(snapshot.is_err());
                    Value::Null
                } else {
                    json!(snapshot.unwrap())
                }
            } else {
                client.delete_remote_backup(file).await.unwrap();
                assert!(client.list_remote_backups().await.unwrap().is_empty());
                Value::Null
            }
        }
        _ => panic!("unknown test operation"),
    };
    fs::write(
        store.join("result.json"),
        serde_json::to_vec(&result).unwrap(),
    )
    .unwrap();
}
