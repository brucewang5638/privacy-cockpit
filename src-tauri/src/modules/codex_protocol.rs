use serde_json::{json, Map, Value};
use std::collections::HashSet;
use std::sync::{Arc, OnceLock};

const CODEX_AUTO_REVIEW_MODEL_ID: &str = "codex-auto-review";
const CODEX_RESERVE_MODEL_ID: &str = "gpt-reserve";
const CODEX_RESERVE_TEMPLATE_MODEL_ID: &str = "gpt-5.6-luna";
/// 额度兜底模型对客户端展示的名称（跟随官方 5.6 命名）。
pub(crate) const CODEX_RESERVE_DISPLAY_NAME: &str = "GPT-5.6 Reserve";
const CODEX_MODEL_CATALOG_TEMPLATE_SLUG: &str = "gpt-5.6-sol";

/// Codex 客户端模型目录统一的压缩格式哈希（comp_hash）。
///
/// 各模型带不同 comp_hash 时，客户端在切换模型后会触发 PreTurn 自动压缩
/// （`run_auto_compact{reason=CompHashChanged}`），与当前 token 用量无关；
/// 统一为最新官方值即可避免混合模型目录内切换模型被强制重建上下文。
pub(crate) const CODEX_CLIENT_COMP_HASH: &str = "3000";
pub(crate) const DEFAULT_CONTEXT_WINDOW: i64 = 272_000;
/// 未知 / 自定义 Codex 模型的兜底上限。
///
/// 兜底不再声明 1M 上限：1M 级上下文属于具体模型的真实能力值，只能来自模型目录或
/// 用户显式覆盖；兜底一律与 `DEFAULT_CONTEXT_WINDOW` 保持一致，避免客户端按 1M
/// 上报所有第三方模型。
const DEFAULT_MAX_CONTEXT_WINDOW: i64 = DEFAULT_CONTEXT_WINDOW;
const LOCAL_PROXY_BYPASS_HOSTS: [&str; 5] =
    ["127.0.0.1", "127.0.0.0/8", "localhost", "::1", "::1/128"];

/// Codex 客户端「上下文 / 压缩」统一口径：压缩阈值固定取上下文窗口的 90%。
pub(crate) const AUTO_COMPACT_RATIO_PERCENT: i64 = 90;

/// 按统一口径派生自动压缩阈值：`context_window * 90 / 100`（整数除法，向下取整）。
///
/// 例：`516000 -> 464400`、`1000000 -> 900000`、`272000 -> 244800`、`128000 -> 115200`。
/// 非正输入返回 0，调用方据此判断「无法派生」。
pub(crate) fn derived_auto_compact_token_limit(context_window: i64) -> i64 {
    if context_window <= 0 {
        return 0;
    }
    context_window.saturating_mul(AUTO_COMPACT_RATIO_PERCENT) / 100
}

/// 为单个模型条目补齐压缩阈值：声明了 `context_window` 但缺少、非正或大于等于窗口的
/// 压缩阈值时，按统一口径派生写入；合法的显式阈值保持原样。
pub(crate) fn ensure_model_auto_compact_limit(object: &mut Map<String, Value>) -> bool {
    let Some(context_window) = object
        .get("context_window")
        .and_then(Value::as_i64)
        .filter(|value| *value > 0)
    else {
        return false;
    };
    let existing = object
        .get("auto_compact_token_limit")
        .and_then(Value::as_i64)
        .filter(|value| *value > 0);
    // 已声明的压缩阈值必须小于上下文窗口，否则视为无效并重新派生。
    if existing.is_some_and(|value| value < context_window) {
        return false;
    }
    object.insert(
        "auto_compact_token_limit".to_string(),
        json!(derived_auto_compact_token_limit(context_window)),
    );
    true
}

