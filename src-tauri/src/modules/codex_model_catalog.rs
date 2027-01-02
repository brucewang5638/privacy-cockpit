use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::path::Path;
use std::sync::{Arc, LazyLock, OnceLock, RwLock, atomic::{AtomicBool, Ordering}};

use serde_json::{Map, Value};
use tokio::sync::OnceCell;

use super::{
    codex_account::is_retired_gpt55_model,
    codex_model_prices::{self, PriceBook}, config,
};

pub(crate) const MAX_CATALOG_BYTES: usize = 8 * 1024 * 1024;

// Upstream jlcodes99/cockpit-tools model/price URLs are intentionally removed;
// Privacy Cockpit defaults strictly to bundled catalog + bundled prices with no background polling.
pub(crate) const GPT_6_2_SOL_MODEL_ID: &str = "gpt-6.2-sol";
pub(crate) const GPT_6_2_ASTRA_MODEL_ID: &str = "gpt-6.2-astra";
pub(crate) const GPT_6_2_MODELS: [&str; 2] = [GPT_6_2_SOL_MODEL_ID, GPT_6_2_ASTRA_MODEL_ID];
pub(crate) const RECOMMENDED_FRONTIER_MODELS: [&str; 8] = [
    "gpt-6.3-astra",
    GPT_6_2_SOL_MODEL_ID,
    GPT_6_2_ASTRA_MODEL_ID,
    "gpt-6.1-terra",
    "gpt-6.1-sol",
    "gpt-6-astra",
    "gpt-6-sol",
    "gpt-6-luna",
];
const RECOMMENDED_5_6_MODELS: [&str; 3] = ["gpt-5.6-luna", "gpt-5.6-sol", "gpt-5.6-terra"];
const EMBEDDED_JSON: &str = include_str!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../resources/codex/codex_client_models.json"
));

static EMBEDDED: OnceLock<Arc<Value>> = OnceLock::new();
static ACTIVE: LazyLock<RwLock<CatalogSnapshot>> = LazyLock::new(|| RwLock::new(CatalogSnapshot {
    models: embedded(),
    prices: codex_model_prices::bundled(),
    source: CatalogSource::Embedded,
}));
static CACHE_LOADED: OnceCell<()> = OnceCell::const_new();
static WORKER_STARTED: AtomicBool = AtomicBool::new(false);

