use crate::modules::account_query_identity::{
    QueryIdentity,
};

pub fn query_identity(account: &TraeAccount) -> QueryIdentity {
    QueryIdentity {
        version: 1,
        tenant: None,
        subject: normalize_non_empty(account.user_id.as_deref()),
        email: normalize_identity_email(Some(&account.email)),
        credential_digest: None,
        platform: resolve_account_platform_kind(account).provider_key().into(),
    }
}
