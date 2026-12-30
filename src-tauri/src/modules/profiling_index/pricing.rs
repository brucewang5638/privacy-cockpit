//! Local reference pricing table for API-equivalent cost estimation.
//!
//! Guarantees:
//! - Missing or unknown model rates return `PricingStatus::Unpriced` (never `$0.00` free).
//! - Explicit free tiers (e.g. `:free`) return `PricingStatus::ExplicitFree`.
//! - Cache read/write multipliers follow each vendor's actual rule instead of a universal
//!   0.1x / 1.25x assumption.
//! - Reuses documented Gemini/Antigravity transition timestamps from
//!   `antigravity_token_usage::pricing` for exact cross-module consistency.

use crate::modules::antigravity_token_usage::pricing as agy_pricing;

use super::types::PricingStatus;

#[derive(Debug, Clone)]
pub struct ModelPricing {
    pub status: PricingStatus,
    pub input_per_m: f64,
    pub output_per_m: f64,
    pub cache_read_per_m: f64,
    pub cache_write_per_m: f64,
    pub cache_read_multiplier: Option<f64>,
    pub cache_write_multiplier: Option<f64>,
    pub source: Option<&'static str>,
}

impl ModelPricing {
    fn priced(
        input_per_m: f64,
        output_per_m: f64,
        cache_read_per_m: f64,
        cache_write_per_m: f64,
        source: &'static str,
    ) -> Self {
        let cr_mul = if input_per_m > 0.0 {
            Some(((cache_read_per_m / input_per_m) * 1000.0).round() / 1000.0)
        } else {
            None
        };
        let cw_mul = if input_per_m > 0.0 {
            Some(((cache_write_per_m / input_per_m) * 1000.0).round() / 1000.0)
        } else {
            None
        };
        Self {
            status: PricingStatus::Priced,
            input_per_m,
            output_per_m,
            cache_read_per_m,
            cache_write_per_m,
            cache_read_multiplier: cr_mul,
            cache_write_multiplier: cw_mul,
            source: Some(source),
        }
    }

    fn explicit_free(source: &'static str) -> Self {
        Self {
            status: PricingStatus::ExplicitFree,
            input_per_m: 0.0,
            output_per_m: 0.0,
            cache_read_per_m: 0.0,
            cache_write_per_m: 0.0,
            cache_read_multiplier: Some(0.0),
            cache_write_multiplier: Some(0.0),
            source: Some(source),
        }
    }

    fn unpriced() -> Self {
        Self::unpriced_with_reason(None)
    }

    fn unpriced_with_reason(reason: Option<&'static str>) -> Self {
        Self {
            status: PricingStatus::Unpriced,
            input_per_m: 0.0,
            output_per_m: 0.0,
            cache_read_per_m: 0.0,
            cache_write_per_m: 0.0,
            cache_read_multiplier: None,
            cache_write_multiplier: None,
            source: reason,
        }
    }
}

#[derive(Debug, Clone, Copy, Default)]
pub struct CostBreakdown {
    pub status: Option<PricingStatus>,
    pub estimated_usd: f64,
    pub cache_savings_usd: f64,
    pub priced_tokens: u64,
    pub unpriced_tokens: u64,
    pub free_tokens: u64,
}