struct CatalogSnapshot {
    models: Arc<Value>,
    prices: Arc<PriceBook>,
    source: CatalogSource,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum CatalogSource {
    Cache,
    Embedded,
}

pub(crate) fn source() -> CatalogSource {
    ACTIVE.read().unwrap_or_else(|err| err.into_inner()).source
}

fn embedded() -> Arc<Value> {
    EMBEDDED
        .get_or_init(|| {
            let value = serde_json::from_str(EMBEDDED_JSON)
                .expect("embedded Codex model catalog must be JSON");
            validate_catalog(&value).expect("embedded Codex model catalog must be valid");
            Arc::new(value)
        })
        .clone()
}

pub(crate) fn snapshot() -> Arc<Value> {
    ACTIVE.read().unwrap_or_else(|err| err.into_inner()).models.clone()
}

pub(crate) async fn initialize() {
    if WORKER_STARTED.swap(true, Ordering::Relaxed) {
        return;
    }
    // Load bundled + existing local cache only; never poll third-party URLs in the background.
    load_cached_data().await;
}

fn cache_paths() -> (std::path::PathBuf, std::path::PathBuf) {
    let dir = config::get_shared_dir();
    (dir.join("codex-client-models.cache.json"), dir.join("codex-model-prices.cache.json"))
}

async fn load_cached_data() {
    CACHE_LOADED.get_or_init(|| async {
        let changed = tokio::task::spawn_blocking(|| {
            let (models_path, prices_path) = cache_paths();
            let models = read_cache(&models_path);
            let prices = read_cache_bytes(&prices_path).and_then(|data| codex_model_prices::parse_remote(&data));
            let mut active = ACTIVE.write().unwrap_or_else(|err| err.into_inner());
            let mut changed = false;
            if let Ok(models) = models {
                changed = active.models.as_ref() != &models;
                active.models = Arc::new(models);
                active.source = CatalogSource::Cache;
            }
            if let Ok(prices) = prices {
                if prices.revision > active.prices.revision {
                    active.prices = Arc::new(prices);
                    changed = true;
                }
            }
            changed
        }).await.unwrap_or(false);
        if changed {
            super::codex_local_access::emit_local_access_state_updated();
        }
    }).await;
}

fn read_cache(path: &Path) -> Result<Value, String> {
    parse_and_merge(&read_cache_bytes(path)?)
}

fn read_cache_bytes(path: &Path) -> Result<Vec<u8>, String> {
    let file = std::fs::File::open(path).map_err(|error| error.to_string())?;
    let mut bytes = Vec::new();
    file.take((MAX_CATALOG_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|error| error.to_string())?;
    if bytes.len() > MAX_CATALOG_BYTES {
        return Err("Codex catalog exceeds size limit".into());
    }
    Ok(bytes)
}

fn parse_and_merge(bytes: &[u8]) -> Result<Value, String> {
    if bytes.len() > MAX_CATALOG_BYTES {
        return Err("catalog exceeds 8 MiB".to_string());
    }
    let mut catalog: Value = serde_json::from_slice(bytes).map_err(|error| error.to_string())?;
    validate_catalog(&catalog)?;
    normalize_integer_fields(&mut catalog);
    let models = catalog["models"].as_array_mut().unwrap();
    let present: HashSet<String> = models
        .iter()
        .map(|model| normalized_id(model["slug"].as_str().unwrap()))
        .collect();
    let defaults = embedded();
    if let Some(sol) = models.iter_mut().find(|model| uses_legacy_sol_context(model)) {
        let current = defaults["models"]
            .as_array()
            .unwrap()
            .iter()
            .find(|model| model["slug"] == "gpt-6.1-sol")
            .expect("embedded catalog includes GPT-6.1 Sol");
        sol["context_window"] = current["context_window"].clone();
        sol["auto_compact_token_limit"] = current["auto_compact_token_limit"].clone();
    }
    for slug in RECOMMENDED_FRONTIER_MODELS {
        if !present.contains(slug) {
            let pinned = defaults["models"]
                .as_array()
                .unwrap()
                .iter()
                .find(|model| normalized_id(model["slug"].as_str().unwrap()) == slug)
                .ok_or_else(|| format!("embedded catalog missing pinned model {slug}"))?;
            models.push(pinned.clone());
        }
    }
    // Older startup catalogs predate announcement of Ultrafast for both 6.2 models.
    for model in models.iter_mut().filter(|model| {
        model["slug"].as_str().is_some_and(|slug| {
            GPT_6_2_MODELS.iter().any(|id| slug.trim().eq_ignore_ascii_case(id))
        })
    }) {
        for (field, tier) in [
            ("additional_speed_tiers", Value::from("ultrafast")),
            ("service_tiers", serde_json::json!({"id":"ultrafast","name":"Ultrafast","description":""})),
        ] {
            if model[field].is_null() {
                model[field] = serde_json::json!([]);
            }
            if let Some(tiers) = model[field].as_array_mut() {
                let exists = tiers.iter().any(|value| value == "ultrafast" || value["id"] == "ultrafast");
                if !exists {
                    tiers.push(tier);
                }
            }
        }
    }
    validate_catalog(&catalog)?;
    if serde_json::to_vec(&catalog)
        .map_err(|error| error.to_string())?
        .len()
        > MAX_CATALOG_BYTES
    {
        return Err("merged catalog exceeds 8 MiB".to_string());
    }
    Ok(catalog)
}

pub(crate) fn uses_legacy_sol_context(model: &Value) -> bool {
    model["slug"]
        .as_str()
        .is_some_and(|slug| slug.eq_ignore_ascii_case("gpt-6.1-sol"))
        && model["context_window"].as_i64() == Some(272_000)
        && model["max_context_window"].as_i64() == Some(872_000)
        && (model["auto_compact_token_limit"].is_null()
            || integer_value(&model["auto_compact_token_limit"]) == Some(244_800))
}

fn normalized_id(id: &str) -> String {
    id.trim().to_ascii_lowercase()
}

fn required_string<'a>(model: &'a Map<String, Value>, field: &str) -> Result<&'a str, String> {
    model
        .get(field)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| format!("field {field} must be a non-empty string"))
}

