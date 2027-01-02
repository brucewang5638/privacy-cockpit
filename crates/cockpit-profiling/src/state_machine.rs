//! Cross-chunk, crash-resumable metadata state machine for profiling sessions (v2).
//!
//! Only minimal running state is persisted in `indexed_files.parser_state_json`
//! (no full tool-event history, no chat text, no source code). Each chunk emits
//! exact SQLite deltas committed atomically alongside the updated cursor/state.

use std::collections::{BTreeMap, VecDeque};

use chrono::{Datelike, Local, TimeZone, Timelike};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

use super::pricing::estimate_cost_breakdown;
use super::schema::{is_ts_in_pause_window, sanitize_title};
use super::types::{
    ConsentPauseWindow, DataFidelity, NormalizedEvent, ProjectTrust, ToolOutcome,
    IDLE_GAP_THRESHOLD_MS, METRIC_VERSION, REPEAT_READ_WINDOW_MS,
};

const MAX_RECENT_READS: usize = 32;
const MAX_SEEN_KEYS: usize = 256;
const MAX_PENDING_CALLS: usize = 256;
/// Window inside which identical normalized prompt hashes from two distinct Codex event sources dedup.
const PROMPT_CROSS_SOURCE_DEDUP_MS: i64 = 5_000;
const PROMPT_NO_HASH_DEDUP_MS: i64 = 1_500;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ActiveSpan {
    pub start_ms: i64,
    pub end_ms: i64,
    pub project: String,
    #[serde(default)]
    pub model: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct BucketAccum {
    pub prompts: u64,
    pub turns: u64,
    pub tool_calls: u64,
    pub tool_succeeded: u64,
    pub tool_errors: u64,
    pub tool_unknown: u64,
    pub orphan_tool_results: u64,
    pub tests_run: u64,
    pub docs_written: u64,
    pub compaction_count: u64,
    pub user_aborts: u64,
    pub active_duration_ms: u64,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub thinking_tokens: u64,
    pub cache_read_tokens: u64,
    pub cache_write_tokens: u64,
    pub priced_tokens: u64,
    pub unpriced_tokens: u64,
    pub free_tokens: u64,
    pub estimated_usd: f64,
    pub cache_savings_usd: f64,
    pub project_trust: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ToolDelta {
    pub calls: u64,
    pub succeeded: u64,
    pub errors: u64,
    pub unknown_outcomes: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct DiagnosticRecord {
    pub id: String,
    pub project: String,
    pub model: String,
    pub kind: String,
    pub severity: String,
    pub detected_at_ms: i64,
    pub count: u64,
    pub evidence_json: serde_json::Value,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct RecentReadEntry {
    pub path_hash: u64,
    pub basename: String,
    pub timestamps_ms: VecDeque<i64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PendingToolCall {
    pub call_id: Option<String>,
    pub tool_name: String,
    pub category: String,
    pub hour_bucket: String,
    pub day: String,
    pub weekday: u8,
    pub hour: u8,
    pub project: String,
    pub model: String,
    pub project_trust: String,
    #[serde(default)]
    pub ambiguous_fifo: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct LastPromptDedup {
    pub ts_ms: i64,
    pub text_hash: Option<u64>,
    pub source: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct CodexTokenState {
    pub last_total_input: u64,
    pub last_total_cached: u64,
    pub last_total_output: u64,
    pub has_high_water: bool,
    pub last_signature: Option<String>,
    #[serde(default)]
    pub fork_cutoff_ts_ms: Option<i64>,
    #[serde(default)]
    pub fork_baseline_uncertain: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionParserState {
    pub session_id: String,
    pub parent_session_id: Option<String>,
    pub title_redacted: String,
    pub primary_project: Option<String>,
    pub current_project: String,
    #[serde(default)]
    pub project_trust: String,
    #[serde(default)]
    pub workspace_root_path: Option<String>,
    pub git_branch: Option<String>,
    pub primary_model: Option<String>,
    pub current_model: String,
    pub data_fidelity: String,

    pub started_at_ms: Option<i64>,
    pub ended_at_ms: Option<i64>,
    #[serde(default)]
    pub last_compaction_ts_ms: Option<i64>,
    pub active_duration_ms: u64,
    pub turns: u64,
    pub user_prompts: u64,
    pub tool_calls: u64,
    #[serde(default)]
    pub tool_succeeded: u64,
    pub tool_errors: u64,
    #[serde(default)]
    pub tool_unknown: u64,
    #[serde(default)]
    pub orphan_tool_results: u64,
    pub file_reads: u64,
    pub file_edits: u64,
    pub commands_run: u64,
    pub tests_run: u64,
    pub docs_written: u64,
    pub subagent_calls: u64,
    pub mcp_calls: u64,
    pub plan_mode_uses: u64,
    pub user_aborts: u64,
    pub compaction_count: u64,

    pub input_tokens: u64,
    pub output_tokens: u64,
    pub thinking_tokens: u64,
    pub cache_read_tokens: u64,
    pub cache_write_tokens: u64,
    #[serde(default)]
    pub priced_tokens: u64,
    #[serde(default)]
    pub unpriced_tokens: u64,
    #[serde(default)]
    pub free_tokens: u64,
    pub estimated_usd: f64,
    pub cache_savings_usd: f64,

    // Minimal cross-chunk state machine fields:
    pub open_span: Option<ActiveSpan>,
    pub error_streak_key: Option<String>,
    pub error_streak_count: u64,
    pub max_error_streak: u64,
    pub max_error_tool: Option<String>,
    pub max_error_ts_ms: Option<i64>,
    #[serde(default)]
    pub max_error_project: Option<String>,
    #[serde(default)]
    pub max_error_model: Option<String>,
    pub repeated_read_max: u64,
    pub repeated_read_basename: Option<String>,
    pub repeated_read_ts_ms: Option<i64>,
    #[serde(default)]
    pub repeated_read_project: Option<String>,
    #[serde(default)]
    pub repeated_read_model: Option<String>,
    #[serde(default)]
    pub last_compaction_project: Option<String>,
    #[serde(default)]
    pub last_compaction_model: Option<String>,
    #[serde(default)]
    pub pending_fifo_batch_remaining: usize,
    pub recent_reads: Vec<RecentReadEntry>,
    pub seen_keys: VecDeque<String>,
    #[serde(default)]
    pub pending_calls_by_id: VecDeque<PendingToolCall>,
    #[serde(default)]
    pub pending_call_queue: VecDeque<PendingToolCall>,
    #[serde(default)]
    pub last_prompt_dedup: Option<LastPromptDedup>,
    pub codex_tokens: CodexTokenState,
    pub project_counts: BTreeMap<String, u64>,
    #[serde(default)]
    pub project_trust_by_name: BTreeMap<String, String>,
    pub model_counts: BTreeMap<String, u64>,
}

impl SessionParserState {
    pub fn new(session_id: String, data_fidelity: DataFidelity) -> Self {
        Self {
            session_id,
            parent_session_id: None,
            title_redacted: String::new(),
            primary_project: None,
            current_project: String::new(),
            project_trust: ProjectTrust::Unassigned.as_str().to_string(),
            workspace_root_path: None,
            git_branch: None,
            primary_model: None,
            current_model: "unknown".to_string(),
            data_fidelity: data_fidelity.as_str().to_string(),
            started_at_ms: None,
            ended_at_ms: None,
            last_compaction_ts_ms: None,
            active_duration_ms: 0,
            turns: 0,
            user_prompts: 0,
            tool_calls: 0,
            tool_succeeded: 0,
            tool_errors: 0,
            tool_unknown: 0,
            orphan_tool_results: 0,
            file_reads: 0,
            file_edits: 0,
            commands_run: 0,
            tests_run: 0,
            docs_written: 0,
            subagent_calls: 0,
            mcp_calls: 0,
            plan_mode_uses: 0,
            user_aborts: 0,
            compaction_count: 0,
            input_tokens: 0,
            output_tokens: 0,
            thinking_tokens: 0,
            cache_read_tokens: 0,
            cache_write_tokens: 0,
            priced_tokens: 0,
            unpriced_tokens: 0,
            free_tokens: 0,
            estimated_usd: 0.0,
            cache_savings_usd: 0.0,
            open_span: None,
            error_streak_key: None,
            error_streak_count: 0,
            max_error_streak: 0,
            max_error_tool: None,
            max_error_ts_ms: None,
            max_error_project: None,
            max_error_model: None,
            repeated_read_max: 0,
            repeated_read_basename: None,
            repeated_read_ts_ms: None,
            repeated_read_project: None,
            repeated_read_model: None,
            last_compaction_project: None,
            last_compaction_model: None,
            pending_fifo_batch_remaining: 0,
            recent_reads: Vec::new(),
            seen_keys: VecDeque::new(),
            pending_calls_by_id: VecDeque::new(),
            pending_call_queue: VecDeque::new(),
            last_prompt_dedup: None,
            codex_tokens: CodexTokenState::default(),
            project_counts: BTreeMap::new(),
            project_trust_by_name: BTreeMap::new(),
            model_counts: BTreeMap::new(),
        }
    }

    fn mark_seen(&mut self, key: &str) -> bool {
        if self.seen_keys.iter().any(|k| k == key) {
            return false;
        }
        if self.seen_keys.len() >= MAX_SEEN_KEYS {
            self.seen_keys.pop_front();
        }
        self.seen_keys.push_back(key.to_string());
        true
    }

    pub fn touch_primary_project(&mut self, project: &str, trust: ProjectTrust) {
        let trimmed = project.trim();
        if trimmed.is_empty() {
            return;
        }
        self.current_project = trimmed.to_string();
        let trust_str = trust.as_str().to_string();
        self.project_trust = trust_str.clone();
        self.project_trust_by_name
            .entry(trimmed.to_string())
            .and_modify(|existing| {
                if trust.rank() > ProjectTrust::from_db(existing).rank() {
                    *existing = trust_str.clone();
                }
            })
            .or_insert(trust_str);
        let count = self.project_counts.entry(trimmed.to_string()).or_insert(0);
        *count = count.saturating_add(1);
        if let Some((best, _)) = self.project_counts.iter().max_by_key(|(_, c)| *c) {
            self.primary_project = Some(best.clone());
        }
    }

    fn current_project_trust(&self) -> ProjectTrust {
        if self.current_project.is_empty() {
            ProjectTrust::Unassigned
        } else {
            self.project_trust_by_name
                .get(&self.current_project)
                .map(|s| ProjectTrust::from_db(s))
                .unwrap_or_else(|| ProjectTrust::from_db(&self.project_trust))
        }
    }

    fn touch_primary_model(&mut self, model: &str) {
        let trimmed = model.trim();
        if trimmed.is_empty() || trimmed == "unknown" {
            return;
        }
        self.current_model = trimmed.to_string();
        let count = self.model_counts.entry(trimmed.to_string()).or_insert(0);
        *count = count.saturating_add(1);
        if let Some((best, _)) = self.model_counts.iter().max_by_key(|(_, c)| *c) {
            self.primary_model = Some(best.clone());
        }
    }
}

/// Bucket key: `(hour_bucket, day, weekday, hour, project, model)`
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
pub struct BucketKey {
    pub hour_bucket: String,
    pub day: String,
    pub weekday: u8,
    pub hour: u8,
    pub project: String,
    pub model: String,
}

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
pub struct ToolKey {
    pub day: String,
    pub project: String,
    pub model: String,
    pub tool_category: String,
    pub tool_name: String,
}

/// Delta emitted by processing one chunk of events.
#[derive(Debug, Default)]
pub struct ChunkDelta {
    pub buckets: BTreeMap<BucketKey, BucketAccum>,
    pub tools: BTreeMap<ToolKey, ToolDelta>,
    pub closed_spans: Vec<ActiveSpan>,
}

/// Convert epoch milliseconds to local `(hour_bucket, day, weekday_0_mon, hour_0_23)`.
pub fn local_bucket_parts(ts_ms: i64) -> (String, String, u8, u8) {
    let dt = Local
        .timestamp_millis_opt(ts_ms)
        .single()
        .unwrap_or_else(Local::now);
    let day = format!("{:04}-{:02}-{:02}", dt.year(), dt.month(), dt.day());
    let hour = dt.hour() as u8;
    let hour_bucket = format!("{day}T{hour:02}");
    let weekday = dt.weekday().num_days_from_monday() as u8;
    (hour_bucket, day, weekday, hour)
}

/// Unified tool classifier across Codex, Claude, and Antigravity.
/// Deliberately avoids brittle regex splitting of composite Codex shell commands.
pub fn classify_tool_name(name: &str) -> &'static str {
    let lower = name.trim().to_ascii_lowercase();
    if lower.starts_with("mcp__") || lower.starts_with("mcp_") || lower.contains("mcp:") {
        return "mcp";
    }
    match lower.as_str() {
        "read" | "read_file" | "view_file" | "view_file_outline" | "view_code_item"
        | "view_image" | "read_resource" | "list_resources" => "read",
        "edit" | "write" | "multiedit" | "edit_file" | "write_file" | "apply_patch"
        | "replace_file_content" | "multi_replace_file_content" | "notebookedit" => "edit",
        "bash" | "exec" | "exec_command" | "shell" | "shell_command" | "run_command"
        | "execute_command" | "command" | "send_command_input" | "write_stdin" => "command",
        "grep" | "glob" | "search" | "find_by_name" | "grep_search" | "websearch"
        | "search_web" | "webfetch" => "search",
        "agent" | "task" | "invoke_subagent" | "swarm" | "send_message" | "manage_subagents"
        | "spawn_agent" | "list_agents" | "followup_task" | "close_agent" | "wait_agent" => {
            "subagent"
        }
        "call_mcp_tool" | "list_mcp_resources" | "read_mcp_resource" => "mcp",
        "enterplanmode" | "exitplanmode" | "enter_plan_mode" | "exit_plan_mode"
        | "update_steps" | "update_focus" => "plan",
        _ => "other",
    }
}

pub fn is_test_command_text(cmd: &str) -> bool {
    let l = cmd.trim().to_ascii_lowercase();
    if l.is_empty() {
        return false;
    }
    const PATTERNS: &[&str] = &[
        "npm test",
        "pnpm test",
        "yarn test",
        "cargo test",
        "cargo check",
        "pytest",
        "go test",
        "vitest",
        "jest",
        "tsc --noemit",
        "npm run typecheck",
        "npm run test",
    ];
    PATTERNS.iter().any(|p| l.contains(p))
}

pub fn is_doc_path(path: &str) -> bool {
    let l = path.trim().to_ascii_lowercase();
    [".md", ".mdx", ".txt", ".rst", ".docx"]
        .iter()
        .any(|ext| l.ends_with(ext))
}

fn record_activity_time(
    state: &mut SessionParserState,
    delta: &mut ChunkDelta,
    ts_ms: i64,
) -> u64 {
    state.started_at_ms = Some(state.started_at_ms.map_or(ts_ms, |prev| prev.min(ts_ms)));
    state.ended_at_ms = Some(state.ended_at_ms.map_or(ts_ms, |prev| prev.max(ts_ms)));

    let proj = state.current_project.clone();
    let model = state.current_model.clone();
    let mut added_ms: u64 = 0;

    match state.open_span.take() {
        Some(mut span) => {
            let gap = ts_ms.saturating_sub(span.end_ms);
            let proj_changed = !proj.is_empty() && span.project != proj;
            let model_changed = model != "unknown" && span.model != "unknown" && span.model != model;
            if ts_ms < span.start_ms {
                delta.closed_spans.push(ActiveSpan {
                    start_ms: ts_ms,
                    end_ms: ts_ms,
                    project: proj,
                    model,
                });
                state.open_span = Some(span);
            } else if gap > IDLE_GAP_THRESHOLD_MS || proj_changed || model_changed {
                delta.closed_spans.push(span);
                state.open_span = Some(ActiveSpan {
                    start_ms: ts_ms,
                    end_ms: ts_ms,
                    project: proj,
                    model,
                });
            } else {
                if gap > 0 {
                    added_ms = gap as u64;
                    state.active_duration_ms = state.active_duration_ms.saturating_add(added_ms);
                }
                span.end_ms = ts_ms.max(span.end_ms);
                if span.project.is_empty() && !proj.is_empty() {
                    span.project = proj;
                }
                if (span.model.is_empty() || span.model == "unknown") && model != "unknown" {
                    span.model = model;
                }
                state.open_span = Some(span);
            }
        }
        None => {
            state.open_span = Some(ActiveSpan {
                start_ms: ts_ms,
                end_ms: ts_ms,
                project: proj,
                model,
            });
        }
    }
    added_ms
}

fn bucket_mut<'a>(
    state: &SessionParserState,
    delta: &'a mut ChunkDelta,
    ts_ms: i64,
    model_override: Option<&str>,
) -> &'a mut BucketAccum {
    let (hour_bucket, day, weekday, hour) = local_bucket_parts(ts_ms);
    let model = model_override
        .filter(|m| !m.trim().is_empty())
        .unwrap_or(state.current_model.as_str())
        .to_string();
    let key = BucketKey {
        hour_bucket,
        day,
        weekday,
        hour,
        project: state.current_project.clone(),
        model,
    };
    let trust = state.current_project_trust().as_str().to_string();
    let entry = delta.buckets.entry(key).or_default();
    if entry.project_trust.is_empty() || entry.project_trust == ProjectTrust::Unassigned.as_str() {
        entry.project_trust = trust;
    }
    entry
}

fn bucket_by_key_mut<'a>(
    delta: &'a mut ChunkDelta,
    key: BucketKey,
    trust: &str,
) -> &'a mut BucketAccum {
    let entry = delta.buckets.entry(key).or_default();
    if entry.project_trust.is_empty() || entry.project_trust == ProjectTrust::Unassigned.as_str() {
        entry.project_trust = trust.to_string();
    }
    entry
}

fn pop_pending_call(
    state: &mut SessionParserState,
    call_id: Option<&str>,
    has_explicit_tool_name: bool,
) -> Option<PendingToolCall> {
    if let Some(cid) = call_id.filter(|s| !s.is_empty()) {
        if let Some(pos) = state
            .pending_calls_by_id
            .iter()
            .position(|p| p.call_id.as_deref() == Some(cid))
        {
            return state.pending_calls_by_id.remove(pos);
        }
    }
    if call_id.is_none() && !has_explicit_tool_name {
        return state.pending_call_queue.pop_front();
    }
    None
}

/// Apply one normalized event into the running state machine and chunk delta.
/// Events falling inside a recorded privacy pause window are silently dropped.
pub fn apply_event(
    state: &mut SessionParserState,
    delta: &mut ChunkDelta,
    event: NormalizedEvent,
    pause_windows: &[ConsentPauseWindow],
) {
    match event {
        NormalizedEvent::SessionMeta {
            session_id,
            parent_session_id,
            title_hint,
            project,
            project_trust,
            git_branch,
            model,
            timestamp_ms,
        } => {
            if !session_id.trim().is_empty() {
                state.session_id = session_id;
            }
            if state.parent_session_id.is_none() {
                state.parent_session_id = parent_session_id;
            }
            if state.title_redacted.is_empty() {
                if let Some(t) = title_hint {
                    let clean = sanitize_title(&t);
                    if !clean.is_empty() {
                        state.title_redacted = clean;
                    }
                }
            }
            if let Some(p) = project {
                state.touch_primary_project(&p, project_trust);
            }
            if state.git_branch.is_none() {
                state.git_branch = git_branch.filter(|b| !b.trim().is_empty());
            }
            if let Some(m) = model {
                state.touch_primary_model(&m);
            }
            if let Some(ts) = timestamp_ms {
                if !is_ts_in_pause_window(ts, pause_windows) {
                    state.started_at_ms = Some(state.started_at_ms.map_or(ts, |prev| prev.min(ts)));
                    state.ended_at_ms = Some(state.ended_at_ms.map_or(ts, |prev| prev.max(ts)));
                }
            }
        }
        NormalizedEvent::ModelSwitch { model, timestamp_ms: _ } => {
            // Only update running model metadata; do NOT emit empty active spans so
            // reordering `ProjectTouch` and `ModelSwitch` at the same timestamp yields identical stats.
            state.touch_primary_model(&model);
        }
        NormalizedEvent::ProjectTouch {
            project,
            project_trust,
            timestamp_ms: _,
        } => {
            // Only update running project metadata; spans/switches are created strictly by real activity events.
            state.touch_primary_project(&project, project_trust);
        }
        NormalizedEvent::UserPrompt {
            timestamp_ms,
            source,
            text_hash,
            dedup_key,
        } => {
            if is_ts_in_pause_window(timestamp_ms, pause_windows) {
                return;
            }
            if let Some(k) = dedup_key.as_deref() {
                if !state.mark_seen(k) {
                    return;
                }
            }
            // Cross-source deduplication (e.g. Codex emitting both `event_msg.user_message`
            // and `response_item.message(role=user)` for the same human prompt).
            if let Some(prev) = state.last_prompt_dedup.as_ref() {
                let dt = (timestamp_ms - prev.ts_ms).abs();
                let diff_source = prev.source != source;
                let same_hash = match (prev.text_hash, text_hash) {
                    (Some(a), Some(b)) => a == b,
                    _ => false,
                };
                if diff_source
                    && ((same_hash && dt <= PROMPT_CROSS_SOURCE_DEDUP_MS)
                        || ((prev.text_hash.is_none() || text_hash.is_none())
                            && dt <= PROMPT_NO_HASH_DEDUP_MS))
                {
                    return;
                }
            }
            state.last_prompt_dedup = Some(LastPromptDedup {
                ts_ms: timestamp_ms,
                text_hash,
                source: source.to_string(),
            });

            let added = record_activity_time(state, delta, timestamp_ms);
            state.user_prompts = state.user_prompts.saturating_add(1);
            let b = bucket_mut(state, delta, timestamp_ms, None);
            b.prompts = b.prompts.saturating_add(1);
            b.active_duration_ms = b.active_duration_ms.saturating_add(added);
        }
        NormalizedEvent::AssistantTurn {
            timestamp_ms,
            model,
            dedup_key,
        } => {
            if is_ts_in_pause_window(timestamp_ms, pause_windows) {
                return;
            }
            if let Some(k) = dedup_key.as_deref() {
                if !state.mark_seen(k) {
                    return;
                }
            }
            if let Some(m) = model.as_deref() {
                state.touch_primary_model(m);
            }
            let added = record_activity_time(state, delta, timestamp_ms);
            state.turns = state.turns.saturating_add(1);
            let b = bucket_mut(state, delta, timestamp_ms, model.as_deref());
            b.turns = b.turns.saturating_add(1);
            b.active_duration_ms = b.active_duration_ms.saturating_add(added);
        }
        NormalizedEvent::TokenUsage {
            timestamp_ms,
            model,
            input_tokens,
            output_tokens,
            thinking_tokens,
            cache_read_tokens,
            cache_write_tokens,
            dedup_key,
        } => {
            if is_ts_in_pause_window(timestamp_ms, pause_windows) {
                return;
            }
            if let Some(k) = dedup_key.as_deref() {
                if !state.mark_seen(k) {
                    return;
                }
            }
            state.touch_primary_model(&model);
            let effective_model = if model.trim().is_empty() || model == "unknown" {
                state.current_model.clone()
            } else {
                model
            };
            let cost = estimate_cost_breakdown(
                &effective_model,
                Some(timestamp_ms),
                input_tokens,
                output_tokens,
                thinking_tokens,
                cache_read_tokens,
                cache_write_tokens,
            );
            state.input_tokens = state.input_tokens.saturating_add(input_tokens);
            state.output_tokens = state.output_tokens.saturating_add(output_tokens);
            state.thinking_tokens = state.thinking_tokens.saturating_add(thinking_tokens);
            state.cache_read_tokens = state.cache_read_tokens.saturating_add(cache_read_tokens);
            state.cache_write_tokens = state.cache_write_tokens.saturating_add(cache_write_tokens);
            state.priced_tokens = state.priced_tokens.saturating_add(cost.priced_tokens);
            state.unpriced_tokens = state.unpriced_tokens.saturating_add(cost.unpriced_tokens);
            state.free_tokens = state.free_tokens.saturating_add(cost.free_tokens);
            state.estimated_usd += cost.estimated_usd;
            state.cache_savings_usd += cost.cache_savings_usd;

            let added = record_activity_time(state, delta, timestamp_ms);
            let b = bucket_mut(state, delta, timestamp_ms, Some(&effective_model));
            b.input_tokens = b.input_tokens.saturating_add(input_tokens);
            b.output_tokens = b.output_tokens.saturating_add(output_tokens);
            b.thinking_tokens = b.thinking_tokens.saturating_add(thinking_tokens);
            b.cache_read_tokens = b.cache_read_tokens.saturating_add(cache_read_tokens);
            b.cache_write_tokens = b.cache_write_tokens.saturating_add(cache_write_tokens);
            b.priced_tokens = b.priced_tokens.saturating_add(cost.priced_tokens);
            b.unpriced_tokens = b.unpriced_tokens.saturating_add(cost.unpriced_tokens);
            b.free_tokens = b.free_tokens.saturating_add(cost.free_tokens);
            b.estimated_usd += cost.estimated_usd;
            b.cache_savings_usd += cost.cache_savings_usd;
            b.active_duration_ms = b.active_duration_ms.saturating_add(added);
        }
        NormalizedEvent::ToolCall {
            timestamp_ms,
            call_id,
            tool_name,
            target_path_hash,
            target_basename,
            is_test_command,
            is_doc_target,
            dedup_key,
        } => {
            if is_ts_in_pause_window(timestamp_ms, pause_windows) {
                return;
            }
            if let Some(k) = dedup_key.as_deref() {
                if !state.mark_seen(k) {
                    return;
                }
            }
            let added = record_activity_time(state, delta, timestamp_ms);
            let category = classify_tool_name(&tool_name);
            let clean_name = sanitize_title(&tool_name);
            let (hour_bucket, day, weekday, hour) = local_bucket_parts(timestamp_ms);
            let cur_proj = state.current_project.clone();
            let cur_model = state.current_model.clone();
            let cur_trust = state.current_project_trust().as_str().to_string();

            state.tool_calls = state.tool_calls.saturating_add(1);
            let mut inc_test = 0u64;
            let mut inc_doc = 0u64;
            match category {
                "read" => {
                    state.file_reads = state.file_reads.saturating_add(1);
                    if let Some(ph) = target_path_hash {
                        let base = target_basename.unwrap_or_else(|| "file".to_string());
                        if let Some(entry) = state.recent_reads.iter_mut().find(|e| e.path_hash == ph)
                        {
                            while entry
                                .timestamps_ms
                                .front()
                                .is_some_and(|t| timestamp_ms.saturating_sub(*t) > REPEAT_READ_WINDOW_MS)
                            {
                                entry.timestamps_ms.pop_front();
                            }
                            entry.timestamps_ms.push_back(timestamp_ms);
                            let len = entry.timestamps_ms.len() as u64;
                            if len > state.repeated_read_max {
                                state.repeated_read_max = len;
                                state.repeated_read_basename = Some(base);
                                state.repeated_read_ts_ms = Some(timestamp_ms);
                                state.repeated_read_project = Some(cur_proj.clone());
                                state.repeated_read_model = Some(cur_model.clone());
                            }
                        } else {
                            if state.recent_reads.len() >= MAX_RECENT_READS {
                                state.recent_reads.remove(0);
                            }
                            let mut q = VecDeque::new();
                            q.push_back(timestamp_ms);
                            state.recent_reads.push(RecentReadEntry {
                                path_hash: ph,
                                basename: base,
                                timestamps_ms: q,
                            });
                        }
                    }
                }
                "edit" => {
                    state.file_edits = state.file_edits.saturating_add(1);
                    if is_doc_target {
                        state.docs_written = state.docs_written.saturating_add(1);
                        inc_doc = 1;
                    }
                }
                "command" => {
                    state.commands_run = state.commands_run.saturating_add(1);
                    if is_test_command {
                        state.tests_run = state.tests_run.saturating_add(1);
                        inc_test = 1;
                    }
                }
                "subagent" => {
                    state.subagent_calls = state.subagent_calls.saturating_add(1);
                }
                "mcp" => {
                    state.mcp_calls = state.mcp_calls.saturating_add(1);
                }
                "plan" => {
                    state.plan_mode_uses = state.plan_mode_uses.saturating_add(1);
                }
                _ => {}
            }

            let ambiguous_fifo = call_id.is_none() && state.pending_fifo_batch_remaining > 0;
            if call_id.is_none() && state.pending_fifo_batch_remaining > 0 {
                state.pending_fifo_batch_remaining -= 1;
            }
            let pending = PendingToolCall {
                call_id: call_id.clone(),
                tool_name: clean_name.clone(),
                category: category.to_string(),
                hour_bucket: hour_bucket.clone(),
                day: day.clone(),
                weekday,
                hour,
                project: cur_proj.clone(),
                model: cur_model.clone(),
                project_trust: cur_trust.clone(),
                ambiguous_fifo,
            };
            if call_id.is_some() {
                if state.pending_calls_by_id.len() >= MAX_PENDING_CALLS {
                    state.pending_calls_by_id.pop_front();
                }
                state.pending_calls_by_id.push_back(pending);
            } else {
                if state.pending_call_queue.len() >= MAX_PENDING_CALLS {
                    state.pending_call_queue.pop_front();
                }
                state.pending_call_queue.push_back(pending);
            }

            let tk = ToolKey {
                day: day.clone(),
                project: cur_proj.clone(),
                model: cur_model.clone(),
                tool_category: category.to_string(),
                tool_name: clean_name,
            };
            let entry = delta.tools.entry(tk).or_default();
            entry.calls = entry.calls.saturating_add(1);

            let b = bucket_by_key_mut(
                delta,
                BucketKey {
                    hour_bucket,
                    day,
                    weekday,
                    hour,
                    project: cur_proj,
                    model: cur_model,
                },
                &cur_trust,
            );
            b.tool_calls = b.tool_calls.saturating_add(1);
            b.tests_run = b.tests_run.saturating_add(inc_test);
            b.docs_written = b.docs_written.saturating_add(inc_doc);
            b.active_duration_ms = b.active_duration_ms.saturating_add(added);
        }
        NormalizedEvent::ToolBatchMarker { count } => {
            state.pending_fifo_batch_remaining = if count > 1 { count } else { 0 };
        }
        NormalizedEvent::ToolResult {
            timestamp_ms,
            call_id,
            tool_name,
            outcome,
            dedup_key,
        } => {
            if is_ts_in_pause_window(timestamp_ms, pause_windows) {
                return;
            }
            if let Some(k) = dedup_key.as_deref() {
                if !state.mark_seen(k) {
                    return;
                }
            }
            let added = record_activity_time(state, delta, timestamp_ms);
            let explicit_name = tool_name.filter(|s| !s.trim().is_empty());
            let matched = pop_pending_call(state, call_id.as_deref(), explicit_name.is_some());

            // Orphan/duplicate result with no matching pending ToolCall and no explicit call tool name
            // is recorded separately so `succeeded + errors` can never exceed `tool_calls`.
            if matched.is_none() && (call_id.is_some() || explicit_name.is_none()) {
                state.orphan_tool_results = state.orphan_tool_results.saturating_add(1);
                let b_cur = bucket_mut(state, delta, timestamp_ms, None);
                b_cur.orphan_tool_results = b_cur.orphan_tool_results.saturating_add(1);
                b_cur.active_duration_ms = b_cur.active_duration_ms.saturating_add(added);
                return;
            }

            let (resolved_name, resolved_cat, target_bk, target_trust) = if let Some(p) = matched {
                (
                    p.tool_name,
                    p.category,
                    BucketKey {
                        hour_bucket: p.hour_bucket,
                        day: p.day,
                        weekday: p.weekday,
                        hour: p.hour,
                        project: p.project,
                        model: p.model,
                    },
                    p.project_trust,
                )
            } else {
                let raw = explicit_name.unwrap_or_else(|| "unknown_tool".to_string());
                let cat = classify_tool_name(&raw).to_string();
                let (hb, d, wd, hr) = local_bucket_parts(timestamp_ms);
                (
                    sanitize_title(&raw),
                    cat,
                    BucketKey {
                        hour_bucket: hb,
                        day: d,
                        weekday: wd,
                        hour: hr,
                        project: state.current_project.clone(),
                        model: state.current_model.clone(),
                    },
                    state.current_project_trust().as_str().to_string(),
                )
            };

            let streak_key = format!("{resolved_cat}:{resolved_name}");
            let tk = ToolKey {
                day: target_bk.day.clone(),
                project: target_bk.project.clone(),
                model: target_bk.model.clone(),
                tool_category: resolved_cat,
                tool_name: resolved_name.clone(),
            };
            let ev_proj = target_bk.project.clone();
            let ev_model = target_bk.model.clone();
            {
                let t_entry = delta.tools.entry(tk).or_default();
                match outcome {
                    ToolOutcome::Failed => t_entry.errors = t_entry.errors.saturating_add(1),
                    ToolOutcome::Succeeded => t_entry.succeeded = t_entry.succeeded.saturating_add(1),
                    ToolOutcome::Unknown => {
                        t_entry.unknown_outcomes = t_entry.unknown_outcomes.saturating_add(1)
                    }
                }
            }
            {
                let b_entry = bucket_by_key_mut(delta, target_bk, &target_trust);
                match outcome {
                    ToolOutcome::Failed => b_entry.tool_errors = b_entry.tool_errors.saturating_add(1),
                    ToolOutcome::Succeeded => {
                        b_entry.tool_succeeded = b_entry.tool_succeeded.saturating_add(1)
                    }
                    ToolOutcome::Unknown => {
                        b_entry.tool_unknown = b_entry.tool_unknown.saturating_add(1)
                    }
                }
            }

            match outcome {
                ToolOutcome::Failed => {
                    state.tool_errors = state.tool_errors.saturating_add(1);
                    if state.error_streak_key.as_deref() == Some(streak_key.as_str()) {
                        state.error_streak_count = state.error_streak_count.saturating_add(1);
                    } else {
                        state.error_streak_key = Some(streak_key);
                        state.error_streak_count = 1;
                    }
                    if state.error_streak_count > state.max_error_streak {
                        state.max_error_streak = state.error_streak_count;
                        state.max_error_tool = Some(resolved_name);
                        state.max_error_ts_ms = Some(timestamp_ms);
                        state.max_error_project = Some(ev_proj);
                        state.max_error_model = Some(ev_model);
                    }
                }
                ToolOutcome::Succeeded => {
                    state.tool_succeeded = state.tool_succeeded.saturating_add(1);
                    state.error_streak_key = None;
                    state.error_streak_count = 0;
                }
                ToolOutcome::Unknown => {
                    state.tool_unknown = state.tool_unknown.saturating_add(1);
                }
            }

            if added > 0 {
                bucket_mut(state, delta, timestamp_ms, None).active_duration_ms += added;
            }
        }
        NormalizedEvent::UserAbort {
            timestamp_ms,
            dedup_key,
        } => {
            if is_ts_in_pause_window(timestamp_ms, pause_windows) {
                return;
            }
            if let Some(k) = dedup_key.as_deref() {
                if !state.mark_seen(k) {
                    return;
                }
            }
            let added = record_activity_time(state, delta, timestamp_ms);
            state.user_aborts = state.user_aborts.saturating_add(1);
            let b = bucket_mut(state, delta, timestamp_ms, None);
            b.user_aborts = b.user_aborts.saturating_add(1);
            b.active_duration_ms = b.active_duration_ms.saturating_add(added);
        }
        NormalizedEvent::Compaction {
            timestamp_ms,
            dedup_key,
        } => {
            if is_ts_in_pause_window(timestamp_ms, pause_windows) {
                return;
            }
            if let Some(k) = dedup_key.as_deref() {
                if !state.mark_seen(k) {
                    return;
                }
            }
            let added = record_activity_time(state, delta, timestamp_ms);
            state.compaction_count = state.compaction_count.saturating_add(1);
            state.last_compaction_ts_ms = Some(
                state
                    .last_compaction_ts_ms
                    .map_or(timestamp_ms, |prev| prev.max(timestamp_ms)),
            );
            state.last_compaction_project = Some(state.current_project.clone());
            state.last_compaction_model = Some(state.current_model.clone());
            let b = bucket_mut(state, delta, timestamp_ms, None);
            b.compaction_count = b.compaction_count.saturating_add(1);
            b.active_duration_ms = b.active_duration_ms.saturating_add(added);
        }
    }
}

pub fn build_diagnostics(file_key: &str, state: &SessionParserState) -> Vec<DiagnosticRecord> {
    let mut out = Vec::new();
    let Some(fallback_ts) = state.ended_at_ms.or(state.started_at_ms) else {
        return out;
    };
    let proj = state.primary_project.clone().unwrap_or_default();
    let model = state.primary_model.clone().unwrap_or_default();

    let total_tokens = state
        .input_tokens
        .saturating_add(state.output_tokens)
        .saturating_add(state.thinking_tokens)
        .saturating_add(state.cache_read_tokens)
        .saturating_add(state.cache_write_tokens);
    let prompt_tokens = state
        .input_tokens
        .saturating_add(state.cache_read_tokens)
        .saturating_add(state.cache_write_tokens);
    let cache_hit_pct = if prompt_tokens > 0 {
        (state.cache_read_tokens as f64 / prompt_tokens as f64) * 100.0
    } else {
        0.0
    };

    if (state.turns >= 26 && cache_hit_pct < 66.0 && total_tokens > 0)
        || (state.turns >= 32 && total_tokens > 650_000)
    {
        out.push(DiagnosticRecord {
            id: format!("{file_key}:bloated_context"),
            project: proj.clone(),
            model: model.clone(),
            kind: "bloated_context".to_string(),
            severity: "warn".to_string(),
            detected_at_ms: fallback_ts,
            count: state.turns,
            evidence_json: serde_json::json!({
                "scope": "session_lifetime",
                "turns": state.turns,
                "totalTokens": total_tokens,
                "cacheHitPct": (cache_hit_pct * 10.0).round() / 10.0,
                "project": state.primary_project,
                "model": state.primary_model,
            }),
        });
    }

    if state.max_error_streak >= 3 {
        let ep = state.max_error_project.clone().unwrap_or_else(|| proj.clone());
        let em = state.max_error_model.clone().unwrap_or_else(|| model.clone());
        out.push(DiagnosticRecord {
            id: format!("{file_key}:repeated_failure"),
            project: ep.clone(),
            model: em.clone(),
            kind: "repeated_failure".to_string(),
            severity: "err".to_string(),
            detected_at_ms: state.max_error_ts_ms.unwrap_or(fallback_ts),
            count: state.max_error_streak,
            evidence_json: serde_json::json!({
                "scope": "event",
                "maxConsecutiveErrors": state.max_error_streak,
                "toolName": state.max_error_tool,
                "totalToolErrors": state.tool_errors,
                "project": if ep.is_empty() { None } else { Some(ep) },
                "model": if em.is_empty() || em == "unknown" { None } else { Some(em) },
            }),
        });
    }

    if state.repeated_read_max >= 4 {
        let rp = state.repeated_read_project.clone().unwrap_or_else(|| proj.clone());
        let rm = state.repeated_read_model.clone().unwrap_or_else(|| model.clone());
        out.push(DiagnosticRecord {
            id: format!("{file_key}:repeated_file_read"),
            project: rp.clone(),
            model: rm.clone(),
            kind: "repeated_file_read".to_string(),
            severity: "warn".to_string(),
            detected_at_ms: state.repeated_read_ts_ms.unwrap_or(fallback_ts),
            count: state.repeated_read_max,
            evidence_json: serde_json::json!({
                "scope": "event",
                "readsInWindow": state.repeated_read_max,
                "windowMinutes": REPEAT_READ_WINDOW_MS / 60_000,
                "fileName": state.repeated_read_basename,
                "project": if rp.is_empty() { None } else { Some(rp) },
                "model": if rm.is_empty() || rm == "unknown" { None } else { Some(rm) },
            }),
        });
    }

    if state.user_aborts >= 3 {
        out.push(DiagnosticRecord {
            id: format!("{file_key}:high_abort_rate"),
            project: proj.clone(),
            model: model.clone(),
            kind: "high_abort_rate".to_string(),
            severity: "warn".to_string(),
            detected_at_ms: fallback_ts,
            count: state.user_aborts,
            evidence_json: serde_json::json!({
                "scope": "session_lifetime",
                "userAborts": state.user_aborts,
                "userPrompts": state.user_prompts,
                "project": state.primary_project,
                "model": state.primary_model,
            }),
        });
    }

    if state.compaction_count >= 2 {
        let cp = state.last_compaction_project.clone().unwrap_or_else(|| proj.clone());
        let cm = state.last_compaction_model.clone().unwrap_or_else(|| model.clone());
        out.push(DiagnosticRecord {
            id: format!("{file_key}:compaction_heavy"),
            project: cp.clone(),
            model: cm.clone(),
            kind: "compaction_heavy".to_string(),
            severity: "info".to_string(),
            detected_at_ms: state.last_compaction_ts_ms.unwrap_or(fallback_ts),
            count: state.compaction_count,
            evidence_json: serde_json::json!({
                "scope": "event",
                "compactionCount": state.compaction_count,
                "turns": state.turns,
                "project": if cp.is_empty() { None } else { Some(cp) },
                "model": if cm.is_empty() || cm == "unknown" { None } else { Some(cm) },
            }),
        });
    }

    if state.codex_tokens.fork_baseline_uncertain {
        out.push(DiagnosticRecord {
            id: format!("{file_key}:fork_baseline_uncertain"),
            project: proj.clone(),
            model: model.clone(),
            kind: "fork_baseline_uncertain".to_string(),
            severity: "info".to_string(),
            detected_at_ms: fallback_ts,
            count: 1,
            evidence_json: serde_json::json!({
                "scope": "session_lifetime",
                "reason": "分叉首条事件缺少单步增量(last_token_usage)，已将首条累计值作为基线以避免重复计量，首步增量可能未完整计入",
                "project": state.primary_project,
                "model": state.primary_model,
            }),
        });
    }

    if state.priced_tokens > 0
        && state.estimated_usd >= 2.0
        && state.user_prompts > 0
        && state.user_prompts <= 2
        && total_tokens >= 300_000
    {
        out.push(DiagnosticRecord {
            id: format!("{file_key}:high_cost_low_interaction"),
            project: proj,
            model,
            kind: "high_cost_low_interaction".to_string(),
            severity: "info".to_string(),
            detected_at_ms: fallback_ts,
            count: total_tokens,
            evidence_json: serde_json::json!({
                "scope": "session_lifetime",
                "estimatedUsd": (state.estimated_usd * 100.0).round() / 100.0,
                "userPrompts": state.user_prompts,
                "totalTokens": total_tokens,
                "project": state.primary_project,
                "model": state.primary_model,
            }),
        });
    }

    out
}

/// Atomically persist one chunk delta + updated session summary + cursor/state.
/// If `auth_check` fails right before `COMMIT`, the transaction is rolled back cleanly!
#[allow(clippy::too_many_arguments)]
pub fn commit_chunk_atomic(
    conn: &mut Connection,
    file_key: &str,
    agent_id: &str,
    physical_path: &str,
    file_size: u64,
    mtime_ms: i64,
    compressed: bool,
    parsed_offset: u64,
    line_offset: i64,
    anchor: &str,
    status: &str,
    error_message: Option<&str>,
    reset_existing: bool,
    state: &SessionParserState,
    delta: &ChunkDelta,
    auth_check: &dyn Fn() -> Result<(), String>,
) -> Result<(), String> {
    let tx = conn
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;

    if reset_existing {
        super::schema::clean_file_rows(&tx, file_key)?;
    }

    // 1. Upsert bucket deltas
    {
        let mut stmt = tx
            .prepare_cached(
                "INSERT INTO file_activity_buckets (
                    file_key, agent_id, account_id, hour_bucket, day, weekday, hour, project, project_trust, model,
                    prompts, turns, tool_calls, tool_succeeded, tool_errors, tool_unknown, orphan_tool_results,
                    tests_run, docs_written, compaction_count, user_aborts, active_duration_ms,
                    input_tokens, output_tokens, thinking_tokens, cache_read_tokens, cache_write_tokens,
                    priced_tokens, unpriced_tokens, free_tokens, estimated_usd, cache_savings_usd
                 ) VALUES (?1, ?2, '', ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26, ?27, ?28, ?29, ?30, ?31)
                 ON CONFLICT(file_key, hour_bucket, project, model) DO UPDATE SET
                    project_trust = CASE WHEN excluded.project_trust != 'unassigned' THEN excluded.project_trust ELSE project_trust END,
                    prompts = prompts + excluded.prompts,
                    turns = turns + excluded.turns,
                    tool_calls = tool_calls + excluded.tool_calls,
                    tool_succeeded = tool_succeeded + excluded.tool_succeeded,
                    tool_errors = tool_errors + excluded.tool_errors,
                    tool_unknown = tool_unknown + excluded.tool_unknown,
                    orphan_tool_results = orphan_tool_results + excluded.orphan_tool_results,
                    tests_run = tests_run + excluded.tests_run,
                    docs_written = docs_written + excluded.docs_written,
                    compaction_count = compaction_count + excluded.compaction_count,
                    user_aborts = user_aborts + excluded.user_aborts,
                    active_duration_ms = active_duration_ms + excluded.active_duration_ms,
                    input_tokens = input_tokens + excluded.input_tokens,
                    output_tokens = output_tokens + excluded.output_tokens,
                    thinking_tokens = thinking_tokens + excluded.thinking_tokens,
                    cache_read_tokens = cache_read_tokens + excluded.cache_read_tokens,
                    cache_write_tokens = cache_write_tokens + excluded.cache_write_tokens,
                    priced_tokens = priced_tokens + excluded.priced_tokens,
                    unpriced_tokens = unpriced_tokens + excluded.unpriced_tokens,
                    free_tokens = free_tokens + excluded.free_tokens,
                    estimated_usd = estimated_usd + excluded.estimated_usd,
                    cache_savings_usd = cache_savings_usd + excluded.cache_savings_usd",
            )
            .map_err(|e| e.to_string())?;
        for (k, v) in &delta.buckets {
            stmt.execute(params![
                file_key,
                agent_id,
                k.hour_bucket,
                k.day,
                k.weekday as i64,
                k.hour as i64,
                k.project,
                if v.project_trust.is_empty() {
                    ProjectTrust::Unassigned.as_str()
                } else {
                    v.project_trust.as_str()
                },
                k.model,
                v.prompts as i64,
                v.turns as i64,
                v.tool_calls as i64,
                v.tool_succeeded as i64,
                v.tool_errors as i64,
                v.tool_unknown as i64,
                v.orphan_tool_results as i64,
                v.tests_run as i64,
                v.docs_written as i64,
                v.compaction_count as i64,
                v.user_aborts as i64,
                v.active_duration_ms as i64,
                v.input_tokens as i64,
                v.output_tokens as i64,
                v.thinking_tokens as i64,
                v.cache_read_tokens as i64,
                v.cache_write_tokens as i64,
                v.priced_tokens as i64,
                v.unpriced_tokens as i64,
                v.free_tokens as i64,
                v.estimated_usd,
                v.cache_savings_usd,
            ])
            .map_err(|e| e.to_string())?;
        }
    }

    // 2. Upsert tool deltas (now keyed with `model` + outcome counts)
    {
        let mut stmt = tx
            .prepare_cached(
                "INSERT INTO file_tool_rollups (
                    file_key, agent_id, day, project, model, tool_category, tool_name,
                    calls, succeeded, errors, unknown_outcomes
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
                 ON CONFLICT(file_key, day, project, model, tool_category, tool_name) DO UPDATE SET
                    calls = calls + excluded.calls,
                    succeeded = succeeded + excluded.succeeded,
                    errors = errors + excluded.errors,
                    unknown_outcomes = unknown_outcomes + excluded.unknown_outcomes",
            )
            .map_err(|e| e.to_string())?;
        for (k, td) in &delta.tools {
            stmt.execute(params![
                file_key,
                agent_id,
                k.day,
                k.project,
                k.model,
                k.tool_category,
                k.tool_name,
                td.calls as i64,
                td.succeeded as i64,
                td.errors as i64,
                td.unknown_outcomes as i64,
            ])
            .map_err(|e| e.to_string())?;
        }
    }

    // 3. Replace open span, insert closed spans, persist latest open span (now with `model`)
    if !delta.closed_spans.is_empty() || state.open_span.is_some() {
        tx.execute(
            "DELETE FROM file_active_spans WHERE file_key = ?1 AND is_open = 1",
            [file_key],
        )
        .map_err(|e| e.to_string())?;
        let mut stmt = tx
            .prepare_cached(
                "INSERT INTO file_active_spans (file_key, agent_id, start_ms, end_ms, project, model, is_open)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            )
            .map_err(|e| e.to_string())?;
        for span in &delta.closed_spans {
            stmt.execute(params![
                file_key,
                agent_id,
                span.start_ms,
                span.end_ms,
                span.project,
                span.model,
                0i64,
            ])
            .map_err(|e| e.to_string())?;
        }
        if let Some(open) = &state.open_span {
            stmt.execute(params![
                file_key,
                agent_id,
                open.start_ms,
                open.end_ms,
                open.project,
                open.model,
                if status == "complete" { 0i64 } else { 1i64 },
            ])
            .map_err(|e| e.to_string())?;
        }
    } else if status == "complete" {
        tx.execute(
            "UPDATE file_active_spans SET is_open = 0 WHERE file_key = ?1 AND is_open = 1",
            [file_key],
        )
        .map_err(|e| e.to_string())?;
    }

    // 4. Upsert session summary
    let title = if state.title_redacted.is_empty() {
        state.session_id.clone()
    } else {
        state.title_redacted.clone()
    };
    let primary_trust = state
        .primary_project
        .as_deref()
        .and_then(|p| state.project_trust_by_name.get(p))
        .map(|s| s.as_str())
        .unwrap_or(if state.primary_project.is_some() {
            state.project_trust.as_str()
        } else {
            ProjectTrust::Unassigned.as_str()
        });
    tx.execute(
        "INSERT INTO profile_sessions (
            file_key, agent_id, account_id, session_id, parent_session_id, title_redacted,
            primary_project, project_trust, git_branch, primary_model, started_at_ms, ended_at_ms,
            active_duration_ms, turns, user_prompts, tool_calls, tool_succeeded, tool_errors, tool_unknown, orphan_tool_results,
            file_reads, file_edits, commands_run, tests_run, docs_written,
            subagent_calls, mcp_calls, plan_mode_uses, user_aborts, compaction_count,
            input_tokens, output_tokens, thinking_tokens, cache_read_tokens, cache_write_tokens,
            priced_tokens, unpriced_tokens, free_tokens, estimated_usd, cache_savings_usd, data_fidelity
         ) VALUES (?1, ?2, NULL, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26, ?27, ?28, ?29, ?30, ?31, ?32, ?33, ?34, ?35, ?36, ?37, ?38, ?39, ?40)
         ON CONFLICT(file_key) DO UPDATE SET
            agent_id = excluded.agent_id,
            session_id = excluded.session_id,
            parent_session_id = excluded.parent_session_id,
            title_redacted = excluded.title_redacted,
            primary_project = excluded.primary_project,
            project_trust = excluded.project_trust,
            git_branch = excluded.git_branch,
            primary_model = excluded.primary_model,
            started_at_ms = excluded.started_at_ms,
            ended_at_ms = excluded.ended_at_ms,
            active_duration_ms = excluded.active_duration_ms,
            turns = excluded.turns,
            user_prompts = excluded.user_prompts,
            tool_calls = excluded.tool_calls,
            tool_succeeded = excluded.tool_succeeded,
            tool_errors = excluded.tool_errors,
            tool_unknown = excluded.tool_unknown,
            orphan_tool_results = excluded.orphan_tool_results,
            file_reads = excluded.file_reads,
            file_edits = excluded.file_edits,
            commands_run = excluded.commands_run,
            tests_run = excluded.tests_run,
            docs_written = excluded.docs_written,
            subagent_calls = excluded.subagent_calls,
            mcp_calls = excluded.mcp_calls,
            plan_mode_uses = excluded.plan_mode_uses,
            user_aborts = excluded.user_aborts,
            compaction_count = excluded.compaction_count,
            input_tokens = excluded.input_tokens,
            output_tokens = excluded.output_tokens,
            thinking_tokens = excluded.thinking_tokens,
            cache_read_tokens = excluded.cache_read_tokens,
            cache_write_tokens = excluded.cache_write_tokens,
            priced_tokens = excluded.priced_tokens,
            unpriced_tokens = excluded.unpriced_tokens,
            free_tokens = excluded.free_tokens,
            estimated_usd = excluded.estimated_usd,
            cache_savings_usd = excluded.cache_savings_usd,
            data_fidelity = excluded.data_fidelity",
        params![
            file_key,
            agent_id,
            state.session_id,
            state.parent_session_id,
            title,
            state.primary_project,
            primary_trust,
            state.git_branch,
            state.primary_model,
            state.started_at_ms,
            state.ended_at_ms,
            state.active_duration_ms as i64,
            state.turns as i64,
            state.user_prompts as i64,
            state.tool_calls as i64,
            state.tool_succeeded as i64,
            state.tool_errors as i64,
            state.tool_unknown as i64,
            state.orphan_tool_results as i64,
            state.file_reads as i64,
            state.file_edits as i64,
            state.commands_run as i64,
            state.tests_run as i64,
            state.docs_written as i64,
            state.subagent_calls as i64,
            state.mcp_calls as i64,
            state.plan_mode_uses as i64,
            state.user_aborts as i64,
            state.compaction_count as i64,
            state.input_tokens as i64,
            state.output_tokens as i64,
            state.thinking_tokens as i64,
            state.cache_read_tokens as i64,
            state.cache_write_tokens as i64,
            state.priced_tokens as i64,
            state.unpriced_tokens as i64,
            state.free_tokens as i64,
            state.estimated_usd,
            state.cache_savings_usd,
            state.data_fidelity,
        ],
    )
    .map_err(|e| e.to_string())?;

    // 5. Refresh diagnostics for this file (now with `project` & `model`)
    tx.execute("DELETE FROM file_diagnostics WHERE file_key = ?1", [file_key])
        .map_err(|e| e.to_string())?;
    for diag in build_diagnostics(file_key, state) {
        let ev_str = serde_json::to_string(&diag.evidence_json).unwrap_or_else(|_| "{}".into());
        tx.execute(
            "INSERT INTO file_diagnostics (
                id, file_key, agent_id, session_id, project, model, kind, severity, detected_at_ms, count, evidence_json
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            params![
                diag.id,
                file_key,
                agent_id,
                state.session_id,
                diag.project,
                diag.model,
                diag.kind,
                diag.severity,
                diag.detected_at_ms,
                diag.count as i64,
                ev_str,
            ],
        )
        .map_err(|e| e.to_string())?;
    }

    // 6. Save cursor + minimal running state
    let state_json = if status == "complete" && compressed {
        None
    } else {
        Some(serde_json::to_string(state).map_err(|e| e.to_string())?)
    };
    let now_ms = chrono::Utc::now().timestamp_millis();
    tx.execute(
        "INSERT INTO indexed_files (
            file_key, agent_id, physical_path, file_size, mtime_ms, compressed,
            parsed_offset, line_offset, anchor, status, metric_version, parser_state_json,
            error_message, updated_at_ms
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
         ON CONFLICT(file_key) DO UPDATE SET
            agent_id = excluded.agent_id,
            physical_path = excluded.physical_path,
            file_size = excluded.file_size,
            mtime_ms = excluded.mtime_ms,
            compressed = excluded.compressed,
            parsed_offset = excluded.parsed_offset,
            line_offset = excluded.line_offset,
            anchor = excluded.anchor,
            status = excluded.status,
            metric_version = excluded.metric_version,
            parser_state_json = excluded.parser_state_json,
            error_message = excluded.error_message,
            updated_at_ms = excluded.updated_at_ms",
        params![
            file_key,
            agent_id,
            physical_path,
            file_size as i64,
            mtime_ms,
            i64::from(compressed),
            parsed_offset as i64,
            line_offset,
            anchor,
            status,
            METRIC_VERSION as i64,
            state_json,
            error_message,
            now_ms,
        ],
    )
    .map_err(|e| e.to_string())?;

    // Re-check authorization right before COMMIT so mid-chunk revocation aborts cleanly!
    auth_check()?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(())
}

pub fn record_parse_error(
    conn: &Connection,
    file_key: &str,
    agent_id: &str,
    physical_path: &str,
    file_size: u64,
    mtime_ms: i64,
    compressed: bool,
    err: &str,
) -> Result<(), String> {
    let now_ms = chrono::Utc::now().timestamp_millis();
    conn.execute(
        "INSERT INTO indexed_files (
            file_key, agent_id, physical_path, file_size, mtime_ms, compressed,
            parsed_offset, line_offset, anchor, status, metric_version, parser_state_json,
            error_message, updated_at_ms
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, 0, '', 'error', ?7, NULL, ?8, ?9)
         ON CONFLICT(file_key) DO UPDATE SET
            physical_path = excluded.physical_path,
            file_size = excluded.file_size,
            mtime_ms = excluded.mtime_ms,
            status = 'error',
            error_message = excluded.error_message,
            updated_at_ms = excluded.updated_at_ms",
        params![
            file_key,
            agent_id,
            physical_path,
            file_size as i64,
            mtime_ms,
            i64::from(compressed),
            METRIC_VERSION as i64,
            {
                let clean = super::schema::redact_sensitive_text(err);
                let mut chars = clean.chars();
                let short: String = chars.by_ref().take(240).collect();
                if chars.next().is_some() { format!("{short}…") } else { short }
            },
            now_ms,
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}
