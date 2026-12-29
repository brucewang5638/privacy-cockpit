//! Local pricing table for API-equivalent cost estimation.
//! Always surfaced with `MetricCredibility::Estimated`.

pub struct ModelRate {
    pub input_per_m: f64,
    pub output_per_m: f64,
}

pub fn model_rate(model: &str) -> Option<ModelRate> {
    let m = model.trim().to_ascii_lowercase();
    if m.is_empty() || m == "unknown" || m == "—" {
        return None;
    }
    // Anthropic Claude
    if m.contains("opus") {
        return Some(ModelRate {
            input_per_m: 15.0,
            output_per_m: 75.0,
        });
    }
    if m.contains("sonnet") {
        return Some(ModelRate {
            input_per_m: 3.0,
            output_per_m: 15.0,
        });
    }
    if m.contains("haiku") {
        return Some(ModelRate {
            input_per_m: 0.8,
            output_per_m: 4.0,
        });
    }
    // OpenAI / Codex
    if m.contains("gpt-5") || m.contains("codex") {
        if m.contains("mini") {
            return Some(ModelRate {
                input_per_m: 0.4,
                output_per_m: 1.6,
            });
        }
        return Some(ModelRate {
            input_per_m: 1.75,
            output_per_m: 14.0,
        });
    }
    if m.contains("o3-mini") || m.contains("o4-mini") {
        return Some(ModelRate {
            input_per_m: 1.1,
            output_per_m: 4.4,
        });
    }
    if m.contains("o3") || m.contains("o1") {
        return Some(ModelRate {
            input_per_m: 10.0,
            output_per_m: 40.0,
        });
    }
    if m.contains("gpt-4.1-mini") || m.contains("gpt-4o-mini") {
        return Some(ModelRate {
            input_per_m: 0.15,
            output_per_m: 0.6,
        });
    }
    if m.contains("gpt-4.1") || m.contains("gpt-4o") {
        return Some(ModelRate {
            input_per_m: 2.5,
            output_per_m: 10.0,
        });
    }
    // Google Gemini
    if m.contains("gemini") {
        if m.contains("flash") {
            return Some(ModelRate {
                input_per_m: 0.15,
                output_per_m: 0.6,
            });
        }
        return Some(ModelRate {
            input_per_m: 1.25,
            output_per_m: 10.0,
        });
    }
    None
}

/// Returns `(estimated_usd, cache_savings_usd)`.
pub fn estimate_cost_usd(
    model: &str,
    input_tokens: u64,
    output_tokens: u64,
    thinking_tokens: u64,
    cache_read_tokens: u64,
    cache_write_tokens: u64,
) -> (f64, f64) {
    let Some(rate) = model_rate(model) else {
        return (0.0, 0.0);
    };
    let in_cost = (input_tokens as f64 / 1_000_000.0) * rate.input_per_m;
    let cache_write_cost = (cache_write_tokens as f64 / 1_000_000.0) * rate.input_per_m * 1.25;
    let cache_read_cost = (cache_read_tokens as f64 / 1_000_000.0) * rate.input_per_m * 0.1;
    let out_cost =
        ((output_tokens.saturating_add(thinking_tokens)) as f64 / 1_000_000.0) * rate.output_per_m;
    let estimated = in_cost + cache_write_cost + cache_read_cost + out_cost;
    let savings = (cache_read_tokens as f64 / 1_000_000.0) * rate.input_per_m * 0.9;
    (estimated, savings.max(0.0))
}
