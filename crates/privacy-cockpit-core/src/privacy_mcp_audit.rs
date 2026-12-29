//! Read-only MCP plugin permission auditor.
//!
//! Scans local MCP configurations across Claude Code, Claude Desktop, Codex,
//! Cursor, Antigravity, Windsurf, Kiro, Gemini CLI, and an optional workspace
//! `.mcp.json`, flagging plaintext env secrets, broad filesystem access,
//! shell execution capabilities, and unpinned/remote execution — WITHOUT ever
//! outputting raw secret values.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};

use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpRiskFlag {
    pub code: String,
    /// "high" | "medium"
    pub severity: String,
    pub label: String,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServerAuditItem {
    pub client: String,
    pub config_path: String,
    pub server_name: String,
    /// "stdio" | "remote_http"
    pub transport: String,
    pub command_summary: String,
    pub env_key_count: usize,
    /// ONLY environment variable key names, NEVER raw values.
    pub flagged_env_keys: Vec<String>,
    /// "high" | "medium" | "low"
    pub risk_level: String,
    pub risks: Vec<McpRiskFlag>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpUnreadableConfig {
    pub client: String,
    pub path: String,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpAuditReport {
    pub scanned_at: i64,
    pub scanned_configs: Vec<String>,
    #[serde(default)]
    pub unreadable_configs: Vec<McpUnreadableConfig>,
    #[serde(default)]
    pub incomplete: bool,
    pub total_servers: usize,
    pub high_risk_count: usize,
    pub medium_risk_count: usize,
    pub servers: Vec<McpServerAuditItem>,
    pub summary: String,
}

#[derive(Debug, Default)]
struct ParsedMcpServer {
    name: String,
    command: Option<String>,
    args: Vec<String>,
    url: Option<String>,
    env: BTreeMap<String, String>,
}

const SECRET_KEY_NEEDLES: &[&str] = &[
    "KEY",
    "TOKEN",
    "SECRET",
    "PASS",
    "PWD",
    "CREDENTIAL",
    "AUTH",
    "COOKIE",
    "DSN",
    "DATABASE_URL",
];

const SECRET_VALUE_PREFIXES: &[&str] = &[
    "sk-",
    "ghp_",
    "github_pat_",
    "xoxb-",
    "xoxp-",
    "aiza",
    "akia",
    "postgres://",
    "postgresql://",
    "mysql://",
    "mongodb+srv://",
    "redis://",
    "bearer ",
];

const SHELL_NEEDLES: &[&str] = &[
    "bash",
    "sh",
    "zsh",
    "cmd",
    "cmd.exe",
    "powershell",
    "pwsh",
    "shell",
    "terminal",
    "run-command",
    "mcp-shell",
    "desktop-commander",
];

const SENSITIVE_DIR_NEEDLES: &[&str] = &[
    ".ssh",
    ".aws",
    ".gnupg",
    ".kube",
    ".codex",
    ".claude",
    "appdata\\roaming",
    "appdata/roaming",
];

fn is_placeholder_value(val: &str) -> bool {
    let trimmed = val.trim();
    if trimmed.is_empty() {
        return true;
    }
    let lower = trimmed.to_lowercase();
    trimmed.starts_with("${")
        || trimmed.starts_with('$')
        || trimmed.starts_with('<')
        || lower.starts_with("your_")
        || lower.starts_with("your-")
        || lower.starts_with("replace_")
        || lower.starts_with("example")
        || lower.starts_with("changeme")
        || lower.starts_with("xxx")
        || lower.starts_with("env:")
}

fn is_secret_env_entry(key: &str, value: &str) -> bool {
    if is_placeholder_value(value) {
        return false;
    }
    let key_upper = key.to_ascii_uppercase();
    let val_lower = value.trim().to_ascii_lowercase();
    if SECRET_VALUE_PREFIXES
        .iter()
        .any(|prefix| val_lower.starts_with(prefix))
    {
        return true;
    }
    if SECRET_KEY_NEEDLES.iter().any(|needle| key_upper.contains(needle)) {
        // Ignore obviously non-secret flags like "true"/"false" or tiny literals
        return !matches!(val_lower.as_str(), "true" | "false" | "0" | "1" | "none" | "null");
    }
    false
}

fn sanitize_arg_for_summary(arg: &str) -> String {
    let trimmed = arg.trim();
    let lower = trimmed.to_ascii_lowercase();
    if SECRET_VALUE_PREFIXES
        .iter()
        .any(|prefix| lower.starts_with(prefix))
    {
        return "[REDACTED]".to_string();
    }
    if let Some((k, v)) = trimmed.split_once('=') {
        if is_secret_env_entry(k, v) {
            return format!("{k}=[REDACTED]");
        }
    }
    if trimmed.len() > 72 {
        format!("{}…", trimmed.chars().take(68).collect::<String>())
    } else {
        trimmed.to_string()
    }
}

fn normalize_path_token(raw: &str) -> String {
    raw.trim().trim_matches('"').trim_matches('\'').to_lowercase()
}

fn is_broad_filesystem_arg(arg: &str, home_lower: Option<&str>) -> bool {
    let norm = normalize_path_token(arg);
    if norm.is_empty() || norm.starts_with('-') {
        return false;
    }
    if matches!(
        norm.as_str(),
        "/" | "\\" | "~" | "~/" | "~\\" | "$home" | "%userprofile%" | "c:" | "c:\\" | "c:/" | "d:" | "d:\\" | "d:/" | "e:\\" | "e:/"
    ) {
        return true;
    }
    if let Some(home) = home_lower {
        let h_trimmed = home.trim_end_matches(['\\', '/']);
        let n_trimmed = norm.trim_end_matches(['\\', '/']);
        if !h_trimmed.is_empty() && n_trimmed == h_trimmed {
            return true;
        }
    }
    // Check sensitive sub-directories
    if SENSITIVE_DIR_NEEDLES
        .iter()
        .any(|needle| norm.contains(needle))
    {
        return true;
    }
    false
}

fn has_shell_exec_capability(server: &ParsedMcpServer) -> bool {
    let name_lower = server.name.to_ascii_lowercase();
    if SHELL_NEEDLES.iter().any(|needle| {
        if *needle == "sh" {
            name_lower == "sh"
        } else {
            name_lower.contains(needle)
        }
    }) {
        return true;
    }
    if let Some(ref cmd) = server.command {
        let base = Path::new(cmd)
            .file_name()
            .and_then(|f| f.to_str())
            .unwrap_or(cmd)
            .to_ascii_lowercase();
        let base_no_ext = base.strip_suffix(".exe").unwrap_or(&base);
        if matches!(
            base_no_ext,
            "bash" | "sh" | "zsh" | "cmd" | "powershell" | "pwsh" | "mcp-shell" | "desktop-commander"
        ) {
            return true;
        }
    }
    server.args.iter().any(|arg| {
        let lower = arg.to_ascii_lowercase();
        lower.contains("mcp-shell")
            || lower.contains("desktop-commander")
            || lower.contains("server-shell")
            || lower.contains("shell-mcp")
    })
}

fn has_version_pin(pkg: &str) -> bool {
    if pkg.contains("==") {
        return true;
    }
    // Scoped npm package like @scope/name@1.2.3 has a second '@' with a digit after it
    let search_slice = if let Some(rest) = pkg.strip_prefix('@') {
        rest
    } else {
        pkg
    };
    if let Some((_, ver)) = search_slice.rsplit_once('@') {
        return ver
            .chars()
            .next()
            .is_some_and(|c| c.is_ascii_digit());
    }
    false
}

fn is_unpinned_package_runner(server: &ParsedMcpServer) -> Option<String> {
    let cmd = server.command.as_deref()?;
    let base = Path::new(cmd)
        .file_name()
        .and_then(|f| f.to_str())
        .unwrap_or(cmd)
        .to_ascii_lowercase();
    let runner = base
        .strip_suffix(".cmd")
        .or_else(|| base.strip_suffix(".exe"))
        .unwrap_or(&base);
    if !matches!(runner, "npx" | "pnpx" | "uvx" | "bunx") {
        return None;
    }
    let auto_yes = server
        .args
        .iter()
        .any(|a| matches!(a.as_str(), "-y" | "--yes"));
    let first_pkg = server
        .args
        .iter()
        .find(|a| !a.starts_with('-'))
        .map(String::as_str);
    let unpinned = first_pkg.is_some_and(|pkg| !has_version_pin(pkg));
    if auto_yes || unpinned {
        let pkg_label = first_pkg.unwrap_or("未指定包名");
        if auto_yes && unpinned {
            Some(format!("{runner} -y 运行未锁版本的包「{pkg_label}」，上游更新时可能自动拉取新代码。"))
        } else if unpinned {
            Some(format!("{runner} 运行未锁版本的包「{pkg_label}」，建议固定版本号。"))
        } else {
            Some(format!("{runner} 开启了自动确认（-y），会跳过首次运行确认。"))
        }
    } else {
        None
    }
}

fn evaluate_server(
    client: &str,
    config_path: &Path,
    server: &ParsedMcpServer,
    home_lower: Option<&str>,
) -> McpServerAuditItem {
    let mut risks = Vec::new();
    let mut flagged_env_keys = Vec::new();

    for (key, value) in &server.env {
        if is_secret_env_entry(key, value) {
            flagged_env_keys.push(key.clone());
        }
    }
    if !flagged_env_keys.is_empty() {
        risks.push(McpRiskFlag {
            code: "plaintext_secret_in_env".to_string(),
            severity: "high".to_string(),
            label: "明文密钥写进环境变量".to_string(),
            detail: format!(
                "发现 {} 个疑似明文凭据环境变量：{}（未显示具体值）。",
                flagged_env_keys.len(),
                flagged_env_keys.join("、")
            ),
        });
    }

    let broad_args: Vec<String> = server
        .args
        .iter()
        .filter(|a| is_broad_filesystem_arg(a, home_lower))
        .map(|a| sanitize_arg_for_summary(a))
        .collect();
    if !broad_args.is_empty() {
        risks.push(McpRiskFlag {
            code: "broad_filesystem_scope".to_string(),
            severity: "high".to_string(),
            label: "可访问全盘或敏感目录".to_string(),
            detail: format!(
                "参数包含过宽路径或敏感目录：{}。",
                broad_args.join("、")
            ),
        });
    }

    if has_shell_exec_capability(server) {
        risks.push(McpRiskFlag {
            code: "shell_exec_capability".to_string(),
            severity: "medium".to_string(),
            label: "可直接执行系统命令".to_string(),
            detail: "该插件疑似具备终端 / Shell 执行能力，需确认是否真的需要并谨慎审批命令。".to_string(),
        });
    }

    let transport = if server.url.is_some() {
        "remote_http".to_string()
    } else {
        "stdio".to_string()
    };

    if let Some(ref url) = server.url {
        let host_hint = url
            .split("://")
            .nth(1)
            .unwrap_or(url)
            .split('/')
            .next()
            .unwrap_or("远程地址");
        risks.push(McpRiskFlag {
            code: "unpinned_remote_exec".to_string(),
            severity: "medium".to_string(),
            label: "远程 MCP 接入".to_string(),
            detail: format!("通过网络接入远程服务（{host_hint}），数据会发往该远端。"),
        });
    } else if let Some(msg) = is_unpinned_package_runner(server) {
        risks.push(McpRiskFlag {
            code: "unpinned_remote_exec".to_string(),
            severity: "medium".to_string(),
            label: "未锁版本自动拉取".to_string(),
            detail: msg,
        });
    }

    let risk_level = if risks.iter().any(|r| r.severity == "high") {
        "high"
    } else if risks.iter().any(|r| r.severity == "medium") {
        "medium"
    } else {
        "low"
    }
    .to_string();

    let command_summary = if let Some(ref url) = server.url {
        let clean = url.split('?').next().unwrap_or(url);
        clean.to_string()
    } else {
        let mut parts = Vec::new();
        if let Some(ref cmd) = server.command {
            parts.push(cmd.clone());
        }
        for arg in server.args.iter().take(4) {
            parts.push(sanitize_arg_for_summary(arg));
        }
        if server.args.len() > 4 {
            parts.push(format!("…(+{})", server.args.len() - 4));
        }
        parts.join(" ")
    };

    McpServerAuditItem {
        client: client.to_string(),
        config_path: config_path.display().to_string(),
        server_name: server.name.clone(),
        transport,
        command_summary,
        env_key_count: server.env.len(),
        flagged_env_keys,
        risk_level,
        risks,
    }
}

fn parse_json_mcp_servers(content: &str) -> Vec<ParsedMcpServer> {
    let Ok(root) = serde_json::from_str::<Value>(content) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for key in ["mcpServers", "servers"] {
        let Some(map) = root.get(key).and_then(|v| v.as_object()) else {
            continue;
        };
        for (name, val) in map {
            let Some(obj) = val.as_object() else {
                continue;
            };
            let command = obj
                .get("command")
                .and_then(|v| v.as_str())
                .map(str::to_string);
            let args = obj
                .get("args")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|item| item.as_str().map(str::to_string))
                        .collect()
                })
                .unwrap_or_default();
            let url = obj
                .get("url")
                .or_else(|| obj.get("serverUrl"))
                .or_else(|| obj.get("httpUrl"))
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let mut env = BTreeMap::new();
            if let Some(env_obj) = obj.get("env").and_then(|v| v.as_object()) {
                for (ek, ev) in env_obj {
                    let v_str = match ev {
                        Value::String(s) => s.clone(),
                        Value::Number(n) => n.to_string(),
                        Value::Bool(b) => b.to_string(),
                        _ => String::new(),
                    };
                    env.insert(ek.clone(), v_str);
                }
            }
            out.push(ParsedMcpServer {
                name: name.clone(),
                command,
                args,
                url,
                env,
            });
        }
    }
    out
}

