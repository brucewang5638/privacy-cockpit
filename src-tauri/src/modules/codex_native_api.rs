//! Disabled stub for archived `codex_native_api` (moved to `legacy-bak/`).
//! Preserves only tiny pure URL/header helpers still referenced by provider settings.
#![allow(dead_code, unused_variables)]

pub mod anthropic {
    pub(crate) const VERSION: &str = "2023-06-01";

    pub(crate) fn endpoint(base: &str, operation: &str) -> Result<String, String> {
        let mut url = reqwest::Url::parse(base.trim())
            .map_err(|_| "Invalid Anthropic Base URL".to_string())?;
        if !matches!(url.scheme(), "http" | "https") {
            return Err("Anthropic Base URL must use HTTP or HTTPS".to_string());
        }
        let path = url.path().trim_end_matches('/');
        let root = path.strip_suffix("/messages").unwrap_or(path);
        let root = if root.ends_with("/v1") {
            root.to_owned()
        } else {
            format!("{root}/v1")
        };
        url.set_path(&format!("{root}/{operation}"));
        Ok(url.to_string())
    }
}

pub(crate) mod acp_local_history {
    pub(crate) const PROFILE_HEADER: &str = "x-cockpit-local-profile-token";
}

pub(crate) mod acp_runtime {
    pub(crate) fn check_on_launch(_platform: crate::modules::codex_local_access::AcpLaunchPlatform) {}
}

pub mod diagnostics {
    use serde::{Deserialize, Serialize};

    #[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
    #[serde(rename_all = "camelCase")]
    pub struct ClientOutcome {
        #[serde(default)]
        pub status: Option<String>,
    }

    #[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
    #[serde(rename_all = "camelCase")]
    pub struct ReasoningSnapshot {
        #[serde(default)]
        pub effort: Option<String>,
    }

    #[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
    #[serde(rename_all = "camelCase")]
    pub struct RequestSize {
        #[serde(default)]
        pub bytes: Option<u64>,
    }

    #[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
    #[serde(rename_all = "camelCase")]
    pub struct ResponsesHistoryRejection {
        #[serde(default)]
        pub reason: Option<String>,
    }

    #[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
    #[serde(rename_all = "camelCase")]
    pub struct OverloadRetry {
        #[serde(default)]
        pub attempts: Option<u32>,
    }

    #[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
    #[serde(rename_all = "camelCase")]
    pub struct ConnectionRecoveryDiagnostic {
        #[serde(default)]
        pub detail: Option<String>,
    }
}

pub mod continuity_bridge {
    pub struct ContinuityHandle {
        pub addr: std::net::SocketAddr,
    }
    impl ContinuityHandle {
        pub fn shutdown(self) {}
        pub async fn stopped(&self) {}
        pub async fn stop(self) -> Result<(), String> {
            Ok(())
        }
    }
    pub fn start(_config: serde_json::Value) -> Result<ContinuityHandle, String> {
        Err("AI 中转站功能已移除".to_string())
    }
}
