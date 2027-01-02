// 账号导出、Code 配置写入、切换编排与额度刷新。Desktop 授权与资料处理已独立。
pub fn export_accounts(
    account_ids: &[String],
) -> Result<crate::modules::account_export::Report, String> {
    crate::modules::account_export::collect(account_ids, load_account, |account| {
        (
            &account.id,
            account.auth_mode != ClaudeAuthMode::DesktopOAuth,
        )
    })
}

pub fn read_config_file(path: &Path) -> Result<Option<Value>, String> {
    if !path.exists() {
        return Ok(None);
    }
    let content = fs::read_to_string(path).map_err(|e| {
        format!(
            "读取 Claude config 失败: path={}, error={}",
            path.display(),
            e
        )
    })?;
    if content.trim().is_empty() {
        return Ok(None);
    }
    serde_json::from_str::<Value>(&content)
        .map(Some)
        .map_err(|e| format!("解析 Claude config 失败: {}", e))
}

fn write_config_file(path: &Path, config: &Value) -> Result<(), String> {
    let content = serde_json::to_string_pretty(config)
        .map_err(|e| format!("序列化 Claude config 失败: {}", e))?;
    atomic_write::write_string_atomic(path, &content)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

fn normalize_env_key(value: &str) -> Option<String> {
    let key = value.trim().to_ascii_uppercase();
    if key.is_empty() {
        return None;
    }
    let mut chars = key.chars();
    match chars.next() {
        Some(ch) if ch == '_' || ch.is_ascii_uppercase() => {}
        _ => return None,
    }
    if chars.all(|ch| ch == '_' || ch.is_ascii_uppercase() || ch.is_ascii_digit()) {
        Some(key)
    } else {
        None
    }
}

fn managed_env_store_key(path: &Path) -> String {
    path.to_string_lossy().to_string()
}

fn read_settings_managed_env_keys() -> BTreeMap<String, Vec<String>> {
    let Ok(path) = get_claude_code_settings_managed_env_keys_path() else {
        return BTreeMap::new();
    };
    let Ok(Some(value)) = read_config_file(&path) else {
        return BTreeMap::new();
    };
    let mut result = BTreeMap::new();
    let Some(object) = value.as_object() else {
        return result;
    };
    for (path, keys) in object {
        let key_list = keys
            .as_array()
            .map(|items| {
                items
                    .iter()
                    .filter_map(|item| item.as_str())
                    .filter_map(normalize_env_key)
                    .collect::<BTreeSet<_>>()
                    .into_iter()
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        if !key_list.is_empty() {
            result.insert(path.clone(), key_list);
        }
    }
    result
}

fn write_settings_managed_env_keys(map: &BTreeMap<String, Vec<String>>) -> Result<(), String> {
    let path = get_claude_code_settings_managed_env_keys_path()?;
    let value = serde_json::to_value(map)
        .map_err(|e| format!("序列化 Claude CLI settings 管理键失败: {}", e))?;
    write_config_file(&path, &value)
}

fn record_settings_managed_env_keys(
    settings_path: &Path,
    keys: BTreeSet<String>,
) -> Result<(), String> {
    let mut map = read_settings_managed_env_keys();
    let map_key = managed_env_store_key(settings_path);
    if keys.is_empty() {
        map.remove(&map_key);
    } else {
        map.insert(map_key, keys.into_iter().collect());
    }
    write_settings_managed_env_keys(&map)
}

fn managed_env_keys_for_settings(settings_path: &Path) -> BTreeSet<String> {
    let mut keys = CLAUDE_CODE_API_ENV_KEYS
        .iter()
        .filter_map(|key| normalize_env_key(key))
        .collect::<BTreeSet<_>>();
    let map = read_settings_managed_env_keys();
    if let Some(recorded) = map.get(&managed_env_store_key(settings_path)) {
        keys.extend(recorded.iter().filter_map(|key| normalize_env_key(key)));
    }
    keys
}

pub(super) struct ClaudeCodeProfileAuthSnapshot {
    managed_env_keys: BTreeSet<String>,
    #[cfg(target_os = "macos")]
    keychain: Option<Option<Value>>,
}

impl ClaudeCodeProfileAuthSnapshot {
    pub(super) fn capture(config_dir: &Path, _writes_oauth: bool) -> Result<Self, String> {
        let settings_path = get_claude_code_settings_path(config_dir);
        let managed_env_keys = read_settings_managed_env_keys()
            .remove(&managed_env_store_key(&settings_path))
            .unwrap_or_default().into_iter().collect();
        Ok(Self {
            managed_env_keys,
            #[cfg(target_os = "macos")]
            keychain: _writes_oauth.then(|| read_claude_code_keychain_credentials(config_dir)).transpose()?,
        })
    }

    pub(super) fn restore(self, config_dir: &Path) -> Result<(), String> {
        #[cfg(target_os = "macos")]
        if let Some(saved) = self.keychain {
            match saved {
                Some(credentials) => write_claude_code_keychain_credentials(config_dir, &credentials)?,
                None => {
                    delete_claude_code_keychain_credentials(config_dir);
                    if read_claude_code_keychain_credentials(config_dir)?.is_some() {
                        return Err("Claude Code profile keychain rollback failed".into());
                    }
                }
            }
        }
        record_settings_managed_env_keys(&get_claude_code_settings_path(config_dir), self.managed_env_keys)
    }
}

fn clear_api_key_env_from_claude_code_settings(config_dir: &Path) -> Result<(), String> {
    let settings_path = get_claude_code_settings_path(config_dir);
    let recorded_keys = read_settings_managed_env_keys();
    let has_recorded_keys = recorded_keys.contains_key(&managed_env_store_key(&settings_path));
    if !settings_path.exists() {
        if has_recorded_keys {
            record_settings_managed_env_keys(&settings_path, BTreeSet::new())?;
        }
        return Ok(());
    }

    let keys = managed_env_keys_for_settings(&settings_path);
    if keys.is_empty() {
        return Ok(());
    }

    let mut settings = read_config_file(&settings_path)?.unwrap_or_else(|| json!({}));
    if !settings.is_object() {
        settings = json!({});
    }

    if let Some(env_object) = settings
        .get_mut("env")
        .and_then(|value| value.as_object_mut())
    {
        for key in &keys {
            env_object.remove(key);
        }
    }

    write_config_file(&settings_path, &settings)?;
    record_settings_managed_env_keys(&settings_path, BTreeSet::new())
}

pub(crate) fn build_api_key_cli_env_map(
    account: &ClaudeAccount,
) -> Result<BTreeMap<String, String>, String> {
    let api_key = account
        .api_key
        .as_deref()
        .and_then(|value| normalize_non_empty(Some(value)))
        .ok_or_else(|| "Claude API Key 账号缺少 API Key".to_string())?;
    let api_base_url = account
        .api_base_url
        .as_deref()
        .and_then(|value| normalize_non_empty(Some(value)));
    let key_field =
        normalize_api_key_field(account.api_key_field.as_deref(), api_base_url.as_deref());
    let mut env = BTreeMap::new();
    if let Some(extra_env) = account.api_extra_env.as_ref() {
        for (key, value) in extra_env {
            let Some(key) = normalize_env_key(key) else {
                continue;
            };
            let value = value.trim();
            if value.is_empty() {
                continue;
            }
            if matches!(
                key.as_str(),
                "ANTHROPIC_API_KEY" | "ANTHROPIC_AUTH_TOKEN" | "ANTHROPIC_BASE_URL"
            ) {
                continue;
            }
            env.insert(key, value.to_string());
        }
    }
    if let Some(api_base_url) = api_base_url {
        env.insert("ANTHROPIC_BASE_URL".to_string(), api_base_url);
    }
    env.insert(key_field, api_key);
    Ok(env)
}

fn inject_api_key_to_claude_code_settings(
    account: &ClaudeAccount,
    config_dir: Option<&Path>,
) -> Result<(), String> {
    let config_dir = get_effective_claude_code_config_dir(config_dir)?;
    let settings_path = get_claude_code_settings_path(&config_dir);
    let env = build_api_key_cli_env_map(account)?;
    let managed_keys = env.keys().cloned().collect::<BTreeSet<_>>();

    fs::create_dir_all(&config_dir).map_err(|e| format!("创建 Claude Code 配置目录失败: {}", e))?;
    let mut settings = read_config_file(&settings_path)?.unwrap_or_else(|| json!({}));

    let keys_to_clear = managed_env_keys_for_settings(&settings_path);
    let object = settings
        .as_object_mut()
        .ok_or_else(|| "Claude settings.json 结构非法".to_string())?;
    let env_value = object.entry("env".to_string()).or_insert_with(|| json!({}));
    let env_object = env_value
        .as_object_mut()
        .ok_or_else(|| "Claude settings.json env 结构非法".to_string())?;
    for key in keys_to_clear {
        env_object.remove(&key);
    }
    for (key, value) in env {
        env_object.insert(key, Value::String(value));
    }

    write_config_file(&settings_path, &settings)?;
    record_settings_managed_env_keys(&settings_path, managed_keys)
}

#[cfg(target_os = "macos")]
fn claude_code_keychain_service_name(config_dir: &Path) -> String {
    let env_config_dir = std::env::var("CLAUDE_CONFIG_DIR")
        .ok()
        .and_then(|value| normalize_non_empty(Some(&value)));
    let default_unscoped_dir = env_config_dir.is_none()
        && dirs::home_dir()
            .map(|home| home.join(".claude") == config_dir)
            .unwrap_or(false);
    let hash_suffix = if default_unscoped_dir {
        String::new()
    } else {
        let value = config_dir.to_string_lossy();
        let digest = Sha256::digest(value.as_bytes());
        let hex = hex_encode(&digest);
        format!("-{}", &hex[..8])
    };
    format!(
        "{}{}{}",
        CLAUDE_CODE_KEYCHAIN_SERVICE_PREFIX, CLAUDE_CODE_KEYCHAIN_CREDENTIALS_SUFFIX, hash_suffix
    )
}

#[cfg(target_os = "macos")]
fn claude_code_keychain_account_name() -> String {
    std::env::var("USER")
        .ok()
        .and_then(|value| normalize_non_empty(Some(&value)))
        .or_else(|| {
            std::env::var("LOGNAME")
                .ok()
                .and_then(|value| normalize_non_empty(Some(&value)))
        })
        .unwrap_or_else(|| "claude-code-user".to_string())
}

#[cfg(target_os = "macos")]
fn read_claude_code_keychain_credentials(config_dir: &Path) -> Result<Option<Value>, String> {
    let service = claude_code_keychain_service_name(config_dir);
    let account = claude_code_keychain_account_name();
    let output = crate::modules::process_timeout::output_with_timeout(
        std::process::Command::new("security").args([
            "find-generic-password",
            "-a",
            account.as_str(),
            "-w",
            "-s",
            service.as_str(),
        ]),
        Duration::from_secs(3),
    )
    .map_err(|error| format!("读取 Claude Code Keychain 失败: {}", error))?;
    if output.status.code() == Some(44) {
        return Ok(None);
    }
    if !output.status.success() {
        return Err(format!("读取 Claude Code Keychain 失败: {}", output.status));
    }
    let text = String::from_utf8_lossy(&output.stdout);
    serde_json::from_str(text.trim())
        .map(Some)
        .map_err(|error| format!("解析 Claude Code Keychain 失败: {}", error))
}

#[cfg(target_os = "macos")]
fn write_claude_code_keychain_credentials(
    config_dir: &Path,
    credentials: &Value,
) -> Result<(), String> {
    let service = claude_code_keychain_service_name(config_dir);
    let account = claude_code_keychain_account_name();
    let content = serde_json::to_string(credentials)
        .map_err(|e| format!("序列化 Claude Code Keychain credentials 失败: {}", e))?;
    let hex_content = hex_encode(content.as_bytes());
    let output = crate::modules::process_timeout::output_with_timeout(
        std::process::Command::new("security").args([
            "add-generic-password",
            "-U",
            "-a",
            account.as_str(),
            "-s",
            service.as_str(),
            "-X",
            hex_content.as_str(),
        ]),
        Duration::from_secs(3),
    )
    .map_err(|e| format!("调用 macOS Keychain 失败: {}", e))?;
    if output.status.success() {
        return Ok(());
    }
    let stderr = String::from_utf8_lossy(&output.stderr);
    let message = stderr.trim();
    Err(format!(
        "写入 macOS Keychain 失败: {}",
        if message.is_empty() {
            "unknown error"
        } else {
            message
        }
    ))
}

#[cfg(target_os = "macos")]
fn delete_claude_code_keychain_credentials(config_dir: &Path) {
    let service = claude_code_keychain_service_name(config_dir);
    let account = claude_code_keychain_account_name();
    let _ = crate::modules::process_timeout::output_with_timeout(
        std::process::Command::new("security").args([
            "delete-generic-password",
            "-a",
            account.as_str(),
            "-s",
            service.as_str(),
        ]),
        Duration::from_secs(3),
    );
}

fn read_plaintext_claude_code_credentials(config_dir: &Path) -> Option<Value> {
    read_config_file(&get_claude_code_credentials_path(config_dir))
        .ok()
        .flatten()
}

fn read_claude_code_credentials(config_dir: &Path) -> Value {
    #[cfg(target_os = "macos")]
    if let Ok(Some(value)) = read_claude_code_keychain_credentials(config_dir) {
        return value;
    }
    read_plaintext_claude_code_credentials(config_dir).unwrap_or_else(|| json!({}))
}

fn write_plaintext_claude_code_credentials(
    config_dir: &Path,
    credentials: &Value,
) -> Result<(), String> {
    write_config_file(&get_claude_code_credentials_path(config_dir), credentials)
}

fn write_claude_code_credentials(config_dir: &Path, credentials: &Value) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        match write_claude_code_keychain_credentials(config_dir, credentials) {
            Ok(()) => {
                let _ = remove_path_if_exists(&get_claude_code_credentials_path(config_dir));
                return Ok(());
            }
            Err(error) => {
                logger::log_warn(&format!(
                    "[Claude Code] Keychain 写入失败，回退到 .credentials.json: {}",
                    error
                ));
                write_plaintext_claude_code_credentials(config_dir, credentials)?;
                delete_claude_code_keychain_credentials(config_dir);
                return Ok(());
            }
        }
    }

    #[cfg(not(target_os = "macos"))]
    {
        write_plaintext_claude_code_credentials(config_dir, credentials)
    }
}

fn merge_claude_code_oauth_config(mut target: Value, snapshot: &Value) -> Value {
    if !target.is_object() {
        target = json!({});
    }
    if let Some(target_object) = target.as_object_mut() {
        if let Some(oauth_account) = snapshot.get("oauthAccount").cloned() {
            target_object.insert("oauthAccount".to_string(), oauth_account);
        }
        target_object.insert("hasCompletedOnboarding".to_string(), Value::Bool(true));
    }
    target
}

fn inject_oauth_account_to_claude_code(
    account: &ClaudeAccount,
    config_dir: Option<&Path>,
) -> Result<(), String> {
    let config_dir = get_effective_claude_code_config_dir(config_dir)?;
    let credentials_snapshot = account
        .claude_credentials_raw
        .as_ref()
        .ok_or_else(|| "Claude OAuth 账号缺少 credentials 快照".to_string())?;
    let oauth_credentials = credentials_snapshot
        .get("claudeAiOauth")
        .cloned()
        .ok_or_else(|| "Claude OAuth 账号 credentials 缺少 claudeAiOauth".to_string())?;
    let config_snapshot = account
        .claude_config_raw
        .as_ref()
        .ok_or_else(|| "Claude OAuth 账号缺少 config 快照".to_string())?;
    if config_snapshot.get("oauthAccount").is_none() {
        return Err("Claude OAuth 账号 config 缺少 oauthAccount".to_string());
    }

    let mut credentials = read_claude_code_credentials(&config_dir);
    if !credentials.is_object() {
        credentials = json!({});
    }
    if let Some(object) = credentials.as_object_mut() {
        object.insert("claudeAiOauth".to_string(), oauth_credentials);
    }
    write_claude_code_credentials(&config_dir, &credentials)?;

    let global_config_path = get_claude_code_global_config_path(&config_dir)?;
    let target_config = read_config_file(&global_config_path)?.unwrap_or_else(|| json!({}));
    let merged_config = merge_claude_code_oauth_config(target_config, config_snapshot);
    write_config_file(&global_config_path, &merged_config)?;
    Ok(())
}

fn record_claude_last_used(account_id: &str, mut account: ClaudeAccount) {
    crate::modules::provider_current_state::record_switch_time("Claude", account_id, |id| {
        if matches!(account.auth_mode, ClaudeAuthMode::OAuth | ClaudeAuthMode::SetupToken) {
            // 只在凭据仍匹配时更新时间，不覆盖 CLI 已轮换的登录态。
            return update_oauth_account_if_current(id, &account.claude_credentials_raw, |current| {
                current.last_used = now_ts_ms();
                Ok(())
            })
            .map(|_| ());
        }
        account.last_used = now_ts_ms();
        save_account_and_index(account).map(|_| ())
    });
}

pub fn inject_to_claude_config(
    account_id: &str,
    config_dir: Option<&Path>,
) -> Result<Option<String>, String> {
    let account = load_account(account_id).ok_or_else(|| "Claude 账号不存在".to_string())?;
    apply_claude_account(account, config_dir)
}

// 校验和写入使用同一份快照，避免第二次按 ID 加载时写到另一客户端。
pub(crate) fn apply_claude_account(
    account: ClaudeAccount,
    config_dir: Option<&Path>,
) -> Result<Option<String>, String> {
    let id = account.id.clone();
    let account_id = id.as_str();
    if account.auth_mode == ClaudeAuthMode::DesktopGateway {
        if let Some(target_dir) = config_dir {
            restore_desktop_gateway_account_to_profile(account_id, target_dir, false)?;
            return Ok(None);
        }
        quit_claude_desktop_for_profile_write()?;
        #[cfg(target_os = "macos")]
        if let Err(error) = get_default_claude_desktop_user_data_dir()
            .and_then(|target_dir| write_back_default_desktop_login(&target_dir, None))
        {
            logger::log_warn(&format!("[Claude Switch] 回写原账号登录态失败: {error}"));
        }
        #[cfg(target_os = "windows")]
        if let Err(error) = get_default_claude_desktop_user_data_dir()
            .and_then(|target_dir| queue_windows_desktop_login_write_back(&target_dir, None))
        {
            logger::log_warn(&format!("[Claude Switch] 无法安排原账号登录态回写: {error}"));
        }
        write_default_desktop_gateway_profile(&account)?;
        #[cfg(not(target_os = "macos"))]
        crate::modules::claude_instance::ensure_claude_launch_path_configured()?;
        launch_default_claude_desktop()?;

        record_claude_last_used(account_id, account);
        return Ok(None);
    }
    if account.auth_mode == ClaudeAuthMode::DesktopOAuth {
        if config_dir.is_some() {
            return Err("Claude 登录态不能写入旧配置目录，请使用 Claude 实例。".to_string());
        }
        let snapshot_dir = account
            .desktop_profile_dir
            .as_deref()
            .and_then(|value| normalize_non_empty(Some(value)))
            .map(PathBuf::from)
            .ok_or_else(|| "Claude 账号缺少 profile 快照".to_string())?;
        let target_dir = get_default_claude_desktop_user_data_dir()?;
        quit_claude_desktop_for_profile_write()?;
        let backup = backup_current_desktop_profile(&target_dir)?;
        #[cfg(target_os = "macos")]
        if let Some(backup) = backup {
            if let Err(error) = write_back_default_desktop_login(&target_dir, Some(&backup)) {
                logger::log_warn(&format!(
                    "[Claude Switch] 回写原账号登录态失败，已保留切换前备份: {error}"
                ));
            }
        }
        #[cfg(target_os = "windows")]
        if let Some(backup) = backup {
            if let Err(error) = queue_windows_desktop_login_write_back(&target_dir, Some(backup)) {
                logger::log_warn(&format!(
                    "[Claude Switch] 无法安排原账号登录态回写，已保留切换前备份: {error}"
                ));
            }
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        let _ = backup;
        restore_default_desktop_gateway_official_config()?;
        restore_desktop_profile_snapshot(&snapshot_dir, &target_dir, account.account_uuid.as_deref())?;
        restore_default_desktop_gateway_official_config()?;
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        let sync_warning = if crate::modules::config::get_user_config().claude_share_code_sessions_on_switch {
            desktop_code_sessions::sync_before_launch(&target_dir, &account).err()
                .map(|error| {
                    let message = format!("同步 Code 会话列表失败：{error}");
                    logger::log_warn(&format!("[Claude Switch] {message}"));
                    message
                })
        } else {
            None
        };
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        let sync_warning = None;

        record_claude_last_used(account_id, account);
        launch_default_claude_desktop()?;
        return Ok(sync_warning);
    }
    if account.auth_mode == ClaudeAuthMode::ApiKey {
        inject_api_key_to_claude_code_settings(&account, config_dir)?;
        record_claude_last_used(account_id, account);
        return Ok(None);
    }
    let config_dir_path = get_effective_claude_code_config_dir(config_dir)?;
    clear_api_key_env_from_claude_code_settings(&config_dir_path)?;
    inject_oauth_account_to_claude_code(&account, config_dir)?;

    record_claude_last_used(account_id, account);
    Ok(None)
}

pub fn inject_to_claude(account_id: &str) -> Result<Option<String>, String> {
    inject_to_claude_config(account_id, None)
}

#[cfg(target_os = "macos")]
pub fn resolve_current_account_for_platform(
    platform: &str,
    accounts: &[ClaudeAccount],
) -> Option<ClaudeAccount> {
    let current_id = crate::modules::provider_current_state::resolve_existing_current_account_id(
        platform,
        accounts.iter().map(|item| item.id.as_str()),
    );
    if let Some(current_id) = current_id {
        if let Some(account) = accounts.iter().find(|item| item.id == current_id) {
            return Some(account.clone());
        }
    }
    None
}

async fn refresh_oauth_credentials(credentials: &Value) -> Result<Option<Value>, String> {
    let Some(refresh_token) = credentials_refresh_token(credentials) else {
        return Ok(None);
    };
    let client = crate::utils::http::platform_client_builder("claude")?
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|e| format!("创建 HTTP 客户端失败: {}", e))?;
    let resp = client
        .post(CLAUDE_OAUTH_TOKEN_URL)
        .header(CONTENT_TYPE, "application/json")
        .header(USER_AGENT, "antigravity-cockpit-tools")
        .json(&json!({
            "grant_type": "refresh_token",
            "refresh_token": refresh_token,
            "client_id": CLAUDE_OAUTH_CLIENT_ID,
        }))
        .send()
        .await
        .map_err(|e| format!("刷新 Claude OAuth token 失败: {}", e))?;
    let status = resp.status();
    let body = resp
        .text()
        .await
        .map_err(|e| format!("读取 Claude OAuth 响应失败: {}", e))?;
    if !status.is_success() {
        return Err(format!(
            "刷新 Claude OAuth token 失败: HTTP {} {}",
            status, body
        ));
    }
    let payload: Value =
        serde_json::from_str(&body).map_err(|e| format!("解析 Claude OAuth 响应失败: {}", e))?;
    let mut next = credentials.clone();
    let oauth = next
        .get_mut("claudeAiOauth")
        .and_then(|item| item.as_object_mut())
        .ok_or_else(|| "Claude credentials 缺少 claudeAiOauth 字段".to_string())?;
    if let Some(access_token) = read_string_path(&payload, &["access_token"]) {
        oauth.insert("accessToken".to_string(), Value::String(access_token));
    }
    if let Some(refresh_token) = read_string_path(&payload, &["refresh_token"]) {
        oauth.insert("refreshToken".to_string(), Value::String(refresh_token));
    }
    if let Some(expires_in) = read_i64_value(payload.get("expires_in")) {
        oauth.insert(
            "expiresAt".to_string(),
            Value::Number(serde_json::Number::from(now_ts_ms() + expires_in * 1000)),
        );
    }
    if let Some(scope) = read_string_path(&payload, &["scope"]) {
        oauth.insert(
            "scopes".to_string(),
            Value::Array(
                scope
                    .split_whitespace()
                    .map(|item| Value::String(item.to_string()))
                    .collect(),
            ),
        );
    }
    Ok(Some(next))
}

async fn request_usage(access_token: &str) -> Result<Value, String> {
    let mut headers = HeaderMap::new();
    headers.insert(
        AUTHORIZATION,
        HeaderValue::from_str(&format!("Bearer {}", access_token))
            .map_err(|e| format!("构造 Claude usage Authorization 失败: {}", e))?,
    );
    headers.insert(
        "anthropic-beta",
        HeaderValue::from_static(CLAUDE_OAUTH_BETA_HEADER),
    );
    headers.insert(
        USER_AGENT,
        HeaderValue::from_static("antigravity-cockpit-tools"),
    );

    let client = crate::utils::http::platform_client_builder("claude")?
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|e| format!("创建 HTTP 客户端失败: {}", e))?;
    let resp = client
        .get(CLAUDE_OAUTH_USAGE_URL)
        .headers(headers)
        .send()
        .await
        .map_err(|e| format!("请求 Claude usage 失败: {}", e))?;
    let status = resp.status();
    let body = resp
        .text()
        .await
        .map_err(|e| format!("读取 Claude usage 响应失败: {}", e))?;
    if !status.is_success() {
        return Err(format!("请求 Claude usage 失败: HTTP {} {}", status, body));
    }
    serde_json::from_str(&body).map_err(|e| format!("解析 Claude usage 响应失败: {}", e))
}