/// 为整个 Codex 客户端模型目录补齐压缩阈值（统一口径的收口点）。
///
/// 只要条目声明了 `context_window > 0`，就必定带 `auto_compact_token_limit`；
/// 内置模板、`gpt-reserve`、模板回落条目与外部覆盖都不再留空。
pub(crate) fn ensure_client_model_auto_compact_limits(catalog: &mut Value) -> bool {
    let Some(models) = catalog.get_mut("models").and_then(Value::as_array_mut) else {
        return false;
    };
    let mut changed = false;
    for model in models {
        if let Some(object) = model.as_object_mut() {
            changed |= ensure_model_auto_compact_limit(object);
        }
    }
    changed
}

pub fn merge_local_no_proxy(raw: &str) -> String {
    let mut seen = HashSet::new();
    let mut items = Vec::new();

    for item in raw.split(',') {
        let trimmed = item.trim();
        if trimmed.is_empty() {
            continue;
        }
        if seen.insert(trimmed.to_ascii_lowercase()) {
            items.push(trimmed.to_string());
        }
    }

    for host in LOCAL_PROXY_BYPASS_HOSTS {
        if seen.insert(host.to_ascii_lowercase()) {
            items.push(host.to_string());
        }
    }

    items.join(",")
}

pub fn build_codex_client_models_response(model_ids: &[String]) -> Value {
    let models = model_ids
        .iter()
        .enumerate()
        .map(|(index, model_id)| build_codex_client_model(model_id, index))
        .collect::<Vec<_>>();

    json!({ "models": models })
}

#[cfg(test)]
pub fn build_codex_client_models_response_with_model_definitions(
    definitions: &[(String, String)],
) -> Value {
    let definitions = definitions
        .iter()
        .map(|(model_id, display_name)| (model_id.clone(), display_name.clone(), None))
        .collect::<Vec<_>>();
    build_codex_client_models_response_with_model_definitions_and_reasoning(&definitions)
}

pub fn build_codex_client_models_response_with_model_definitions_and_reasoning(
    definitions: &[(String, String, Option<Vec<String>>)],
) -> Value {
    let models = definitions
        .iter()
        .enumerate()
        .map(|(index, (model_id, display_name, reasoning_efforts))| {
            let mut model = build_codex_client_model(model_id, index);
            if let Some(object) = model.as_object_mut() {
                object.insert(
                    "display_name".to_string(),
                    Value::String(display_name.clone()),
                );
                object.insert(
                    "description".to_string(),
                    Value::String(display_name.clone()),
                );
                if let Some(reasoning_efforts) = reasoning_efforts {
                    apply_reasoning_effort_override(object, reasoning_efforts);
                }
            }
            model
        })
        .collect::<Vec<_>>();
    json!({ "models": models })
}

pub fn apply_model_context_overrides(
    catalog: &mut Value,
    definitions: &[(String, Option<i64>, Option<i64>)],
) {
    let Some(models) = catalog.get_mut("models").and_then(Value::as_array_mut) else {
        return;
    };
    for model in models {
        let Some(slug) = model
            .get("slug")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
        else {
            continue;
        };
        let Some((_, context_window, auto_compact_token_limit)) = definitions
            .iter()
            .find(|(model_id, _, _)| model_id.trim().eq_ignore_ascii_case(slug))
        else {
            continue;
        };
        let Some(object) = model.as_object_mut() else {
            continue;
        };
        // 上下文窗口与压缩阈值必须成对出现：只给了压缩阈值属于半边配置，直接忽略，
        // 保持「跟随官方」语义（客户端继续使用官方目录值）。
        let Some(context_window) = context_window.filter(|value| *value > 0) else {
            continue;
        };
        object.insert("context_window".to_string(), json!(context_window));
        object.insert("max_context_window".to_string(), json!(context_window));
        let auto_compact_token_limit = auto_compact_token_limit
            .filter(|value| *value > 0 && *value < context_window)
            .unwrap_or_else(|| derived_auto_compact_token_limit(context_window));
        object.insert(
            "auto_compact_token_limit".to_string(),
            json!(auto_compact_token_limit),
        );
    }
}

