//! Fast, strictly consistent SQLite query engine over `profiling_index.sqlite` (v3).
//!
//! Guarantees:
//! - ALL four filters (`day`, `agent_id`, `project`, `model`) apply uniformly across
//!   `file_activity_buckets`, `file_tool_rollups`, `file_active_spans`, and `file_diagnostics`.
//! - Window metrics, `short_sessions + long_sessions == sessions == main_sessions + child_sessions`,
//!   session-level medians, `by_agent` (`mcp`, `plan`, `subagent`), and `top_sessions` window totals
//!   are ALL computed directly from in-window rows so cross-view numbers always reconcile.
//! - `top_sessions` exposes both lifetime (`primary_*`) and current-slice (`matched_*`) tags,
//!   separating `is_filtered_subset` (project/model filter) from `is_cross_window` (time window).
//! - Unknown pricing is NEVER reported as `$0.00` free; unknown/orphan tool outcomes NEVER overflow
//!   `calls` or dilute error rates.
//! - Backend preserves raw `f64` precision on computed metrics (single-round on frontend display).

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::Path;
use std::time::Instant;

use chrono::{Datelike, Duration as ChronoDuration, Local, NaiveDate, TimeZone};
use rusqlite::{params, Connection};

use super::pricing::resolve_model_pricing;
use super::schema::{get_state, index_file_size_bytes, load_pause_windows};
use super::types::{
    AgentCoverageStatus, AgentSlice, AnnotatedMetric, DailyPoint, DataFidelity, DiagnosticRow,
    GrowthComparison, HourWeekdayCell, MetricCredibility, MetricValueState, ModelSlice,
    PeriodDelta, PricingStatus, ProfilingIndexStatus, ProfilingQueryRequest,
    ProfilingQueryResponse, ProjectAgentCell, ProjectSlice, ProjectTrust, SessionSummaryRow,
    ToolCategorySlice, WindowAggregates, INDEX_SCHEMA_VERSION, METRIC_VERSION,
    UNASSIGNED_PROJECT_KEY,
};

fn normalize_agent_filter(agent_id: &str) -> Option<String> {
    let trimmed = agent_id.trim();
    if trimmed.is_empty() || trimmed == "all" {
        None
    } else if trimmed == "antigravity_ide" {
        Some("antigravity".to_string())
    } else {
        Some(trimmed.to_string())
    }
}

fn normalize_project_filter(project: Option<&str>) -> Option<String> {
    let trimmed = project?.trim();
    if trimmed.is_empty() || trimmed == "all" {
        None
    } else {
        Some(trimmed.to_string())
    }
}

fn push_project_filter_sql(
    sql: &mut String,
    params: &mut Vec<rusqlite::types::Value>,
    project_filter: Option<&str>,
    col: &str,
) {
    if let Some(p) = project_filter {
        if p == UNASSIGNED_PROJECT_KEY {
            sql.push_str(&format!(" AND {col} = ''"));
        } else {
            params.push(p.to_string().into());
            sql.push_str(&format!(" AND {col} = ?{}", params.len()));
        }
    }
}

fn push_model_filter_sql(
    sql: &mut String,
    params: &mut Vec<rusqlite::types::Value>,
    model_filter: Option<&str>,
    col: &str,
) {
    if let Some(m) = model_filter {
        params.push(m.to_string().into());
        sql.push_str(&format!(" AND {col} = ?{}", params.len()));
    }
}

fn normalize_range_days(days: u32) -> u32 {
    match days {
        0..=7 => 7,
        8..=30 => 30,
        _ => 90,
    }
}

fn local_day_str(d: NaiveDate) -> String {
    format!("{:04}-{:02}-{:02}", d.year(), d.month(), d.day())
}

fn day_start_ms(d: NaiveDate) -> i64 {
    Local
        .with_ymd_and_hms(d.year(), d.month(), d.day(), 0, 0, 0)
        .single()
        .map(|dt| dt.timestamp_millis())
        .unwrap_or(0)
}

fn day_end_ms(d: NaiveDate) -> i64 {
    Local
        .with_ymd_and_hms(d.year(), d.month(), d.day(), 23, 59, 59)
        .single()
        .map(|dt| dt.timestamp_millis() + 999)
        .unwrap_or(i64::MAX)
}

fn compute_median(vals: &mut [f64]) -> Option<f64> {
    if vals.is_empty() {
        return None;
    }
    vals.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let n = vals.len();
    if n % 2 == 1 {
        Some(vals[n / 2])
    } else {
        Some((vals[n / 2 - 1] + vals[n / 2]) / 2.0)
    }
}

fn compute_delta(
    current: Option<f64>,
    previous: Option<f64>,
    prev_covered: bool,
) -> PeriodDelta {
    if !prev_covered {
        return PeriodDelta {
            current,
            previous: None,
            delta_abs: None,
            delta_pct: None,
            state: MetricValueState::MissingData,
        };
    }
    match (current, previous) {
        (Some(c), Some(p)) => {
            let abs = c - p;
            let pct = if p.abs() > f64::EPSILON {
                Some((abs / p) * 100.0)
            } else {
                None
            };
            PeriodDelta {
                current: Some(c),
                previous: Some(p),
                delta_abs: Some(abs),
                delta_pct: pct,
                state: if c == 0.0 && p == 0.0 {
                    MetricValueState::Zero
                } else {
                    MetricValueState::Ok
                },
            }
        }
        _ => PeriodDelta {
            current,
            previous,
            delta_abs: None,
            delta_pct: None,
            state: MetricValueState::MissingData,
        },
    }
}

pub fn build_index_status(
    conn: &Connection,
    db_path: &Path,
    is_indexing: bool,
    is_paused: bool,
    authorized: bool,
    priority_agent: Option<String>,
    last_error: Option<String>,
) -> Result<ProfilingIndexStatus, String> {
    let mut stmt = conn
        .prepare(
            "SELECT agent_id,
                    COUNT(*),
                    SUM(CASE WHEN status IN ('complete', 'backfill') THEN 1 ELSE 0 END),
                    SUM(CASE WHEN status = 'partial' THEN 1 ELSE 0 END),
                    SUM(CASE WHEN status = 'deferred' THEN 1 ELSE 0 END),
                    SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END)
             FROM indexed_files
             GROUP BY agent_id",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, i64>(1)? as usize,
                r.get::<_, i64>(2)? as usize,
                r.get::<_, i64>(3)? as usize,
                r.get::<_, i64>(4)? as usize,
                r.get::<_, i64>(5)? as usize,
            ))
        })
        .map_err(|e| e.to_string())?;

    let mut agents = Vec::new();
    let mut total_files = 0usize;
    let mut indexed_files = 0usize;
    let mut partial_files = 0usize;
    let mut deferred_files = 0usize;
    let mut failed_files = 0usize;

    for row in rows {
        let (agent_id, tot, idx, part, def, fail) = row.map_err(|e| e.to_string())?;
        total_files += tot;
        indexed_files += idx;
        partial_files += part;
        deferred_files += def;
        failed_files += fail;

        let (sess_cnt, has_tok, has_beh, earliest, latest, best_fid): (
            i64,
            i64,
            i64,
            Option<i64>,
            Option<i64>,
            Option<String>,
        ) = conn
            .query_row(
                "SELECT COUNT(*),
                        SUM(CASE WHEN input_tokens + output_tokens + cache_read_tokens > 0 THEN 1 ELSE 0 END),
                        SUM(CASE WHEN tool_calls > 0 OR user_prompts > 0 THEN 1 ELSE 0 END),
                        MIN(started_at_ms),
                        MAX(ended_at_ms),
                        MAX(CASE data_fidelity
                            WHEN 'tokens_and_behavior' THEN 'tokens_and_behavior'
                            WHEN 'tokens_backfill' THEN 'tokens_backfill'
                            WHEN 'sessions_only' THEN 'sessions_only'
                            ELSE 'empty' END)
                 FROM profile_sessions WHERE agent_id = ?1",
                [&agent_id],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get::<_, Option<i64>>(1)?.unwrap_or(0),
                        r.get::<_, Option<i64>>(2)?.unwrap_or(0),
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                    ))
                },
            )
            .unwrap_or((0, 0, 0, None, None, None));

        agents.push(AgentCoverageStatus {
            agent_id,
            total_files: tot,
            indexed_files: idx,
            partial_files: part,
            deferred_files: def,
            failed_files: fail,
            sessions_count: sess_cnt.max(0) as usize,
            has_tokens: has_tok > 0,
            has_behavior: has_beh > 0,
            data_fidelity: DataFidelity::from_db(best_fid.as_deref().unwrap_or("empty")),
            earliest_event_ms: earliest,
            latest_event_ms: latest,
        });
    }
    agents.sort_by(|a, b| a.agent_id.cmp(&b.agent_id));

    let verified_recent_days = get_state(conn, "verified_recent_days")?
        .and_then(|s| s.parse::<u32>().ok())
        .unwrap_or(0);
    let last_updated_at_ms = get_state(conn, "last_updated_at_ms")?
        .and_then(|s| s.parse::<i64>().ok())
        .unwrap_or(0);
    if is_indexing {
        let discovered_total = get_state(conn, "discovered_total_files")?
            .and_then(|s| s.parse::<usize>().ok())
            .unwrap_or(0);
        if discovered_total > total_files {
            total_files = discovered_total;
        }
    }

    Ok(ProfilingIndexStatus {
        schema_version: INDEX_SCHEMA_VERSION,
        metric_version: METRIC_VERSION,
        total_files,
        indexed_files,
        partial_files,
        deferred_files,
        failed_files,
        verified_recent_days,
        is_indexing,
        is_paused,
        authorized,
        index_size_bytes: index_file_size_bytes(db_path),
        last_updated_at_ms,
        priority_agent,
        agents,
        last_error,
    })
}

fn parse_day_override(raw: Option<&str>) -> Option<NaiveDate> {
    let trimmed = raw?.trim();
    if trimmed.is_empty() {
        return None;
    }
    NaiveDate::parse_from_str(trimmed, "%Y-%m-%d").ok()
}

fn push_in_file_keys_sql(
    sql: &mut String,
    params: &mut Vec<rusqlite::types::Value>,
    keys: &[String],
    col: &str,
) {
    let placeholders: Vec<String> = keys
        .iter()
        .map(|k| {
            params.push(k.clone().into());
            format!("?{}", params.len())
        })
        .collect();
    sql.push_str(&format!(" AND {col} IN ({})", placeholders.join(", ")));
}