pub async fn refresh_account_quota(account_id: &str) -> Result<ClaudeAccount, String> {
    crate::modules::platform_account_proxy::with_route("claude", account_id, async {
        let Some(_refresh_guard) = ClaudeQuotaRefreshGuard::acquire(account_id) else {
            return load_account(account_id).ok_or_else(|| "Claude 账号不存在".to_string());
        };
        let mut account = load_account(account_id).ok_or_else(|| "Claude 账号不存在".to_string())?;
        if matches!(
            account.auth_mode,
            ClaudeAuthMode::ApiKey | ClaudeAuthMode::DesktopGateway
        ) {
            account.quota = None;
            account.quota_error = Some(ClaudeQuotaErrorInfo {
                code: Some("unsupported_auth_mode".to_string()),
                message: if account.auth_mode == ClaudeAuthMode::DesktopGateway {
                    "Claude Gateway 账号不支持 Claude 订阅配额刷新，请在供应商后台查看用量。"
                        .to_string()
                } else {
                    "Claude API Key 账号不支持 Claude 订阅配额刷新，请在 Anthropic Console 查看用量。"
                        .to_string()
                },
                timestamp: now_ts(),
            });
            account.usage_last_attempt_at = Some(now_ts_ms());
            return save_account_and_index(account);
        }
        if account.auth_mode == ClaudeAuthMode::DesktopOAuth {
            let (local_profile_applied, web_profile_result) =
                refresh_desktop_oauth_web_profile(&mut account).await?;
            match web_profile_result {
                Ok(web_profile) => {
                    let web_quota_available = desktop_web_usage_to_quota(&web_profile).is_some();
                    let usage_error = desktop_web_usage_error_message(&web_profile);
                    let profile_applied = apply_desktop_web_profile(&mut account, &web_profile);
                    if profile_applied
                        || local_profile_applied
                        || desktop_account_has_real_profile_data(&account)
                    {
                        account.status = None;
                        account.status_reason = None;
                        if web_quota_available {
                            account.quota_error = None;
                        } else if let Some(message) = usage_error {
                            account.usage_last_attempt_at = Some(now_ts_ms());
                            set_desktop_usage_error(
                                &mut account,
                                desktop_web_usage_error_code(&web_profile),
                                message,
                            );
                        } else {
                            account.quota_error = None;
                        }
                    } else {
                        let message =
                            desktop_web_profile_error_message(&web_profile).unwrap_or_else(|| {
                                "Claude 资料接口未返回邮箱、头像或套餐字段。".to_string()
                            });
                        account.usage_last_attempt_at = Some(now_ts_ms());
                        account.quota_error = Some(ClaudeQuotaErrorInfo {
                            code: Some("desktop_profile_failed".to_string()),
                            message: message.clone(),
                            timestamp: now_ts(),
                        });
                        account.status_reason = Some(message);
                    }
                }
                Err(error) => {
                    logger::log_warn(&format!(
                        "[Claude] 刷新账号资料失败: account_id={}, error={}",
                        account_id, error
                    ));
                    account.usage_last_attempt_at = Some(now_ts_ms());
                    let message = format!("Claude 资料刷新失败: {}", error);
                    if local_profile_applied || desktop_account_has_real_profile_data(&account) {
                        set_desktop_usage_error(&mut account, DESKTOP_USAGE_FAILED_CODE, message);
                        account.status = None;
                        account.status_reason = None;
                    } else {
                        account.quota_error = Some(ClaudeQuotaErrorInfo {
                            code: Some("desktop_profile_failed".to_string()),
                            message: message.clone(),
                            timestamp: now_ts(),
                        });
                        account.status_reason = Some(message);
                    }
                }
            }
            return save_account_and_index(account);
        }

        if account.auth_mode == ClaudeAuthMode::OAuth
            && account
                .claude_credentials_raw
                .as_ref()
                .is_some_and(token_is_expired)
        {
            account = read_cli_oauth_before_refresh(account_id).await?;
            if account.auth_mode != ClaudeAuthMode::OAuth {
                return Ok(account);
            }
        }

        let mut credentials = account
            .claude_credentials_raw
            .clone()
            .ok_or_else(|| "Claude 账号缺少 credentials 快照".to_string())?;

        if token_is_expired(&credentials) {
            let mut result = refresh_oauth_credentials(&credentials).await;
            if account.auth_mode == ClaudeAuthMode::OAuth
                && result.as_ref().is_err_and(|error| error.contains("\"invalid_grant\""))
            {
                account = read_cli_oauth_before_refresh(account_id).await?;
                if account.auth_mode != ClaudeAuthMode::OAuth {
                    return Ok(account);
                }
                let Some(newer) = account.claude_credentials_raw.as_ref() else {
                    return Ok(account);
                };
                if *newer != credentials {
                    let refresh_token_changed =
                        credentials_refresh_token(newer) != credentials_refresh_token(&credentials);
                    credentials = newer.clone();
                    if !token_is_expired(&credentials) {
                        result = Ok(None);
                    } else if refresh_token_changed {
                        result = refresh_oauth_credentials(&credentials).await;
                    }
                }
            }
            match result {
                Ok(Some(refreshed)) => {
                    // Persist rotated credentials before the separate usage request can
                    // fail or time out, and update bound CLI instances off the async runtime.
                    account = update_oauth_account_if_current(
                        account_id, &account.claude_credentials_raw, |current| {
                            current.claude_credentials_raw = Some(refreshed.clone());
                            Ok(())
                        },
                    )?;
                    if account.claude_credentials_raw.as_ref() != Some(&refreshed) {
                        return Ok(account);
                    }
                    credentials = refreshed;
                    schedule_cli_oauth_credential_sync(&account.id);
                }
                Ok(None) => {}
                Err(error) => {
                    logger::log_warn(&format!(
                        "[Claude Quota] OAuth 续期失败: account_id={}",
                        account_id
                    ));
                    account.quota_error = Some(ClaudeQuotaErrorInfo {
                        code: Some("refresh_failed".to_string()),
                        message: error,
                        timestamp: now_ts(),
                    });
                    account.usage_last_attempt_at = Some(now_ts_ms());
                    return save_oauth_quota_result(&account);
                }
            }
        }

        let Some(access_token) = credentials_access_token(&credentials) else {
            account.quota_error = Some(ClaudeQuotaErrorInfo {
                code: Some("missing_access_token".to_string()),
                message: "Claude 账号缺少 accessToken".to_string(),
                timestamp: now_ts(),
            });
            account.usage_last_attempt_at = Some(now_ts_ms());
            return save_oauth_quota_result(&account);
        };

        match request_usage(&access_token).await {
            Ok(usage) => {
                let now_ms = now_ts_ms();
                account.quota = Some(usage_to_quota(&usage));
                account.claude_usage_raw = Some(usage);
                account.usage_updated_at = Some(now_ms);
                account.usage_last_attempt_at = Some(now_ms);
                account.quota_error = None;
                account.status = None;
                account.status_reason = None;
            }
            Err(error) => {
                logger::log_warn(&format!(
                    "[Claude Quota] 刷新失败: account_id={}, error={}",
                    account_id, error
                ));
                account.quota_error = Some(ClaudeQuotaErrorInfo {
                    code: Some("usage_failed".to_string()),
                    message: error,
                    timestamp: now_ts(),
                });
                account.usage_last_attempt_at = Some(now_ts_ms());
            }
        }
        let account = save_oauth_quota_result(&account)?;
        schedule_cli_oauth_credential_sync(&account.id);
        Ok(account)
    }).await
}

pub async fn refresh_all_quotas() -> Result<Vec<(String, Result<ClaudeAccount, String>)>, String> {
    let accounts = list_accounts_checked()?;
    let mut results = Vec::with_capacity(accounts.len());
    for account in accounts {
        let id = account.id.clone();
        results.push((id.clone(), refresh_account_quota(&id).await));
    }
    Ok(results)
}