fn unquote_toml_string(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.len() >= 2
        && ((trimmed.starts_with('"') && trimmed.ends_with('"'))
            || (trimmed.starts_with('\'') && trimmed.ends_with('\'')))
    {
        trimmed[1..trimmed.len() - 1].to_string()
    } else {
        trimmed.to_string()
    }
}

fn parse_toml_string_array(raw: &str) -> Vec<String> {
    let trimmed = raw.trim();
    let inner = trimmed
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or(trimmed);
    let mut out = Vec::new();
    let mut current = String::new();
    let mut quote: Option<char> = None;
    let mut escape = false;
    for ch in inner.chars() {
        if escape {
            current.push(ch);
            escape = false;
            continue;
        }
        if ch == '\\' && quote == Some('"') {
            escape = true;
            continue;
        }
        if let Some(q) = quote {
            if ch == q {
                quote = None;
            } else {
                current.push(ch);
            }
        } else if ch == '"' || ch == '\'' {
            quote = Some(ch);
        } else if ch == ',' {
            let item = current.trim().to_string();
            if !item.is_empty() {
                out.push(item);
            }
            current.clear();
        } else {
            current.push(ch);
        }
    }
    let last = current.trim().to_string();
    if !last.is_empty() {
        out.push(last);
    }
    out
}