/// Offer Reserve for explicit selection regardless of current account quota.
/// Luna is a capability fallback only; dispatch still checks account eligibility.
pub(crate) fn ensure_codex_reserve_fallback(catalog: &mut Value) {
    let Some(models) = catalog.get_mut("models").and_then(Value::as_array_mut) else {
        return;
    };
    if let Some(reserve) = models.iter_mut().find(|model| {
        model["slug"]
            .as_str()
            .is_some_and(|slug| slug.eq_ignore_ascii_case(CODEX_RESERVE_MODEL_ID))
    }) {
        reserve["visibility"] = json!("list");
        return;
    }
    let reserve = build_codex_client_model(CODEX_RESERVE_MODEL_ID, models.len());
    models.push(reserve);
}

pub(crate) const CODEX_REASONING_EFFORT_ORDER: &[&str] =
    &["low", "medium", "high", "xhigh", "max", "ultra"];

pub(crate) fn canonical_reasoning_level_entry(effort: &str) -> Value {
    let catalog = codex_client_model_catalog();
    if let Some(models) = catalog.get("models").and_then(Value::as_array) {
        if let Some(level) = models.iter().find_map(|model| {
            model
                .get("supported_reasoning_levels")
                .and_then(Value::as_array)?
                .iter()
                .find(|entry| entry.get("effort").and_then(Value::as_str) == Some(effort))
                .cloned()
        }) {
            return level;
        }
    }
    let description = match effort {
        "low" => "Fast responses with lighter reasoning",
        "medium" => "Balances speed and reasoning depth for everyday tasks",
        "high" => "Greater reasoning depth for complex problems",
        "xhigh" => "Extra high reasoning depth for complex problems",
        "max" => "Maximum reasoning depth for the hardest problems",
        "ultra" => "Extended maximum reasoning depth for multi-agent tasks",
        _ => effort,
    };
    json!({ "effort": effort, "description": description })
}

fn apply_reasoning_effort_override(object: &mut Map<String, Value>, efforts: &[String]) {
    let levels = object
        .get("supported_reasoning_levels")
        .and_then(Value::as_array)
        .cloned()
        .or_else(|| {
            codex_client_model_template("gpt-5.6-sol")
                .0
                .get("supported_reasoning_levels")
                .and_then(Value::as_array)
                .cloned()
        })
        .unwrap_or_default();
    let mut selected = efforts
        .iter()
        .filter_map(|effort| {
            let normalized = effort.trim().to_ascii_lowercase();
            if !CODEX_REASONING_EFFORT_ORDER.contains(&normalized.as_str()) {
                return None;
            }
            levels
                .iter()
                .find(|level| level.get("effort").and_then(Value::as_str) == Some(normalized.as_str()))
                .cloned()
                .or_else(|| Some(canonical_reasoning_level_entry(&normalized)))
        })
        .collect::<Vec<_>>();
    if selected.is_empty() {
        return;
    }
    // Capture the old input-order fallback before canonicalizing the output.
    let current_default = object
        .get("default_reasoning_level")
        .and_then(Value::as_str)
        .filter(|default| {
            selected
                .iter()
                .any(|level| level["effort"].as_str() == Some(default))
        })
        .map(str::to_owned)
        .or_else(|| selected.first()?.get("effort")?.as_str().map(str::to_owned));
    selected.sort_by_key(|level| {
        CODEX_REASONING_EFFORT_ORDER
            .iter()
            .position(|effort| level["effort"].as_str() == Some(effort))
            .unwrap_or(usize::MAX)
    });
    selected.dedup_by(|a, b| a["effort"] == b["effort"]);
    object.insert(
        "supported_reasoning_levels".to_string(),
        Value::Array(selected),
    );
    if let Some(default) = current_default {
        object.insert(
            "default_reasoning_level".to_string(),
            Value::String(default),
        );
    }
}

pub(crate) fn managed_codex_model_ids() -> Vec<String> {
    managed_codex_model_ids_from_catalog(codex_client_model_catalog().as_ref())
}