/// Resolve reference pricing metadata for a model at an optional UTC timestamp (ms).
pub fn resolve_model_pricing(model: &str, ts_ms: Option<i64>) -> ModelPricing {
    let m = model.trim().to_ascii_lowercase();
    if m.is_empty() || m == "unknown" || m == "—" {
        return ModelPricing::unpriced();
    }

    // Explicit free-tier suffix documented by providers/routers (never guess from arbitrary substrings).
    if m.ends_with(":free") || m.ends_with("-free") && m.contains("openrouter") {
        return ModelPricing::explicit_free("明确免费档位 (:free)");
    }

    // Anthropic Claude — exact per-model matching; never merge Opus 5 into Opus 5.5 or catch 4.7/4.8!
    // Cache write uses Anthropic's 5-minute TTL assumption (1.25x base input).
    if m.starts_with("claude-opus-5-5") {
        let r = agy_pricing::resolve_model_pricing_at(&m, ts_ms);
        return ModelPricing::priced(
            r.input_usd_per_million,
            r.output_usd_per_million,
            r.cache_read_usd_per_million,
            r.cache_write_usd_per_million,
            "Anthropic 官方标准 API 参考价 (Opus 5.5: $4/$20, 5% 缓存读 / 5m 写 1.25x)",
        );
    }
    if m.starts_with("claude-opus-5") {
        let r = agy_pricing::resolve_model_pricing_at(&m, ts_ms);
        return ModelPricing::priced(
            r.input_usd_per_million,
            r.output_usd_per_million,
            r.cache_read_usd_per_million,
            r.cache_write_usd_per_million,
            "Anthropic 官方标准 API 参考价 (Opus 5: $5/$25, 10% 缓存读 / 5m 写 1.25x)",
        );
    }
    if m.starts_with("claude-fable-5-2") {
        let r = agy_pricing::resolve_model_pricing_at(&m, ts_ms);
        return ModelPricing::priced(
            r.input_usd_per_million,
            r.output_usd_per_million,
            r.cache_read_usd_per_million,
            r.cache_write_usd_per_million,
            "Anthropic 官方标准 API 参考价 (Fable 5.2: $8/$40, 2.5% 缓存读 / 5m 写 1.25x)",
        );
    }
    if m.starts_with("claude-opus-4-5") || m.starts_with("claude-opus-4-6") {
        let r = agy_pricing::resolve_model_pricing_at(&m, ts_ms);
        return ModelPricing::priced(
            r.input_usd_per_million,
            r.output_usd_per_million,
            r.cache_read_usd_per_million,
            r.cache_write_usd_per_million,
            "Anthropic 官方标准 API 参考价 (Opus 4.5/4.6: $5/$25, 10% 缓存读 / 5m 写 1.25x)",
        );
    }
    if m == "claude-opus-4"
        || m.starts_with("claude-opus-4-0")
        || m.starts_with("claude-opus-4-1")
        || m.starts_with("claude-opus-4@")
        || m.starts_with("claude-opus-4-2025")
    {
        let r = agy_pricing::resolve_model_pricing_at(&m, ts_ms);
        return ModelPricing::priced(
            r.input_usd_per_million,
            r.output_usd_per_million,
            r.cache_read_usd_per_million,
            r.cache_write_usd_per_million,
            "Anthropic 官方标准 API 参考价 (Opus 4/4.1: $15/$75, 10% 缓存读 / 5m 写 1.25x)",
        );
    }
    if m.starts_with("claude-sonnet-") || m.starts_with("claude-haiku-") {
        let r = agy_pricing::resolve_model_pricing_at(&m, ts_ms);
        return ModelPricing::priced(
            r.input_usd_per_million,
            r.output_usd_per_million,
            r.cache_read_usd_per_million,
            r.cache_write_usd_per_million,
            "Anthropic 官方标准 API 参考价 (5m 写 1.25x 假设)",
        );
    }
    if m.starts_with("claude-") {
        return ModelPricing::unpriced_with_reason(Some("未匹配参考价"));
    }

    // Google Gemini — reuse documented Antigravity schedule (no fallback for unknown Gemini names).
    if m.contains("gemini") {
        let is_known_gemini = m.contains("argon")
            || m.contains("carbon")
            || m.contains("neon")
            || m.contains("hydrogen")
            || m.contains("helium")
            || m.contains("flash-worker")
            || m.contains("pro-orchestrator")
            || m.contains("3.1-pro")
            || m.contains("3-pro")
            || m.contains("2.5-pro")
            || m.contains("2.5-flash-lite")
            || m.contains("3.1-flash-lite")
            || m.contains("3-flash-lite")
            || m.contains("3.8-flash")
            || m.contains("3.1-flash")
            || m.contains("3-flash")
            || m.contains("2.5-flash")
            || m.contains("2.0-flash")
            || m.contains("1.5-pro")
            || m.contains("1.5-flash");
        if is_known_gemini {
            if m.contains("2.0-flash") {
                return ModelPricing::priced(0.10, 0.40, 0.025, 0.10, "Google Gemini 公开 API 参考价 (25% 缓存读 / 1.0x)");
            }
            if m.contains("1.5-pro") {
                return ModelPricing::priced(1.25, 5.00, 0.3125, 1.25, "Google Gemini 公开 API 参考价 (25% 缓存读 / 1.0x)");
            }
            if m.contains("1.5-flash") {
                return ModelPricing::priced(0.075, 0.30, 0.01875, 0.075, "Google Gemini 公开 API 参考价 (25% 缓存读 / 1.0x)");
            }
            let r = agy_pricing::resolve_model_pricing_at(&m, ts_ms);
            return ModelPricing::priced(
                r.input_usd_per_million,
                r.output_usd_per_million,
                r.cache_read_usd_per_million,
                r.cache_write_usd_per_million,
                "Google Gemini / 工作台参考价",
            );
        }
        return ModelPricing::unpriced();
    }

    // OpenAI / Codex — do NOT guess prices for `gpt-6*` or non-public custom suffixes!
    if m.starts_with("gpt-6") {
        return ModelPricing::unpriced();
    }
    if m.starts_with("gpt-5") || m.starts_with("codex") {
        // OpenAI prompt caching: no 1.25x cache-write surcharge (1.0x / 0.0x write), 10% read.
        if m.contains("mini") {
            return ModelPricing::priced(0.40, 1.60, 0.04, 0.40, "OpenAI 公开 API 参考价 (10% 缓存读 / 无写加价)");
        }
        return ModelPricing::priced(1.75, 14.00, 0.175, 1.75, "OpenAI 公开 API 参考价 (10% 缓存读 / 无写加价)");
    }
    if m.starts_with("gpt-4.1-mini") || m.starts_with("gpt-4o-mini") {
        let cr_mul = if m.starts_with("gpt-4.1") { 0.25 } else { 0.50 };
        let input = 0.15;
        return ModelPricing::priced(
            input,
            0.60,
            input * cr_mul,
            input,
            "OpenAI 公开 API 参考价 (无写加价)",
        );
    }
    if m.starts_with("gpt-4.1") {
        return ModelPricing::priced(2.00, 8.00, 0.50, 2.00, "OpenAI 公开 API 参考价 (25% 缓存读 / 无写加价)");
    }
    if m.starts_with("gpt-4o") {
        return ModelPricing::priced(2.50, 10.00, 1.25, 2.50, "OpenAI 公开 API 参考价 (50% 缓存读 / 无写加价)");
    }
    if m.starts_with("o3-mini") || m.starts_with("o4-mini") {
        return ModelPricing::priced(1.10, 4.40, 0.55, 1.10, "OpenAI 公开 API 参考价 (50% 缓存读 / 无写加价)");
    }
    if m.starts_with("o3") || m.starts_with("o1") {
        return ModelPricing::priced(10.00, 40.00, 5.00, 10.00, "OpenAI 公开 API 参考价 (50% 缓存读 / 无写加价)");
    }
    if m.starts_with("gpt-oss-120b") {
        return ModelPricing::priced(0.15, 0.60, 0.075, 0.15, "开源权重托管 API 参考价");
    }

    // DeepSeek public models (`deepseek-v4*` has peak/off-peak pricing — mark explicitly as unadapted).
    if m.starts_with("deepseek-v4") {
        return ModelPricing::unpriced_with_reason(Some("公开存在峰谷分时价，暂未适配分时计费"));
    }
    if m == "deepseek-chat" || m.starts_with("deepseek-v3.1") || m.starts_with("deepseek-v3.2") {
        return ModelPricing::priced(0.28, 0.42, 0.028, 0.28, "DeepSeek 公开 API 参考价 (10% 缓存读 / 无写加价)");
    }
    if m.starts_with("deepseek-v3") {
        return ModelPricing::priced(0.27, 1.10, 0.07, 0.27, "DeepSeek 公开 API 参考价 (26% 缓存读 / 无写加价)");
    }
    if m == "deepseek-reasoner" || m.starts_with("deepseek-r1") {
        return ModelPricing::priced(0.55, 2.19, 0.14, 0.55, "DeepSeek 公开 API 参考价 (25% 缓存读 / 无写加价)");
    }

    ModelPricing::unpriced()
}

