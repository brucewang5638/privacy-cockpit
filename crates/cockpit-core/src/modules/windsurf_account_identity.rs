use crate::modules::account_query_identity::{
    fingerprint, BackfillCursor, BackfillStatus, DedupScan, IdentitySummary, QueryIdentity,
    ScanResult,
};

pub fn query_identity(account: &WindsurfAccount) -> QueryIdentity {
    QueryIdentity {
        version: 1,
        tenant: None,
        subject: Some(account.github_id.to_string()),
        email: None,
        credential_digest: fingerprint(resolve_account_api_key(account).as_deref()),
        platform: "windsurf".into(),
    }
}

fn identity_duplicates(left: &QueryIdentity, right: &QueryIdentity) -> bool {
    left.subject == right.subject
        && match (&left.credential_digest, &right.credential_digest) {
            (Some(a), Some(b)) => a == b,
            _ => true,
        }
}

/// 对同一个索引加锁、写详情、刷新摘要必须走同一宿主，避免维护任务绕开正在运行的切号操作。
pub struct IdentityHost {
    pub lock: &'static std::sync::Mutex<()>,
    pub path: fn(&str) -> Result<std::path::PathBuf, String>,
    pub load: fn(&str) -> Option<WindsurfAccount>,
    pub instances: fn() -> Result<crate::models::InstanceStore, String>,
    pub merge: fn(Vec<WindsurfAccount>) -> WindsurfAccount,
    pub save_detail: fn(&WindsurfAccount, &mut WindsurfAccountIndex) -> Result<(), String>,
    pub save_index: fn(&WindsurfAccountIndex) -> Result<(), String>,
}

pub fn identity_job(
    store: crate::modules::antigravity_account_index_store::IndexStore<WindsurfAccountIndex>,
    host: IdentityHost,
) -> impl FnMut() -> Result<bool, String> + Send {
    let mut scan = DedupScan::default();
    let mut backfill = BackfillCursor::default();
    let mut snapshot: Option<WindsurfAccountIndex> = None;
    let mut pending = None;
    move || {
        let status = backfill.step(
            &store,
            host.lock,
            host.path,
            |id| (host.load)(id).map(|a| a.summary()),
        )?;
        let (revision, version) = match status {
            BackfillStatus::Inactive => return Ok(true),
            BackfillStatus::Pending => return Ok(false),
            BackfillStatus::Done { revision, version } => (revision, version),
        };
        if version == 1 {
            return Ok(true);
        }
        if snapshot
            .as_ref()
            .and_then(|index| index.storage_revision.get())
            != Some(revision)
        {
            snapshot = match store.load()? {
                crate::modules::antigravity_account_index_store::IndexRead::Active(index) => {
                    Some(index)
                }
                _ => None,
            };
            scan = DedupScan::default();
            pending = None;
        }
        let Some(index) = snapshot.as_mut() else {
            return Ok(false);
        };
        if index.storage_revision.get() != Some(revision) {
            return Ok(false);
        }
        let outcome = pending.take().unwrap_or_else(|| {
            scan.step(
                &index.accounts,
                index.identity_revision,
                identity_duplicates,
            )
        });
        if matches!(outcome, ScanResult::Pending) {
            return Ok(false);
        }
        let Ok(_guard) = host.lock.try_lock() else {
            pending = Some(outcome);
            return Ok(false);
        };
        let Some(_writer) = store.try_lock_writes()? else {
            pending = Some(outcome);
            return Ok(false);
        };
        if store.active_revision()? != Some(revision) {
            return Ok(false);
        }
        match outcome {
            ScanResult::Pending => Ok(false),
            ScanResult::Complete => {
                index.identity_maintenance_version = 1;
                (host.save_index)(index)?;
                Ok(true)
            }
            ScanResult::Pair(left, right) => {
                let a = (host.load)(&index.accounts[left].id)
                    .ok_or("Windsurf duplicate detail unavailable")?;
                let b = (host.load)(&index.accounts[right].id)
                    .ok_or("Windsurf duplicate detail unavailable")?;
                if a.github_id != b.github_id || !account_apis_are_compatible(&a, &b) {
                    return Err("Windsurf identity changed before merge".into());
                }
                let old_ids = [a.id.clone(), b.id.clone()];
                let store = (host.instances)()?;
                let mut bound_ids: HashSet<String> = store
                    .instances
                    .iter()
                    .filter_map(|v| v.bind_account_id.clone())
                    .collect();
                if let Some(id) = store.default_settings.bind_account_id {
                    bound_ids.insert(id);
                }
                if old_ids.iter().all(|id| bound_ids.contains(id)) {
                    return Ok(false);
                }
                let mut merged = (host.merge)(vec![a, b]);
                if let Some(id) = old_ids.iter().find(|id| bound_ids.contains(*id)) {
                    merged.id = id.clone();
                }
                let removed_id = old_ids
                    .iter()
                    .find(|id| **id != merged.id)
                    .ok_or("duplicate merge has no removed identity")?;
                let removed_path = (host.path)(removed_id)?;
                let removed_hash =
                    crate::modules::account_query_identity::backup_duplicate(&removed_path)?;
                (host.save_detail)(&merged, index)?;
                index
                    .accounts
                    .retain(|s| s.id == merged.id || !old_ids.contains(&s.id));
                index.identity_revision = index.identity_revision.wrapping_add(1);
                (host.save_index)(index)?;
                snapshot = None;
                crate::modules::atomic_write::remove_file_if_hash_matches(
                    &removed_path,
                    removed_hash,
                )?;
                Ok(false)
            }
        }
    }
}

pub fn summary_matches_payload(
    load_account: fn(&str) -> Option<WindsurfAccount>,
    summary: &crate::models::windsurf::WindsurfAccountSummary,
    github_id: u64,
    api_key: Option<&str>,
) -> bool {
    if let Some(identity) = summary.identity() {
        identity_duplicates(
            identity,
            &QueryIdentity {
                version: 1,
                tenant: None,
                subject: Some(github_id.to_string()),
                credential_digest: fingerprint(api_key),
                platform: "windsurf".into(),
                email: None,
            },
        )
    } else {
        load_account(&summary.id).is_some_and(|account| {
            account.github_id == github_id
                && match (api_key, resolve_account_api_key(&account)) {
                    (Some(a), Some(b)) => a == b,
                    _ => true,
                }
        })
    }
}