fn managed_codex_model_ids_from_catalog(catalog: &Value) -> Vec<String> {
    // Provider metadata shares the client template catalog but is not part of
    // the official Codex account's default model entitlement.
    let is_codex_model = |model: &&Value| {
        model.get("slug").and_then(Value::as_str).is_some_and(|slug| {
            let slug = slug.trim().to_ascii_lowercase();
            slug.starts_with("gpt-") || slug.starts_with("codex-")
        })
    };
    let overrides = catalog
        .get("model_overrides")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(is_codex_model)
        .collect::<Vec<_>>();
    let uses_overrides = !overrides.is_empty();
    let models = if uses_overrides {
        let mut overrides = overrides;
        // An older upstream override list may predate the models shipped with this host.
        for model in catalog["models"].as_array().into_iter().flatten() {
            let Some(slug) = model["slug"].as_str() else { continue };
            if super::codex_model_catalog::GPT_6_2_MODELS.contains(&slug)
                && model["visibility"] == "list"
                && model["use_responses_lite"] == true
                && !overrides.iter().any(|model| model["slug"].as_str().is_some_and(|id| id.eq_ignore_ascii_case(slug)))
            {
                overrides.push(model);
            }
        }
        overrides
    } else {
        catalog.get("models").and_then(Value::as_array)
            .into_iter().flatten().filter(is_codex_model).collect()
    };

    let mut model_ids = models
        .into_iter()
        .filter(|model| {
            uses_overrides
                || (model
                    .get("use_responses_lite")
                    .and_then(Value::as_bool)
                    .unwrap_or(false)
                    && !model
                        .get("visibility")
                        .and_then(Value::as_str)
                        .is_some_and(|visibility| visibility.eq_ignore_ascii_case("hide")))
        })
        .filter_map(|model| model.get("slug").and_then(Value::as_str))
        .map(str::trim)
        .filter(|model| {
            !model.is_empty() && !crate::modules::codex_account::is_retired_gpt55_model(model)
        })
        .map(str::to_string)
        .collect::<Vec<_>>();

    model_ids.sort_by_key(|model| {
        super::codex_model_catalog::recommended_model_rank(model).unwrap_or(usize::MAX)
    });

    model_ids
}

fn normalize_codex_model_visibility(fields: &mut Map<String, Value>) {
    if fields.get("visibility").and_then(Value::as_str) == Some("show") {
        fields.insert("visibility".into(), json!("list"));
    }
}