/// Compute full cost + pricing-coverage breakdown for one token event.
pub fn estimate_cost_breakdown(
    model: &str,
    ts_ms: Option<i64>,
    input_tokens: u64,
    output_tokens: u64,
    thinking_tokens: u64,
    cache_read_tokens: u64,
    cache_write_tokens: u64,
) -> CostBreakdown {
    let total_tokens = input_tokens
        .saturating_add(output_tokens)
        .saturating_add(thinking_tokens)
        .saturating_add(cache_read_tokens)
        .saturating_add(cache_write_tokens);
    let pricing = resolve_model_pricing(model, ts_ms);

    match pricing.status {
        PricingStatus::ExplicitFree => CostBreakdown {
            status: Some(PricingStatus::ExplicitFree),
            estimated_usd: 0.0,
            cache_savings_usd: 0.0,
            priced_tokens: 0,
            unpriced_tokens: 0,
            free_tokens: total_tokens,
        },
        PricingStatus::Unpriced => CostBreakdown {
            status: Some(PricingStatus::Unpriced),
            estimated_usd: 0.0,
            cache_savings_usd: 0.0,
            priced_tokens: 0,
            unpriced_tokens: total_tokens,
            free_tokens: 0,
        },
        PricingStatus::Priced => {
            let in_cost = (input_tokens as f64 / 1_000_000.0) * pricing.input_per_m;
            let cw_cost = (cache_write_tokens as f64 / 1_000_000.0) * pricing.cache_write_per_m;
            let cr_cost = (cache_read_tokens as f64 / 1_000_000.0) * pricing.cache_read_per_m;
            let out_cost = ((output_tokens.saturating_add(thinking_tokens)) as f64 / 1_000_000.0)
                * pricing.output_per_m;
            let estimated = in_cost + cw_cost + cr_cost + out_cost;
            let savings = (cache_read_tokens as f64 / 1_000_000.0)
                * (pricing.input_per_m - pricing.cache_read_per_m).max(0.0);
            CostBreakdown {
                status: Some(PricingStatus::Priced),
                estimated_usd: if estimated.is_finite() { estimated.max(0.0) } else { 0.0 },
                cache_savings_usd: if savings.is_finite() { savings.max(0.0) } else { 0.0 },
                priced_tokens: total_tokens,
                unpriced_tokens: 0,
                free_tokens: 0,
            }
        }
    }
}

/// Convenience wrapper preserving tuple return for callers needing only USD totals.
pub fn estimate_cost_usd(
    model: &str,
    input_tokens: u64,
    output_tokens: u64,
    thinking_tokens: u64,
    cache_read_tokens: u64,
    cache_write_tokens: u64,
) -> (f64, f64) {
    let b = estimate_cost_breakdown(
        model,
        None,
        input_tokens,
        output_tokens,
        thinking_tokens,
        cache_read_tokens,
        cache_write_tokens,
    );
    (b.estimated_usd, b.cache_savings_usd)
}
