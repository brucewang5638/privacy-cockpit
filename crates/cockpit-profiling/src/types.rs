//! Core data types, credibility/state annotations, and normalized metadata events
//! for the unified local profiling index (`profiling_index.sqlite`).
//!
//! Privacy contract: NO type in this module persists chat bodies, source code,
//! full command lines, or credentials.

use serde::{Deserialize, Serialize};

pub const INDEX_SCHEMA_VERSION: u32 = 3;
pub const METRIC_VERSION: u32 = 3;
/// Idle gap above which an active span splits (15 minutes).
pub const IDLE_GAP_THRESHOLD_MS: i64 = 15 * 60 * 1000;
/// Window inside which repeated reads of the same hashed file path are flagged (5 minutes).
pub const REPEAT_READ_WINDOW_MS: i64 = 5 * 60 * 1000;
/// Default max lines read for sessions-only lightweight adapters.
pub const DISK_HEADER_MAX_LINES: usize = 32;
pub const DISK_HEADER_MAX_BYTES: usize = 16 * 1024;
/// Canonical sentinel stored/returned for unassigned projects so they remain visible in rollups.
pub const UNASSIGNED_PROJECT_KEY: &str = "__unassigned__";

/// How a metric value was produced (epistemic credibility).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MetricCredibility {
    Measured,
    Computed,
    Estimated,
    Unavailable,
}

/// Completeness / presence state of a metric value (kept separate from credibility).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MetricValueState {
    Ok,
    Zero,
    MissingData,
    Unsupported,
    Indexing,
    ParseError,
}

/// Explicit pricing status so missing rates are never silently shown as `$0.00` / free.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PricingStatus {
    Priced,
    ExplicitFree,
    Unpriced,
}

impl PricingStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Priced => "priced",
            Self::ExplicitFree => "explicit_free",
            Self::Unpriced => "unpriced",
        }
    }
}

/// Confidence tier of project attribution.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum ProjectTrust {
    Explicit,
    WorkspaceDb,
    RepoRoot,
    Inferred,
    #[default]
    Unassigned,
}

impl ProjectTrust {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Explicit => "explicit",
            Self::WorkspaceDb => "workspace_db",
            Self::RepoRoot => "repo_root",
            Self::Inferred => "inferred",
            Self::Unassigned => "unassigned",
        }
    }

    pub fn from_db(s: &str) -> Self {
        match s {
            "explicit" => Self::Explicit,
            "workspace_db" => Self::WorkspaceDb,
            "repo_root" => Self::RepoRoot,
            "inferred" => Self::Inferred,
            _ => Self::Unassigned,
        }
    }

    pub fn rank(self) -> u8 {
        match self {
            Self::Explicit => 4,
            Self::WorkspaceDb => 4,
            Self::RepoRoot => 3,
            Self::Inferred => 2,
            Self::Unassigned => 0,
        }
    }
}