#[derive(Default)]
struct WindowSums {
    active_days: u64,
    sessions: u64,
    main_sessions: u64,
    child_sessions: u64,
    prompts: u64,
    turns: u64,
    input_tokens: u64,
    output_tokens: u64,
    thinking_tokens: u64,
    cache_read_tokens: u64,
    cache_write_tokens: u64,
    priced_tokens: u64,
    unpriced_tokens: u64,
    free_tokens: u64,
    estimated_usd: f64,
    cache_savings_usd: f64,
    tool_calls: u64,
    tool_succeeded: u64,
    tool_errors: u64,
    tool_unknown: u64,
    orphan_tool_results: u64,
    user_aborts: u64,
    active_duration_ms: u64,
    distinct_projects: u64,
    unassigned_project_tokens: u64,
    unassigned_project_sessions: u64,
    subagent_calls: u64,
    mcp_calls: u64,
    plan_mode_uses: u64,
    file_reads: u64,
    file_edits: u64,
    commands_run: u64,
    tests_run: u64,
    docs_written: u64,
    compaction_count: u64,
    short_sessions: u64,
    long_sessions: u64,
    median_turns: Option<f64>,
    median_prompts: Option<f64>,
    median_tools: Option<f64>,
    median_tokens: Option<f64>,
    median_active_duration_ms: Option<f64>,
    project_switches: u64,
    max_concurrent_agents: u64,
    concurrent_agent_minutes: f64,
}

fn query_window_sums(
    conn: &Connection,
    agent_filter: Option<&str>,
    project_filter: Option<&str>,
    model_filter: Option<&str>,
    start_day: &str,
    end_day: &str,
    start_ms: i64,
    end_ms: i64,
) -> Result<WindowSums, String> {
    let mut sums = WindowSums::default();

    let mut sql = String::from(
        "SELECT COUNT(DISTINCT CASE WHEN prompts > 0 OR turns > 0 OR tool_calls > 0 THEN day END),
                COUNT(DISTINCT file_key),
                COALESCE(SUM(prompts), 0),
                COALESCE(SUM(turns), 0),
                COALESCE(SUM(input_tokens), 0),
                COALESCE(SUM(output_tokens), 0),
                COALESCE(SUM(thinking_tokens), 0),
                COALESCE(SUM(cache_read_tokens), 0),
                COALESCE(SUM(cache_write_tokens), 0),
                COALESCE(SUM(priced_tokens), 0),
                COALESCE(SUM(unpriced_tokens), 0),
                COALESCE(SUM(free_tokens), 0),
                COALESCE(SUM(estimated_usd), 0.0),
                COALESCE(SUM(cache_savings_usd), 0.0),
                COALESCE(SUM(tool_calls), 0),
                COALESCE(SUM(tool_succeeded), 0),
                COALESCE(SUM(tool_errors), 0),
                COALESCE(SUM(tool_unknown), 0),
                COALESCE(SUM(orphan_tool_results), 0),
                COALESCE(SUM(tests_run), 0),
                COALESCE(SUM(docs_written), 0),
                COALESCE(SUM(compaction_count), 0),
                COALESCE(SUM(user_aborts), 0),
                COALESCE(SUM(active_duration_ms), 0),
                COUNT(DISTINCT CASE WHEN project != '' THEN project END),
                COALESCE(SUM(CASE WHEN project = '' THEN input_tokens + output_tokens + thinking_tokens + cache_read_tokens + cache_write_tokens ELSE 0 END), 0),
                COUNT(DISTINCT CASE WHEN project = '' THEN file_key END)
         FROM file_activity_buckets
         WHERE day >= ?1 AND day <= ?2",
    );
    let mut params_vec: Vec<rusqlite::types::Value> = vec![
        start_day.to_string().into(),
        end_day.to_string().into(),
    ];
    if let Some(a) = agent_filter {
        params_vec.push(a.to_string().into());
        sql.push_str(&format!(" AND agent_id = ?{}", params_vec.len()));
    }
    push_project_filter_sql(&mut sql, &mut params_vec, project_filter, "project");
    push_model_filter_sql(&mut sql, &mut params_vec, model_filter, "model");

    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let row = stmt
        .query_row(rusqlite::params_from_iter(params_vec.iter()), |r| {
            Ok((
                r.get::<_, i64>(0)? as u64,
                r.get::<_, i64>(1)? as u64,
                r.get::<_, i64>(2)? as u64,
                r.get::<_, i64>(3)? as u64,
                r.get::<_, i64>(4)? as u64,
                r.get::<_, i64>(5)? as u64,
                r.get::<_, i64>(6)? as u64,
                r.get::<_, i64>(7)? as u64,
                r.get::<_, i64>(8)? as u64,
                r.get::<_, i64>(9)? as u64,
                r.get::<_, i64>(10)? as u64,
                r.get::<_, i64>(11)? as u64,
                r.get::<_, f64>(12)?,
                r.get::<_, f64>(13)?,
                r.get::<_, i64>(14)? as u64,
                r.get::<_, i64>(15)? as u64,
                r.get::<_, i64>(16)? as u64,
                r.get::<_, i64>(17)? as u64,
                r.get::<_, i64>(18)? as u64,
                r.get::<_, i64>(19)? as u64,
                r.get::<_, i64>(20)? as u64,
                r.get::<_, i64>(21)? as u64,
                r.get::<_, i64>(22)? as u64,
                r.get::<_, i64>(23)? as u64,
                r.get::<_, i64>(24)? as u64,
                r.get::<_, i64>(25)? as u64,
                r.get::<_, i64>(26)? as u64,
            ))
        })
        .map_err(|e| e.to_string())?;

    sums.active_days = row.0;
    sums.sessions = row.1;
    sums.prompts = row.2;
    sums.turns = row.3;
    sums.input_tokens = row.4;
    sums.output_tokens = row.5;
    sums.thinking_tokens = row.6;
    sums.cache_read_tokens = row.7;
    sums.cache_write_tokens = row.8;
    sums.priced_tokens = row.9;
    sums.unpriced_tokens = row.10;
    sums.free_tokens = row.11;
    sums.estimated_usd = row.12;
    sums.cache_savings_usd = row.13;
    sums.tool_calls = row.14;
    sums.tool_succeeded = row.15;
    sums.tool_errors = row.16;
    sums.tool_unknown = row.17;
    sums.orphan_tool_results = row.18;
    sums.tests_run = row.19;
    sums.docs_written = row.20;
    sums.compaction_count = row.21;
    sums.user_aborts = row.22;
    sums.active_duration_ms = row.23;
    sums.distinct_projects = row.24;
    sums.unassigned_project_tokens = row.25;
    sums.unassigned_project_sessions = row.26;

    // Tool category sums (now strictly filtered by day, agent, project, AND model!)
    let mut tsql = String::from(
        "SELECT tool_category, COALESCE(SUM(calls), 0)
         FROM file_tool_rollups
         WHERE day >= ?1 AND day <= ?2",
    );
    let mut tp: Vec<rusqlite::types::Value> = vec![
        start_day.to_string().into(),
        end_day.to_string().into(),
    ];
    if let Some(a) = agent_filter {
        tp.push(a.to_string().into());
        tsql.push_str(&format!(" AND agent_id = ?{}", tp.len()));
    }
    push_project_filter_sql(&mut tsql, &mut tp, project_filter, "project");
    push_model_filter_sql(&mut tsql, &mut tp, model_filter, "model");
    tsql.push_str(" GROUP BY tool_category");
    let mut tstmt = conn.prepare(&tsql).map_err(|e| e.to_string())?;
    let trows = tstmt
        .query_map(rusqlite::params_from_iter(tp.iter()), |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)? as u64))
        })
        .map_err(|e| e.to_string())?;
    for r in trows {
        let (cat, calls) = r.map_err(|e| e.to_string())?;
        match cat.as_str() {
            "read" => sums.file_reads += calls,
            "edit" => sums.file_edits += calls,
            "command" => sums.commands_run += calls,
            "subagent" => sums.subagent_calls += calls,
            "mcp" => sums.mcp_calls += calls,
            "plan" => sums.plan_mode_uses += calls,
            _ => {}
        }
    }

    // Per-session in-window aggregation -> GUARANTEES
    // `short_sessions + long_sessions == sessions == main_sessions + child_sessions`
    // AND exact in-window session-level medians!
    {
        let mut ssql = String::from(
            "SELECT b.file_key,
                    COALESCE(SUM(b.turns), 0),
                    COALESCE(SUM(b.prompts), 0),
                    COALESCE(SUM(b.tool_calls), 0),
                    COALESCE(SUM(b.input_tokens + b.output_tokens + b.thinking_tokens + b.cache_read_tokens + b.cache_write_tokens), 0),
                    COALESCE(SUM(b.active_duration_ms), 0),
                    MAX(CASE WHEN COALESCE(ps.parent_session_id, '') != '' THEN 1 ELSE 0 END)
             FROM file_activity_buckets b
             LEFT JOIN profile_sessions ps ON ps.file_key = b.file_key
             WHERE b.day >= ?1 AND b.day <= ?2",
        );
        let mut sp: Vec<rusqlite::types::Value> = vec![
            start_day.to_string().into(),
            end_day.to_string().into(),
        ];
        if let Some(a) = agent_filter {
            sp.push(a.to_string().into());
            ssql.push_str(&format!(" AND b.agent_id = ?{}", sp.len()));
        }
        push_project_filter_sql(&mut ssql, &mut sp, project_filter, "b.project");
        push_model_filter_sql(&mut ssql, &mut sp, model_filter, "b.model");
        ssql.push_str(" GROUP BY b.file_key");

        let mut sstmt = conn.prepare(&ssql).map_err(|e| e.to_string())?;
        let mut turns_vec = Vec::new();
        let mut prompts_vec = Vec::new();
        let mut tools_vec = Vec::new();
        let mut tokens_vec = Vec::new();
        let mut dur_vec = Vec::new();

        for r in sstmt
            .query_map(rusqlite::params_from_iter(sp.iter()), |row| {
                Ok((
                    row.get::<_, i64>(1)? as u64,
                    row.get::<_, i64>(2)? as u64,
                    row.get::<_, i64>(3)? as u64,
                    row.get::<_, i64>(4)? as u64,
                    row.get::<_, i64>(5)? as u64,
                    row.get::<_, i64>(6)? > 0,
                ))
            })
            .map_err(|e| e.to_string())?
        {
            let (tu, pr, tc, tok, dur, is_child) = r.map_err(|e| e.to_string())?;
            if is_child {
                sums.child_sessions += 1;
            } else {
                sums.main_sessions += 1;
            }
            if tu <= 14 {
                sums.short_sessions += 1;
            } else {
                sums.long_sessions += 1;
            }
            turns_vec.push(tu as f64);
            prompts_vec.push(pr as f64);
            tools_vec.push(tc as f64);
            tokens_vec.push(tok as f64);
            dur_vec.push(dur as f64);
        }
        sums.median_turns = compute_median(&mut turns_vec);
        sums.median_prompts = compute_median(&mut prompts_vec);
        sums.median_tools = compute_median(&mut tools_vec);
        sums.median_tokens = compute_median(&mut tokens_vec);
        sums.median_active_duration_ms = compute_median(&mut dur_vec);
    }

    // Active spans -> TRUE project switch count (A->B->A->B->A = 4) & sweep-line concurrent agents.
    // Now strictly filtered by `agent_id`, `project`, AND `model`!
    let mut spans_sql = String::from(
        "SELECT agent_id, start_ms, end_ms, project
         FROM file_active_spans
         WHERE end_ms >= ?1 AND start_ms <= ?2",
    );
    let mut spp: Vec<rusqlite::types::Value> = vec![start_ms.into(), end_ms.into()];
    if let Some(a) = agent_filter {
        spp.push(a.to_string().into());
        spans_sql.push_str(&format!(" AND agent_id = ?{}", spp.len()));
    }
    push_project_filter_sql(&mut spans_sql, &mut spp, project_filter, "project");
    push_model_filter_sql(&mut spans_sql, &mut spp, model_filter, "model");
    spans_sql.push_str(" ORDER BY start_ms ASC, end_ms ASC");

    let mut sp_stmt = conn.prepare(&spans_sql).map_err(|e| e.to_string())?;
    let span_rows = sp_stmt
        .query_map(rusqlite::params_from_iter(spp.iter()), |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, i64>(2)?,
                r.get::<_, String>(3)?,
            ))
        })
        .map_err(|e| e.to_string())?;

    let mut last_project: Option<String> = None;
    let mut sweep_events: Vec<(i64, i32, String)> = Vec::new();
    for row in span_rows {
        let (agent, s_ms, e_ms, proj) = row.map_err(|e| e.to_string())?;
        let cs = s_ms.max(start_ms);
        let ce = e_ms.min(end_ms).max(cs);
        if !proj.is_empty() {
            if let Some(ref prev) = last_project {
                if prev != &proj {
                    sums.project_switches = sums.project_switches.saturating_add(1);
                }
            }
            last_project = Some(proj);
        }
        if ce > cs {
            sweep_events.push((cs, 1, agent.clone()));
            sweep_events.push((ce, -1, agent));
        }
    }
    sweep_events.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    let mut active_by_agent: HashMap<String, i32> = HashMap::new();
    let mut prev_ts: Option<i64> = None;
    let mut overlap_ms: i64 = 0;
    for (ts, delta, agent) in sweep_events {
        let distinct_active = active_by_agent.values().filter(|&&c| c > 0).count() as u64;
        if let Some(pts) = prev_ts {
            if ts > pts && distinct_active >= 2 {
                overlap_ms += ts - pts;
            }
        }
        let e = active_by_agent.entry(agent).or_insert(0);
        *e += delta;
        let now_active = active_by_agent.values().filter(|&&c| c > 0).count() as u64;
        if now_active > sums.max_concurrent_agents {
            sums.max_concurrent_agents = now_active;
        }
        prev_ts = Some(ts);
    }
    sums.concurrent_agent_minutes = overlap_ms as f64 / 60_000.0;
    Ok(sums)
}