fn build_codex_client_model(model_id: &str, index: usize) -> Value {
    let visibility = if matches!(
        model_id,
        CODEX_AUTO_REVIEW_MODEL_ID
            | "gpt-image-2"
            | "gpt-image-2.5"
            | "grok-imagine-image"
            | "grok-imagine-video"
            | "grok-imagine-image-quality"
    ) {
        "hide"
    } else {
        "list"
    };

    let (mut model, is_catalog_model) = codex_client_model_template(model_id);
    let object = model
        .as_object_mut()
        .expect("Codex client model template should be a JSON object");
    object.insert("slug".to_string(), Value::String(model_id.to_string()));
    if let Some(priority) = super::codex_model_catalog::recommended_model_rank(model_id) {
        object.insert("priority".into(), json!(priority));
    }
    if model_id.trim().eq_ignore_ascii_case(CODEX_RESERVE_MODEL_ID) {
        object.insert(
            "display_name".to_string(),
            json!(CODEX_RESERVE_DISPLAY_NAME),
        );
        object.insert("visibility".to_string(), json!("list"));
    }
    if !is_catalog_model {
        // An unknown provider must not inherit new Sol-only execution modes.
        object.insert("multi_agent_version".into(), Value::Null);
        object.insert("minimal_client_version".into(), json!("0.124.0"));
        object.insert("tool_mode".into(), Value::Null);
        object.insert("use_responses_lite".into(), json!(false));
        object.insert("include_skills".into(), json!(true));
        object.insert("default_reasoning_level".into(), json!("medium"));
        object.insert(
            "supported_reasoning_levels".into(),
            json!([
                {"effort":"low","description":"Low"},
                {"effort":"medium","description":"Medium"},
                {"effort":"high","description":"High"},
                {"effort":"xhigh","description":"Extra high"}
            ]),
        );
        let display_name = display_name_for_model(model_id);
        object.insert(
            "display_name".to_string(),
            Value::String(display_name.clone()),
        );
        object.insert("description".to_string(), Value::String(display_name));
        object.insert("context_window".to_string(), json!(DEFAULT_CONTEXT_WINDOW));
        object.insert(
            "max_context_window".to_string(),
            json!(DEFAULT_MAX_CONTEXT_WINDOW),
        );
        object.insert(
            "auto_compact_token_limit".to_string(),
            json!(derived_auto_compact_token_limit(DEFAULT_CONTEXT_WINDOW)),
        );
        object.insert("priority".to_string(), json!(1000 + index));
        object.insert(
            "additional_speed_tiers".to_string(),
            Value::Array(Vec::new()),
        );
        object.insert("service_tiers".to_string(), Value::Array(Vec::new()));
        inherit_routed_gpt_capabilities(object, model_id);
        // Grok 平台模型由第三方 executor 承接，官方模型目录没有对应条目。
        // 缺少 multi_agent_version 时 Codex 客户端不会为这些模型注入子智能体
        // 协作工具（spawn/send/wait 等），会话里就表现为「找不到协作工具」。
        if is_grok_codex_model(model_id) {
            object.insert(
                "multi_agent_version".to_string(),
                json!(GROK_MULTI_AGENT_VERSION),
            );
            object.insert(
                "minimal_client_version".to_string(),
                json!(GROK_MINIMAL_CLIENT_VERSION),
            );
        }
    }
    if visibility == "hide" || !object.contains_key("visibility") {
        object.insert(
            "visibility".to_string(),
            Value::String(visibility.to_string()),
        );
    }
    normalize_codex_model_visibility(object);
    object.insert("supported_in_api".to_string(), Value::Bool(true));
    object.insert("availability_nux".to_string(), Value::Null);
    object.insert("upgrade".to_string(), Value::Null);
    object.insert(
        "comp_hash".to_string(),
        Value::String(CODEX_CLIENT_COMP_HASH.to_string()),
    );
    apply_deepseek_multi_agent_capability(&mut model);
    // 统一口径收口：任何声明了上下文窗口的条目（内置模板、模板回落、外部覆盖）都必须
    // 带自动压缩阈值，避免目录里出现「有窗口无阈值」的空档。
    if let Some(object) = model.as_object_mut() {
        ensure_model_auto_compact_limit(object);
    }
    model
}

/// 只为已适配的 DeepSeek 模型补协作声明；必须在模板覆盖之后调用。
pub(crate) fn apply_deepseek_multi_agent_capability(model: &mut Value) {
    let slug = model
        .get("slug")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let id = slug
        .trim()
        .rsplit('/')
        .next()
        .unwrap_or_default()
        .to_ascii_lowercase();
    if !matches!(
        id.as_str(),
        "deepseek-flash" | "deepseek-v4-flash" | "deepseek-v4-pro"
    ) {
        return;
    }
    model["multi_agent_version"] = json!("v2");
}

fn codex_client_model_catalog() -> Arc<Value> {
    crate::modules::codex_model_catalog::snapshot()
}

/// Returns only a known model's metadata, never the client bootstrap fallback.
pub(crate) fn known_codex_model_template(model_id: &str) -> Option<Value> {
    let (template, known) = codex_client_model_template(model_id);
    known.then_some(template)
}

pub(crate) fn routed_gpt_id(model_id: &str) -> Option<&str> {
    let (namespace, upstream) = model_id.split_once('/')?;
    (!namespace.is_empty() && upstream.starts_with("gpt-") && !upstream.contains('/'))
        .then_some(upstream)
}

// A catalog may supply only model_messages (e.g. Astra). Keeping the
// fallback's base_instructions as well would mix two different prompts.
pub(crate) fn copy_instructions(object: &mut Map<String, Value>, template: &Value) {
    for field in ["base_instructions", "model_messages"] {
        if let Some(value) = template.get(field) {
            object.insert(field.into(), value.clone());
        } else {
            object.remove(field);
        }
    }
}