fn normalize_integer_fields(catalog: &mut Value) {
    for array in ["models", "model_overrides"] {
        if let Some(models) = catalog.get_mut(array).and_then(Value::as_array_mut) {
            for model in models {
                for field in ["context_window", "max_context_window", "priority"] {
                    if let Some(value) = model.get_mut(field) {
                        *value = Value::from(integer_value(value).unwrap());
                    }
                }
            }
        }
    }
}

fn integer_value(value: &Value) -> Option<i64> {
    value.as_i64().or_else(|| {
        let value = value.as_f64()?;
        if value.is_finite()
            && value.fract() == 0.0
            && value >= 0.0
            && value < 9_223_372_036_854_775_808.0
        {
            Some(value as i64)
        } else {
            None
        }
    })
}

fn required_integer(
    model: &Map<String, Value>,
    field: &str,
    positive: bool,
) -> Result<i64, String> {
    let value = model
        .get(field)
        .and_then(integer_value)
        .ok_or_else(|| format!("field {field} must be an integer"))?;
    if value < 0 || (positive && value == 0) {
        return Err(format!(
            "field {field} must be {}",
            if positive { "positive" } else { "nonnegative" }
        ));
    }
    Ok(value)
}

fn validate_model(model: &Map<String, Value>, partial: bool) -> Result<(), String> {
    let slug = required_string(model, "slug")?;
    if model["slug"].as_str() != Some(slug) {
        return Err("model slug must not contain surrounding whitespace".to_string());
    }
    for field in [
        "slug",
        "display_name",
        "description",
        "minimal_client_version",
        "visibility",
        "default_reasoning_level",
    ] {
        if !partial || field == "slug" || model.contains_key(field) {
            required_string(model, field)?;
        }
    }
    if model.get("base_instructions").is_some_and(|value| !value.is_null()) {
        required_string(model, "base_instructions")?;
    } else if !partial && !model.get("model_messages")
        .and_then(|value| value.get("instructions_template"))
        .and_then(Value::as_str)
        .is_some_and(|text| !text.trim().is_empty())
    {
        return Err("model requires base_instructions or a model_messages instructions_template".into());
    }
    for field in ["context_window", "max_context_window", "priority"] {
        if !partial || model.contains_key(field) {
            required_integer(model, field, field != "priority")?;
        }
    }
    if let (Some(context), Some(max)) =
        (model.get("context_window"), model.get("max_context_window"))
    {
        if integer_value(context).unwrap() > integer_value(max).unwrap() {
            return Err("context_window exceeds max_context_window".to_string());
        }
    }
    if model
        .get("supported_in_api")
        .is_some_and(|value| !value.is_boolean())
    {
        return Err("supported_in_api must be a boolean".to_string());
    }
    if !partial || model.contains_key("supported_reasoning_levels") {
        let levels = model
            .get("supported_reasoning_levels")
            .and_then(Value::as_array)
            .filter(|levels| !levels.is_empty())
            .ok_or("supported_reasoning_levels must be a non-empty array")?;
        let mut seen = HashSet::new();
        for level in levels {
            let level = level
                .as_object()
                .ok_or("reasoning level must be an object")?;
            let effort = required_string(level, "effort")?;
            if !seen.insert(effort) {
                return Err(format!("duplicate reasoning effort {effort}"));
            }
        }
        if let Some(default) = model.get("default_reasoning_level") {
            if !seen.contains(default.as_str().unwrap().trim()) {
                return Err("default_reasoning_level is not supported".to_string());
            }
        }
    }
    Ok(())
}