fn strip_toml_inline_comment(line: &str) -> &str {
    let mut quote: Option<char> = None;
    let mut escape = false;
    for (idx, ch) in line.char_indices() {
        if escape {
            escape = false;
            continue;
        }
        if ch == '\\' && quote == Some('"') {
            escape = true;
            continue;
        }
        if let Some(q) = quote {
            if ch == q {
                quote = None;
            }
        } else if ch == '"' || ch == '\'' {
            quote = Some(ch);
        } else if ch == '#' {
            return &line[..idx];
        }
    }
    line
}

/// Minimal pure-Rust parser for Codex `[mcp_servers.<name>]` and `[mcp_servers.<name>.env]`.
fn parse_codex_toml_mcp_servers(content: &str) -> Vec<ParsedMcpServer> {
    let mut servers: BTreeMap<String, ParsedMcpServer> = BTreeMap::new();
    let mut current: Option<(String, bool)> = None; // (server_name, is_env_section)

    for raw_line in content.lines() {
        let line = strip_toml_inline_comment(raw_line).trim();
        if line.is_empty() {
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') {
            let header = line[1..line.len() - 1].trim();
            if let Some(rest) = header.strip_prefix("mcp_servers.") {
                if let Some(name) = rest.strip_suffix(".env") {
                    let clean_name = unquote_toml_string(name);
                    servers
                        .entry(clean_name.clone())
                        .or_insert_with(|| ParsedMcpServer {
                            name: clean_name.clone(),
                            ..Default::default()
                        });
                    current = Some((clean_name, true));
                } else {
                    let clean_name = unquote_toml_string(rest);
                    servers
                        .entry(clean_name.clone())
                        .or_insert_with(|| ParsedMcpServer {
                            name: clean_name.clone(),
                            ..Default::default()
                        });
                    current = Some((clean_name, false));
                }
            } else {
                current = None;
            }
            continue;
        }

        let Some((ref server_name, is_env)) = current else {
            continue;
        };
        let Some((k, v)) = line.split_once('=') else {
            continue;
        };
        let key = unquote_toml_string(k);
        let val = v.trim();
        if let Some(srv) = servers.get_mut(server_name) {
            if is_env {
                srv.env.insert(key, unquote_toml_string(val));
            } else {
                match key.as_str() {
                    "command" => srv.command = Some(unquote_toml_string(val)),
                    "args" => srv.args = parse_toml_string_array(val),
                    "url" => srv.url = Some(unquote_toml_string(val)),
                    _ => {}
                }
            }
        }
    }

    servers.into_values().collect()
}

