use super::list::list_accounts_at;
use super::*;

#[test]
fn listing_preserves_duplicates_backups_and_legacy_index() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let details = root.join(ACCOUNTS_DIR);
    fs::create_dir(&details).unwrap();
    let mut index = ClaudeAccountIndex::default();
    for (id, last_used) in [("current", 1), ("recent", 2)] {
        let account: ClaudeAccount = serde_json::from_value(json!({
            "id": id, "email": "fixture@example.invalid", "auth_mode": "desktop_oauth",
            "account_uuid": "fixture", "created_at": 1, "last_used": last_used, "tags": [id]
        }))
        .unwrap();
        index.accounts.push(account.summary());
        let path = details.join(format!("{id}.json"));
        let bytes = serde_json::to_vec(&account).unwrap();
        if id == "recent" {
            fs::write(&path, "invalid").unwrap();
            fs::write(atomic_write::build_backup_path(&path).unwrap(), bytes).unwrap();
        } else {
            fs::write(&path, bytes).unwrap();
        }
    }
    fs::write(
        root.join(ACCOUNTS_INDEX_FILE),
        serde_json::to_vec(&index).unwrap(),
    )
    .unwrap();
    fs::write(
        root.join("provider_current_accounts.json"),
        br#"{"current_accounts":{"claude_desktop_account":"current"}}"#,
    )
    .unwrap();
    let snapshot = || {
        fs::read_dir(root)
            .unwrap()
            .chain(fs::read_dir(&details).unwrap())
            .map(|entry| entry.unwrap().path())
            .map(|path| {
                (
                    path.clone(),
                    path.is_file().then(|| fs::read(path).unwrap()),
                )
            })
            .collect::<BTreeMap<_, _>>()
    };
    let before = snapshot();
    for _ in 0..2 {
        let accounts = list_accounts_at(root).unwrap();
        assert_eq!(accounts.len(), 1);
        assert_eq!(accounts[0].id, "current");
        assert_eq!(accounts[0].tags.as_ref().unwrap().len(), 2);
        assert_eq!(snapshot(), before);
    }
}

#[test]
fn empty_and_invalid_list_reads_never_initialize_storage() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    assert!(list_accounts_at(root).unwrap().is_empty());
    assert_eq!(fs::read_dir(root).unwrap().count(), 0);
    fs::write(root.join(ACCOUNTS_INDEX_FILE), "invalid").unwrap();
    assert!(list_accounts_at(root).is_err());
    assert_eq!(fs::read_dir(root).unwrap().count(), 1);
}