/// 校验目录结构。不要求任何特定型号存在：上游会下线或改名模型，兜底模板由
/// 协议层从现有条目中挑选，因此这里只校验各条目自身是否完整。
fn validate_catalog(catalog: &Value) -> Result<(), String> {
    let document = catalog.as_object().ok_or("catalog must be an object")?;
    let models = document
        .get("models")
        .and_then(Value::as_array)
        .filter(|models| !models.is_empty())
        .ok_or("catalog models must be a non-empty array")?;
    let mut by_id = HashMap::new();
    for model in models {
        let model = model.as_object().ok_or("model must be an object")?;
        validate_model(model, false)?;
        let id = normalized_id(required_string(model, "slug")?);
        if by_id.insert(id.clone(), model).is_some() {
            return Err(format!("duplicate model slug {id}"));
        }
    }
    if let Some(overrides) = document.get("model_overrides") {
        let overrides = overrides
            .as_array()
            .ok_or("model_overrides must be an array")?;
        let mut seen = HashSet::new();
        for model in overrides {
            let model = model
                .as_object()
                .ok_or("model override must be an object")?;
            validate_model(model, true)?;
            let id = normalized_id(required_string(model, "slug")?);
            if !seen.insert(id.clone()) {
                return Err(format!("duplicate model override slug {id}"));
            }
            // 覆盖项可以指向目录里没有的型号；此时拿任意一个完整条目做基底，
            // 只用于补全未声明的必填字段，不依赖具体型号存在。
            let base = by_id
                .get(&id)
                .or_else(|| by_id.get("gpt-5.5"))
                .or_else(|| by_id.values().next())
                .ok_or("catalog has no models to validate overrides against")?;
            let mut combined = (*base).clone();
            combined.extend(model.clone());
            validate_model(&combined, false)?;
        }
    }
    Ok(())
}

pub(crate) fn recommended_models() -> Vec<(String, String)> {
    recommended_models_from_catalog(&snapshot())
}

pub(crate) fn bundled_recommended_models() -> Vec<(String, String)> {
    recommended_models_from_catalog(&embedded())
}

pub(crate) fn recommended_model_rank(id: &str) -> Option<usize> {
    RECOMMENDED_FRONTIER_MODELS
        .into_iter()
        .chain(RECOMMENDED_5_6_MODELS)
        .position(|model| model.eq_ignore_ascii_case(id.trim()))
}

fn recommended_models_from_catalog(catalog: &Value) -> Vec<(String, String)> {
    let Some(models) = catalog.get("models").and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut recommended = Vec::new();
    for model in models {
        let Some(id) = model.get("slug").and_then(Value::as_str).map(str::trim) else {
            continue;
        };
        let normalized = normalized_id(id);
        if model.get("supported_in_api").and_then(Value::as_bool) != Some(true)
            || model.get("visibility").and_then(Value::as_str) != Some("list")
            || !(normalized.starts_with("gpt-") || normalized.starts_with("codex-"))
            || matches!(normalized.as_str(), "gpt-reserve" | "codex-auto-review")
            || normalized.contains("image")
            || is_retired_gpt55_model(id)
        {
            continue;
        }
        let Some(name) = model.get("display_name").and_then(Value::as_str) else {
            continue;
        };
        recommended.push((
            model
                .get("priority")
                .and_then(Value::as_i64)
                .unwrap_or(i64::MAX),
            id.to_string(),
            name.to_string(),
        ));
    }
    recommended.sort_by_key(|(priority, id, _)| (
        recommended_model_rank(id).unwrap_or(usize::MAX),
        *priority,
    ));
    recommended
        .into_iter()
        .map(|(_, id, name)| (id, name))
        .collect()
}

#[test]
fn recommendations_keep_other_versions_when_a_builtin_model_retires() {
    // 旧过滤器从未屏蔽较早版本。保留用户当前可用的模型，仅排除已退役的内置型号。
    let models: Vec<_> = ["gpt-5.4", "gpt-5.5", "gpt-5.5-pro", "gpt-5.6"]
        .iter()
        .map(|id| serde_json::json!({
            "slug": id, "display_name": id, "supported_in_api": true, "visibility": "list"
        }))
        .collect();
    let mut ids: Vec<_> = recommended_models_from_catalog(&serde_json::json!({"models": models}))
        .into_iter()
        .map(|(id, _)| id)
        .collect();
    ids.sort();
    assert_eq!(ids, ["gpt-5.4", "gpt-5.6"]);
}