pub fn audit_mcp_configs_from_paths(
    sources: &[(&str, PathBuf)],
    home_dir: Option<&Path>,
) -> McpAuditReport {
    let home_lower = home_dir.map(|p| p.display().to_string().to_lowercase());
    let mut seen_paths = BTreeSet::new();
    let mut scanned_configs = Vec::new();
    let mut unreadable_configs = Vec::new();
    let mut servers = Vec::new();

    for (client, path) in sources {
        if !path.is_file() {
            continue;
        }
        let path_str = path.display().to_string();
        if !seen_paths.insert(path_str.clone()) {
            continue;
        }
        let content = match fs::read_to_string(path) {
            Ok(c) => c,
            Err(_) => {
                unreadable_configs.push(McpUnreadableConfig {
                    client: (*client).to_string(),
                    path: path_str,
                    reason: "无法读取配置文件（权限不足或被占用）。".to_string(),
                });
                continue;
            }
        };
        let is_toml = path
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case("toml"));
        if !is_toml && serde_json::from_str::<Value>(&content).is_err() {
            unreadable_configs.push(McpUnreadableConfig {
                client: (*client).to_string(),
                path: path_str,
                reason: "JSON 格式损坏，无法解析 MCP 权限。".to_string(),
            });
            continue;
        }
        scanned_configs.push(path_str);
        let parsed = if is_toml {
            parse_codex_toml_mcp_servers(&content)
        } else {
            parse_json_mcp_servers(&content)
        };
        for srv in parsed {
            servers.push(evaluate_server(client, path, &srv, home_lower.as_deref()));
        }
    }

    servers.sort_by(|a, b| {
        let rank = |lvl: &str| match lvl {
            "high" => 0,
            "medium" => 1,
            _ => 2,
        };
        rank(&a.risk_level)
            .cmp(&rank(&b.risk_level))
            .then_with(|| a.client.cmp(&b.client))
            .then_with(|| a.server_name.cmp(&b.server_name))
    });

    let total_servers = servers.len();
    let high_risk_count = servers.iter().filter(|s| s.risk_level == "high").count();
    let medium_risk_count = servers.iter().filter(|s| s.risk_level == "medium").count();
    let incomplete = !unreadable_configs.is_empty();

    let summary = if incomplete {
        if high_risk_count > 0 {
            format!(
                "检查不全：已检查 {} 份配置、发现 {} 个高风险插件；另有 {} 份配置无法读取或解析。",
                scanned_configs.len(),
                high_risk_count,
                unreadable_configs.len()
            )
        } else {
            format!(
                "检查不全：已检查 {} 份配置，另有 {} 份配置无法读取或解析，不能判定为无风险。",
                scanned_configs.len(),
                unreadable_configs.len()
            )
        }
    } else if total_servers == 0 {
        format!("已检查 {} 个配置文件，暂未发现已启用的 MCP 插件。", scanned_configs.len())
    } else if high_risk_count > 0 {
        format!(
            "已审计 {} 个 MCP 插件：发现 {} 个高风险、{} 个中风险，建议优先排查明文密钥与过宽目录权限。",
            total_servers, high_risk_count, medium_risk_count
        )
    } else if medium_risk_count > 0 {
        format!(
            "已审计 {} 个 MCP 插件：无高风险项，有 {} 个需留意的权限提醒。",
            total_servers, medium_risk_count
        )
    } else {
        format!("已审计 {} 个 MCP 插件，未发现明文密钥或高危目录暴露。", total_servers)
    };

    McpAuditReport {
        scanned_at: Utc::now().timestamp(),
        scanned_configs,
        unreadable_configs,
        incomplete,
        total_servers,
        high_risk_count,
        medium_risk_count,
        servers,
        summary,
    }
}