fn inherit_routed_gpt_capabilities(object: &mut Map<String, Value>, model_id: &str) {
    let Some(template) = routed_gpt_id(model_id).and_then(known_codex_model_template) else {
        return;
    };
    copy_instructions(object, &template);
    for field in [
        "supported_reasoning_levels",
        "default_reasoning_level",
        "service_tiers",
        "additional_speed_tiers",
        "context_window",
        "max_context_window",
        "auto_compact_token_limit",
    ] {
        if let Some(value) = template.get(field) {
            object.insert(field.to_string(), value.clone());
        }
    }
}

/// Grok 平台模型沿用的官方多智能体协议版本；与官方 DeepSeek 条目保持一致。
const GROK_MULTI_AGENT_VERSION: &str = "v2";
/// 声明 v2 协作能力所需的最低客户端版本，取官方同代模型的值。
const GROK_MINIMAL_CLIENT_VERSION: &str = "0.144.0";

fn is_grok_codex_model(model_id: &str) -> bool {
    let model_id = model_id.trim();
    crate::modules::codex_account::GROK_CODEX_MODELS
        .iter()
        .any(|id| id.eq_ignore_ascii_case(model_id))
}

fn codex_client_model_template(model_id: &str) -> (Value, bool) {
    if let Some(model) = deepseek_model_template(model_id) {
        return (model, true);
    }
    let payload = codex_client_model_catalog();
    let models = payload
        .get("models")
        .and_then(Value::as_array)
        .expect("Codex client model templates should include models");
    if let Some(model) = models.iter().find(|model| {
        model
            .get("slug")
            .and_then(Value::as_str)
            .is_some_and(|slug| slug.eq_ignore_ascii_case(model_id))
    }) {
        return (model.clone(), true);
    }

    if model_id.eq_ignore_ascii_case(CODEX_RESERVE_MODEL_ID) {
        if let Some(luna) = models
            .iter()
            .find(|model| model["slug"].as_str() == Some(CODEX_RESERVE_TEMPLATE_MODEL_ID))
        {
            return (luna.clone(), true);
        }
    }

    // 未知型号借一个条目做能力模板。优先官方兜底型号，但它随时可能被上游下线，
    // 因此退而取上下文窗口最小的可见条目：对未知模型而言这是最保守的假设，
    // 不会让它虚报出远超实际的上下文。
    let default_model = models
        .iter()
        .find(|model| {
            model.get("slug").and_then(Value::as_str) == Some(CODEX_MODEL_CATALOG_TEMPLATE_SLUG)
        })
        .or_else(|| {
            models
                .iter()
                .filter(|model| model.get("context_window").and_then(Value::as_i64).is_some())
                .min_by_key(|model| model["context_window"].as_i64().unwrap_or(i64::MAX))
        })
        .or_else(|| models.first())
        .cloned()
        .expect("Codex client model catalog should not be empty");
    let Some(model_override) = payload
        .get("model_overrides")
        .and_then(Value::as_array)
        .and_then(|overrides| {
            overrides.iter().find(|model| {
                model
                    .get("slug")
                    .and_then(Value::as_str)
                    .is_some_and(|slug| slug.eq_ignore_ascii_case(model_id))
            })
        })
    else {
        return (default_model, false);
    };

    let mut model = default_model;
    let target = model
        .as_object_mut()
        .expect("Codex client model template should be a JSON object");
    for (key, value) in model_override
        .as_object()
        .expect("Codex client model override should be a JSON object")
    {
        target.insert(key.clone(), value.clone());
    }
    (model, true)
}

/// Recognize DeepSeek model IDs, including namespaced relay IDs.
pub(crate) fn is_deepseek_model(model_id: &str) -> bool {
    let id = model_id.trim().rsplit('/').next().unwrap_or_default();
    id.len() > "deepseek-".len()
        && id.get(.."deepseek-".len()).is_some_and(|prefix| prefix.eq_ignore_ascii_case("deepseek-"))
}

pub(crate) fn is_known_deepseek_model(model_id: &str) -> bool {
    matches!(model_id.trim().rsplit('/').next().unwrap_or_default().to_ascii_lowercase().as_str(),
        "deepseek-flash" | "deepseek-v4-flash" | "deepseek-v4-pro" | "deepseek-v4-flash-vision-exp")
}

