//! Per-account, explicitly selected read-only quota summary. Login and renewal stay with agy.
use super::{load_account, same_oauth_credentials, save_refreshed_account_token};
use crate::models::{account::AgyQuotaError, Account, QuotaData, TokenData};
use crate::modules::{
    antigravity_cli_error::CliError,
    antigravity_cli_quota::{QuotaError, QuotaSnapshot, REGION_REJECTION},
    antigravity_proxy::{self, LaunchProxy},
    antigravity_unified_oauth, quota,
};
use serde_json::{json, Value};

const FAILED: &str = "ANTIGRAVITY_DIRECT_QUOTA_FAILED";
const EMPTY: &str = "ANTIGRAVITY_DIRECT_QUOTA_EMPTY";
const SUPERSEDED: &str = "ANTIGRAVITY_QUOTA_REFRESH_SUPERSEDED";
const MAX_BYTES: usize = 1024 * 1024;
const QUOTA_BASE_URLS: [&str; 2] = [
    "https://daily-cloudcode-pa.googleapis.com",
    "https://daily-cloudcode-pa.sandbox.googleapis.com",
];
const SUMMARY_PATH: &str = "/v1internal:retrieveUserQuotaSummary";
const LOAD_CODE_ASSIST_PATH: &str = "/v1internal:loadCodeAssist";
const ACCOUNT_TRACK_HEADER: &str = "X-Aicode-Account-Track";
const CONSUMER_ACCOUNT_TRACK: &str = "consumer";

#[derive(Debug, Clone, Default, PartialEq, Eq)]
struct CodeAssistMetadata {
    project_id: Option<String>,
    subscription_tier: Option<String>,
    tier_id: Option<String>,
    is_gcp_tos: Option<bool>,
}

#[derive(Debug)]
enum AttemptError {
    Retryable(AgyQuotaError),
    Terminal(AgyQuotaError),
}

impl AttemptError {
    fn into_inner(self) -> AgyQuotaError {
        match self {
            Self::Retryable(err) | Self::Terminal(err) => err,
        }
    }
}

fn error(reason: &str) -> AgyQuotaError {
    AgyQuotaError {
        reason: reason.into(),
        detail: None,
        validation_url: None,
        appeal_url: None,
        exit_code: None,
        cli: None,
    }
}

fn rejected(status: u16, body: &Value, token: &TokenData) -> AgyQuotaError {
    let message = body["error"]["message"].as_str().unwrap_or_default();
    let details = body["error"]["details"].as_array().into_iter().flatten();
    let reason = details.clone().find_map(|v| v["reason"].as_str());
    let url = details
        .filter_map(|v| v["metadata"]["validation_url"].as_str())
        .find(|url| url.starts_with("https://accounts.google.com/"));
    let text = match url {
        Some(url) => format!("{message}\nVerify account: {url}"),
        None => message.to_string(),
    };
    let safe = CliError::parse(
        &text,
        &[
            &token.access_token,
            &token.refresh_token,
            token.id_token.as_deref().unwrap_or_default(),
        ],
    );
    let lower = message.to_ascii_lowercase();
    let code = match reason {
        Some("TOS_VIOLATION" | "TERMS_OF_SERVICE") => "TOS_VIOLATION",
        _ if quota::is_tos_denial(message) => "TOS_VIOLATION",
        Some("VALIDATION_REQUIRED") => "VALIDATION_REQUIRED",
        _ if safe.validation_url.is_some() || lower.contains("verify your account") => {
            "VALIDATION_REQUIRED"
        }
        Some("SUBSCRIPTION_REQUIRED") => "SUBSCRIPTION_REQUIRED",
        _ if lower.contains(REGION_REJECTION) => QuotaError::RegionIneligible.code(),
        _ if status == 401 => QuotaError::AuthRequired.code(),
        _ => FAILED,
    };
    AgyQuotaError {
        detail: Some(
            format!("HTTP {status} {}", safe.message.trim())
                .trim()
                .to_owned(),
        ),
        validation_url: safe.validation_url,
        appeal_url: safe.appeal_url,
        ..error(code)
    }
}

