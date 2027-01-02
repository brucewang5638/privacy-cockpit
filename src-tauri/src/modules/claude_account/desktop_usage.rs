//! Desktop 和 Code 共享额度窗口的解析规则，网络请求与持久化由外层处理。
use super::{
    clamp_percentage, parse_reset_seconds, read_bool_value, read_f64_value, read_i64_value,
    ClaudeAccount, ClaudeAuthMode, ClaudeQuota,
};
use serde_json::{json, Value};

fn first_f64_path_candidates(value: Option<&Value>, paths: &[&[&str]]) -> Option<f64> {
    let value = value?;
    paths.iter().find_map(|path| {
        let mut current = value;
        for key in *path {
            current = current.get(*key)?;
        }
        read_f64_value(Some(current))
    })
}

fn first_i64_path_candidates(value: Option<&Value>, paths: &[&[&str]]) -> Option<i64> {
    let value = value?;
    paths.iter().find_map(|path| {
        let mut current = value;
        for key in *path {
            current = current.get(*key)?;
        }
        read_i64_value(Some(current))
    })
}

fn first_reset_path_candidates(value: Option<&Value>, paths: &[&[&str]]) -> Option<i64> {
    let value = value?;
    paths.iter().find_map(|path| {
        let mut current = value;
        for key in *path {
            current = current.get(*key)?;
        }
        parse_reset_seconds(Some(current))
    })
}

fn normalize_desktop_usage_percentage(value: f64) -> i32 {
    let scaled = if value > 0.0 && value < 1.0 {
        value * 100.0
    } else {
        value
    };
    clamp_percentage(Some(scaled))
}

#[derive(Default)]
struct ParsedUsageLimits {
    five_hour_percentage: Option<i32>,
    five_hour_reset_time: Option<i64>,
    seven_day_percentage: Option<i32>,
    seven_day_reset_time: Option<i64>,
    seven_day_sonnet_percentage: Option<i32>,
    seven_day_sonnet_reset_time: Option<i64>,
    has_limits_array: bool,
}

/// Claude Web 近期 `/api/organizations/:org/usage` 与 `/api/oauth/usage` 会返回 `limits[]`
/// （常用于下发 `weekly_scoped` 模型专属限额，如 Fable / Opus / Sonnet，同时保留顶层
/// `five_hour` / `seven_day` 汇总窗口）。仅提取无 surface 限定且作用域匹配的窗口，并与
/// 顶层字段合并，避免子模型限额覆盖全模型周限额或丢弃顶层 5 小时窗口。
fn parse_official_usage_limits(raw: &Value) -> ParsedUsageLimits {
    let Some(limits) = raw.get("limits").and_then(Value::as_array) else {
        return ParsedUsageLimits::default();
    };
    let mut parsed = ParsedUsageLimits {
        has_limits_array: true,
        ..ParsedUsageLimits::default()
    };

    for limit in limits {
        let Some(object) = limit.as_object() else {
            continue;
        };
        let scope = object.get("scope").and_then(Value::as_object);
        // Surface-scoped sub-limits (e.g. claude_code) must not overwrite account-wide windows.
        if scope
            .and_then(|s| s.get("surface"))
            .is_some_and(|v| !v.is_null())
        {
            continue;
        }

        let Some(percent_raw) = read_f64_value(object.get("percent")) else {
            continue;
        };
        if !percent_raw.is_finite() || percent_raw < 0.0 {
            continue;
        }
        // `limits[].percent` is always on a 0..100 percentage scale.
        let percent = clamp_percentage(Some(percent_raw));
        let reset_time = parse_reset_seconds(object.get("resets_at"));

        let kind = object
            .get("kind")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_ascii_lowercase();
        let group = object
            .get("group")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_ascii_lowercase();
        let model_obj = scope.and_then(|s| s.get("model")).filter(|v| !v.is_null());
        let has_model_scope = model_obj.is_some();
        let model_name = model_obj
            .and_then(|model| model.get("display_name").or_else(|| model.get("id")))
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_ascii_lowercase();

        if (kind == "session" || group == "session") && !has_model_scope {
            if parsed.five_hour_percentage.is_none() {
                parsed.five_hour_percentage = Some(percent);
                parsed.five_hour_reset_time = reset_time;
            }
        } else if group == "weekly" || kind == "weekly" || kind == "weekly_scoped" {
            if model_name.contains("sonnet") {
                if parsed.seven_day_sonnet_percentage.is_none() {
                    parsed.seven_day_sonnet_percentage = Some(percent);
                    parsed.seven_day_sonnet_reset_time = reset_time;
                }
            } else if !has_model_scope && kind != "weekly_scoped" {
                if parsed.seven_day_percentage.is_none() {
                    parsed.seven_day_percentage = Some(percent);
                    parsed.seven_day_reset_time = reset_time;
                }
            }
        }
    }

    parsed
}