pub(crate) const DEEPSEEK_DEFAULT_REASONING_EFFORT: &str = "max";

pub(crate) fn normalize_deepseek_reasoning_effort(effort: &str) -> Option<&'static str> {
    match effort.trim().to_ascii_lowercase().as_str() {
        "none" => Some("none"),
        "minimal" | "low" => Some("low"),
        "medium" | "high" | "xhigh" => Some("high"),
        "max" | "ultra" => Some("max"),
        _ => None,
    }
}

pub(crate) fn deepseek_model_template(model_id: &str) -> Option<Value> {
    if !is_deepseek_model(model_id) {
        return None;
    }
    let id = model_id.trim().rsplit('/').next()?.to_ascii_lowercase();
    let template_id = match id.as_str() {
        "deepseek-flash" | "deepseek-v4-flash" => "deepseek-v4-flash",
        "deepseek-v4-pro" => "deepseek-v4-pro",
        "deepseek-v4-flash-vision-exp" => "deepseek-v4-flash-vision-exp",
        _ => "deepseek-v4-flash",
    };
    static CATALOG: OnceLock<Value> = OnceLock::new();
    let catalog = CATALOG.get_or_init(|| serde_json::from_str(include_str!(concat!(env!("CARGO_MANIFEST_DIR"), "/resources/deepseek_codex_models.json"))).expect("valid DeepSeek catalog"));
    let template = catalog["models"].as_array()?.iter().find(|item| item["slug"] == template_id)?;
    if is_known_deepseek_model(model_id) {
        let mut model = template.clone();
        model["default_reasoning_level"] = json!(DEEPSEEK_DEFAULT_REASONING_EFFORT);
        return Some(model);
    }
    // Future models inherit only reasoning defaults, not a known model's
    // context size, image support, tools, or execution capabilities.
    let mut fallback = build_codex_client_model("cockpit-unknown-model", 0);
    fallback["slug"] = json!(model_id.trim());
    fallback["display_name"] = json!(model_id.trim());
    fallback["description"] = json!(model_id.trim());
    fallback["input_modalities"] = json!(["text"]);
    fallback["supports_image_detail_original"] = json!(false);
    fallback["supported_reasoning_levels"] = template["supported_reasoning_levels"].clone();
    fallback["default_reasoning_level"] = json!(DEEPSEEK_DEFAULT_REASONING_EFFORT);
    Some(fallback)
}

fn display_name_for_model(model_id: &str) -> String {
    match model_id {
        "gpt-5-codex" => "GPT-5 Codex".to_string(),
        "gpt-5-codex-mini" => "GPT-5 Codex Mini".to_string(),
        "gpt-5.4" => "GPT-5.4".to_string(),
        "gpt-5.4-mini" => "GPT-5.4 Mini".to_string(),
        "gpt-5.3-codex" => "GPT-5.3 Codex".to_string(),
        "gpt-5.3-codex-spark" => "GPT-5.3 Codex Spark".to_string(),
        "gpt-6.1-sol" => "GPT-6.1 Sol".to_string(),
        "gpt-6.1-terra" => "GPT-6.1 Terra".to_string(),
        "gpt-6-astra" => "GPT-6 Astra".to_string(),
        "gpt-6-sol" => "GPT-6 Sol".to_string(),
        "gpt-6-luna" => "GPT-6 Luna".to_string(),
        "gpt-5.2" => "GPT-5.2".to_string(),
        "gpt-5.2-codex" => "GPT-5.2 Codex".to_string(),
        "gpt-5.1-codex-max" => "GPT-5.1 Codex Max".to_string(),
        "gpt-5.1-codex-mini" => "GPT-5.1 Codex Mini".to_string(),
        "gpt-image-2" => "GPT Image 2".to_string(),
        "gpt-image-2.5" => "GPT Image 2.5".to_string(),
        CODEX_AUTO_REVIEW_MODEL_ID => "Codex Auto Review".to_string(),
        other => other.to_string(),
    }
}