fn summary(body: &Value) -> Result<QuotaData, AgyQuotaError> {
    let summary = body.get("response").unwrap_or(body);
    let mut groups = Vec::new();
    for group in summary["groups"].as_array().into_iter().flatten() {
        let buckets: Vec<_> = group["buckets"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|b| {
                b["disabled"] != true
                    && b["bucketId"].as_str().is_some_and(|s| !s.trim().is_empty())
                    && b["remainingFraction"]
                        .as_f64()
                        .is_some_and(|f| (0.0..=1.0).contains(&f))
            })
            .collect();
        if !buckets.is_empty() {
            groups.push(json!({"displayName":group["displayName"], "description":group["description"], "buckets":buckets}));
        }
    }
    let mut quota = quota::quota_data_from_composer_snapshot(Some(&json!({"groups":groups})), None)
        .map(|snapshot| snapshot.quota)
        .filter(|quota| {
            quota
                .quota_summary_groups
                .as_ref()
                .is_some_and(|g| !g.is_empty())
        })
        .ok_or_else(|| error(EMPTY))?;
    quota.queried_with_agy = Some(false);
    Ok(quota)
}

fn sanitize_project_id(raw: Option<&str>) -> Option<&str> {
    raw.map(str::trim)
        .filter(|p| !p.is_empty() && *p != "aicode-consumers")
}

fn summary_payload(token: &TokenData) -> Value {
    sanitize_project_id(token.project_id.as_deref())
        .map_or_else(|| json!({}), |project| json!({"project": project}))
}

fn should_send_consumer_track(token: &TokenData) -> bool {
    let raw_project = token.project_id.as_deref().map(str::trim);
    raw_project == Some("aicode-consumers")
        || token.is_gcp_tos == Some(false)
        || (token.is_unified_oauth()
            && token.is_gcp_tos != Some(true)
            && sanitize_project_id(raw_project).is_none())
}

fn is_explicit_account_denial_code(code: &str) -> bool {
    matches!(
        code,
        "TOS_VIOLATION"
            | "VALIDATION_REQUIRED"
            | "SUBSCRIPTION_REQUIRED"
            | "ANTIGRAVITY_QUOTA_CLI_REGION_INELIGIBLE"
            | "ANTIGRAVITY_QUOTA_AUTH_REQUIRED"
    )
}

fn is_subscription_track_mismatch(status: u16, body: &Value, token: &TokenData) -> bool {
    if status != 403 {
        return false;
    }
    if is_explicit_account_denial_code(&rejected(status, body, token).reason) {
        return false;
    }
    let has_detail_reason = body["error"]["details"]
        .as_array()
        .into_iter()
        .flatten()
        .any(|detail| {
            detail["reason"]
                .as_str()
                .is_some_and(|reason| reason.eq_ignore_ascii_case("SUBSCRIPTION_TRACK_MISMATCH"))
        });
    if has_detail_reason {
        return true;
    }
    let lower = body["error"]["message"]
        .as_str()
        .unwrap_or_default()
        .to_ascii_lowercase();
    [
        "subscription_track_mismatch",
        "track_mismatch",
        "account track",
        "consumer track",
        "x-aicode-account-track",
    ]
    .iter()
    .any(|needle| lower.contains(needle))
}

fn needs_code_assist_probe(account: &Account) -> bool {
    let has_tier = account
        .quota
        .as_ref()
        .and_then(|q| q.subscription_tier.as_deref())
        .is_some_and(|s| !s.trim().is_empty());
    let raw_project = account.token.project_id.as_deref().map(str::trim);
    let has_project =
        sanitize_project_id(raw_project).is_some() || raw_project == Some("aicode-consumers");
    !has_tier
        || account.token.is_gcp_tos.is_none()
        || (account.token.is_gcp_tos == Some(true) && !has_project)
}