fn quota_matches(left: &ClaudeQuota, right: &ClaudeQuota) -> bool {
    left.five_hour_percentage == right.five_hour_percentage
        && left.five_hour_reset_time == right.five_hour_reset_time
        && left.seven_day_percentage == right.seven_day_percentage
        && left.seven_day_reset_time == right.seven_day_reset_time
        && left.seven_day_sonnet_percentage == right.seven_day_sonnet_percentage
        && left.seven_day_sonnet_reset_time == right.seven_day_sonnet_reset_time
        && left.extra_usage_percentage == right.extra_usage_percentage
        && left.extra_usage_reset_time == right.extra_usage_reset_time
        && left.extra_usage_used_cents == right.extra_usage_used_cents
        && left.extra_usage_limit_cents == right.extra_usage_limit_cents
}

fn resolve_usage_percentage_from_candidates(
    root: &Value,
    direct_percentage_paths: &[&[&str]],
    legacy_ratio_paths: &[&[&str]],
) -> Option<i32> {
    if let Some(val) = first_f64_path_candidates(Some(root), direct_percentage_paths) {
        return Some(clamp_percentage(Some(val)));
    }
    first_f64_path_candidates(Some(root), legacy_ratio_paths)
        .map(normalize_desktop_usage_percentage)
}