/// Outcome of a tool invocation so unknown return states never dilute error rates.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ToolOutcome {
    Succeeded,
    Failed,
    Unknown,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnnotatedMetric<T> {
    pub value: Option<T>,
    pub credibility: MetricCredibility,
    pub state: MetricValueState,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

impl<T> AnnotatedMetric<T> {
    pub fn ok(value: T, credibility: MetricCredibility) -> Self {
        Self {
            value: Some(value),
            credibility,
            state: MetricValueState::Ok,
            note: None,
        }
    }

    pub fn ok_with_note(value: T, credibility: MetricCredibility, note: impl Into<String>) -> Self {
        Self {
            value: Some(value),
            credibility,
            state: MetricValueState::Ok,
            note: Some(note.into()),
        }
    }

    pub fn zero(value: T, credibility: MetricCredibility) -> Self {
        Self {
            value: Some(value),
            credibility,
            state: MetricValueState::Zero,
            note: None,
        }
    }

    pub fn zero_with_note(
        value: T,
        credibility: MetricCredibility,
        note: impl Into<String>,
    ) -> Self {
        Self {
            value: Some(value),
            credibility,
            state: MetricValueState::Zero,
            note: Some(note.into()),
        }
    }

    pub fn missing(credibility: MetricCredibility, note: impl Into<String>) -> Self {
        Self {
            value: None,
            credibility,
            state: MetricValueState::MissingData,
            note: Some(note.into()),
        }
    }

    pub fn unsupported(note: impl Into<String>) -> Self {
        Self {
            value: None,
            credibility: MetricCredibility::Unavailable,
            state: MetricValueState::Unsupported,
            note: Some(note.into()),
        }
    }

    pub fn indexing(
        value: Option<T>,
        credibility: MetricCredibility,
        note: impl Into<String>,
    ) -> Self {
        Self {
            value,
            credibility,
            state: MetricValueState::Indexing,
            note: Some(note.into()),
        }
    }

    pub fn parse_error(note: impl Into<String>) -> Self {
        Self {
            value: None,
            credibility: MetricCredibility::Unavailable,
            state: MetricValueState::ParseError,
            note: Some(note.into()),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DataFidelity {
    TokensAndBehavior,
    TokensBackfill,
    SessionsOnly,
    Empty,
}

impl DataFidelity {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::TokensAndBehavior => "tokens_and_behavior",
            Self::TokensBackfill => "tokens_backfill",
            Self::SessionsOnly => "sessions_only",
            Self::Empty => "empty",
        }
    }

    pub fn from_db(s: &str) -> Self {
        match s {
            "tokens_and_behavior" => Self::TokensAndBehavior,
            "tokens_backfill" => Self::TokensBackfill,
            "sessions_only" => Self::SessionsOnly,
            _ => Self::Empty,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConsentPauseWindow {
    pub paused_from_ms: i64,
    pub resumed_at_ms: Option<i64>,
}

/// Metadata-only normalized event emitted by platform adapters.
/// Never carries chat bodies, source code, full commands, or credentials.
#[derive(Debug, Clone)]
pub enum NormalizedEvent {
    SessionMeta {
        session_id: String,
        parent_session_id: Option<String>,
        title_hint: Option<String>,
        project: Option<String>,
        project_trust: ProjectTrust,
        git_branch: Option<String>,
        model: Option<String>,
        timestamp_ms: Option<i64>,
    },
    ModelSwitch {
        model: String,
        timestamp_ms: Option<i64>,
    },
    ProjectTouch {
        project: String,
        project_trust: ProjectTrust,
        timestamp_ms: Option<i64>,
    },
    UserPrompt {
        timestamp_ms: i64,
        source: &'static str,
        text_hash: Option<u64>,
        dedup_key: Option<String>,
    },
    AssistantTurn {
        timestamp_ms: i64,
        model: Option<String>,
        dedup_key: Option<String>,
    },
    TokenUsage {
        timestamp_ms: i64,
        model: String,
        input_tokens: u64,
        output_tokens: u64,
        thinking_tokens: u64,
        cache_read_tokens: u64,
        cache_write_tokens: u64,
        dedup_key: Option<String>,
    },
    ToolCall {
        timestamp_ms: i64,
        call_id: Option<String>,
        tool_name: String,
        target_path_hash: Option<u64>,
        target_basename: Option<String>,
        is_test_command: bool,
        is_doc_target: bool,
        dedup_key: Option<String>,
    },
    ToolResult {
        timestamp_ms: i64,
        call_id: Option<String>,
        tool_name: Option<String>,
        outcome: ToolOutcome,
        dedup_key: Option<String>,
    },
    /// Optional marker emitted by Antigravity when a PLANNER_RESPONSE spawns >1 concurrent tool calls
    /// without call IDs so FIFO matching can flag ambiguity explicitly.
    #[allow(dead_code)]
    ToolBatchMarker {
        count: usize,
    },
    UserAbort {
        timestamp_ms: i64,
        dedup_key: Option<String>,
    },
    Compaction {
        timestamp_ms: i64,
        dedup_key: Option<String>,
    },
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfilingQueryRequest {
    #[serde(default = "default_agent_all")]
    pub agent_id: String,
    #[serde(default = "default_range_days")]
    pub range_days: u32,
    #[serde(default)]
    pub project: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub start_day: Option<String>,
    #[serde(default)]
    pub end_day: Option<String>,
}

fn default_agent_all() -> String {
    "all".to_string()
}

fn default_range_days() -> u32 {
    30
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfilingSyncRequest {
    #[serde(default)]
    pub priority_agent: Option<String>,
    #[serde(default)]
    pub rebuild: bool,
    #[serde(default)]
    pub force: bool,
    #[serde(default)]
    pub range_days: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentCoverageStatus {
    pub agent_id: String,
    pub total_files: usize,
    pub indexed_files: usize,
    pub partial_files: usize,
    pub deferred_files: usize,
    pub failed_files: usize,
    pub sessions_count: usize,
    pub has_tokens: bool,
    pub has_behavior: bool,
    pub data_fidelity: DataFidelity,
    pub earliest_event_ms: Option<i64>,
    pub latest_event_ms: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfilingIndexStatus {
    pub schema_version: u32,
    pub metric_version: u32,
    pub total_files: usize,
    pub indexed_files: usize,
    pub partial_files: usize,
    pub deferred_files: usize,
    pub failed_files: usize,
    pub verified_recent_days: u32,
    pub is_indexing: bool,
    pub is_paused: bool,
    pub authorized: bool,
    pub index_size_bytes: u64,
    pub last_updated_at_ms: i64,
    pub priority_agent: Option<String>,
    pub agents: Vec<AgentCoverageStatus>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfilingProgressEvent {
    pub status: ProfilingIndexStatus,
    pub phase: String,
    pub current_agent: Option<String>,
    pub processed_in_run: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DailyPoint {
    pub day: String,
    pub sessions: u64,
    pub prompts: u64,
    pub turns: u64,
    pub tool_calls: u64,
    pub tool_errors: u64,
    pub active_duration_ms: u64,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub thinking_tokens: u64,
    pub cache_read_tokens: u64,
    pub cache_write_tokens: u64,
    pub total_tokens: u64,
    pub estimated_usd: f64,
    pub cache_savings_usd: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HourWeekdayCell {
    pub weekday: u8, // 0 = Mon .. 6 = Sun
    pub hour: u8,    // 0 .. 23
    pub tokens: u64,
    pub prompts: u64,
    pub turns: u64,
    pub active_duration_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelSlice {
    pub model: String,
    pub tokens: u64,
    pub estimated_usd: f64,
    pub turns: u64,
    pub share_pct: f64,
    pub pricing_status: PricingStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pricing_source: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cache_read_multiplier: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cache_write_multiplier: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSlice {
    pub project: String,
    pub sessions: u64,
    pub prompts: u64,
    pub tokens: u64,
    pub estimated_usd: f64,
    pub active_duration_ms: u64,
    pub share_pct: f64,
    pub is_unassigned: bool,
    pub project_trust: ProjectTrust,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectAgentCell {
    pub project: String,
    pub agent_id: String,
    pub sessions: u64,
    pub prompts: u64,
    pub tokens: u64,
    pub is_unassigned: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentSlice {
    pub agent_id: String,
    pub sessions: u64,
    pub prompts: u64,
    pub turns: u64,
    pub tool_calls: u64,
    pub tool_succeeded: u64,
    pub tool_errors: u64,
    pub tool_unknown: u64,
    pub tool_outcome_coverage_pct: f64,
    pub tool_error_rate_pct: Option<f64>,
    pub user_aborts: u64,
    pub subagent_calls: u64,
    pub mcp_calls: u64,
    pub plan_mode_uses: u64,
    pub total_tokens: u64,
    pub priced_tokens: u64,
    pub unpriced_tokens: u64,
    pub free_tokens: u64,
    pub pricing_coverage_pct: f64,
    pub estimated_usd: f64,
    pub active_duration_ms: u64,
    pub data_fidelity: DataFidelity,
    pub share_pct: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolCategorySlice {
    pub tool_category: String,
    pub calls: u64,
    pub succeeded: u64,
    pub errors: u64,
    pub unknown_outcomes: u64,
    pub outcome_coverage_pct: f64,
    pub error_rate_pct: f64,
    pub known_error_rate_pct: Option<f64>,
    pub share_pct: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSummaryRow {
    pub file_key: String,
    pub agent_id: String,
    pub session_id: String,
    pub title_redacted: String,
    pub primary_project: Option<String>,
    pub matched_project: Option<String>,
    pub project_trust: ProjectTrust,
    pub primary_model: Option<String>,
    pub matched_model: Option<String>,
    pub started_at_ms: Option<i64>,
    pub ended_at_ms: Option<i64>,
    pub active_duration_ms: u64,
    pub turns: u64,
    pub user_prompts: u64,
    pub tool_calls: u64,
    pub tool_errors: u64,
    pub user_aborts: u64,
    pub compaction_count: u64,
    pub total_tokens: u64,
    pub lifetime_total_tokens: u64,
    pub lifetime_turns: u64,
    pub is_cross_window: bool,
    pub is_filtered_subset: bool,
    pub is_child_thread: bool,
    pub cache_hit_pct: f64,
    pub estimated_usd: f64,
    pub data_fidelity: DataFidelity,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticRow {
    pub id: String,
    pub file_key: String,
    pub agent_id: String,
    pub session_id: String,
    pub project: String,
    pub model: String,
    pub kind: String,
    pub severity: String,
    pub detected_at_ms: i64,
    pub count: u64,
    pub evidence_json: serde_json::Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowAggregates {
    pub active_days: AnnotatedMetric<u64>,
    pub sessions: AnnotatedMetric<u64>,
    pub main_sessions: AnnotatedMetric<u64>,
    pub child_sessions: AnnotatedMetric<u64>,
    pub prompts: AnnotatedMetric<u64>,
    pub turns: AnnotatedMetric<u64>,
    pub total_tokens: AnnotatedMetric<u64>,
    pub input_tokens: AnnotatedMetric<u64>,
    pub output_tokens: AnnotatedMetric<u64>,
    pub thinking_tokens: AnnotatedMetric<u64>,
    pub cache_read_tokens: AnnotatedMetric<u64>,
    pub cache_write_tokens: AnnotatedMetric<u64>,
    pub cache_hit_pct: AnnotatedMetric<f64>,
    pub estimated_usd: AnnotatedMetric<f64>,
    pub cache_savings_usd: AnnotatedMetric<f64>,
    pub priced_tokens: AnnotatedMetric<u64>,
    pub unpriced_tokens: AnnotatedMetric<u64>,
    pub free_tokens: AnnotatedMetric<u64>,
    pub pricing_coverage_pct: AnnotatedMetric<f64>,
    pub unpriced_model_count: u64,
    pub unpriced_models: Vec<String>,
    pub tool_calls: AnnotatedMetric<u64>,
    pub tool_succeeded: AnnotatedMetric<u64>,
    pub tool_errors: AnnotatedMetric<u64>,
    pub tool_unknown: AnnotatedMetric<u64>,
    pub orphan_tool_results: u64,
    pub tool_outcome_coverage_pct: AnnotatedMetric<f64>,
    pub tool_error_rate_pct: AnnotatedMetric<f64>,
    pub avg_tool_calls_per_prompt: AnnotatedMetric<f64>,
    pub avg_prompts_per_session: AnnotatedMetric<f64>,
    pub median_turns_per_session: AnnotatedMetric<f64>,
    pub median_prompts_per_session: AnnotatedMetric<f64>,
    pub median_tools_per_session: AnnotatedMetric<f64>,
    pub median_tokens_per_session: AnnotatedMetric<f64>,
    pub median_active_duration_ms: AnnotatedMetric<f64>,
    pub file_reads: AnnotatedMetric<u64>,
    pub file_edits: AnnotatedMetric<u64>,
    pub commands_run: AnnotatedMetric<u64>,
    pub tests_run: AnnotatedMetric<u64>,
    pub docs_written: AnnotatedMetric<u64>,
    pub subagent_calls: AnnotatedMetric<u64>,
    pub mcp_calls: AnnotatedMetric<u64>,
    pub plan_mode_uses: AnnotatedMetric<u64>,
    pub user_aborts: AnnotatedMetric<u64>,
    pub compaction_count: AnnotatedMetric<u64>,
    pub active_duration_ms: AnnotatedMetric<u64>,
    pub distinct_projects: AnnotatedMetric<u64>,
    pub unassigned_project_tokens: u64,
    pub unassigned_project_sessions: u64,
    pub project_attribution_coverage_pct: f64,
    pub project_switches: AnnotatedMetric<u64>,
    pub max_concurrent_agents: AnnotatedMetric<u64>,
    pub concurrent_agent_minutes: AnnotatedMetric<f64>,
    pub short_sessions: AnnotatedMetric<u64>,
    pub long_sessions: AnnotatedMetric<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeriodDelta {
    pub current: Option<f64>,
    pub previous: Option<f64>,
    pub delta_abs: Option<f64>,
    pub delta_pct: Option<f64>,
    pub state: MetricValueState,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GrowthComparison {
    pub previous_window_days: u32,
    pub previous_window_start_day: String,
    pub previous_window_end_day: String,
    pub previous_window_covered: bool,
    pub previous_coverage_gap_days: u32,
    pub previous_missing_days: u32,
    pub current_leading_empty_days: u32,
    pub has_pause_gap_in_previous: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub previous_coverage_note: Option<String>,
    pub active_days: PeriodDelta,
    pub sessions: PeriodDelta,
    pub total_tokens: PeriodDelta,
    pub avg_tool_calls_per_prompt: PeriodDelta,
    pub tool_error_rate_pct: PeriodDelta,
    pub subagent_calls: PeriodDelta,
    pub distinct_projects: PeriodDelta,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfilingQueryResponse {
    pub schema_version: u32,
    pub metric_version: u32,
    pub agent_id: String,
    pub range_days: u32,
    pub project_filter: Option<String>,
    pub model_filter: Option<String>,
    pub window_start_day: String,
    pub window_end_day: String,
    pub data_fidelity: DataFidelity,
    pub status: ProfilingIndexStatus,
    pub current: WindowAggregates,
    pub growth: GrowthComparison,
    pub daily_series: Vec<DailyPoint>,
    pub previous_daily_series: Vec<DailyPoint>,
    pub calendar_90d: Vec<DailyPoint>,
    pub hour_weekday_matrix: Vec<HourWeekdayCell>,
    pub weekday_sessions: u64,
    pub weekend_sessions: u64,
    pub weekday_prompts: u64,
    pub weekend_prompts: u64,
    pub weekday_turns: u64,
    pub weekend_turns: u64,
    pub current_streak_days: u64,
    pub longest_streak_days: u64,
    pub available_projects: Vec<String>,
    pub available_models: Vec<String>,
    pub by_model: Vec<ModelSlice>,
    pub by_project: Vec<ProjectSlice>,
    pub project_agent_matrix: Vec<ProjectAgentCell>,
    pub by_agent: Vec<AgentSlice>,
    pub by_tool_category: Vec<ToolCategorySlice>,
    pub top_sessions: Vec<SessionSummaryRow>,
    pub diagnostics: Vec<DiagnosticRow>,
    pub total_diagnostics_count: u64,
    pub diagnostic_session_count: u64,
    pub earliest_record_ms: Option<i64>,
    pub query_elapsed_ms: u64,
}

/// Exact API-reported token breakdown.
/// Invariant:
///   `total_tokens = input_tokens + output_tokens + thinking_tokens + cache_read_tokens + cache_write_tokens`
/// where `output_tokens` is pure response output (excluding `thinking_tokens`), so `thinking_tokens`
/// is NEVER double-counted.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExactTokenTotals {
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub thinking_tokens: u64,
    pub cache_read_tokens: u64,
    pub cache_write_tokens: u64,
    pub total_tokens: u64,
}

impl ExactTokenTotals {
    pub fn add_assign(&mut self, delta: &ExactTokenTotals) {
        self.input_tokens = self.input_tokens.saturating_add(delta.input_tokens);
        self.output_tokens = self.output_tokens.saturating_add(delta.output_tokens);
        self.thinking_tokens = self.thinking_tokens.saturating_add(delta.thinking_tokens);
        self.cache_read_tokens = self
            .cache_read_tokens
            .saturating_add(delta.cache_read_tokens);
        self.cache_write_tokens = self
            .cache_write_tokens
            .saturating_add(delta.cache_write_tokens);
        self.total_tokens = self.total_tokens.saturating_add(delta.total_tokens);
    }
}