fn extract_tier_raw(tier: &Value) -> Option<&str> {
    tier["id"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| {
            tier["name"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
        })
}

fn parse_code_assist_metadata(body: &Value) -> CodeAssistMetadata {
    let root = body.get("response").unwrap_or(body);
    let project_id = root["cloudaicompanionProject"]
        .as_str()
        .or_else(|| root["cloudaicompanionProject"]["id"].as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    // paidTier must take precedence over currentTier so paid/workspace accounts are not downgraded to FREE.
    let tier_raw = extract_tier_raw(&root["paidTier"])
        .or_else(|| extract_tier_raw(&root["currentTier"]));
    let tier_id = tier_raw.map(str::to_owned);
    let subscription_tier =
        tier_raw.and_then(|raw| crate::modules::antigravity_tier::display_label(Some(raw)));
    let is_gcp_tos = root["gcpManaged"]
        .as_bool()
        .or_else(|| root["isGcpTos"].as_bool())
        .or_else(|| root["paidTier"]["usesGcpTos"].as_bool())
        .or_else(|| root["currentTier"]["usesGcpTos"].as_bool())
        .or(Some(false));
    CodeAssistMetadata {
        project_id,
        subscription_tier,
        tier_id,
        is_gcp_tos,
    }
}

async fn post_json_with_track_retry(
    client: &reqwest::Client,
    url: &str,
    payload: Value,
    token: &TokenData,
) -> Result<Value, AttemptError> {
    let mut use_consumer_track = should_send_consumer_track(token);
    let mut retried_track = false;
    loop {
        let mut req = client
            .post(url)
            .bearer_auth(&token.access_token)
            .json(&payload);
        if use_consumer_track {
            req = req.header(ACCOUNT_TRACK_HEADER, CONSUMER_ACCOUNT_TRACK);
        }
        let mut response = req
            .send()
            .await
            .map_err(|_| AttemptError::Retryable(error(FAILED)))?;
        let status = response.status();
        let mut bytes = Vec::new();
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|_| AttemptError::Retryable(error(FAILED)))?
        {
            if bytes.len() + chunk.len() > MAX_BYTES {
                return Err(AttemptError::Retryable(error(FAILED)));
            }
            bytes.extend_from_slice(&chunk);
        }
        let parsed = serde_json::from_slice::<Value>(&bytes);
        if !status.is_success() {
            let Ok(body) = parsed else {
                return Err(AttemptError::Retryable(AgyQuotaError {
                    detail: Some(format!("HTTP {}", status.as_u16())),
                    ..error(FAILED)
                }));
            };
            if status.as_u16() == 403
                && !use_consumer_track
                && !retried_track
                && is_subscription_track_mismatch(403, &body, token)
            {
                use_consumer_track = true;
                retried_track = true;
                continue;
            }
            let err = rejected(status.as_u16(), &body, token);
            if (status.is_server_error() || matches!(status.as_u16(), 404 | 408 | 429))
                && !is_explicit_account_denial_code(&err.reason)
            {
                return Err(AttemptError::Retryable(err));
            }
            return Err(AttemptError::Terminal(err));
        }
        let body = parsed.map_err(|_| AttemptError::Retryable(error(FAILED)))?;
        if body.get("error").is_some() {
            return Err(AttemptError::Terminal(rejected(
                status.as_u16(),
                &body,
                token,
            )));
        }
        return Ok(body);
    }
}

async fn probe_code_assist_with_fallback(
    client: &reqwest::Client,
    base_urls: &[&str],
    token: &TokenData,
) -> Result<CodeAssistMetadata, AttemptError> {
    let payload = json!({"metadata": {"ideType": "ANTIGRAVITY"}});
    let mut last_error = None;
    for base_url in base_urls {
        let url = format!("{base_url}{LOAD_CODE_ASSIST_PATH}");
        match post_json_with_track_retry(client, &url, payload.clone(), token).await {
            Ok(body) => return Ok(parse_code_assist_metadata(&body)),
            Err(AttemptError::Terminal(err)) => return Err(AttemptError::Terminal(err)),
            Err(AttemptError::Retryable(err)) => last_error = Some(err),
        }
    }
    Err(AttemptError::Retryable(
        last_error.unwrap_or_else(|| error(FAILED)),
    ))
}

async fn fetch_summary_with_fallback(
    client: &reqwest::Client,
    base_urls: &[&str],
    token: &TokenData,
) -> Result<QuotaData, AgyQuotaError> {
    let payload = summary_payload(token);
    let mut last_error = None;
    for base_url in base_urls {
        let url = format!("{base_url}{SUMMARY_PATH}");
        match post_json_with_track_retry(client, &url, payload.clone(), token).await {
            Ok(body) => return summary(&body),
            Err(AttemptError::Terminal(err)) => return Err(err),
            Err(AttemptError::Retryable(err)) => last_error = Some(err),
        }
    }
    Err(last_error.unwrap_or_else(|| error(FAILED)))
}

#[cfg(test)]
async fn request(
    client: &reqwest::Client,
    url: &str,
    payload: Value,
    token: &TokenData,
) -> Result<QuotaData, AgyQuotaError> {
    let body = post_json_with_track_retry(client, url, payload, token)
        .await
        .map_err(AttemptError::into_inner)?;
    summary(&body)
}

fn still_selected(saved: &Account, request: &Account) -> bool {
    saved.direct_quota
        && request.direct_quota
        && saved.id == request.id
        && saved.created_at == request.created_at
        && saved.storage_generation == request.storage_generation
        && same_oauth_credentials(&saved.token, &request.token)
}

pub(super) async fn fetch(
    account: &mut Account,
    proxy: &LaunchProxy,
) -> Result<QuotaSnapshot, AgyQuotaError> {
    if account.pending_oauth {
        return Err(QuotaError::AuthRequired.into());
    }
    if account.token.access_token.trim().is_empty()
        || account.token.expiry_timestamp <= chrono::Utc::now().timestamp()
    {
        let renewed = antigravity_unified_oauth::refresh_saved_token(&account.token, proxy)
            .await
            .map_err(|_| error("ANTIGRAVITY_DIRECT_RENEWAL_FAILED"))?;
        let before = account.clone();
        let mut expected = before.clone();
        expected.token = renewed.clone();
        let saved =
            tokio::task::spawn_blocking(move || save_refreshed_account_token(&before, renewed))
                .await
                .map_err(|_| error(FAILED))?
                .map_err(|_| error(FAILED))?;
        if !still_selected(&saved, &expected) {
            return Err(error(SUPERSEDED));
        }
        *account = saved;
    }
    let id = account.id.clone();
    let client =
        antigravity_proxy::http_client_for_launch_proxy(proxy, 15).map_err(|_| error(FAILED))?;
    // Batch refresh may have queued this account before the user switched back to the CLI.
    let mut saved = tokio::task::spawn_blocking(move || load_account(&id))
        .await
        .map_err(|_| error(FAILED))?
        .map_err(|_| error(FAILED))?;
    if !still_selected(&saved, account) {
        return Err(error(SUPERSEDED));
    }
    let mut probed_tier: Option<(Option<String>, Option<String>)> = None;
    if needs_code_assist_probe(&saved) {
        match probe_code_assist_with_fallback(&client, &QUOTA_BASE_URLS, &saved.token).await {
            Ok(meta) => {
                let mut updated_token = saved.token.clone();
                let mut token_changed = false;
                if meta.project_id.is_some() && meta.project_id != updated_token.project_id {
                    updated_token.project_id = meta.project_id.clone();
                    token_changed = true;
                }
                if meta.is_gcp_tos.is_some() && meta.is_gcp_tos != updated_token.is_gcp_tos {
                    updated_token.is_gcp_tos = meta.is_gcp_tos;
                    token_changed = true;
                }
                if token_changed {
                    let before = saved.clone();
                    let mut expected = before.clone();
                    expected.token = updated_token.clone();
                    let persisted = tokio::task::spawn_blocking(move || {
                        save_refreshed_account_token(&before, updated_token)
                    })
                    .await
                    .map_err(|_| error(FAILED))?
                    .map_err(|_| error(FAILED))?;
                    if !still_selected(&persisted, &expected) {
                        return Err(error(SUPERSEDED));
                    }
                    *account = persisted.clone();
                    saved = persisted;
                }
                if meta.subscription_tier.is_some() || meta.tier_id.is_some() {
                    probed_tier = Some((meta.subscription_tier, meta.tier_id));
                }
            }
            Err(AttemptError::Terminal(err)) => return Err(err),
            Err(AttemptError::Retryable(err)) => {
                crate::modules::logger::log_warn(&format!(
                    "Antigravity direct loadCodeAssist probe failed (continuing with cached metadata): account_id={}, reason={}",
                    saved.id, err.reason
                ));
            }
        }
    }
    let mut quota = fetch_summary_with_fallback(&client, &QUOTA_BASE_URLS, &saved.token).await?;
    if let Some((subscription_tier, tier_id)) = probed_tier {
        quota.subscription_tier = subscription_tier;
        quota.tier_id = tier_id;
    }
    Ok(QuotaSnapshot {
        quota,
        renewed_token: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{http::HeaderMap, routing::post, Json, Router};

    fn fixture() -> Account {
        Account::new(
            "first".into(),
            "test@example.invalid".into(),
            TokenData::new(
                "fake-access".into(),
                "fake-refresh".into(),
                3600,
                None,
                None,
                None,
            ),
        )
    }

    #[test]
    fn preference_is_per_account_persistent_and_off_for_existing_data() {
        let mut a = fixture();
        let mut old = serde_json::to_value(&a).unwrap();
        old.as_object_mut().unwrap().remove("direct_quota");
        assert!(!serde_json::from_value::<Account>(old).unwrap().direct_quota);
        a.direct_quota = true;
        let mut saved: Account =
            serde_json::from_value(super::super::storage_value(&a).unwrap()).unwrap();
        assert!(still_selected(&saved, &a));
        saved.direct_quota = false;
        assert!(!still_selected(&saved, &a));
        saved.direct_quota = true;
        saved.id = "other".into();
        assert!(!still_selected(&saved, &a));
        saved.id = a.id.clone();
        saved.token.refresh_token = "replaced".into();
        assert!(!still_selected(&saved, &a));
    }

    #[tokio::test]
    async fn summary_uses_only_access_and_project_and_rejects_denials() {
        let app=Router::new().route("/summary",post(|headers:HeaderMap,Json(body):Json<Value>| async move {
            assert_eq!(headers["authorization"],"Bearer fake-access");
            assert!(headers.get(ACCOUNT_TRACK_HEADER).is_none());
            assert_eq!(body,json!({"project":"project-a"}));
            Json(json!({"groups":[{"buckets":[
                {"bucketId":"gemini-5h","remainingFraction":0.0},
                {"bucketId":"gemini-weekly","remainingFraction":0.74}
            ]}]}))
        })).route("/denied",post(|| async {
            (axum::http::StatusCode::FORBIDDEN,Json(json!({"error":{
                "message":"Verify your account fake-access fake-refresh",
                "details":[{"reason":"VALIDATION_REQUIRED","metadata":{"validation_url":"https://accounts.google.com/verify"}}]
            }})))
        }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let mut t = fixture().token;
        assert_eq!(summary_payload(&t), json!({}));
        t.project_id = Some("project-a".into());
        let client = reqwest::Client::builder()
            .no_proxy()
            .timeout(std::time::Duration::from_secs(4))
            .build()
            .unwrap();
        let q = request(
            &client,
            &format!("http://{addr}/summary"),
            summary_payload(&t),
            &t,
        )
        .await
        .unwrap();
        assert_eq!(q.queried_with_agy, Some(false));
        assert_eq!(q.models[0].percentage, 0);
        assert_eq!(q.models[1].percentage, 74);
        let e = request(&client, &format!("http://{addr}/denied"), json!({}), &t)
            .await
            .unwrap_err();
        assert_eq!(e.reason, "VALIDATION_REQUIRED");
        assert_eq!(
            e.validation_url.as_deref(),
            Some("https://accounts.google.com/verify")
        );
        assert!(!e.detail.unwrap().contains("fake-"));
        server.abort();
    }

    #[test]
    fn endpoints_exclude_prod_and_never_use_public_project_id() {
        for base in QUOTA_BASE_URLS {
            assert!(
                base.starts_with("https://daily-cloudcode-pa."),
                "unexpected endpoint: {base}"
            );
            assert!(!base.contains("://cloudcode-pa.googleapis.com"));
        }
        let token = fixture().token;
        let payload = summary_payload(&token);
        assert_eq!(payload, json!({}));
        assert!(!payload.to_string().contains("bamboo-precept-lgxtn"));
    }

    #[tokio::test]
    async fn daily_falls_back_to_sandbox_on_503_but_stops_on_terminal_denial() {
        use std::sync::{
            atomic::{AtomicUsize, Ordering},
            Arc,
        };
        let sandbox_hits = Arc::new(AtomicUsize::new(0));
        let sandbox_hits_for_ok = sandbox_hits.clone();
        let daily_503 = Router::new().route(
            SUMMARY_PATH,
            post(|| async {
                (
                    axum::http::StatusCode::SERVICE_UNAVAILABLE,
                    Json(json!({"error":{"message":"unavailable"}})),
                )
            }),
        );
        let daily_denied = Router::new().route(
            SUMMARY_PATH,
            post(|| async {
                (
                    axum::http::StatusCode::FORBIDDEN,
                    Json(json!({"error":{
                        "message":"Verify your account",
                        "details":[{"reason":"VALIDATION_REQUIRED","metadata":{"validation_url":"https://accounts.google.com/verify"}}]
                    }})),
                )
            }),
        );
        let sandbox_ok = Router::new().route(
            SUMMARY_PATH,
            post(move || {
                let hits = sandbox_hits_for_ok.clone();
                async move {
                    hits.fetch_add(1, Ordering::SeqCst);
                    Json(json!({"groups":[{"buckets":[{"bucketId":"gemini-5h","remainingFraction":0.5}]}]}))
                }
            }),
        );
        let l1 = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let a1 = l1.local_addr().unwrap();
        let s1 = tokio::spawn(async move { axum::serve(l1, daily_503).await.unwrap() });
        let l2 = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let a2 = l2.local_addr().unwrap();
        let s2 = tokio::spawn(async move { axum::serve(l2, sandbox_ok).await.unwrap() });
        let l3 = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let a3 = l3.local_addr().unwrap();
        let s3 = tokio::spawn(async move { axum::serve(l3, daily_denied).await.unwrap() });

        let client = reqwest::Client::builder()
            .no_proxy()
            .timeout(std::time::Duration::from_secs(4))
            .build()
            .unwrap();
        let token = fixture().token;
        let ok = fetch_summary_with_fallback(
            &client,
            &[&format!("http://{a1}"), &format!("http://{a2}")],
            &token,
        )
        .await
        .unwrap();
        assert_eq!(ok.models[0].percentage, 50);
        assert_eq!(sandbox_hits.load(Ordering::SeqCst), 1);

        sandbox_hits.store(0, Ordering::SeqCst);
        let denied = fetch_summary_with_fallback(
            &client,
            &[&format!("http://{a3}"), &format!("http://{a2}")],
            &token,
        )
        .await
        .unwrap_err();
        assert_eq!(denied.reason, "VALIDATION_REQUIRED");
        assert_eq!(sandbox_hits.load(Ordering::SeqCst), 0);

        s1.abort();
        s2.abort();
        s3.abort();
    }

    #[tokio::test]
    async fn consumer_track_header_and_403_track_mismatch_retry_once() {
        use std::sync::{
            atomic::{AtomicUsize, Ordering},
            Arc,
        };
        let calls = Arc::new(AtomicUsize::new(0));
        let calls_for_route = calls.clone();
        let app = Router::new()
            .route(
                "/consumer-direct",
                post(|headers: HeaderMap, Json(body): Json<Value>| async move {
                    assert_eq!(headers[ACCOUNT_TRACK_HEADER], CONSUMER_ACCOUNT_TRACK);
                    assert_eq!(body, json!({}));
                    Json(json!({"groups":[{"buckets":[{"bucketId":"gemini-5h","remainingFraction":0.8}]}]}))
                }),
            )
            .route(
                SUMMARY_PATH,
                post(move |headers: HeaderMap| {
                    let calls = calls_for_route.clone();
                    async move {
                        let attempt = calls.fetch_add(1, Ordering::SeqCst);
                        if attempt == 0 {
                            assert!(headers.get(ACCOUNT_TRACK_HEADER).is_none());
                            (
                                axum::http::StatusCode::FORBIDDEN,
                                Json(json!({"error":{
                                    "message":"Account track mismatch",
                                    "details":[{"reason":"SUBSCRIPTION_TRACK_MISMATCH"}]
                                }})),
                            )
                        } else {
                            assert_eq!(headers[ACCOUNT_TRACK_HEADER], CONSUMER_ACCOUNT_TRACK);
                            (
                                axum::http::StatusCode::OK,
                                Json(json!({"groups":[{"buckets":[{"bucketId":"gemini-5h","remainingFraction":0.65}]}]})),
                            )
                        }
                    }
                }),
            );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let client = reqwest::Client::builder()
            .no_proxy()
            .timeout(std::time::Duration::from_secs(4))
            .build()
            .unwrap();

        let mut consumer_token = fixture().token;
        consumer_token.project_id = Some("aicode-consumers".into());
        assert!(should_send_consumer_track(&consumer_token));
        assert_eq!(summary_payload(&consumer_token), json!({}));
        let q1 = request(
            &client,
            &format!("http://{addr}/consumer-direct"),
            summary_payload(&consumer_token),
            &consumer_token,
        )
        .await
        .unwrap();
        assert_eq!(q1.models[0].percentage, 80);

        let regular_token = fixture().token;
        assert!(!should_send_consumer_track(&regular_token));
        let q2 = fetch_summary_with_fallback(&client, &[&format!("http://{addr}")], &regular_token)
            .await
            .unwrap();
        assert_eq!(q2.models[0].percentage, 65);
        assert_eq!(calls.load(Ordering::SeqCst), 2);
        server.abort();
    }

    #[test]
    fn code_assist_parser_prefers_paid_tier_and_probes_only_when_needed() {
        let parsed = parse_code_assist_metadata(&json!({
            "cloudaicompanionProject": {"id": "real-project-1"},
            "paidTier": {"id": "g1-pro-tier", "name": "Google AI Pro"},
            "currentTier": {"id": "standard-tier", "name": "Free"},
            "gcpManaged": true
        }));
        assert_eq!(parsed.project_id.as_deref(), Some("real-project-1"));
        assert_eq!(parsed.tier_id.as_deref(), Some("g1-pro-tier"));
        assert_eq!(parsed.subscription_tier.as_deref(), Some("PRO"));
        assert_eq!(parsed.is_gcp_tos, Some(true));

        let parsed_str = parse_code_assist_metadata(&json!({
            "cloudaicompanionProject": "aicode-consumers",
            "currentTier": {"id": "standard-tier"}
        }));
        assert_eq!(parsed_str.project_id.as_deref(), Some("aicode-consumers"));
        assert_eq!(parsed_str.subscription_tier.as_deref(), Some("FREE"));
        assert_eq!(parsed_str.is_gcp_tos, Some(false));

        let mut account = fixture();
        assert!(needs_code_assist_probe(&account));
        let mut q = QuotaData::new();
        q.subscription_tier = Some("FREE".into());
        account.quota = Some(q);
        account.token.is_gcp_tos = Some(false);
        account.token.project_id = None;
        assert!(!needs_code_assist_probe(&account));

        account.token.is_gcp_tos = Some(true);
        assert!(needs_code_assist_probe(&account));
        account.token.project_id = Some("real-project-1".into());
        assert!(!needs_code_assist_probe(&account));
    }

    #[test]
    fn missing_or_invalid_summary_is_not_a_successful_zero() {
        for response in [
            json!({}),
            json!({"groups":[]}),
            json!({"groups":[{"buckets":[
                {"bucketId":"gemini-5h"},{"bucketId":"other","remainingFraction":1.5},
                {"bucketId":"gemini-weekly","disabled":true,"remainingFraction":0.0}
            ]}]}),
        ] {
            assert_eq!(summary(&response).unwrap_err().reason, EMPTY);
        }
    }
}