pub(super) fn desktop_web_usage_to_quota(profile: &Value) -> Option<ClaudeQuota> {
    let usage_root = profile
        .get("endpoints")
        .and_then(|value| value.get("organizationUsage"))
        .unwrap_or(profile);
    let limits_parsed = parse_official_usage_limits(usage_root);

    let top_five_hour = resolve_usage_percentage_from_candidates(
        usage_root,
        &[
            &["five_hour", "utilization"],
            &["five_hour", "percentage"],
            &["usage", "five_hour", "utilization"],
            &["limits", "five_hour", "utilization"],
            &["five_hour_percentage"],
            &["five_hour_utilization"],
        ],
        &[
            &["five_hour", "percent_used"],
            &["fiveHour", "utilization"],
            &["fiveHour", "percentage"],
            &["fiveHour", "percentUsed"],
            &["usage", "fiveHour", "utilization"],
            &["limits", "fiveHour", "utilization"],
            &["fiveHourPercentage"],
            &["fiveHourUtilization"],
            &["five_hour_percent_used"],
            &["fiveHourPercentUsed"],
        ],
    );
    let top_seven_day = resolve_usage_percentage_from_candidates(
        usage_root,
        &[
            &["seven_day", "utilization"],
            &["seven_day", "percentage"],
            &["usage", "seven_day", "utilization"],
            &["limits", "seven_day", "utilization"],
            &["seven_day_percentage"],
            &["seven_day_utilization"],
        ],
        &[
            &["seven_day", "percent_used"],
            &["sevenDay", "utilization"],
            &["sevenDay", "percentage"],
            &["sevenDay", "percentUsed"],
            &["usage", "sevenDay", "utilization"],
            &["limits", "sevenDay", "utilization"],
            &["sevenDayPercentage"],
            &["sevenDayUtilization"],
            &["seven_day_percent_used"],
            &["sevenDayPercentUsed"],
        ],
    );
    let top_seven_day_sonnet = resolve_usage_percentage_from_candidates(
        usage_root,
        &[
            &["seven_day_sonnet", "utilization"],
            &["seven_day_sonnet", "percentage"],
            &["seven_day_sonnet_percentage"],
            &["seven_day_sonnet_utilization"],
        ],
        &[
            &["seven_day_sonnet", "percent_used"],
            &["sevenDaySonnet", "utilization"],
            &["sevenDaySonnet", "percentage"],
            &["sevenDaySonnet", "percentUsed"],
            &["sevenDaySonnetPercentage"],
            &["sevenDaySonnetUtilization"],
        ],
    );

    let five_hour = limits_parsed.five_hour_percentage.or(top_five_hour);
    let seven_day = limits_parsed.seven_day_percentage.or(top_seven_day);
    let seven_day_sonnet = limits_parsed
        .seven_day_sonnet_percentage
        .or(top_seven_day_sonnet);

    let extra_usage_pct = first_f64_path_candidates(
        Some(usage_root),
        &[&["extra_usage", "utilization"], &["extra_usage_percentage"]],
    )
    .map(|val| clamp_percentage(Some(val)))
    .or_else(|| {
        first_f64_path_candidates(
            Some(usage_root),
            &[&["extraUsage", "utilization"], &["extraUsagePercentage"]],
        )
        .map(normalize_desktop_usage_percentage)
    })
    .or_else(|| {
        first_f64_path_candidates(
            Some(profile),
            &[
                &["endpoints", "overageSpendLimit", "utilization"],
                &["endpoints", "overageSpendLimit", "percentage"],
                &["endpoints", "overageSpendLimit", "percent_used"],
                &["endpoints", "overageSpendLimit", "percentUsed"],
            ],
        )
        .map(normalize_desktop_usage_percentage)
    });

    let extra_enabled = read_bool_value(
        usage_root
            .get("extra_usage")
            .and_then(|value| value.get("is_enabled")),
    )
    .or_else(|| {
        read_bool_value(
            usage_root
                .get("extraUsage")
                .and_then(|value| value.get("isEnabled")),
        )
    })
    .or_else(|| {
        read_bool_value(
            profile
                .get("endpoints")
                .and_then(|value| value.get("overageSpendLimit"))
                .and_then(|value| value.get("is_enabled")),
        )
    })
    .unwrap_or(extra_usage_pct.is_some() || usage_root.get("extra_usage").is_some());

    let has_window = five_hour.is_some() || seven_day.is_some() || seven_day_sonnet.is_some();
    if !has_window && !(limits_parsed.has_limits_array && extra_enabled) {
        return None;
    }

    let top_five_hour_reset = first_reset_path_candidates(
        Some(usage_root),
        &[
            &["five_hour", "resets_at"],
            &["five_hour", "reset_at"],
            &["fiveHour", "resetsAt"],
            &["fiveHour", "resetAt"],
            &["five_hour_reset_time"],
            &["fiveHourResetTime"],
        ],
    );
    let top_seven_day_reset = first_reset_path_candidates(
        Some(usage_root),
        &[
            &["seven_day", "resets_at"],
            &["seven_day", "reset_at"],
            &["sevenDay", "resetsAt"],
            &["sevenDay", "resetAt"],
            &["seven_day_reset_time"],
            &["sevenDayResetTime"],
        ],
    );
    let top_seven_day_sonnet_reset = first_reset_path_candidates(
        Some(usage_root),
        &[
            &["seven_day_sonnet", "resets_at"],
            &["seven_day_sonnet", "reset_at"],
            &["sevenDaySonnet", "resetsAt"],
            &["sevenDaySonnet", "resetAt"],
            &["seven_day_sonnet_reset_time"],
            &["sevenDaySonnetResetTime"],
        ],
    );

    let endpoints = profile.get("endpoints");
    Some(ClaudeQuota {
        five_hour_percentage: five_hour.unwrap_or(0),
        five_hour_reset_time: if limits_parsed.five_hour_percentage.is_some() {
            limits_parsed.five_hour_reset_time.or(top_five_hour_reset)
        } else {
            top_five_hour_reset
        },
        seven_day_percentage: seven_day.unwrap_or(0),
        seven_day_reset_time: if limits_parsed.seven_day_percentage.is_some() {
            limits_parsed.seven_day_reset_time.or(top_seven_day_reset)
        } else {
            top_seven_day_reset
        },
        seven_day_sonnet_percentage: seven_day_sonnet,
        seven_day_sonnet_reset_time: if limits_parsed.seven_day_sonnet_percentage.is_some() {
            limits_parsed.seven_day_sonnet_reset_time
        } else {
            top_seven_day_sonnet_reset
        },
        extra_usage_percentage: extra_enabled.then(|| extra_usage_pct.unwrap_or(0)),
        extra_usage_reset_time: first_reset_path_candidates(
            Some(usage_root),
            &[&["extra_usage", "resets_at"], &["extraUsage", "resetsAt"]],
        )
        .or_else(|| {
            first_reset_path_candidates(
                Some(profile),
                &[
                    &["endpoints", "overageSpendLimit", "resets_at"],
                    &["endpoints", "overageSpendLimit", "resetsAt"],
                ],
            )
        }),
        extra_usage_used_cents: first_i64_path_candidates(
            Some(usage_root),
            &[
                &["extra_usage", "used_credits"],
                &["extra_usage", "used_cents"],
                &["extraUsage", "usedCredits"],
            ],
        )
        .or_else(|| {
            first_i64_path_candidates(
                Some(profile),
                &[
                    &["endpoints", "overageSpendLimit", "used_credits"],
                    &["endpoints", "overageSpendLimit", "usedCredits"],
                    &["endpoints", "overageSpendLimit", "used_cents"],
                    &["endpoints", "overageSpendLimit", "usedCents"],
                ],
            )
        }),
        extra_usage_limit_cents: first_i64_path_candidates(
            Some(usage_root),
            &[
                &["extra_usage", "monthly_limit"],
                &["extra_usage", "limit_cents"],
                &["extraUsage", "monthlyLimit"],
            ],
        )
        .or_else(|| {
            first_i64_path_candidates(
                Some(profile),
                &[
                    &["endpoints", "overageSpendLimit", "monthly_limit"],
                    &["endpoints", "overageSpendLimit", "monthlyLimit"],
                    &["endpoints", "overageSpendLimit", "limit_cents"],
                    &["endpoints", "overageSpendLimit", "limitCents"],
                ],
            )
        }),
        raw_data: Some(if let Some(endpoints) = endpoints {
            json!({
                "source": "claude_desktop_web",
                "organizationUsage": endpoints.get("organizationUsage").cloned(),
                "subscriptionDetails": endpoints.get("subscriptionDetails").cloned(),
                "overageSpendLimit": endpoints.get("overageSpendLimit").cloned(),
            })
        } else {
            usage_root.clone()
        }),
    })
}

