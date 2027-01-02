//! 共享切号与实例启动的凭据分类。运行中的客户端可能已经偏离实例绑定，按证据优先级读取。
use super::{codex_account, codex_instance, codex_local_access};
use crate::models::codex::CodexAccount;
use std::path::Path;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Kind {
    Api,
    Account,
}

impl Kind {
    pub(crate) fn label(self) -> &'static str {
        match self {
            Self::Api => "api",
            Self::Account => "account",
        }
    }

    fn of(account: &CodexAccount) -> Self {
        if account.is_api_key_auth() {
            Self::Api
        } else {
            Self::Account
        }
    }
}

pub(crate) fn bound_kind(id: &str) -> Option<Kind> {
    if codex_instance::is_api_service_bind_account_id(id)
        || codex_instance::parse_provider_gateway_bind_account_id(id).is_some()
        || codex_local_access::is_local_access_runtime_account_id(id)
    {
        Some(Kind::Api)
    } else {
        codex_account::load_account(id).as_ref().map(Kind::of)
    }
}

pub(crate) fn applied_kind(dir: &Path) -> Option<Kind> {
    // 单个实例只能用本目录已应用的标记，不能从全局账号索引推断之前使用过的身份。
    let id = codex_account::read_managed_projection_account_id_from_dir(dir)?;
    bound_kind(&id)
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct Snapshot {
    pub kind: Kind,
    pub source: &'static str,
}

pub(crate) fn snapshot(account: &CodexAccount, source: &'static str) -> Snapshot {
    // 诊断只需来源类别，避免把账号标识拼入日志。
    Snapshot {
        kind: Kind::of(account),
        source,
    }
}

fn select(
    marker: impl FnOnce() -> Option<Kind>,
    runtime: impl FnOnce() -> Option<Kind>,
    binding: impl FnOnce() -> Option<Kind>,
    current: impl FnOnce() -> Option<Kind>,
) -> Option<Snapshot> {
    // 依次短路，已有证据时避免额外读取凭据存储。
    marker()
        .map(|kind| Snapshot {
            kind,
            source: "profile",
        })
        .or_else(|| {
            runtime().map(|kind| Snapshot {
                kind,
                source: "runtime-oauth",
            })
        })
        .or_else(|| {
            binding().map(|kind| Snapshot {
                kind,
                source: "bind",
            })
        })
        .or_else(|| {
            current().map(|kind| Snapshot {
                kind,
                source: "current-index",
            })
        })
}

pub(crate) fn current_snapshot() -> Option<Snapshot> {
    let dir = codex_account::get_codex_home();
    let lookup = |id: &str| {
        let id = id.trim();
        if id.is_empty() {
            None
        } else {
            bound_kind(id)
        }
    };
    select(
        || {
            codex_account::read_managed_projection_account_id_from_dir(&dir)
                .as_deref()
                .and_then(lookup)
        },
        || {
            codex_account::oauth_account_id_for_runtime_dir(&dir)
                .as_deref()
                .and_then(lookup)
        },
        || {
            codex_instance::load_default_settings()
                .ok()?
                .bind_account_id
                .as_deref()
                .and_then(lookup)
        },
        || codex_account::get_current_account().as_ref().map(Kind::of),
    )
}

pub(crate) fn change(before: Option<Kind>, after: Option<Kind>) -> Option<(Kind, Kind)> {
    let (from, to) = (before?, after?);
    (from != to).then_some((from, to))
}

#[cfg(test)]
mod tests {
    use super::*;
    use Kind::*;
    #[test]
    fn runtime_identity_precedes_a_stale_binding() {
        let winner = select(
            || None,
            || Some(Account),
            || Some(Api),
            || panic!("不应查全局索引"),
        )
        .unwrap();
        assert_eq!(winner.kind, Account);
        assert_eq!(winner.source, "runtime-oauth");
        assert_eq!(
            select(|| Some(Api), || panic!(), || panic!(), || panic!())
                .unwrap()
                .source,
            "profile"
        );
        assert_eq!(
            select(|| None, || None, || Some(Api), || panic!())
                .unwrap()
                .source,
            "bind"
        );
        assert_eq!(
            select(|| None, || None, || None, || Some(Account))
                .unwrap()
                .source,
            "current-index"
        );
        assert!(select(|| None, || None, || None, || None).is_none());
    }

    #[test]
    fn no_change_is_reported_without_evidence_on_both_sides() {
        assert_eq!(change(Some(Api), None), None);
        assert_eq!(change(None, Some(Account)), None);
        assert_eq!(change(Some(Api), Some(Api)), None);
        let (a, b) = change(Some(Account), Some(Api)).unwrap();
        assert_eq!((a.label(), b.label()), ("account", "api"));
    }
}