fn m_u64(val: u64, cred: MetricCredibility, has_data: bool, supported: bool) -> AnnotatedMetric<u64> {
    if !has_data {
        AnnotatedMetric::missing(cred, "当前范围暂无已索引记录")
    } else if !supported {
        AnnotatedMetric::unsupported("该平台日志未包含此项数据")
    } else if val == 0 {
        AnnotatedMetric::zero(0, cred)
    } else {
        AnnotatedMetric::ok(val, cred)
    }
}

/// Preserves raw `f64` precision so rounding happens exactly once at display time.
fn m_f64(val: f64, cred: MetricCredibility, has_data: bool, supported: bool) -> AnnotatedMetric<f64> {
    if !has_data {
        AnnotatedMetric::missing(cred, "当前范围暂无已索引记录")
    } else if !supported {
        AnnotatedMetric::unsupported("该平台日志未包含此项数据")
    } else if val == 0.0 {
        AnnotatedMetric::zero(0.0, cred)
    } else {
        AnnotatedMetric::ok(val, cred)
    }
}

fn m_opt_f64(val: Option<f64>, cred: MetricCredibility, has_data: bool) -> AnnotatedMetric<f64> {
    match val {
        _ if !has_data => AnnotatedMetric::missing(cred, "当前范围暂无已索引记录"),
        None => AnnotatedMetric::missing(cred, "样本不足"),
        Some(v) if v == 0.0 => AnnotatedMetric::zero(0.0, cred),
        Some(v) => AnnotatedMetric::ok(v, cred),
    }
}

/// Clamps succeeded + errors <= calls so orphan/duplicate tool results never overflow
/// total calls, distort outcome coverage, or pollute error rates.
fn normalize_tool_outcomes(calls: u64, succeeded: u64, errors: u64) -> (u64, u64, u64, u64, f64, Option<f64>) {
    if calls == 0 {
        return (0, 0, 0, 0, 0.0, None);
    }
    let eff_errors = errors.min(calls);
    let eff_succeeded = succeeded.min(calls.saturating_sub(eff_errors));
    let eff_known = eff_succeeded.saturating_add(eff_errors);
    let eff_unknown = calls.saturating_sub(eff_known);
    let cov_pct = (eff_known as f64 / calls as f64) * 100.0;
    let err_rate = if eff_known > 0 {
        Some((eff_errors as f64 / eff_known as f64) * 100.0)
    } else {
        None
    };
    (eff_succeeded, eff_errors, eff_unknown, eff_known, cov_pct, err_rate)
}

