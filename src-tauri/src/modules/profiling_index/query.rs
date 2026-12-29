//! Fast SQLite query engine over `profiling_index.sqlite`.
//!
//! Supports `agent_id` (`"all"` or single platform, pairing `antigravity`/`antigravity_ide`),
//! `range_days` (`7 | 30 | 90`, with equal-length previous window up to 180 days back),
//! `project`, and `model` filters with exact re-aggregation and explicit credibility/state tags.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::Path;
use std::time::Instant;

use chrono::{Datelike, Duration as ChronoDuration, Local, NaiveDate, TimeZone};
use rusqlite::{params, Connection};

use super::schema::{get_state, index_file_size_bytes};
use super::types::{
    AgentCoverageStatus, AgentSlice, AnnotatedMetric, DailyPoint, DataFidelity, DiagnosticRow,
    GrowthComparison, HourWeekdayCell, MetricCredibility, MetricValueState, ModelSlice,
    PeriodDelta, ProfilingIndexStatus, ProfilingQueryRequest, ProfilingQueryResponse,
    ProjectAgentCell, ProjectSlice, SessionSummaryRow, ToolCategorySlice, WindowAggregates,
    INDEX_SCHEMA_VERSION, METRIC_VERSION,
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
                Some(((abs / p) * 1000.0).round() / 10.0)
            } else {
                None
            };
            PeriodDelta {
                current: Some(c),
                previous: Some(p),
                delta_abs: Some((abs * 100.0).round() / 100.0),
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

#[derive(Default)]
struct WindowSums {
    active_days: u64,
    sessions: u64,
    prompts: u64,
    turns: u64,
    input_tokens: u64,
    output_tokens: u64,
    thinking_tokens: u64,
    cache_read_tokens: u64,
    cache_write_tokens: u64,
    estimated_usd: f64,
    cache_savings_usd: f64,
    tool_calls: u64,
    tool_errors: u64,
    user_aborts: u64,
    active_duration_ms: u64,
    distinct_projects: u64,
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
                COALESCE(SUM(estimated_usd), 0.0),
                COALESCE(SUM(cache_savings_usd), 0.0),
                COALESCE(SUM(tool_calls), 0),
                COALESCE(SUM(tool_errors), 0),
                COALESCE(SUM(user_aborts), 0),
                COALESCE(SUM(active_duration_ms), 0),
                COUNT(DISTINCT CASE WHEN project != '' THEN project END)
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
    if let Some(p) = project_filter {
        params_vec.push(p.to_string().into());
        sql.push_str(&format!(" AND project = ?{}", params_vec.len()));
    }
    if let Some(m) = model_filter {
        params_vec.push(m.to_string().into());
        sql.push_str(&format!(" AND model = ?{}", params_vec.len()));
    }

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
                r.get::<_, f64>(9)?,
                r.get::<_, f64>(10)?,
                r.get::<_, i64>(11)? as u64,
                r.get::<_, i64>(12)? as u64,
                r.get::<_, i64>(13)? as u64,
                r.get::<_, i64>(14)? as u64,
                r.get::<_, i64>(15)? as u64,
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
    sums.estimated_usd = row.9;
    sums.cache_savings_usd = row.10;
    sums.tool_calls = row.11;
    sums.tool_errors = row.12;
    sums.user_aborts = row.13;
    sums.active_duration_ms = row.14;
    sums.distinct_projects = row.15;

    // Tool category sums (subagent/mcp/plan/read/edit/command)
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
    if let Some(p) = project_filter {
        tp.push(p.to_string().into());
        tsql.push_str(&format!(" AND project = ?{}", tp.len()));
    }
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

    // Session-level test/doc/compaction & short/long session counts
    let mut ssql = String::from(
        "SELECT COALESCE(SUM(tests_run), 0),
                COALESCE(SUM(docs_written), 0),
                COALESCE(SUM(compaction_count), 0),
                SUM(CASE WHEN turns <= 14 THEN 1 ELSE 0 END),
                SUM(CASE WHEN turns > 14 THEN 1 ELSE 0 END)
         FROM profile_sessions
         WHERE ended_at_ms >= ?1 AND started_at_ms <= ?2",
    );
    let mut sp: Vec<rusqlite::types::Value> = vec![start_ms.into(), end_ms.into()];
    if let Some(a) = agent_filter {
        sp.push(a.to_string().into());
        ssql.push_str(&format!(" AND agent_id = ?{}", sp.len()));
    }
    if let Some(p) = project_filter {
        sp.push(p.to_string().into());
        ssql.push_str(&format!(" AND primary_project = ?{}", sp.len()));
    }
    if let Some(m) = model_filter {
        sp.push(m.to_string().into());
        ssql.push_str(&format!(" AND primary_model = ?{}", sp.len()));
    }
    if let Ok(sr) = conn.query_row(&ssql, rusqlite::params_from_iter(sp.iter()), |r| {
        Ok((
            r.get::<_, i64>(0)? as u64,
            r.get::<_, i64>(1)? as u64,
            r.get::<_, i64>(2)? as u64,
            r.get::<_, Option<i64>>(3)?.unwrap_or(0) as u64,
            r.get::<_, Option<i64>>(4)?.unwrap_or(0) as u64,
        ))
    }) {
        sums.tests_run = sr.0;
        sums.docs_written = sr.1;
        sums.compaction_count = sr.2;
        sums.short_sessions = sr.3;
        sums.long_sessions = sr.4;
    }

    // Active spans -> TRUE project switch count (A->B->A->B->A = 4) & sweep-line concurrent agents.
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
    if let Some(p) = project_filter {
        spp.push(p.to_string().into());
        spans_sql.push_str(&format!(" AND project = ?{}", spp.len()));
    }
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
    let mut span_projects: HashSet<String> = HashSet::new();
    let mut sweep_events: Vec<(i64, i32, String)> = Vec::new();
    for row in span_rows {
        let (agent, s_ms, e_ms, proj) = row.map_err(|e| e.to_string())?;
        let cs = s_ms.max(start_ms);
        let ce = e_ms.min(end_ms).max(cs);
        if !proj.is_empty() {
            span_projects.insert(proj.clone());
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
    sums.distinct_projects = sums.distinct_projects.max(span_projects.len() as u64);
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
    sums.concurrent_agent_minutes = ((overlap_ms as f64 / 60_000.0) * 10.0).round() / 10.0;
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

fn m_f64(val: f64, cred: MetricCredibility, has_data: bool, supported: bool) -> AnnotatedMetric<f64> {
    if !has_data {
        AnnotatedMetric::missing(cred, "当前范围暂无已索引记录")
    } else if !supported {
        AnnotatedMetric::unsupported("该平台日志未包含此项数据")
    } else if val == 0.0 {
        AnnotatedMetric::zero(0.0, cred)
    } else {
        AnnotatedMetric::ok((val * 100.0).round() / 100.0, cred)
    }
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
    let project_filter = req
        .project
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "all")
        .map(str::to_string);
    let model_filter = req
        .model
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "all")
        .map(str::to_string);

    let today = Local::now().date_naive();
    let start_date = today - ChronoDuration::days(i64::from(range_days) - 1);
    let prev_end_date = start_date - ChronoDuration::days(1);
    let prev_start_date = prev_end_date - ChronoDuration::days(i64::from(range_days) - 1);

    let start_day = local_day_str(start_date);
    let end_day = local_day_str(today);
    let prev_start_day = local_day_str(prev_start_date);
    let prev_end_day = local_day_str(prev_end_date);

    let cur_sums = query_window_sums(
        conn,
        agent_filter.as_deref(),
        project_filter.as_deref(),
        model_filter.as_deref(),
        &start_day,
        &end_day,
        day_start_ms(start_date),
        day_end_ms(today),
    )?;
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
    let tool_err_rate = if cur_sums.tool_calls > 0 {
        (cur_sums.tool_errors as f64 / cur_sums.tool_calls as f64) * 100.0
    } else {
        0.0
    };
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

    let current = WindowAggregates {
        active_days: m_u64(cur_sums.active_days, MetricCredibility::Measured, has_data, true),
        sessions: m_u64(cur_sums.sessions, MetricCredibility::Measured, has_data, true),
        prompts: m_u64(cur_sums.prompts, MetricCredibility::Measured, has_data, true),
        turns: m_u64(cur_sums.turns, MetricCredibility::Measured, has_data, true),
        total_tokens: m_u64(total_tokens, MetricCredibility::Measured, has_data, has_tokens),
        input_tokens: m_u64(cur_sums.input_tokens, MetricCredibility::Measured, has_data, has_tokens),
        output_tokens: m_u64(cur_sums.output_tokens, MetricCredibility::Measured, has_data, has_tokens),
        thinking_tokens: m_u64(cur_sums.thinking_tokens, MetricCredibility::Measured, has_data, has_tokens),
        cache_read_tokens: m_u64(cur_sums.cache_read_tokens, MetricCredibility::Measured, has_data, has_tokens),
        cache_write_tokens: m_u64(cur_sums.cache_write_tokens, MetricCredibility::Measured, has_data, has_tokens),
        cache_hit_pct: m_f64(cache_hit_pct, MetricCredibility::Computed, has_data, has_tokens),
        estimated_usd: m_f64(cur_sums.estimated_usd, MetricCredibility::Estimated, has_data, has_tokens),
        cache_savings_usd: m_f64(cur_sums.cache_savings_usd, MetricCredibility::Estimated, has_data, has_tokens),
        tool_calls: m_u64(cur_sums.tool_calls, MetricCredibility::Measured, has_data, has_behavior || !has_data),
        tool_errors: m_u64(cur_sums.tool_errors, MetricCredibility::Measured, has_data, has_behavior || !has_data),
        tool_error_rate_pct: m_f64(tool_err_rate, MetricCredibility::Computed, has_data, cur_sums.tool_calls > 0),
        avg_tool_calls_per_prompt: m_f64(avg_tools_per_prompt, MetricCredibility::Computed, has_data, cur_sums.prompts > 0),
        avg_prompts_per_session: m_f64(avg_prompts_per_session, MetricCredibility::Computed, has_data, has_data),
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
        project_switches: m_u64(cur_sums.project_switches, MetricCredibility::Computed, has_data, true),
        max_concurrent_agents: m_u64(cur_sums.max_concurrent_agents, MetricCredibility::Estimated, has_data, true),
        concurrent_agent_minutes: m_f64(cur_sums.concurrent_agent_minutes, MetricCredibility::Estimated, has_data, true),
        short_sessions: m_u64(cur_sums.short_sessions, MetricCredibility::Computed, has_data, true),
        long_sessions: m_u64(cur_sums.long_sessions, MetricCredibility::Computed, has_data, true),
    };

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
    let (prev_covered, prev_gap_days, prev_note) = match earliest_record_ms {
        None => (
            false,
            range_days,
            Some("尚无足够历史记录，无法进行上周期环比。".to_string()),
        ),
        Some(earliest_ms) => {
            if is_indexing || status.partial_files > 0 || status.deferred_files > 0 {
                (
                    false,
                    0,
                    Some("索引仍在完善中，上周期数据尚未完全核验，暂不输出确定性增长结论。".to_string()),
                )
            } else if earliest_ms > prev_start_ms_bound {
                let earliest_date = chrono::DateTime::from_timestamp_millis(earliest_ms)
                    .map(|dt| dt.with_timezone(&Local).date_naive())
                    .unwrap_or(today);
                let gap = (earliest_date - prev_start_date).num_days().max(1) as u32;
                (
                    false,
                    gap,
                    Some(format!(
                        "最早记录为 {}，距上一周期起点 {} 尚缺 {} 天历史数据，暂不输出确定性增长结论。",
                        local_day_str(earliest_date),
                        prev_start_day,
                        gap
                    )),
                )
            } else if prev_sums.sessions == 0 {
                (
                    false,
                    0,
                    Some("上一周期内无已索引活跃会话，暂不输出确定性增长百分比。".to_string()),
                )
            } else {
                (true, 0, None)
            }
        }
    };
    let prev_avg_tools = if prev_sums.prompts > 0 {
        prev_sums.tool_calls as f64 / prev_sums.prompts as f64
    } else {
        0.0
    };
    let prev_err_rate = if prev_sums.tool_calls > 0 {
        (prev_sums.tool_errors as f64 / prev_sums.tool_calls as f64) * 100.0
    } else {
        0.0
    };
    let growth = GrowthComparison {
        previous_window_days: range_days,
        previous_window_start_day: prev_start_day.clone(),
        previous_window_end_day: prev_end_day.clone(),
        previous_window_covered: prev_covered,
        previous_coverage_gap_days: prev_gap_days,
        previous_coverage_note: prev_note,
        active_days: compute_delta(Some(cur_sums.active_days as f64), Some(prev_sums.active_days as f64), prev_covered),
        sessions: compute_delta(Some(cur_sums.sessions as f64), Some(prev_sums.sessions as f64), prev_covered),
        total_tokens: compute_delta(Some(total_tokens as f64), Some(prev_total_tokens as f64), prev_covered && has_tokens),
        avg_tool_calls_per_prompt: compute_delta(Some(avg_tools_per_prompt), Some(prev_avg_tools), prev_covered && cur_sums.prompts > 0),
        tool_error_rate_pct: compute_delta(Some(tool_err_rate), Some(prev_err_rate), prev_covered && cur_sums.tool_calls > 0),
        subagent_calls: compute_delta(Some(cur_sums.subagent_calls as f64), Some(prev_sums.subagent_calls as f64), prev_covered),
        distinct_projects: compute_delta(Some(cur_sums.distinct_projects as f64), Some(prev_sums.distinct_projects as f64), prev_covered),
    };

    // Daily series (for range_days) & 90-day calendar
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
        let earliest_needed = if earliest_needed < start_day { earliest_needed } else { start_day.clone() };
        let mut dp: Vec<rusqlite::types::Value> = vec![earliest_needed.into(), end_day.clone().into()];
        if let Some(ref a) = agent_filter {
            dp.push(a.clone().into());
            dsql.push_str(&format!(" AND agent_id = ?{}", dp.len()));
        }
        if let Some(ref p) = project_filter {
            dp.push(p.clone().into());
            dsql.push_str(&format!(" AND project = ?{}", dp.len()));
        }
        if let Some(ref m) = model_filter {
            dp.push(m.clone().into());
            dsql.push_str(&format!(" AND model = ?{}", dp.len()));
        }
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
            let d = local_day_str(start_date + ChronoDuration::days(i64::from(i)));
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

    // 24x7 matrix + weekday vs weekend
    let mut mat_map: HashMap<(u8, u8), (u64, u64, u64, u64)> = HashMap::new();
    let mut weekday_sessions = 0u64;
    let mut weekend_sessions = 0u64;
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
        if let Some(ref p) = project_filter {
            hp.push(p.clone().into());
            hsql.push_str(&format!(" AND project = ?{}", hp.len()));
        }
        if let Some(ref m) = model_filter {
            hp.push(m.clone().into());
            hsql.push_str(&format!(" AND model = ?{}", hp.len()));
        }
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
                weekend_sessions += pr.max(tu);
            } else {
                weekday_sessions += pr.max(tu);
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
        for r in stmt.query_map(rusqlite::params_from_iter(pp.iter()), |row| row.get::<_, String>(0)).map_err(|e| e.to_string())? {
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
        for r in mstmt.query_map(rusqlite::params_from_iter(mp.iter()), |row| row.get::<_, String>(0)).map_err(|e| e.to_string())? {
            available_models.push(r.map_err(|e| e.to_string())?);
        }
    }

    // By Model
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
        if let Some(ref a) = agent_filter { p.push(a.clone().into()); sql.push_str(&format!(" AND agent_id = ?{}", p.len())); }
        if let Some(ref pr) = project_filter { p.push(pr.clone().into()); sql.push_str(&format!(" AND project = ?{}", p.len())); }
        if let Some(ref m) = model_filter { p.push(m.clone().into()); sql.push_str(&format!(" AND model = ?{}", p.len())); }
        sql.push_str(" GROUP BY model ORDER BY 2 DESC, 4 DESC");
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let mut raw = Vec::new();
        for r in stmt.query_map(rusqlite::params_from_iter(p.iter()), |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)? as u64, row.get::<_, f64>(2)?, row.get::<_, i64>(3)? as u64))
        }).map_err(|e| e.to_string())? {
            raw.push(r.map_err(|e| e.to_string())?);
        }
        let denom = raw.iter().map(|x| x.1).sum::<u64>().max(1) as f64;
        raw.into_iter().map(|(model, tokens, estimated_usd, turns)| ModelSlice {
            model,
            tokens,
            estimated_usd,
            turns,
            share_pct: ((tokens as f64 / denom) * 1000.0).round() / 10.0,
        }).collect()
    };

    // By Project + Project × Agent matrix
    let mut by_project: Vec<ProjectSlice>;
    let mut project_agent_matrix: Vec<ProjectAgentCell> = Vec::new();
    {
        let mut sql = String::from(
            "SELECT project, agent_id, COUNT(DISTINCT file_key),
                    COALESCE(SUM(prompts), 0),
                    COALESCE(SUM(input_tokens + output_tokens + thinking_tokens + cache_read_tokens + cache_write_tokens), 0),
                    COALESCE(SUM(estimated_usd), 0.0),
                    COALESCE(SUM(active_duration_ms), 0)
             FROM file_activity_buckets
             WHERE day >= ?1 AND day <= ?2 AND project != ''",
        );
        let mut p: Vec<rusqlite::types::Value> = vec![start_day.clone().into(), end_day.clone().into()];
        if let Some(ref a) = agent_filter { p.push(a.clone().into()); sql.push_str(&format!(" AND agent_id = ?{}", p.len())); }
        if let Some(ref pr) = project_filter { p.push(pr.clone().into()); sql.push_str(&format!(" AND project = ?{}", p.len())); }
        if let Some(ref m) = model_filter { p.push(m.clone().into()); sql.push_str(&format!(" AND model = ?{}", p.len())); }
        sql.push_str(" GROUP BY project, agent_id");
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let mut pmap: HashMap<String, (u64, u64, u64, f64, u64)> = HashMap::new();
        for r in stmt.query_map(rusqlite::params_from_iter(p.iter()), |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)? as u64,
                row.get::<_, i64>(3)? as u64,
                row.get::<_, i64>(4)? as u64,
                row.get::<_, f64>(5)?,
                row.get::<_, i64>(6)? as u64,
            ))
        }).map_err(|e| e.to_string())? {
            let (project, agent_id, sessions, prompts, tokens, usd, dur) = r.map_err(|e| e.to_string())?;
            project_agent_matrix.push(ProjectAgentCell { project: project.clone(), agent_id, sessions, prompts, tokens });
            let e = pmap.entry(project).or_default();
            e.0 += sessions;
            e.1 += prompts;
            e.2 += tokens;
            e.3 += usd;
            e.4 += dur;
        }
        let tot_tok: u64 = pmap.values().map(|v| v.2).sum();
        let tot_sess: u64 = pmap.values().map(|v| v.0).sum();
        by_project = pmap.into_iter().map(|(project, (sessions, prompts, tokens, estimated_usd, active_duration_ms))| {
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
                share_pct: (pct * 10.0).round() / 10.0,
            }
        }).collect();
        by_project.sort_by(|a, b| (b.tokens.cmp(&a.tokens)).then_with(|| b.sessions.cmp(&a.sessions)));
    }

    // By Agent
    let mut by_agent: Vec<AgentSlice> = Vec::new();
    {
        let mut sql = String::from(
            "SELECT agent_id, COUNT(DISTINCT file_key),
                    COALESCE(SUM(prompts), 0), COALESCE(SUM(turns), 0),
                    COALESCE(SUM(tool_calls), 0), COALESCE(SUM(tool_errors), 0),
                    COALESCE(SUM(user_aborts), 0),
                    COALESCE(SUM(input_tokens + output_tokens + thinking_tokens + cache_read_tokens + cache_write_tokens), 0),
                    COALESCE(SUM(estimated_usd), 0.0),
                    COALESCE(SUM(active_duration_ms), 0)
             FROM file_activity_buckets
             WHERE day >= ?1 AND day <= ?2",
        );
        let mut p: Vec<rusqlite::types::Value> = vec![start_day.clone().into(), end_day.clone().into()];
        if let Some(ref a) = agent_filter { p.push(a.clone().into()); sql.push_str(&format!(" AND agent_id = ?{}", p.len())); }
        if let Some(ref pr) = project_filter { p.push(pr.clone().into()); sql.push_str(&format!(" AND project = ?{}", p.len())); }
        if let Some(ref m) = model_filter { p.push(m.clone().into()); sql.push_str(&format!(" AND model = ?{}", p.len())); }
        sql.push_str(" GROUP BY agent_id");
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let mut raw = Vec::new();
        for r in stmt.query_map(rusqlite::params_from_iter(p.iter()), |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, i64>(1)? as u64,
                row.get::<_, i64>(2)? as u64,
                row.get::<_, i64>(3)? as u64,
                row.get::<_, i64>(4)? as u64,
                row.get::<_, i64>(5)? as u64,
                row.get::<_, i64>(6)? as u64,
                row.get::<_, i64>(7)? as u64,
                row.get::<_, f64>(8)?,
                row.get::<_, i64>(9)? as u64,
            ))
        }).map_err(|e| e.to_string())? {
            raw.push(r.map_err(|e| e.to_string())?);
        }
        let tot_tok: u64 = raw.iter().map(|x| x.7).sum();
        let tot_sess: u64 = raw.iter().map(|x| x.1).sum();
        for (aid, sessions, prompts, turns, tool_calls, tool_errors, user_aborts, tok, usd, dur) in raw {
            let (sub_c, mcp_c, plan_c, fid_str): (i64, i64, i64, Option<String>) = conn
                .query_row(
                    "SELECT COALESCE(SUM(subagent_calls), 0), COALESCE(SUM(mcp_calls), 0), COALESCE(SUM(plan_mode_uses), 0), MAX(data_fidelity)
                     FROM profile_sessions WHERE agent_id = ?1 AND ended_at_ms >= ?2 AND started_at_ms <= ?3",
                    params![aid, day_start_ms(start_date), day_end_ms(today)],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                )
                .unwrap_or((0, 0, 0, None));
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
                tool_calls,
                tool_errors,
                user_aborts,
                subagent_calls: sub_c as u64,
                mcp_calls: mcp_c as u64,
                plan_mode_uses: plan_c as u64,
                total_tokens: tok,
                estimated_usd: usd,
                active_duration_ms: dur,
                data_fidelity: DataFidelity::from_db(fid_str.as_deref().unwrap_or("empty")),
                share_pct: (pct * 10.0).round() / 10.0,
            });
        }
        by_agent.sort_by(|a, b| (b.total_tokens.cmp(&a.total_tokens)).then_with(|| b.sessions.cmp(&a.sessions)));
    }

    // By Tool Category
    let by_tool_category: Vec<ToolCategorySlice> = {
        let mut sql = String::from(
            "SELECT tool_category, COALESCE(SUM(calls), 0), COALESCE(SUM(errors), 0)
             FROM file_tool_rollups WHERE day >= ?1 AND day <= ?2",
        );
        let mut p: Vec<rusqlite::types::Value> = vec![start_day.clone().into(), end_day.clone().into()];
        if let Some(ref a) = agent_filter { p.push(a.clone().into()); sql.push_str(&format!(" AND agent_id = ?{}", p.len())); }
        if let Some(ref pr) = project_filter { p.push(pr.clone().into()); sql.push_str(&format!(" AND project = ?{}", p.len())); }
        sql.push_str(" GROUP BY tool_category ORDER BY 2 DESC");
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let mut raw = Vec::new();
        for r in stmt.query_map(rusqlite::params_from_iter(p.iter()), |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)? as u64, row.get::<_, i64>(2)? as u64))
        }).map_err(|e| e.to_string())? {
            raw.push(r.map_err(|e| e.to_string())?);
        }
        let tot_calls: u64 = raw.iter().map(|x| x.1).sum::<u64>().max(1);
        raw.into_iter().map(|(tool_category, calls, errors)| ToolCategorySlice {
            tool_category,
            calls,
            errors,
            error_rate_pct: if calls > 0 { ((errors as f64 / calls as f64) * 1000.0).round() / 10.0 } else { 0.0 },
            share_pct: ((calls as f64 / tot_calls as f64) * 1000.0).round() / 10.0,
        }).collect()
    };

    // Top Sessions
    let mut top_sessions = Vec::new();
    {
        let mut sql = String::from(
            "SELECT file_key, agent_id, session_id, title_redacted, primary_project, primary_model,
                    started_at_ms, ended_at_ms, active_duration_ms, turns, user_prompts, tool_calls,
                    tool_errors, user_aborts, compaction_count,
                    (input_tokens + output_tokens + thinking_tokens + cache_read_tokens + cache_write_tokens) AS tot,
                    input_tokens, cache_read_tokens, cache_write_tokens, estimated_usd, data_fidelity
             FROM profile_sessions
             WHERE ended_at_ms >= ?1 AND started_at_ms <= ?2",
        );
        let mut p: Vec<rusqlite::types::Value> = vec![day_start_ms(start_date).into(), day_end_ms(today).into()];
        if let Some(ref a) = agent_filter { p.push(a.clone().into()); sql.push_str(&format!(" AND agent_id = ?{}", p.len())); }
        if let Some(ref pr) = project_filter { p.push(pr.clone().into()); sql.push_str(&format!(" AND primary_project = ?{}", p.len())); }
        if let Some(ref m) = model_filter { p.push(m.clone().into()); sql.push_str(&format!(" AND primary_model = ?{}", p.len())); }
        sql.push_str(" ORDER BY tot DESC, turns DESC LIMIT 30");
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        for r in stmt.query_map(rusqlite::params_from_iter(p.iter()), |row| {
            let inp = row.get::<_, i64>(16)? as u64;
            let cr = row.get::<_, i64>(17)? as u64;
            let cw = row.get::<_, i64>(18)? as u64;
            let prompt_tok = inp + cr + cw;
            Ok(SessionSummaryRow {
                file_key: row.get(0)?,
                agent_id: row.get(1)?,
                session_id: row.get(2)?,
                title_redacted: row.get(3)?,
                primary_project: row.get(4)?,
                primary_model: row.get(5)?,
                started_at_ms: row.get(6)?,
                ended_at_ms: row.get(7)?,
                active_duration_ms: row.get::<_, i64>(8)? as u64,
                turns: row.get::<_, i64>(9)? as u64,
                user_prompts: row.get::<_, i64>(10)? as u64,
                tool_calls: row.get::<_, i64>(11)? as u64,
                tool_errors: row.get::<_, i64>(12)? as u64,
                user_aborts: row.get::<_, i64>(13)? as u64,
                compaction_count: row.get::<_, i64>(14)? as u64,
                total_tokens: row.get::<_, i64>(15)? as u64,
                cache_hit_pct: if prompt_tok > 0 { ((cr as f64 / prompt_tok as f64) * 1000.0).round() / 10.0 } else { 0.0 },
                estimated_usd: row.get(19)?,
                data_fidelity: DataFidelity::from_db(&row.get::<_, String>(20)?),
            })
        }).map_err(|e| e.to_string())? {
            top_sessions.push(r.map_err(|e| e.to_string())?);
        }
    }

    // Diagnostics
    let mut diagnostics = Vec::new();
    {
        let mut sql = String::from(
            "SELECT id, file_key, agent_id, session_id, kind, severity, detected_at_ms, count, evidence_json
             FROM file_diagnostics
             WHERE detected_at_ms >= ?1 AND detected_at_ms <= ?2",
        );
        let mut p: Vec<rusqlite::types::Value> = vec![day_start_ms(start_date).into(), day_end_ms(today).into()];
        if let Some(ref a) = agent_filter { p.push(a.clone().into()); sql.push_str(&format!(" AND agent_id = ?{}", p.len())); }
        sql.push_str(" ORDER BY detected_at_ms DESC LIMIT 50");
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        for r in stmt.query_map(rusqlite::params_from_iter(p.iter()), |row| {
            let ev_raw: String = row.get(8)?;
            Ok(DiagnosticRow {
                id: row.get(0)?,
                file_key: row.get(1)?,
                agent_id: row.get(2)?,
                session_id: row.get(3)?,
                kind: row.get(4)?,
                severity: row.get(5)?,
                detected_at_ms: row.get(6)?,
                count: row.get::<_, i64>(7)? as u64,
                evidence_json: serde_json::from_str(&ev_raw).unwrap_or(serde_json::json!({})),
            })
        }).map_err(|e| e.to_string())? {
            diagnostics.push(r.map_err(|e| e.to_string())?);
        }
    }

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
        weekday_sessions,
        weekend_sessions,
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
        earliest_record_ms,
        query_elapsed_ms: started.elapsed().as_millis() as u64,
    })
}