pub(super) fn normalize_cached_desktop_quota_from_raw(account: &mut ClaudeAccount) -> bool {
    if account.auth_mode != ClaudeAuthMode::DesktopOAuth {
        return false;
    }
    let Some(raw) = account.claude_usage_raw.as_ref() else {
        return false;
    };
    let Some(quota) = desktop_web_usage_to_quota(raw) else {
        return false;
    };
    let changed = account
        .quota
        .as_ref()
        .map(|current| !quota_matches(current, &quota))
        .unwrap_or(true);
    if changed {
        account.quota = Some(quota);
    }
    changed
}

pub(super) fn usage_to_quota(raw: &Value) -> ClaudeQuota {
    let limits_parsed = parse_official_usage_limits(raw);
    let five_hour = raw.get("five_hour");
    let seven_day = raw.get("seven_day");
    let seven_day_sonnet = raw
        .get("seven_day_sonnet")
        .or_else(|| raw.get("seven_day_sonnet_4"))
        .or_else(|| raw.get("seven_day_model"));
    let extra_usage = raw.get("extra_usage");

    let extra_enabled = extra_usage
        .and_then(|item| item.get("is_enabled"))
        .and_then(|item| item.as_bool())
        .unwrap_or(false);
    let extra_usage_percentage = extra_enabled.then(|| {
        clamp_percentage(read_f64_value(
            extra_usage.and_then(|item| item.get("utilization")),
        ))
    });

    let top_five_hour = five_hour
        .and_then(|item| read_f64_value(item.get("utilization")))
        .map(|val| clamp_percentage(Some(val)));
    let top_five_hour_reset = parse_reset_seconds(five_hour.and_then(|item| item.get("resets_at")));
    let top_seven_day = seven_day
        .and_then(|item| read_f64_value(item.get("utilization")))
        .map(|val| clamp_percentage(Some(val)));
    let top_seven_day_reset = parse_reset_seconds(seven_day.and_then(|item| item.get("resets_at")));
    let top_seven_day_sonnet = seven_day_sonnet
        .and_then(|item| read_f64_value(item.get("utilization")))
        .map(|val| clamp_percentage(Some(val)));
    let top_seven_day_sonnet_reset =
        parse_reset_seconds(seven_day_sonnet.and_then(|item| item.get("resets_at")));

    ClaudeQuota {
        five_hour_percentage: limits_parsed
            .five_hour_percentage
            .or(top_five_hour)
            .unwrap_or(0),
        five_hour_reset_time: if limits_parsed.five_hour_percentage.is_some() {
            limits_parsed.five_hour_reset_time.or(top_five_hour_reset)
        } else {
            top_five_hour_reset
        },
        seven_day_percentage: limits_parsed
            .seven_day_percentage
            .or(top_seven_day)
            .unwrap_or(0),
        seven_day_reset_time: if limits_parsed.seven_day_percentage.is_some() {
            limits_parsed.seven_day_reset_time.or(top_seven_day_reset)
        } else {
            top_seven_day_reset
        },
        seven_day_sonnet_percentage: limits_parsed
            .seven_day_sonnet_percentage
            .or(top_seven_day_sonnet),
        seven_day_sonnet_reset_time: if limits_parsed.seven_day_sonnet_percentage.is_some() {
            limits_parsed.seven_day_sonnet_reset_time
        } else {
            top_seven_day_sonnet_reset
        },
        extra_usage_percentage,
        extra_usage_reset_time: parse_reset_seconds(
            extra_usage.and_then(|item| item.get("resets_at")),
        ),
        extra_usage_used_cents: read_i64_value(
            extra_usage.and_then(|item| item.get("used_credits")),
        ),
        extra_usage_limit_cents: read_i64_value(
            extra_usage.and_then(|item| item.get("monthly_limit")),
        ),
        raw_data: Some(raw.clone()),
    }
}

#[test]
fn claude_desktop_usage_separates_account_model_and_surface_limits() {
    let limits = parse_official_usage_limits(&json!({"limits":[
        {"kind":"session","percent":99,"scope":{"surface":"claude_code"}},
        {"kind":"session","percent":12},
        {"kind":"weekly_scoped","percent":88,"scope":{"model":{"display_name":"Sonnet"}}},
        {"kind":"weekly","percent":34}
    ]}));
    assert_eq!(limits.five_hour_percentage, Some(12));
    assert_eq!(limits.seven_day_percentage, Some(34));
    assert_eq!(limits.seven_day_sonnet_percentage, Some(88));
}
