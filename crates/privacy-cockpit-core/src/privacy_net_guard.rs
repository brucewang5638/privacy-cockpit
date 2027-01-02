//! Kill-switch verification helpers, DNS path classification, and driverless
//! per-PID TCP egress observation (no kernel drivers, no TLS interception).

use std::collections::{BTreeSet, HashMap};

use chrono::Utc;
use serde::{Deserialize, Serialize};
use sysinfo::System;

use crate::privacy_runtime_guard::HostProxyConflictReport;

const WATCHED_CLIENTS: &[(&str, &str)] = &[
    ("codex", "Codex"),
    ("claude", "Claude Code"),
    ("code", "VS Code / Copilot"),
    ("cursor", "Cursor"),
    ("antigravity", "Antigravity"),
    ("windsurf", "Windsurf"),
];

const TELEMETRY_DOMAINS: &[&str] = &[
    "sentry.io",
    "datadoghq.com",
    "browser-intake-datadoghq.com",
    "statsigapi.net",
    "ab.chatgpt.com",
];

const MAX_OBSERVED_ROWS: usize = 120;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KillSwitchCheckItem {
    pub id: String,
    pub label: String,
    pub passed: bool,
    /// "ok" | "warning" | "risk"
    pub severity: String,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KillSwitchVerifyReport {
    pub ok: bool,
    pub checked_at: i64,
    /// "verified_fail_closed" | "config_warning" | "probe_failed"
    pub verdict: String,
    pub summary: String,
    pub checks: Vec<KillSwitchCheckItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DnsPathVerifyReport {
    pub checked_at: i64,
    /// "doh_ready_bypass_tun" | "host_tun_fake_ip" | "system_dns_only" | "dns_unreachable"
    pub verdict: String,
    pub summary: String,
    pub tun_active: bool,
    pub tun_bypass_doh_enabled: bool,
    /// "fake_ip" | "public_ip" | "failed"
    pub system_dns_result: String,
    pub system_dns_sample_ip: Option<String>,
    pub doh_reachable: bool,
    pub doh_provider: Option<String>,
    pub doh_latency_ms: Option<u64>,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ObservedClientConnection {
    pub client: String,
    pub process_name: String,
    pub pid: u32,
    pub remote_addr: String,
    pub remote_port: u16,
    pub state: String,
    /// "via_local_proxy" | "direct_remote" | "local_ipc"
    pub classification: String,
    pub note: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessEgressObserveReport {
    pub observed_at: i64,
    pub driverless_method: String,
    pub tun_active: bool,
    pub watched_process_count: usize,
    pub total_connections: usize,
    pub via_proxy_count: usize,
    pub direct_remote_count: usize,
    pub local_ipc_count: usize,
    pub connections: Vec<ObservedClientConnection>,
    pub telemetry_domain_hits: Vec<String>,
    pub summary: String,
}

pub fn has_dangerous_no_proxy_wildcard(no_proxy: &str) -> bool {
    no_proxy
        .split([',', ';', ' ', '\t'])
        .map(str::trim)
        .any(|token| matches!(token, "*" | "0.0.0.0/0" | "::/0"))
}

pub fn is_known_telemetry_domain(target: &str) -> bool {
    let trimmed = target.trim().to_ascii_lowercase();
    let host = if let Some(h) = trimmed.strip_prefix('[') {
        h.split(']').next().unwrap_or(h)
    } else {
        trimmed.split(':').next().unwrap_or(&trimmed)
    };
    TELEMETRY_DOMAINS
        .iter()
        .any(|domain| host == *domain || host.ends_with(&format!(".{domain}")))
}

fn split_endpoint(endpoint: &str) -> Option<(String, u16)> {
    let trimmed = endpoint.trim();
    if let Some(rest) = trimmed.strip_prefix('[') {
        let (addr, port_part) = rest.split_once("]:")?;
        let port = port_part.parse::<u16>().ok()?;
        Some((addr.to_string(), port))
    } else {
        let (addr, port_part) = trimmed.rsplit_once(':')?;
        let port = port_part.parse::<u16>().ok()?;
        Some((addr.to_string(), port))
    }
}

/// Parses `netstat -ano -p tcp` output into `(pid, remote_ip, remote_port, state)`
/// for active outbound TCP states (`ESTABLISHED` / `SYN_SENT`).
pub fn parse_windows_netstat_tcp(stdout: &str) -> Vec<(u32, String, u16, String)> {
    let mut out = Vec::new();
    for line in stdout.lines() {
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.len() < 5 {
            continue;
        }
        if !cols[0].eq_ignore_ascii_case("TCP") {
            continue;
        }
        let state = cols[3].to_ascii_uppercase();
        if state != "ESTABLISHED" && state != "SYN_SENT" {
            continue;
        }
        let Some((remote_ip, remote_port)) = split_endpoint(cols[2]) else {
            continue;
        };
        let Ok(pid) = cols[4].parse::<u32>() else {
            continue;
        };
        if pid == 0 {
            continue;
        }
        out.push((pid, remote_ip, remote_port, state));
    }
    out
}

pub fn extract_port_from_addr(raw: &str) -> Option<u16> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let without_scheme = trimmed
        .split_once("://")
        .map(|(_, rest)| rest)
        .unwrap_or(trimmed);
    let authority = without_scheme.split('/').next().unwrap_or(without_scheme);
    let host_port = authority
        .rsplit_once('@')
        .map(|(_, hp)| hp)
        .unwrap_or(authority);
    split_endpoint(host_port).map(|(_, p)| p)
}

fn is_loopback_ip(ip: &str) -> bool {
    ip == "127.0.0.1" || ip == "::1" || ip.starts_with("127.")
}

pub fn classify_tcp_endpoint(
    remote_ip: &str,
    remote_port: u16,
    known_proxy_ports: &[u16],
    tun_active: bool,
) -> (&'static str, String) {
    if is_loopback_ip(remote_ip) {
        // 回环端口只能与已启用的设置对照，端口号无法证明监听者身份或后续路由。
        if known_proxy_ports.contains(&remote_port) {
            return (
                "via_local_proxy",
                format!("匹配已配置的端口 {remote_ip}:{remote_port}，代理身份与出口未确认"),
            );
        }
        return (
            "local_ipc",
            "本机回环连接，后续去向未确认".to_string(),
        );
    }

    if tun_active {
        (
            "direct_remote",
            "检测到 TUN，未确认该连接是否经过它".to_string(),
        )
    } else {
        (
            "direct_remote",
            "观测到远端地址，实际出口未确认".to_string(),
        )
    }
}

pub fn build_process_egress_summary(
    watched_process_count: usize,
    via_proxy_count: usize,
    direct_remote_count: usize,
    local_ipc_count: usize,
    tun_active: bool,
    telemetry_domain_hits: &[String],
) -> String {
    if watched_process_count == 0 {
        return "当前未检测到正在运行的受监控 AI 客户端进程。".to_string();
    }
    let total = via_proxy_count + direct_remote_count + local_ipc_count;
    if total == 0 {
        return format!("已监测 {watched_process_count} 个 AI 进程，当前无活跃 TCP 外联连接。");
    }
    let mut parts = vec![format!(
        "共观测 {total} 条活跃连接：匹配代理端口 {via_proxy_count} 条、远端 {direct_remote_count} 条、其他回环连接 {local_ipc_count} 条"
    )];
    if via_proxy_count > 0 {
        parts.push("匹配端口的监听者和出口未确认".to_string());
    }
    if direct_remote_count > 0 {
        if tun_active {
            parts.push("检测到 TUN，未确认远端流量是否经过它".to_string());
        } else {
            parts.push("远端连接的实际出口未确认".to_string());
        }
    }
    if !telemetry_domain_hits.is_empty() {
        parts.push(format!(
            "发现 {} 个遥测域名命中（{}）",
            telemetry_domain_hits.len(),
            telemetry_domain_hits.join("、")
        ));
    }
    parts.join("；")
}

#[cfg(target_os = "windows")]
fn read_tcp_table_stdout() -> Option<String> {
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let output = Command::new("netstat.exe")
        .args(["-ano", "-p", "tcp"])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&output.stdout).into_owned())
}

#[cfg(not(target_os = "windows"))]
fn read_tcp_table_stdout() -> Option<String> {
    None
}

pub fn observe_watched_client_tcp_connections(
    host_env: &HostProxyConflictReport,
    extra_proxy_ports: &[u16],
) -> Result<ProcessEgressObserveReport, String> {
    // 采集失败与成功采集到零条记录是两种状态，前者不能生成已检查报告。
    if !cfg!(windows) {
        return Err("此系统暂不支持读取客户端 TCP 连接，当前出口未确认。".into());
    }
    let mut sys = System::new();
    sys.refresh_processes(sysinfo::ProcessesToUpdate::All, true);

    let mut watched_pids: HashMap<u32, (&'static str, String)> = HashMap::new();
    for (pid, proc_info) in sys.processes() {
        let raw_name = proc_info.name().to_string_lossy().to_string();
        let lower = raw_name.to_lowercase();
        for (needle, label) in WATCHED_CLIENTS {
            if lower == *needle || lower == format!("{needle}.exe") {
                watched_pids.insert(pid.as_u32(), (*label, raw_name));
                break;
            }
        }
    }

    let mut proxy_ports_set = BTreeSet::new();
    for p in extra_proxy_ports {
        if *p > 0 {
            proxy_ports_set.insert(*p);
        }
    }
    if let Some(server) = host_env.system_proxy_server.as_ref().filter(|_| host_env.system_proxy_enabled) {
        if let Some(port) = extract_port_from_addr(server) {
            proxy_ports_set.insert(port);
        }
    }
    let known_proxy_ports: Vec<u16> = proxy_ports_set.into_iter().collect();

    let mut connections = Vec::new();
    if !watched_pids.is_empty() {
        let stdout = read_tcp_table_stdout()
            .ok_or("无法读取 TCP 连接表，请重试。当前出口未确认。")?;
        for (pid, remote_ip, remote_port, state) in parse_windows_netstat_tcp(&stdout) {
            let Some((client, proc_name)) = watched_pids.get(&pid) else {
                continue;
            };
            let (classification, note) = classify_tcp_endpoint(
                &remote_ip,
                remote_port,
                &known_proxy_ports,
                host_env.tun_active,
            );
            connections.push(ObservedClientConnection {
                client: (*client).to_string(),
                process_name: proc_name.clone(),
                pid,
                remote_addr: remote_ip,
                remote_port,
                state,
                classification: classification.to_string(),
                note,
            });
        }
    }

    let via_proxy_count = connections
        .iter()
        .filter(|c| c.classification == "via_local_proxy")
        .count();
    let direct_remote_count = connections
        .iter()
        .filter(|c| c.classification == "direct_remote")
        .count();
    let local_ipc_count = connections
        .iter()
        .filter(|c| c.classification == "local_ipc")
        .count();
    let total_connections = connections.len();

    // Prioritize remote/proxy connections over local IPC when capping rows
    connections.sort_by_key(|c| match c.classification.as_str() {
        "direct_remote" => 0,
        "via_local_proxy" => 1,
        _ => 2,
    });
    connections.truncate(MAX_OBSERVED_ROWS);

    let watched_process_count = watched_pids.len();
    let summary = build_process_egress_summary(
        watched_process_count,
        via_proxy_count,
        direct_remote_count,
        local_ipc_count,
        host_env.tun_active,
        &[],
    );

    Ok(ProcessEgressObserveReport {
        observed_at: Utc::now().timestamp(),
        driverless_method: "Windows netstat TCP 表 + sysinfo PID 关联（无驱动只读，不拆包 TLS）".to_string(),
        tun_active: host_env.tun_active,
        watched_process_count,
        total_connections,
        via_proxy_count,
        direct_remote_count,
        local_ipc_count,
        connections,
        telemetry_domain_hits: Vec::new(),
        summary,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dangerous_no_proxy_wildcard_detection() {
        assert!(has_dangerous_no_proxy_wildcard("*"));
        assert!(has_dangerous_no_proxy_wildcard("localhost, *, 127.0.0.1"));
        assert!(has_dangerous_no_proxy_wildcard("0.0.0.0/0"));
        assert!(has_dangerous_no_proxy_wildcard("::/0"));
        assert!(!has_dangerous_no_proxy_wildcard("localhost,127.0.0.1,::1,.internal"));
        assert!(!has_dangerous_no_proxy_wildcard(""));
    }

    #[test]
    fn parse_netstat_handles_ipv4_ipv6_and_ignores_listening() {
        let sample = r#"
Active Connections

  Proto  Local Address          Foreign Address        State           PID
  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       1120
  TCP    127.0.0.1:51234        127.0.0.1:7897         ESTABLISHED     4321
  TCP    192.168.1.10:52000     104.18.32.47:443       ESTABLISHED     4321
  TCP    [::1]:52100            [::1]:45001            SYN_SENT        8888
  TCP    127.0.0.1:9999         0.0.0.0:0              TIME_WAIT       0
"#;
        let rows = parse_windows_netstat_tcp(sample);
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[0], (4321, "127.0.0.1".to_string(), 7897, "ESTABLISHED".to_string()));
        assert_eq!(rows[1], (4321, "104.18.32.47".to_string(), 443, "ESTABLISHED".to_string()));
        assert_eq!(rows[2], (8888, "::1".to_string(), 45001, "SYN_SENT".to_string()));
    }

    #[test]
    fn classify_tcp_endpoint_separates_proxy_ipc_and_remote() {
        let ports = [7897, 7890];
        assert_eq!(classify_tcp_endpoint("127.0.0.1", 7897, &ports, false).0, "via_local_proxy");
        assert_eq!(classify_tcp_endpoint("::1", 45123, &ports, false).0, "local_ipc");
        assert!(classify_tcp_endpoint("127.0.0.1", 7897, &ports, false).1.contains("未确认"));
        let summary = build_process_egress_summary(2, 1, 1, 0, true, &[]);
        assert!(!summary.contains("接管") && summary.contains("未确认"));
        assert_eq!(classify_tcp_endpoint("127.0.0.1", 9222, &ports, false).0, "local_ipc");
        assert_eq!(classify_tcp_endpoint("104.18.32.47", 443, &ports, false).0, "direct_remote");
        let (_, note) = classify_tcp_endpoint("104.18.32.47", 443, &ports, true);
        assert!(note.contains("TUN") && note.contains("未确认"));
    }

    #[test]
    fn telemetry_domain_matching_checks_exact_and_subdomains() {
        assert!(is_known_telemetry_domain("o33249.ingest.us.sentry.io:443"));
        assert!(is_known_telemetry_domain("browser-intake-datadoghq.com"));
        assert!(is_known_telemetry_domain("events.statsigapi.net:443"));
        assert!(is_known_telemetry_domain("ab.chatgpt.com"));
        assert!(!is_known_telemetry_domain("api.openai.com:443"));
        assert!(!is_known_telemetry_domain("fakesentry.io"));
    }
}
