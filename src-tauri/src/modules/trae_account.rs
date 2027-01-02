// Trae 账号模块统一入口。
// 业务分片按平台存储、导入 payload、产品路径和 Token 注入组织，
// 通过 include! 保持原模块作用域与调用路径不变。
include!("trae_account_platform_storage.rs");
include!("trae_account_import_payload.rs");
include!("trae_account_product_paths.rs");
include!("trae_account_token_injection.rs");
use cockpit_core::modules::trae_account::query_identity;
use crate::modules::account_query_identity::{BackfillCursor, BackfillStatus, IdentitySummary};

pub(crate) fn schedule_identity_maintenance() {
    if cfg!(test) {
        return;
    }
    let Ok(store) = index_store() else {
        return;
    };
    let mut backfill = BackfillCursor::default();
    crate::modules::schedule_identity_job(
        format!("trae-identity:{}", store.legacy_path().display()),
        move || {
            let status = backfill.step(
                &store,
                &TRAE_ACCOUNT_INDEX_LOCK,
                resolve_account_file_path,
                |id| load_account(id).map(|a| a.summary()),
            )?;
            Ok(matches!(
                status,
                BackfillStatus::Inactive | BackfillStatus::Done { .. }
            ))
        },
    );
}

fn summary_matches_payload(
    summary: &crate::models::trae::TraeAccountSummary,
    platform: TraePlatformKind,
    user: Option<&str>,
    email: Option<&str>,
) -> bool {
    if let Some(identity) = summary.identity() {
        identity.platform == platform.provider_key()
            && match (identity.subject.as_deref(), user) {
                (Some(a), Some(b)) => a == b,
                _ => matches!((identity.email.as_deref(), email), (Some(a), Some(b)) if a == b),
            }
    } else {
        load_account(&summary.id).is_some_and(|a| {
            resolve_account_platform_kind(&a) == platform
                && account_matches_import_identity(&a, user, email)
        })
    }
}

#[path = "trae_account_launch.rs"]
pub(crate) mod launch;