pub fn query_profiling_index(
    conn: &Connection,
    db_path: &Path,
    req: &ProfilingQueryRequest,
    is_indexing: bool,
    is_paused: bool,
    authorized: bool,
    priority_agent: Option<String>,
    last_error: Option<String>,
) -> Result<ProfilingQueryResponse, String> {
    let started = Instant::now();
    let range_days = normalize_range_days(req.range_days);
    let agent_filter = normalize_agent_filter(&req.agent_id);
    let project_filter = normalize_project_filter(req.project.as_deref());
    let model_filter = req
        .model
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "all")
        .map(str::to_string);

    let today = Local::now().date_naive();
    let outer_start_date = today - ChronoDuration::days(i64::from(range_days) - 1);
    let prev_end_date = outer_start_date - ChronoDuration::days(1);
    let prev_start_date = prev_end_date - ChronoDuration::days(i64::from(range_days) - 1);

    let outer_start_day = local_day_str(outer_start_date);
    let outer_end_day = local_day_str(today);
    let prev_start_day = local_day_str(prev_start_date);
    let prev_end_day = local_day_str(prev_end_date);

    let (start_date, end_date, is_drilldown) = match (
        parse_day_override(req.start_day.as_deref()),
        parse_day_override(req.end_day.as_deref()),
    ) {
        (Some(s), Some(e)) if s <= e => (s, e, true),
        (Some(s), None) => (s, s, true),
        _ => (outer_start_date, today, false),
    };
    let start_day = local_day_str(start_date);
    let end_day = local_day_str(end_date);
    let start_ms = day_start_ms(start_date);
    let end_ms = day_end_ms(end_date);

    let cur_sums = query_window_sums(
        conn,
        agent_filter.as_deref(),
        project_filter.as_deref(),
        model_filter.as_deref(),
        &start_day,
        &end_day,
        start_ms,
        end_ms,
    )?;
    let growth_cur_sums = if is_drilldown {
        query_window_sums(
            conn,
            agent_filter.as_deref(),
            project_filter.as_deref(),
            model_filter.as_deref(),
            &outer_start_day,
            &outer_end_day,
            day_start_ms(outer_start_date),
            day_end_ms(today),
        )?
    } else {
        WindowSums::default()
    };
    let g_cur = if is_drilldown { &growth_cur_sums } else { &cur_sums };
    let prev_sums = query_window_sums(
        conn,
        agent_filter.as_deref(),
        project_filter.as_deref(),
        model_filter.as_deref(),
        &prev_start_day,
        &prev_end_day,
        day_start_ms(prev_start_date),
        day_end_ms(prev_end_date),
    )?;

    let status = build_index_status(
        conn,
        db_path,
        is_indexing,
        is_paused,
        authorized,
        priority_agent,
        last_error,
    )?;

    // By Model (with explicit pricing status, source, and vendor-specific cache multipliers)
    let mut unpriced_models: Vec<String> = Vec::new();
    let by_model: Vec<ModelSlice> = {
        let mut sql = String::from(
            "SELECT model,
                    COALESCE(SUM(input_tokens + output_tokens + thinking_tokens + cache_read_tokens + cache_write_tokens), 0),
                    COALESCE(SUM(estimated_usd), 0.0),
                    COALESCE(SUM(turns), 0)
             FROM file_activity_buckets
             WHERE day >= ?1 AND day <= ?2 AND model != '' AND model != 'unknown'",
        );
        let mut p: Vec<rusqlite::types::Value> = vec![start_day.clone().into(), end_day.clone().into()];
        if let Some(ref a) = agent_filter {
            p.push(a.clone().into());
            sql.push_str(&format!(" AND agent_id = ?{}", p.len()));
        }
        push_project_filter_sql(&mut sql, &mut p, project_filter.as_deref(), "project");
        push_model_filter_sql(&mut sql, &mut p, model_filter.as_deref(), "model");
        sql.push_str(" GROUP BY model ORDER BY 2 DESC, 4 DESC");
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let mut raw = Vec::new();
        for r in stmt
            .query_map(rusqlite::params_from_iter(p.iter()), |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, i64>(1)? as u64,
                    row.get::<_, f64>(2)?,
                    row.get::<_, i64>(3)? as u64,
                ))
            })
            .map_err(|e| e.to_string())?
        {
            raw.push(r.map_err(|e| e.to_string())?);
        }
        let denom = raw.iter().map(|x| x.1).sum::<u64>().max(1) as f64;
        raw.into_iter()
            .map(|(model, tokens, estimated_usd, turns)| {
                let pr = resolve_model_pricing(&model, None);
                if pr.status == PricingStatus::Unpriced && tokens > 0 {
                    unpriced_models.push(model.clone());
                }
                ModelSlice {
                    model,
                    tokens,
                    estimated_usd,
                    turns,
                    share_pct: (tokens as f64 / denom) * 100.0,
                    pricing_status: pr.status,
                    pricing_source: pr.source.map(str::to_string),
                    cache_read_multiplier: pr.cache_read_multiplier,
                    cache_write_multiplier: pr.cache_write_multiplier,
                }
            })
            .collect()
    };

    let has_data = cur_sums.sessions > 0;
    let total_tokens = cur_sums
        .input_tokens
        .saturating_add(cur_sums.output_tokens)
        .saturating_add(cur_sums.thinking_tokens)
        .saturating_add(cur_sums.cache_read_tokens)
        .saturating_add(cur_sums.cache_write_tokens);
    let has_tokens = total_tokens > 0;
    let has_behavior = cur_sums.tool_calls > 0 || cur_sums.prompts > 0;
    let data_fidelity = if has_tokens && has_behavior {
        DataFidelity::TokensAndBehavior
    } else if has_tokens {
        DataFidelity::TokensBackfill
    } else if has_data {
        DataFidelity::SessionsOnly
    } else {
        DataFidelity::Empty
    };

    let prompt_tokens = cur_sums
        .input_tokens
        .saturating_add(cur_sums.cache_read_tokens)
        .saturating_add(cur_sums.cache_write_tokens);
    let cache_hit_pct = if prompt_tokens > 0 {
        (cur_sums.cache_read_tokens as f64 / prompt_tokens as f64) * 100.0
    } else {
        0.0
    };
    let (tool_succ, tool_err, tool_unk, tool_known, tool_outcome_cov_pct, tool_err_rate_opt) =
        normalize_tool_outcomes(cur_sums.tool_calls, cur_sums.tool_succeeded, cur_sums.tool_errors);
    let avg_tools_per_prompt = if cur_sums.prompts > 0 {
        cur_sums.tool_calls as f64 / cur_sums.prompts as f64
    } else {
        0.0
    };
    let avg_prompts_per_session = if cur_sums.sessions > 0 {
        cur_sums.prompts as f64 / cur_sums.sessions as f64
    } else {
        0.0
    };

    // Pricing coverage (always surface coverage note whenever ANY unpriced tokens exist — no 20% cutoff!)
    let covered_tokens = cur_sums.priced_tokens.saturating_add(cur_sums.free_tokens);
    let pricing_coverage_pct = if total_tokens > 0 {
        (covered_tokens as f64 / total_tokens as f64) * 100.0
    } else {
        0.0
    };
    let estimated_usd_metric = if !has_data {
        AnnotatedMetric::missing(MetricCredibility::Estimated, "当前范围暂无已索引记录")
    } else if !has_tokens {
        AnnotatedMetric::unsupported("该平台日志未包含 Token 用量")
    } else if covered_tokens == 0 && cur_sums.unpriced_tokens > 0 {
        AnnotatedMetric::missing(
            MetricCredibility::Estimated,
            format!("所选范围 {} 个模型均暂无参考定价", unpriced_models.len().max(1)),
        )
    } else if cur_sums.unpriced_tokens > 0 {
        let note = format!(
            "已计价部分参考金额（覆盖 {:.1}% 用量；{} 个模型暂无定价）",
            pricing_coverage_pct,
            unpriced_models.len()
        );
        if cur_sums.estimated_usd == 0.0 {
            AnnotatedMetric::zero_with_note(0.0, MetricCredibility::Estimated, note)
        } else {
            AnnotatedMetric::ok_with_note(cur_sums.estimated_usd, MetricCredibility::Estimated, note)
        }
    } else if cur_sums.estimated_usd == 0.0 {
        AnnotatedMetric::zero(0.0, MetricCredibility::Estimated)
    } else {
        AnnotatedMetric::ok(cur_sums.estimated_usd, MetricCredibility::Estimated)
    };

    let cache_savings_metric = if !has_data {
        AnnotatedMetric::missing(MetricCredibility::Estimated, "当前范围暂无已索引记录")
    } else if !has_tokens {
        AnnotatedMetric::unsupported("该平台日志未包含 Token 用量")
    } else if covered_tokens == 0 && cur_sums.unpriced_tokens > 0 {
        AnnotatedMetric::missing(MetricCredibility::Estimated, "当前范围模型暂无参考定价，无法估算缓存读取折扣")
    } else if cur_sums.unpriced_tokens > 0 {
        let note = format!(
            "缓存读取折扣估算（仅含已计价部分，覆盖 {:.1}% 用量；未计入 5m 缓存写入附加费）",
            pricing_coverage_pct
        );
        if cur_sums.cache_savings_usd == 0.0 {
            AnnotatedMetric::zero_with_note(0.0, MetricCredibility::Estimated, note)
        } else {
            AnnotatedMetric::ok_with_note(cur_sums.cache_savings_usd, MetricCredibility::Estimated, note)
        }
    } else {
        let note = "缓存读取折扣估算（不含 5m 缓存写入附加费；写入默认按 1.25x 假设）";
        if cur_sums.cache_savings_usd == 0.0 {
            AnnotatedMetric::zero_with_note(0.0, MetricCredibility::Estimated, note)
        } else {
            AnnotatedMetric::ok_with_note(cur_sums.cache_savings_usd, MetricCredibility::Estimated, note)
        }
    };

    let tool_err_rate_metric = if !has_data {
        AnnotatedMetric::missing(MetricCredibility::Computed, "当前范围暂无已索引记录")
    } else if cur_sums.tool_calls == 0 {
        AnnotatedMetric::unsupported("当前范围无工具调用记录")
    } else if tool_known == 0 {
        AnnotatedMetric::unsupported("该平台日志未记录工具返回状态")
    } else {
        let rate = tool_err_rate_opt.unwrap_or(0.0);
        if rate == 0.0 {
            AnnotatedMetric::zero(0.0, MetricCredibility::Computed)
        } else {
            AnnotatedMetric::ok(rate, MetricCredibility::Computed)
        }
    };

    let project_attribution_coverage_pct = if total_tokens > 0 {
        ((total_tokens.saturating_sub(cur_sums.unassigned_project_tokens)) as f64
            / total_tokens as f64)
            * 100.0
    } else if cur_sums.sessions > 0 {
        ((cur_sums.sessions.saturating_sub(cur_sums.unassigned_project_sessions)) as f64
            / cur_sums.sessions as f64)
            * 100.0
    } else {
        0.0
    };

    let current = WindowAggregates {
        active_days: m_u64(cur_sums.active_days, MetricCredibility::Measured, has_data, true),
        sessions: m_u64(cur_sums.sessions, MetricCredibility::Measured, has_data, true),
        main_sessions: m_u64(cur_sums.main_sessions, MetricCredibility::Measured, has_data, true),
        child_sessions: m_u64(cur_sums.child_sessions, MetricCredibility::Measured, has_data, true),
        prompts: m_u64(cur_sums.prompts, MetricCredibility::Measured, has_data, true),
        turns: m_u64(cur_sums.turns, MetricCredibility::Measured, has_data, true),
        total_tokens: m_u64(total_tokens, MetricCredibility::Measured, has_data, has_tokens),
        input_tokens: m_u64(cur_sums.input_tokens, MetricCredibility::Measured, has_data, has_tokens),
        output_tokens: m_u64(cur_sums.output_tokens, MetricCredibility::Measured, has_data, has_tokens),
        thinking_tokens: m_u64(cur_sums.thinking_tokens, MetricCredibility::Measured, has_data, has_tokens),
        cache_read_tokens: m_u64(cur_sums.cache_read_tokens, MetricCredibility::Measured, has_data, has_tokens),
        cache_write_tokens: m_u64(cur_sums.cache_write_tokens, MetricCredibility::Measured, has_data, has_tokens),
        cache_hit_pct: m_f64(cache_hit_pct, MetricCredibility::Computed, has_data, has_tokens),
        estimated_usd: estimated_usd_metric,
        cache_savings_usd: cache_savings_metric,
        priced_tokens: m_u64(cur_sums.priced_tokens, MetricCredibility::Computed, has_data, has_tokens),
        unpriced_tokens: m_u64(cur_sums.unpriced_tokens, MetricCredibility::Computed, has_data, has_tokens),
        free_tokens: m_u64(cur_sums.free_tokens, MetricCredibility::Computed, has_data, has_tokens),
        pricing_coverage_pct: m_f64(pricing_coverage_pct, MetricCredibility::Computed, has_data, has_tokens),
        unpriced_model_count: unpriced_models.len() as u64,
        unpriced_models,
        tool_calls: m_u64(cur_sums.tool_calls, MetricCredibility::Measured, has_data, has_behavior || !has_data),
        tool_succeeded: m_u64(tool_succ, MetricCredibility::Measured, has_data, has_behavior || !has_data),
        tool_errors: m_u64(tool_err, MetricCredibility::Measured, has_data, has_behavior || !has_data),
        tool_unknown: m_u64(tool_unk, MetricCredibility::Measured, has_data, has_behavior || !has_data),
        orphan_tool_results: cur_sums.orphan_tool_results,
        tool_outcome_coverage_pct: m_f64(tool_outcome_cov_pct, MetricCredibility::Computed, has_data, cur_sums.tool_calls > 0),
        tool_error_rate_pct: tool_err_rate_metric,
        avg_tool_calls_per_prompt: m_f64(avg_tools_per_prompt, MetricCredibility::Computed, has_data, cur_sums.prompts > 0),
        avg_prompts_per_session: m_f64(avg_prompts_per_session, MetricCredibility::Computed, has_data, has_data),
        median_turns_per_session: m_opt_f64(cur_sums.median_turns, MetricCredibility::Computed, has_data),
        median_prompts_per_session: m_opt_f64(cur_sums.median_prompts, MetricCredibility::Computed, has_data),
        median_tools_per_session: m_opt_f64(cur_sums.median_tools, MetricCredibility::Computed, has_data),
        median_tokens_per_session: m_opt_f64(cur_sums.median_tokens, MetricCredibility::Computed, has_data),
        median_active_duration_ms: m_opt_f64(cur_sums.median_active_duration_ms, MetricCredibility::Estimated, has_data),
        file_reads: m_u64(cur_sums.file_reads, MetricCredibility::Measured, has_data, has_behavior),
        file_edits: m_u64(cur_sums.file_edits, MetricCredibility::Measured, has_data, has_behavior),
        commands_run: m_u64(cur_sums.commands_run, MetricCredibility::Measured, has_data, has_behavior),
        tests_run: m_u64(cur_sums.tests_run, MetricCredibility::Computed, has_data, has_behavior),
        docs_written: m_u64(cur_sums.docs_written, MetricCredibility::Computed, has_data, has_behavior),
        subagent_calls: m_u64(cur_sums.subagent_calls, MetricCredibility::Measured, has_data, has_behavior),
        mcp_calls: m_u64(cur_sums.mcp_calls, MetricCredibility::Measured, has_data, has_behavior),
        plan_mode_uses: m_u64(cur_sums.plan_mode_uses, MetricCredibility::Measured, has_data, has_behavior),
        user_aborts: m_u64(cur_sums.user_aborts, MetricCredibility::Measured, has_data, has_behavior),
        compaction_count: m_u64(cur_sums.compaction_count, MetricCredibility::Measured, has_data, has_behavior),
        active_duration_ms: m_u64(cur_sums.active_duration_ms, MetricCredibility::Estimated, has_data, true),
        distinct_projects: m_u64(cur_sums.distinct_projects, MetricCredibility::Measured, has_data, true),
        unassigned_project_tokens: cur_sums.unassigned_project_tokens,
        unassigned_project_sessions: cur_sums.unassigned_project_sessions,
        project_attribution_coverage_pct,
        project_switches: m_u64(cur_sums.project_switches, MetricCredibility::Computed, has_data, true),
        max_concurrent_agents: m_u64(cur_sums.max_concurrent_agents, MetricCredibility::Estimated, has_data, true),
        concurrent_agent_minutes: m_f64(cur_sums.concurrent_agent_minutes, MetricCredibility::Estimated, has_data, true),
        short_sessions: m_u64(cur_sums.short_sessions, MetricCredibility::Computed, has_data, true),
        long_sessions: m_u64(cur_sums.long_sessions, MetricCredibility::Computed, has_data, true),
    };

    // History coverage + gap split (previous_missing_days <= range_days vs current_leading_empty_days)
    // + pause window overlap detection.
    let earliest_record_ms: Option<i64> = if let Some(ref a) = agent_filter {
        conn.query_row(
            "SELECT MIN(started_at_ms) FROM profile_sessions WHERE agent_id = ?1 AND started_at_ms IS NOT NULL",
            [a],
            |r| r.get(0),
        )
        .unwrap_or(None)
    } else {
        conn.query_row(
            "SELECT MIN(started_at_ms) FROM profile_sessions WHERE started_at_ms IS NOT NULL",
            [],
            |r| r.get(0),
        )
        .unwrap_or(None)
    };

    let prev_total_tokens = prev_sums
        .input_tokens
        .saturating_add(prev_sums.output_tokens)
        .saturating_add(prev_sums.thinking_tokens)
        .saturating_add(prev_sums.cache_read_tokens)
        .saturating_add(prev_sums.cache_write_tokens);
    let prev_start_ms_bound = day_start_ms(prev_start_date);
    let prev_end_ms_bound = day_end_ms(prev_end_date);
    let pause_windows = load_pause_windows(conn).unwrap_or_default();
    let has_pause_gap_in_previous = pause_windows.iter().any(|w| {
        let w_end = w.resumed_at_ms.unwrap_or(i64::MAX);
        w.paused_from_ms <= prev_end_ms_bound && w_end >= prev_start_ms_bound
    });

    let (prev_covered, prev_gap_days, prev_missing_days, cur_leading_empty_days, prev_note) =
        match earliest_record_ms {
            None => (
                false,
                range_days,
                range_days,
                range_days,
                Some("尚无足够历史记录，无法进行上周期环比。".to_string()),
            ),
            Some(earliest_ms) => {
                let earliest_date = chrono::DateTime::from_timestamp_millis(earliest_ms)
                    .map(|dt| dt.with_timezone(&Local).date_naive())
                    .unwrap_or(today);
                if is_indexing || status.partial_files > 0 || status.deferred_files > 0 {
                    (
                        false,
                        0,
                        0,
                        0,
                        Some("索引仍在完善中，上周期数据尚未完全核验，暂不输出确定性增长结论。".to_string()),
                    )
                } else if has_pause_gap_in_previous {
                    (
                        false,
                        0,
                        0,
                        0,
                        Some("上一周期内存在用户主动暂停统计的时间段，为避免误导暂不输出确定性增长结论。".to_string()),
                    )
                } else if earliest_ms > prev_start_ms_bound {
                    let gap = (earliest_date - prev_start_date).num_days().max(1) as u32;
                    let prev_miss = gap.min(range_days);
                    let cur_lead = (earliest_date - outer_start_date).num_days().max(0).min(i64::from(range_days)) as u32;
                    let msg = if cur_lead > 0 {
                        format!(
                            "最早记录为 {}。上一周期（{} 至 {}）共 {} 天无可见记录，当前周期前 {} 天也无可见记录，暂不输出确定性增长结论。",
                            local_day_str(earliest_date),
                            prev_start_day,
                            prev_end_day,
                            prev_miss,
                            cur_lead
                        )
                    } else {
                        format!(
                            "最早记录为 {}，上一周期（{} 至 {}）尚缺 {} 天历史数据，暂不输出确定性增长结论。",
                            local_day_str(earliest_date),
                            prev_start_day,
                            prev_end_day,
                            prev_miss
                        )
                    };
                    (false, gap, prev_miss, cur_lead, Some(msg))
                } else if prev_sums.sessions == 0 {
                    (
                        false,
                        0,
                        range_days,
                        0,
                        Some("上一周期内无已索引活跃会话，暂不输出确定性增长百分比。".to_string()),
                    )
                } else {
                    (true, 0, 0, 0, None)
                }
            }
        };

    let g_total_tokens = g_cur
        .input_tokens
        .saturating_add(g_cur.output_tokens)
        .saturating_add(g_cur.thinking_tokens)
        .saturating_add(g_cur.cache_read_tokens)
        .saturating_add(g_cur.cache_write_tokens);
    let g_avg_tools = if g_cur.prompts > 0 {
        g_cur.tool_calls as f64 / g_cur.prompts as f64
    } else {
        0.0
    };
    let (_, _, _, g_known_tools, _, g_err_rate_opt) =
        normalize_tool_outcomes(g_cur.tool_calls, g_cur.tool_succeeded, g_cur.tool_errors);
    let prev_avg_tools = if prev_sums.prompts > 0 {
        prev_sums.tool_calls as f64 / prev_sums.prompts as f64
    } else {
        0.0
    };
    let (_, _, _, prev_known_tools, _, prev_err_rate_opt) =
        normalize_tool_outcomes(prev_sums.tool_calls, prev_sums.tool_succeeded, prev_sums.tool_errors);
    let growth = GrowthComparison {
        previous_window_days: range_days,
        previous_window_start_day: prev_start_day.clone(),
        previous_window_end_day: prev_end_day.clone(),
        previous_window_covered: prev_covered,
        previous_coverage_gap_days: prev_gap_days,
        previous_missing_days: prev_missing_days,
        current_leading_empty_days: cur_leading_empty_days,
        has_pause_gap_in_previous,
        previous_coverage_note: prev_note,
        active_days: compute_delta(Some(g_cur.active_days as f64), Some(prev_sums.active_days as f64), prev_covered),
        sessions: compute_delta(Some(g_cur.sessions as f64), Some(prev_sums.sessions as f64), prev_covered),
        total_tokens: compute_delta(Some(g_total_tokens as f64), Some(prev_total_tokens as f64), prev_covered && g_total_tokens > 0),
        avg_tool_calls_per_prompt: compute_delta(Some(g_avg_tools), Some(prev_avg_tools), prev_covered && g_cur.prompts > 0),
        tool_error_rate_pct: compute_delta(
            g_err_rate_opt,
            prev_err_rate_opt,
            prev_covered && g_known_tools > 0 && prev_known_tools > 0,
        ),
        subagent_calls: compute_delta(Some(g_cur.subagent_calls as f64), Some(prev_sums.subagent_calls as f64), prev_covered),
        distinct_projects: compute_delta(Some(g_cur.distinct_projects as f64), Some(prev_sums.distinct_projects as f64), prev_covered),
    };

    // Daily series (for outer range_days) & 90-day calendar
    let cal_start = today - ChronoDuration::days(89);
    let cal_start_day = local_day_str(cal_start);
    let mut daily_map: BTreeMap<String, DailyPoint> = BTreeMap::new();
    {
        let mut dsql = String::from(
            "SELECT day, COUNT(DISTINCT file_key),
                    COALESCE(SUM(prompts), 0), COALESCE(SUM(turns), 0),
                    COALESCE(SUM(tool_calls), 0), COALESCE(SUM(tool_errors), 0),
                    COALESCE(SUM(active_duration_ms), 0),
                    COALESCE(SUM(input_tokens), 0), COALESCE(SUM(output_tokens), 0),
                    COALESCE(SUM(thinking_tokens), 0), COALESCE(SUM(cache_read_tokens), 0),
                    COALESCE(SUM(cache_write_tokens), 0),
                    COALESCE(SUM(estimated_usd), 0.0), COALESCE(SUM(cache_savings_usd), 0.0)
             FROM file_activity_buckets
             WHERE day >= ?1 AND day <= ?2",
        );
        let earliest_needed = if cal_start_day < prev_start_day {
            cal_start_day.clone()
        } else {
            prev_start_day.clone()
        };
        let earliest_needed = if earliest_needed < outer_start_day {
            earliest_needed
        } else {
            outer_start_day.clone()
        };
        let mut dp: Vec<rusqlite::types::Value> = vec![earliest_needed.into(), outer_end_day.clone().into()];
        if let Some(ref a) = agent_filter {
            dp.push(a.clone().into());
            dsql.push_str(&format!(" AND agent_id = ?{}", dp.len()));
        }
        push_project_filter_sql(&mut dsql, &mut dp, project_filter.as_deref(), "project");
        push_model_filter_sql(&mut dsql, &mut dp, model_filter.as_deref(), "model");
        dsql.push_str(" GROUP BY day");
        let mut dstmt = conn.prepare(&dsql).map_err(|e| e.to_string())?;
        let drows = dstmt
            .query_map(rusqlite::params_from_iter(dp.iter()), |r| {
                let inp = r.get::<_, i64>(7)? as u64;
                let out_t = r.get::<_, i64>(8)? as u64;
                let th = r.get::<_, i64>(9)? as u64;
                let cr = r.get::<_, i64>(10)? as u64;
                let cw = r.get::<_, i64>(11)? as u64;
                Ok(DailyPoint {
                    day: r.get(0)?,
                    sessions: r.get::<_, i64>(1)? as u64,
                    prompts: r.get::<_, i64>(2)? as u64,
                    turns: r.get::<_, i64>(3)? as u64,
                    tool_calls: r.get::<_, i64>(4)? as u64,
                    tool_errors: r.get::<_, i64>(5)? as u64,
                    active_duration_ms: r.get::<_, i64>(6)? as u64,
                    input_tokens: inp,
                    output_tokens: out_t,
                    thinking_tokens: th,
                    cache_read_tokens: cr,
                    cache_write_tokens: cw,
                    total_tokens: inp + out_t + th + cr + cw,
                    estimated_usd: r.get(12)?,
                    cache_savings_usd: r.get(13)?,
                })
            })
            .map_err(|e| e.to_string())?;
        for r in drows {
            let pt = r.map_err(|e| e.to_string())?;
            daily_map.insert(pt.day.clone(), pt);
        }
    }

    let zero_day = |day: String| DailyPoint {
        day,
        sessions: 0,
        prompts: 0,
        turns: 0,
        tool_calls: 0,
        tool_errors: 0,
        active_duration_ms: 0,
        input_tokens: 0,
        output_tokens: 0,
        thinking_tokens: 0,
        cache_read_tokens: 0,
        cache_write_tokens: 0,
        total_tokens: 0,
        estimated_usd: 0.0,
        cache_savings_usd: 0.0,
    };

    let daily_series: Vec<DailyPoint> = (0..range_days)
        .map(|i| {
            let d = local_day_str(outer_start_date + ChronoDuration::days(i64::from(i)));
            daily_map.get(&d).cloned().unwrap_or_else(|| zero_day(d))
        })
        .collect();

    let previous_daily_series: Vec<DailyPoint> = (0..range_days)
        .map(|i| {
            let d = local_day_str(prev_start_date + ChronoDuration::days(i64::from(i)));
            daily_map.get(&d).cloned().unwrap_or_else(|| zero_day(d))
        })
        .collect();

    let calendar_90d: Vec<DailyPoint> = (0..90u32)
        .map(|i| {
            let d = local_day_str(cal_start + ChronoDuration::days(i64::from(i)));
            daily_map.get(&d).cloned().unwrap_or_else(|| zero_day(d))
        })
        .collect();

    let mut longest_streak = 0u64;
    let mut run = 0u64;
    for pt in &calendar_90d {
        if pt.sessions > 0 {
            run += 1;
            longest_streak = longest_streak.max(run);
        } else {
            run = 0;
        }
    }
    let mut current_streak = 0u64;
    for (idx, pt) in calendar_90d.iter().rev().enumerate() {
        if pt.sessions > 0 {
            current_streak += 1;
        } else if idx > 0 {
            break;
        }
    }

    // 24x7 matrix + strictly additive weekday/weekend prompt & turn totals
    let mut mat_map: HashMap<(u8, u8), (u64, u64, u64, u64)> = HashMap::new();
    let mut weekday_prompts = 0u64;
    let mut weekend_prompts = 0u64;
    let mut weekday_turns = 0u64;
    let mut weekend_turns = 0u64;
    {
        let mut hsql = String::from(
            "SELECT weekday, hour,
                    COALESCE(SUM(input_tokens + output_tokens + thinking_tokens + cache_read_tokens + cache_write_tokens), 0),
                    COALESCE(SUM(prompts), 0),
                    COALESCE(SUM(turns), 0),
                    COALESCE(SUM(active_duration_ms), 0)
             FROM file_activity_buckets
             WHERE day >= ?1 AND day <= ?2",
        );
        let mut hp: Vec<rusqlite::types::Value> = vec![start_day.clone().into(), end_day.clone().into()];
        if let Some(ref a) = agent_filter {
            hp.push(a.clone().into());
            hsql.push_str(&format!(" AND agent_id = ?{}", hp.len()));
        }
        push_project_filter_sql(&mut hsql, &mut hp, project_filter.as_deref(), "project");
        push_model_filter_sql(&mut hsql, &mut hp, model_filter.as_deref(), "model");
        hsql.push_str(" GROUP BY weekday, hour");
        let mut hstmt = conn.prepare(&hsql).map_err(|e| e.to_string())?;
        let hrows = hstmt
            .query_map(rusqlite::params_from_iter(hp.iter()), |r| {
                Ok((
                    r.get::<_, i64>(0)? as u8,
                    r.get::<_, i64>(1)? as u8,
                    r.get::<_, i64>(2)? as u64,
                    r.get::<_, i64>(3)? as u64,
                    r.get::<_, i64>(4)? as u64,
                    r.get::<_, i64>(5)? as u64,
                ))
            })
            .map_err(|e| e.to_string())?;
        for r in hrows {
            let (wd, hr, tok, pr, tu, dur) = r.map_err(|e| e.to_string())?;
            mat_map.insert((wd, hr), (tok, pr, tu, dur));
            if wd >= 5 {
                weekend_prompts = weekend_prompts.saturating_add(pr);
                weekend_turns = weekend_turns.saturating_add(tu);
            } else {
                weekday_prompts = weekday_prompts.saturating_add(pr);
                weekday_turns = weekday_turns.saturating_add(tu);
            }
        }
    }
    let mut hour_weekday_matrix = Vec::with_capacity(168);
    for wd in 0..7u8 {
        for hr in 0..24u8 {
            let (tokens, prompts, turns, active_duration_ms) =
                mat_map.get(&(wd, hr)).copied().unwrap_or((0, 0, 0, 0));
            hour_weekday_matrix.push(HourWeekdayCell {
                weekday: wd,
                hour: hr,
                tokens,
                prompts,
                turns,
                active_duration_ms,
            });
        }
    }

    // Available projects & models (scoped to selected agent)
    let mut available_projects = Vec::new();
    let mut available_models = Vec::new();
    {
        let mut psql = String::from("SELECT DISTINCT project FROM file_activity_buckets WHERE project != ''");
        let mut pp: Vec<rusqlite::types::Value> = Vec::new();
        if let Some(ref a) = agent_filter {
            pp.push(a.clone().into());
            psql.push_str(&format!(" AND agent_id = ?{}", pp.len()));
        }
        psql.push_str(" ORDER BY project ASC");
        let mut stmt = conn.prepare(&psql).map_err(|e| e.to_string())?;
        for r in stmt
            .query_map(rusqlite::params_from_iter(pp.iter()), |row| row.get::<_, String>(0))
            .map_err(|e| e.to_string())?
        {
            available_projects.push(r.map_err(|e| e.to_string())?);
        }

        let mut msql = String::from("SELECT DISTINCT model FROM file_activity_buckets WHERE model != '' AND model != 'unknown'");
        let mut mp: Vec<rusqlite::types::Value> = Vec::new();
        if let Some(ref a) = agent_filter {
            mp.push(a.clone().into());
            msql.push_str(&format!(" AND agent_id = ?{}", mp.len()));
        }
        msql.push_str(" ORDER BY model ASC");
        let mut mstmt = conn.prepare(&msql).map_err(|e| e.to_string())?;
        for r in mstmt
            .query_map(rusqlite::params_from_iter(mp.iter()), |row| row.get::<_, String>(0))
            .map_err(|e| e.to_string())?
        {
            available_models.push(r.map_err(|e| e.to_string())?);
        }
    }

    // By Project + Project × Agent matrix (INCLUDES unassigned project bucket so 100% of tokens are visible!)
    let mut by_project: Vec<ProjectSlice>;
    let mut project_agent_matrix: Vec<ProjectAgentCell> = Vec::new();
    {
        let mut sql = String::from(
            "SELECT project, agent_id, COUNT(DISTINCT file_key),
                    COALESCE(SUM(prompts), 0),
                    COALESCE(SUM(input_tokens + output_tokens + thinking_tokens + cache_read_tokens + cache_write_tokens), 0),
                    COALESCE(SUM(estimated_usd), 0.0),
                    COALESCE(SUM(active_duration_ms), 0),
                    MAX(CASE project_trust
                        WHEN 'explicit' THEN 4
                        WHEN 'workspace_db' THEN 4
                        WHEN 'repo_root' THEN 3
                        WHEN 'inferred' THEN 2
                        ELSE 0 END),
                    MAX(project_trust)
             FROM file_activity_buckets
             WHERE day >= ?1 AND day <= ?2",
        );
        let mut p: Vec<rusqlite::types::Value> = vec![start_day.clone().into(), end_day.clone().into()];
        if let Some(ref a) = agent_filter {
            p.push(a.clone().into());
            sql.push_str(&format!(" AND agent_id = ?{}", p.len()));
        }
        push_project_filter_sql(&mut sql, &mut p, project_filter.as_deref(), "project");
        push_model_filter_sql(&mut sql, &mut p, model_filter.as_deref(), "model");
        sql.push_str(" GROUP BY project, agent_id");
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let mut pmap: HashMap<String, (u64, u64, u64, f64, u64, u8, String)> = HashMap::new();
        for r in stmt
            .query_map(rusqlite::params_from_iter(p.iter()), |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, i64>(2)? as u64,
                    row.get::<_, i64>(3)? as u64,
                    row.get::<_, i64>(4)? as u64,
                    row.get::<_, f64>(5)?,
                    row.get::<_, i64>(6)? as u64,
                    row.get::<_, i64>(7)? as u8,
                    row.get::<_, Option<String>>(8)?.unwrap_or_default(),
                ))
            })
            .map_err(|e| e.to_string())?
        {
            let (raw_project, agent_id, sessions, prompts, tokens, usd, dur, rank, trust_str) =
                r.map_err(|e| e.to_string())?;
            let is_unassigned = raw_project.is_empty();
            let proj_key = if is_unassigned {
                UNASSIGNED_PROJECT_KEY.to_string()
            } else {
                raw_project
            };
            project_agent_matrix.push(ProjectAgentCell {
                project: proj_key.clone(),
                agent_id,
                sessions,
                prompts,
                tokens,
                is_unassigned,
            });
            let e = pmap
                .entry(proj_key)
                .or_insert((0, 0, 0, 0.0, 0, 0, ProjectTrust::Unassigned.as_str().to_string()));
            e.0 += sessions;
            e.1 += prompts;
            e.2 += tokens;
            e.3 += usd;
            e.4 += dur;
            if rank >= e.5 {
                e.5 = rank;
                e.6 = trust_str;
            }
        }
        let tot_tok: u64 = pmap.values().map(|v| v.2).sum();
        let tot_sess: u64 = pmap.values().map(|v| v.0).sum();
        by_project = pmap
            .into_iter()
            .map(|(project, (sessions, prompts, tokens, estimated_usd, active_duration_ms, _, trust_str))| {
                let is_unassigned = project == UNASSIGNED_PROJECT_KEY;
                let pct = if tot_tok > 0 {
                    (tokens as f64 / tot_tok as f64) * 100.0
                } else {
                    (sessions as f64 / tot_sess.max(1) as f64) * 100.0
                };
                ProjectSlice {
                    project,
                    sessions,
                    prompts,
                    tokens,
                    estimated_usd,
                    active_duration_ms,
                    share_pct: pct,
                    is_unassigned,
                    project_trust: if is_unassigned {
                        ProjectTrust::Unassigned
                    } else {
                        ProjectTrust::from_db(&trust_str)
                    },
                }
            })
            .collect();
        by_project.sort_by(|a, b| {
            a.is_unassigned
                .cmp(&b.is_unassigned)
                .then_with(|| b.tokens.cmp(&a.tokens))
                .then_with(|| b.sessions.cmp(&a.sessions))
        });
    }

    // Tool category sums per agent from `file_tool_rollups` (EXACT same filters as top KPI cards!)
    let mut agent_tool_cats: HashMap<String, (u64, u64, u64)> = HashMap::new();
    {
        let mut tsql = String::from(
            "SELECT agent_id, tool_category, COALESCE(SUM(calls), 0)
             FROM file_tool_rollups
             WHERE day >= ?1 AND day <= ?2",
        );
        let mut tp: Vec<rusqlite::types::Value> = vec![start_day.clone().into(), end_day.clone().into()];
        if let Some(ref a) = agent_filter {
            tp.push(a.clone().into());
            tsql.push_str(&format!(" AND agent_id = ?{}", tp.len()));
        }
        push_project_filter_sql(&mut tsql, &mut tp, project_filter.as_deref(), "project");
        push_model_filter_sql(&mut tsql, &mut tp, model_filter.as_deref(), "model");
        tsql.push_str(" GROUP BY agent_id, tool_category");
        let mut stmt = conn.prepare(&tsql).map_err(|e| e.to_string())?;
        for r in stmt
            .query_map(rusqlite::params_from_iter(tp.iter()), |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, i64>(2)? as u64,
                ))
            })
            .map_err(|e| e.to_string())?
        {
            let (aid, cat, calls) = r.map_err(|e| e.to_string())?;
            let e = agent_tool_cats.entry(aid).or_insert((0, 0, 0));
            match cat.as_str() {
                "subagent" => e.0 += calls,
                "mcp" => e.1 += calls,
                "plan" => e.2 += calls,
                _ => {}
            }
        }
    }

    // By Agent (strictly from in-window `file_activity_buckets` + `file_tool_rollups`)
    let mut by_agent: Vec<AgentSlice> = Vec::new();
    {
        let mut sql = String::from(
            "SELECT agent_id, COUNT(DISTINCT file_key),
                    COALESCE(SUM(prompts), 0), COALESCE(SUM(turns), 0),
                    COALESCE(SUM(tool_calls), 0), COALESCE(SUM(tool_succeeded), 0),
                    COALESCE(SUM(tool_errors), 0), COALESCE(SUM(user_aborts), 0),
                    COALESCE(SUM(input_tokens + output_tokens + thinking_tokens + cache_read_tokens + cache_write_tokens), 0),
                    COALESCE(SUM(priced_tokens), 0), COALESCE(SUM(unpriced_tokens), 0), COALESCE(SUM(free_tokens), 0),
                    COALESCE(SUM(estimated_usd), 0.0),
                    COALESCE(SUM(active_duration_ms), 0)
             FROM file_activity_buckets
             WHERE day >= ?1 AND day <= ?2",
        );
        let mut p: Vec<rusqlite::types::Value> = vec![start_day.clone().into(), end_day.clone().into()];
        if let Some(ref a) = agent_filter {
            p.push(a.clone().into());
            sql.push_str(&format!(" AND agent_id = ?{}", p.len()));
        }
        push_project_filter_sql(&mut sql, &mut p, project_filter.as_deref(), "project");
        push_model_filter_sql(&mut sql, &mut p, model_filter.as_deref(), "model");
        sql.push_str(" GROUP BY agent_id");
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let mut raw = Vec::new();
        for r in stmt
            .query_map(rusqlite::params_from_iter(p.iter()), |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, i64>(1)? as u64,
                    row.get::<_, i64>(2)? as u64,
                    row.get::<_, i64>(3)? as u64,
                    row.get::<_, i64>(4)? as u64,
                    row.get::<_, i64>(5)? as u64,
                    row.get::<_, i64>(6)? as u64,
                    row.get::<_, i64>(7)? as u64,
                    row.get::<_, i64>(8)? as u64,
                    row.get::<_, i64>(9)? as u64,
                    row.get::<_, i64>(10)? as u64,
                    row.get::<_, i64>(11)? as u64,
                    row.get::<_, f64>(12)?,
                    row.get::<_, i64>(13)? as u64,
                ))
            })
            .map_err(|e| e.to_string())?
        {
            raw.push(r.map_err(|e| e.to_string())?);
        }
        let tot_tok: u64 = raw.iter().map(|x| x.8).sum();
        let tot_sess: u64 = raw.iter().map(|x| x.1).sum();
        for (aid, sessions, prompts, turns, tc, ts, te, aborts, tok, pr_t, un_t, fr_t, usd, dur) in raw {
            let (sub_c, mcp_c, plan_c) = agent_tool_cats.get(&aid).copied().unwrap_or((0, 0, 0));
            let (succ, eff_err, unk, _, out_cov, err_rate) = normalize_tool_outcomes(tc, ts, te);
            let p_cov = if tok > 0 {
                (pr_t.saturating_add(fr_t) as f64 / tok as f64) * 100.0
            } else {
                0.0
            };
            let fid_str: Option<String> = conn
                .query_row(
                    "SELECT MAX(data_fidelity) FROM profile_sessions WHERE agent_id = ?1",
                    params![aid],
                    |r| r.get(0),
                )
                .unwrap_or(None);
            let pct = if tot_tok > 0 {
                (tok as f64 / tot_tok as f64) * 100.0
            } else {
                (sessions as f64 / tot_sess.max(1) as f64) * 100.0
            };
            by_agent.push(AgentSlice {
                agent_id: aid,
                sessions,
                prompts,
                turns,
                tool_calls: tc,
                tool_succeeded: succ,
                tool_errors: eff_err,
                tool_unknown: unk,
                tool_outcome_coverage_pct: out_cov,
                tool_error_rate_pct: err_rate,
                user_aborts: aborts,
                subagent_calls: sub_c,
                mcp_calls: mcp_c,
                plan_mode_uses: plan_c,
                total_tokens: tok,
                priced_tokens: pr_t,
                unpriced_tokens: un_t,
                free_tokens: fr_t,
                pricing_coverage_pct: p_cov,
                estimated_usd: usd,
                active_duration_ms: dur,
                data_fidelity: DataFidelity::from_db(fid_str.as_deref().unwrap_or("empty")),
                share_pct: pct,
            });
        }
        by_agent.sort_by(|a, b| b.total_tokens.cmp(&a.total_tokens).then_with(|| b.sessions.cmp(&a.sessions)));
    }

    // By Tool Category (strictly filtered by day, agent, project, AND model!)
    let by_tool_category: Vec<ToolCategorySlice> = {
        let mut sql = String::from(
            "SELECT tool_category, COALESCE(SUM(calls), 0), COALESCE(SUM(succeeded), 0), COALESCE(SUM(errors), 0), COALESCE(SUM(unknown_outcomes), 0)
             FROM file_tool_rollups WHERE day >= ?1 AND day <= ?2",
        );
        let mut p: Vec<rusqlite::types::Value> = vec![start_day.clone().into(), end_day.clone().into()];
        if let Some(ref a) = agent_filter {
            p.push(a.clone().into());
            sql.push_str(&format!(" AND agent_id = ?{}", p.len()));
        }
        push_project_filter_sql(&mut sql, &mut p, project_filter.as_deref(), "project");
        push_model_filter_sql(&mut sql, &mut p, model_filter.as_deref(), "model");
        sql.push_str(" GROUP BY tool_category ORDER BY 2 DESC");
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let mut raw = Vec::new();
        for r in stmt
            .query_map(rusqlite::params_from_iter(p.iter()), |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, i64>(1)? as u64,
                    row.get::<_, i64>(2)? as u64,
                    row.get::<_, i64>(3)? as u64,
                    row.get::<_, i64>(4)? as u64,
                ))
            })
            .map_err(|e| e.to_string())?
        {
            raw.push(r.map_err(|e| e.to_string())?);
        }
        let tot_calls: u64 = raw.iter().map(|x| x.1).sum::<u64>().max(1);
        raw.into_iter()
            .map(|(tool_category, calls, succ_raw, errors, _unk_raw)| {
                let (succ, eff_err, unk, _, out_cov, known_err_opt) =
                    normalize_tool_outcomes(calls, succ_raw, errors);
                ToolCategorySlice {
                    tool_category,
                    calls,
                    succeeded: succ,
                    errors: eff_err,
                    unknown_outcomes: unk,
                    outcome_coverage_pct: out_cov,
                    error_rate_pct: known_err_opt.unwrap_or(0.0),
                    known_error_rate_pct: known_err_opt,
                    share_pct: (calls as f64 / tot_calls as f64) * 100.0,
                }
            })
            .collect()
    };

    // Top Sessions: strictly aggregated IN-WINDOW from `file_activity_buckets`,
    // enriched with `matched_project`/`matched_model` (current filtered slice),
    // `is_filtered_subset` (project/model filter), and time-only `is_cross_window`.
    let mut top_sessions = Vec::new();
    {
        let mut sql = String::from(
            "SELECT b.file_key,
                    b.agent_id,
                    COALESCE(ps.session_id, b.file_key),
                    COALESCE(ps.title_redacted, b.file_key),
                    ps.primary_project,
                    COALESCE(ps.project_trust, 'unassigned'),
                    ps.primary_model,
                    ps.started_at_ms,
                    ps.ended_at_ms,
                    COALESCE(SUM(b.active_duration_ms), 0) AS w_dur,
                    COALESCE(SUM(b.turns), 0) AS w_turns,
                    COALESCE(SUM(b.prompts), 0) AS w_prompts,
                    COALESCE(SUM(b.tool_calls), 0) AS w_tools,
                    COALESCE(SUM(b.tool_errors), 0) AS w_errors,
                    COALESCE(SUM(b.user_aborts), 0) AS w_aborts,
                    COALESCE(SUM(b.compaction_count), 0) AS w_comp,
                    COALESCE(SUM(b.input_tokens + b.output_tokens + b.thinking_tokens + b.cache_read_tokens + b.cache_write_tokens), 0) AS w_tok,
                    COALESCE(SUM(b.input_tokens), 0) AS w_in,
                    COALESCE(SUM(b.cache_read_tokens), 0) AS w_cr,
                    COALESCE(SUM(b.cache_write_tokens), 0) AS w_cw,
                    COALESCE(SUM(b.estimated_usd), 0.0) AS w_usd,
                    COALESCE(ps.input_tokens + ps.output_tokens + ps.thinking_tokens + ps.cache_read_tokens + ps.cache_write_tokens, 0) AS l_tok,
                    COALESCE(ps.turns, 0) AS l_turns,
                    COALESCE(ps.data_fidelity, 'empty'),
                    CASE WHEN COALESCE(ps.parent_session_id, '') != '' THEN 1 ELSE 0 END AS is_child
             FROM file_activity_buckets b
             LEFT JOIN profile_sessions ps ON ps.file_key = b.file_key
             WHERE b.day >= ?1 AND b.day <= ?2",
        );
        let mut p: Vec<rusqlite::types::Value> = vec![start_day.clone().into(), end_day.clone().into()];
        if let Some(ref a) = agent_filter {
            p.push(a.clone().into());
            sql.push_str(&format!(" AND b.agent_id = ?{}", p.len()));
        }
        push_project_filter_sql(&mut sql, &mut p, project_filter.as_deref(), "b.project");
        push_model_filter_sql(&mut sql, &mut p, model_filter.as_deref(), "b.model");
        sql.push_str(" GROUP BY b.file_key ORDER BY w_tok DESC, w_turns DESC LIMIT 30");
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        for r in stmt
            .query_map(rusqlite::params_from_iter(p.iter()), |row| {
                let w_turns = row.get::<_, i64>(10)? as u64;
                let w_tok = row.get::<_, i64>(16)? as u64;
                let w_in = row.get::<_, i64>(17)? as u64;
                let w_cr = row.get::<_, i64>(18)? as u64;
                let w_cw = row.get::<_, i64>(19)? as u64;
                let l_tok = (row.get::<_, i64>(21)? as u64).max(w_tok);
                let l_turns = (row.get::<_, i64>(22)? as u64).max(w_turns);
                let prompt_tok = w_in + w_cr + w_cw;
                let started_at_ms: Option<i64> = row.get(7)?;
                let ended_at_ms: Option<i64> = row.get(8)?;
                Ok(SessionSummaryRow {
                    file_key: row.get(0)?,
                    agent_id: row.get(1)?,
                    session_id: row.get(2)?,
                    title_redacted: row.get(3)?,
                    primary_project: row.get(4)?,
                    matched_project: None,
                    project_trust: ProjectTrust::from_db(&row.get::<_, String>(5)?),
                    primary_model: row.get(6)?,
                    matched_model: None,
                    started_at_ms,
                    ended_at_ms,
                    active_duration_ms: row.get::<_, i64>(9)? as u64,
                    turns: w_turns,
                    user_prompts: row.get::<_, i64>(11)? as u64,
                    tool_calls: row.get::<_, i64>(12)? as u64,
                    tool_errors: row.get::<_, i64>(13)? as u64,
                    user_aborts: row.get::<_, i64>(14)? as u64,
                    compaction_count: row.get::<_, i64>(15)? as u64,
                    total_tokens: w_tok,
                    lifetime_total_tokens: l_tok,
                    lifetime_turns: l_turns,
                    is_cross_window: started_at_ms.is_some_and(|s| s < start_ms)
                        || ended_at_ms.is_some_and(|e| e > end_ms),
                    is_filtered_subset: false,
                    is_child_thread: row.get::<_, i64>(24)? > 0,
                    cache_hit_pct: if prompt_tok > 0 {
                        (w_cr as f64 / prompt_tok as f64) * 100.0
                    } else {
                        0.0
                    },
                    estimated_usd: row.get(20)?,
                    data_fidelity: DataFidelity::from_db(&row.get::<_, String>(23)?),
                })
            })
            .map_err(|e| e.to_string())?
        {
            top_sessions.push(r.map_err(|e| e.to_string())?);
        }

        if !top_sessions.is_empty() {
            let keys: Vec<String> = top_sessions.iter().map(|s| s.file_key.clone()).collect();

            // 1. Dominant (project, model, project_trust) within the CURRENT filtered slice.
            let mut msql = String::from(
                "SELECT file_key, project, model, MAX(project_trust),
                        COALESCE(SUM(input_tokens + output_tokens + thinking_tokens + cache_read_tokens + cache_write_tokens), 0) AS tok,
                        COALESCE(SUM(turns), 0) AS turns
                 FROM file_activity_buckets
                 WHERE day >= ?1 AND day <= ?2",
            );
            let mut mp: Vec<rusqlite::types::Value> = vec![start_day.clone().into(), end_day.clone().into()];
            push_in_file_keys_sql(&mut msql, &mut mp, &keys, "file_key");
            push_project_filter_sql(&mut msql, &mut mp, project_filter.as_deref(), "project");
            push_model_filter_sql(&mut msql, &mut mp, model_filter.as_deref(), "model");
            msql.push_str(" GROUP BY file_key, project, model ORDER BY file_key, tok DESC, turns DESC");
            let mut best_match: HashMap<String, (Option<String>, Option<String>, ProjectTrust)> =
                HashMap::new();
            let mut mstmt = conn.prepare(&msql).map_err(|e| e.to_string())?;
            for r in mstmt
                .query_map(rusqlite::params_from_iter(mp.iter()), |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, String>(3)?,
                    ))
                })
                .map_err(|e| e.to_string())?
            {
                let (fk, proj, mdl, trust_str) = r.map_err(|e| e.to_string())?;
                best_match.entry(fk).or_insert_with(|| {
                    (
                        if proj.is_empty() { None } else { Some(proj) },
                        if mdl.is_empty() || mdl == "unknown" { None } else { Some(mdl) },
                        ProjectTrust::from_db(&trust_str),
                    )
                });
            }

            // 2. Unfiltered in-window totals to cleanly separate project/model filter subsets from time-window splits.
            let mut usql = String::from(
                "SELECT file_key,
                        COALESCE(SUM(input_tokens + output_tokens + thinking_tokens + cache_read_tokens + cache_write_tokens), 0),
                        COALESCE(SUM(turns), 0)
                 FROM file_activity_buckets
                 WHERE day >= ?1 AND day <= ?2",
            );
            let mut up: Vec<rusqlite::types::Value> = vec![start_day.clone().into(), end_day.clone().into()];
            push_in_file_keys_sql(&mut usql, &mut up, &keys, "file_key");
            usql.push_str(" GROUP BY file_key");
            let mut unfiltered_win: HashMap<String, (u64, u64)> = HashMap::new();
            let mut ustmt = conn.prepare(&usql).map_err(|e| e.to_string())?;
            for r in ustmt
                .query_map(rusqlite::params_from_iter(up.iter()), |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, i64>(1)? as u64,
                        row.get::<_, i64>(2)? as u64,
                    ))
                })
                .map_err(|e| e.to_string())?
            {
                let (fk, tok, turns) = r.map_err(|e| e.to_string())?;
                unfiltered_win.insert(fk, (tok, turns));
            }

            let has_pm_filter = project_filter.is_some() || model_filter.is_some();
            for s in &mut top_sessions {
                if let Some((mp_opt, mm_opt, mtrust)) = best_match.get(&s.file_key) {
                    s.matched_project = mp_opt.clone();
                    s.matched_model = mm_opt.clone();
                    if mp_opt.is_some() {
                        s.project_trust = *mtrust;
                    } else if has_pm_filter {
                        s.project_trust = ProjectTrust::Unassigned;
                    }
                }
                let (u_tok, u_turns) = unfiltered_win
                    .get(&s.file_key)
                    .copied()
                    .unwrap_or((s.total_tokens, s.turns));
                s.is_filtered_subset =
                    has_pm_filter && (s.total_tokens < u_tok || s.turns < u_turns);
                s.is_cross_window = s.started_at_ms.is_some_and(|st| st < start_ms)
                    || s.ended_at_ms.is_some_and(|en| en > end_ms)
                    || u_tok < s.lifetime_total_tokens
                    || u_turns < s.lifetime_turns;
            }
        }
    }

    // Diagnostics (strictly filtered by time, agent, project, AND model + true total/session counts!)
    let mut diagnostics = Vec::new();
    let (total_diagnostics_count, diagnostic_session_count): (u64, u64) = {
        let mut where_sql = String::from("WHERE detected_at_ms >= ?1 AND detected_at_ms <= ?2");
        let mut p: Vec<rusqlite::types::Value> = vec![start_ms.into(), end_ms.into()];
        if let Some(ref a) = agent_filter {
            p.push(a.clone().into());
            where_sql.push_str(&format!(" AND agent_id = ?{}", p.len()));
        }
        push_project_filter_sql(&mut where_sql, &mut p, project_filter.as_deref(), "project");
        push_model_filter_sql(&mut where_sql, &mut p, model_filter.as_deref(), "model");

        let count_sql = format!(
            "SELECT COUNT(*), COUNT(DISTINCT file_key) FROM file_diagnostics {where_sql}"
        );
        let counts = conn
            .query_row(&count_sql, rusqlite::params_from_iter(p.iter()), |r| {
                Ok((r.get::<_, i64>(0)? as u64, r.get::<_, i64>(1)? as u64))
            })
            .unwrap_or((0, 0));

        let list_sql = format!(
            "SELECT id, file_key, agent_id, session_id, project, model, kind, severity, detected_at_ms, count, evidence_json
             FROM file_diagnostics {where_sql}
             ORDER BY CASE severity WHEN 'err' THEN 0 WHEN 'warn' THEN 1 ELSE 2 END, detected_at_ms DESC LIMIT 500"
        );
        let mut stmt = conn.prepare(&list_sql).map_err(|e| e.to_string())?;
        for r in stmt
            .query_map(rusqlite::params_from_iter(p.iter()), |row| {
                let ev_raw: String = row.get(10)?;
                Ok(DiagnosticRow {
                    id: row.get(0)?,
                    file_key: row.get(1)?,
                    agent_id: row.get(2)?,
                    session_id: row.get(3)?,
                    project: row.get(4)?,
                    model: row.get(5)?,
                    kind: row.get(6)?,
                    severity: row.get(7)?,
                    detected_at_ms: row.get(8)?,
                    count: row.get::<_, i64>(9)? as u64,
                    evidence_json: serde_json::from_str(&ev_raw).unwrap_or(serde_json::json!({})),
                })
            })
            .map_err(|e| e.to_string())?
        {
            diagnostics.push(r.map_err(|e| e.to_string())?);
        }
        counts
    };

    let _ = HashSet::<String>::new();

    Ok(ProfilingQueryResponse {
        schema_version: INDEX_SCHEMA_VERSION,
        metric_version: METRIC_VERSION,
        agent_id: req.agent_id.clone(),
        range_days,
        project_filter,
        model_filter,
        window_start_day: start_day,
        window_end_day: end_day,
        data_fidelity,
        status,
        current,
        growth,
        daily_series,
        previous_daily_series,
        calendar_90d,
        hour_weekday_matrix,
        weekday_sessions: weekday_prompts,
        weekend_sessions: weekend_prompts,
        weekday_prompts,
        weekend_prompts,
        weekday_turns,
        weekend_turns,
        current_streak_days: current_streak,
        longest_streak_days: longest_streak,
        available_projects,
        available_models,
        by_model,
        by_project,
        project_agent_matrix,
        by_agent,
        by_tool_category,
        top_sessions,
        diagnostics,
        total_diagnostics_count,
        diagnostic_session_count,
        earliest_record_ms,
        query_elapsed_ms: started.elapsed().as_millis() as u64,
    })
}