pub fn audit_local_mcp_permissions(workspace_path: Option<&Path>) -> McpAuditReport {
    let home = dirs::home_dir();
    let mut sources: Vec<(&str, PathBuf)> = Vec::new();
    if let Some(ref h) = home {
        sources.push(("Claude Code", h.join(".claude.json")));
        sources.push(("Claude Code", h.join(".claude").join("settings.json")));
        sources.push(("Codex", h.join(".codex").join("config.toml")));
        sources.push(("Cursor", h.join(".cursor").join("mcp.json")));
        sources.push((
            "Antigravity",
            h.join(".gemini").join("config").join("mcp_config.json"),
        ));
        sources.push((
            "Windsurf",
            h.join(".codeium").join("windsurf").join("mcp_config.json"),
        ));
        sources.push(("Kiro", h.join(".kiro").join("settings").join("mcp.json")));
        sources.push(("Gemini CLI", h.join(".gemini").join("settings.json")));
    }
    if let Some(cfg) = dirs::config_dir() {
        sources.push((
            "Claude Desktop",
            cfg.join("Claude").join("claude_desktop_config.json"),
        ));
    }
    if let Some(ws) = workspace_path {
        if ws.is_dir() {
            sources.push(("当前工作区", ws.join(".mcp.json")));
        }
    }

    audit_mcp_configs_from_paths(&sources, home.as_deref())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn json_audit_flags_risks_and_never_leaks_secret_values() {
        let dir = tempdir().expect("tempdir");
        let cfg = dir.path().join("mcp.json");
        let secret = "ghp_1234567890abcdef";
        let content = format!(
            r#"{{
  "mcpServers": {{
    "fs_broad": {{
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "C:\\"],
      "env": {{
        "GITHUB_TOKEN": "{secret}",
        "PLACEHOLDER_KEY": "${{MY_KEY}}"
      }}
    }}
  }}
}}"#
        );
        fs::write(&cfg, content).expect("write mcp.json");

        let report = audit_mcp_configs_from_paths(&[("Cursor", cfg)], None);
        assert_eq!(report.total_servers, 1);
        assert_eq!(report.high_risk_count, 1);

        let srv = &report.servers[0];
        let codes: Vec<&str> = srv.risks.iter().map(|r| r.code.as_str()).collect();
        assert!(codes.contains(&"plaintext_secret_in_env"));
        assert!(codes.contains(&"broad_filesystem_scope"));
        assert!(codes.contains(&"unpinned_remote_exec"));
        assert_eq!(srv.flagged_env_keys, vec!["GITHUB_TOKEN".to_string()]);

        let serialized = serde_json::to_string(&report).expect("serialize");
        assert!(!serialized.contains(secret), "raw secret must NEVER appear in audit report");
    }

    #[test]
    fn placeholder_env_values_are_not_flagged() {
        let dir = tempdir().expect("tempdir");
        let cfg = dir.path().join("settings.json");
        fs::write(
            &cfg,
            r#"{
  "mcpServers": {
    "docs": {
      "command": "npx",
      "args": ["@example/docs@1.2.3"],
      "env": {
        "API_TOKEN": "${API_TOKEN}",
        "OPENAI_API_KEY": "YOUR_KEY_HERE"
      }
    }
  }
}"#,
        )
        .expect("write");

        let report = audit_mcp_configs_from_paths(&[("Claude Code", cfg)], None);
        assert_eq!(report.total_servers, 1);
        assert_eq!(report.high_risk_count, 0);
        assert_eq!(report.medium_risk_count, 0);
        assert!(report.servers[0].flagged_env_keys.is_empty());
        assert_eq!(report.servers[0].risk_level, "low");
    }

    #[test]
    fn codex_toml_mcp_servers_are_parsed_and_flagged() {
        let dir = tempdir().expect("tempdir");
        let cfg = dir.path().join("config.toml");
        let secret = "sk-test1234567890";
        let content = format!(
            r#"
model = "gpt-5-codex"

[mcp_servers.shell_tool]
command = "powershell"
args = ["-NoProfile", "-Command", "echo hi"]

[mcp_servers.shell_tool.env]
API_KEY = "{secret}"
"#
        );
        fs::write(&cfg, content).expect("write config.toml");

        let report = audit_mcp_configs_from_paths(&[("Codex", cfg)], None);
        assert_eq!(report.total_servers, 1);
        assert_eq!(report.high_risk_count, 1);
        let codes: Vec<&str> = report.servers[0]
            .risks
            .iter()
            .map(|r| r.code.as_str())
            .collect();
        assert!(codes.contains(&"plaintext_secret_in_env"));
        assert!(codes.contains(&"shell_exec_capability"));
        assert_eq!(report.servers[0].flagged_env_keys, vec!["API_KEY".to_string()]);
        let serialized = serde_json::to_string(&report).expect("serialize");
        assert!(!serialized.contains(secret));
    }

    #[test]
    fn corrupt_json_mcp_config_marks_report_incomplete() {
        let dir = tempdir().expect("tempdir");
        let bad = dir.path().join("mcp.json");
        fs::write(&bad, "{not valid json").expect("write bad json");

        let report = audit_mcp_configs_from_paths(&[("Cursor", bad)], None);
        assert!(report.incomplete);
        assert_eq!(report.unreadable_configs.len(), 1);
        assert!(report.summary.contains("检查不全"));
    }
}
