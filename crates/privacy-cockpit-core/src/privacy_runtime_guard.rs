//! Runtime client process reuse detection, config drift guard, host Clash/TUN
//! coexistence detector, automatic physical-NIC TUN bypass config, and read-only
//! local Clash profile discovery.

use std::collections::BTreeSet;
use std::fs;
use std::net::IpAddr;
use std::path::{Path, PathBuf};

use chrono::Utc;
use serde::{Deserialize, Serialize};
use sysinfo::{Networks, System};

use crate::privacy_vault::{atomic_write_bytes, sha256_hex};

pub const TUN_BYPASS_FILE: &str = "egress_tun_bypass.json";
const MAX_CLASH_PROFILE_BYTES: u64 = 4 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunningClientWarning {
    pub client: String,
    pub process_name: String,
    pub pid: u32,
    pub env_reuse_risk: bool,
    pub recommendation: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigDriftResult {
    pub path: String,
    pub exists: bool,
    pub drifted: bool,
    pub current_sha256: Option<String>,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostProxyConflictReport {
    pub clash_processes: Vec<String>,
    pub tun_adapters: Vec<String>,
    pub tun_active: bool,
    pub fake_ip_detected: bool,
    pub system_proxy_enabled: bool,
    pub system_proxy_server: Option<String>,
    pub physical_interfaces: Vec<String>,
    pub recommended_physical_interface: Option<String>,
    /// "none" | "info" | "tun_conflict"
    pub risk_level: String,
    pub summary: String,
    pub bypass_clash_rules: String,
    pub managed_engine_path_hint: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TunBypassConfig {
    pub enabled: bool,
    pub interface_name: Option<String>,
    pub updated_at: i64,
}

impl Default for TunBypassConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            interface_name: None,
            updated_at: Utc::now().timestamp(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalClashProfileCandidate {
    pub client: String,
    pub name: String,
    pub path: String,
}

const WATCHED_CLIENTS: &[(&str, &str)] = &[
    ("codex", "Codex"),
    ("claude", "Claude Code"),
    ("code", "VS Code / Copilot"),
    ("cursor", "Cursor"),
    ("antigravity", "Antigravity"),
    ("windsurf", "Windsurf"),
];

const HOST_PROXY_NEEDLES: &[&str] = &[
    "clash-verge",
    "verge-mihomo",
    "clash-nyanpasu",
    "flclash",
    "clash for windows",
    "clash-meta",
    "clash",
    "mihomo",
    "sing-box",
    "v2rayn",
    "nekoray",
    "hiddify",
];

const TUN_ADAPTER_NEEDLES: &[&str] = &[
    "mihomo",
    "meta",
    "clash",
    "wintun",
    "utun",
    "sing-tun",
    "flclash",
    "verge",
    "nekoray",
    "tun",
];

const NON_PHYSICAL_ADAPTER_NEEDLES: &[&str] = &[
    "mihomo",
    "meta",
    "clash",
    "wintun",
    "utun",
    "sing-tun",
    "flclash",
    "verge",
    "nekoray",
    "tun",
    "loopback",
    "vethernet",
    "docker",
    "vmware",
    "virtualbox",
    "wsl",
    "hyper-v",
    "tailscale",
    "zerotier",
    "npcap",
    "isatap",
    "teredo",
];

pub fn detect_running_client_processes() -> Vec<RunningClientWarning> {
    let mut sys = System::new_all();
    sys.refresh_processes(sysinfo::ProcessesToUpdate::All, true);
    let mut out = Vec::new();

    for (pid, proc_info) in sys.processes() {
        let name = proc_info.name().to_string_lossy().to_lowercase();
        for (needle, label) in WATCHED_CLIENTS {
            if name == *needle || name == format!("{needle}.exe") {
                out.push(RunningClientWarning {
                    client: (*label).to_string(),
                    process_name: proc_info.name().to_string_lossy().to_string(),
                    pid: pid.as_u32(),
                    env_reuse_risk: true,
                    recommendation: format!(
                        "检测到 {label} 正在运行（PID {}）；切换账号或修改代理环境变量后需完全退出所有窗口再重启，避免复用旧进程环境。",
                        pid.as_u32()
                    ),
                });
                break;
            }
        }
    }
    out
}

fn is_cockpit_managed_engine_path(exe_path_lower: &str) -> bool {
    exe_path_lower.contains("proxy-engine") || exe_path_lower.contains("cockpit")
}

fn is_fake_ip_v4(addr: IpAddr) -> bool {
    match addr {
        IpAddr::V4(v4) => {
            let octets = v4.octets();
            octets[0] == 198 && (octets[1] == 18 || octets[1] == 19)
        }
        IpAddr::V6(_) => false,
    }
}

fn is_usable_physical_ipv4(addr: IpAddr) -> bool {
    match addr {
        IpAddr::V4(v4) => {
            !v4.is_loopback() && !v4.is_link_local() && !v4.is_unspecified() && !is_fake_ip_v4(addr)
        }
        IpAddr::V6(_) => false,
    }
}

fn is_host_proxy_process(name_lower: &str, exe_path_lower: &str) -> bool {
    if is_cockpit_managed_engine_path(exe_path_lower) {
        return false;
    }
    HOST_PROXY_NEEDLES.iter().any(|needle| name_lower.contains(needle))
}

fn is_tun_adapter_name(name_lower: &str) -> bool {
    TUN_ADAPTER_NEEDLES.iter().any(|needle| name_lower.contains(needle))
}

fn is_physical_adapter_candidate(name: &str, addrs: &[IpAddr]) -> bool {
    let lower = name.trim().to_lowercase();
    if lower.is_empty() {
        return false;
    }
    if NON_PHYSICAL_ADAPTER_NEEDLES
        .iter()
        .any(|needle| lower.contains(needle))
    {
        return false;
    }
    addrs.iter().copied().any(is_usable_physical_ipv4)
}

fn physical_nic_priority(name: &str) -> u8 {
    let lower = name.trim().to_lowercase();
    if lower.starts_with("wlan")
        || lower.starts_with("wi-fi")
        || lower.starts_with("wifi")
        || lower.starts_with("以太网")
        || lower.starts_with("ethernet")
        || lower == "en0"
        || lower == "eth0"
    {
        0
    } else if lower.contains("wlan")
        || lower.contains("wi-fi")
        || lower.contains("wifi")
        || lower.contains("以太网")
        || lower.contains("ethernet")
    {
        1
    } else {
        2
    }
}

fn sort_physical_interfaces(mut candidates: Vec<(String, u64)>) -> Vec<String> {
    candidates.sort_by(|a, b| {
        physical_nic_priority(&a.0)
            .cmp(&physical_nic_priority(&b.0))
            .then_with(|| b.1.cmp(&a.1))
            .then_with(|| a.0.cmp(&b.0))
    });
    candidates.into_iter().map(|(name, _)| name).collect()
}

fn detect_physical_interfaces_from_networks(networks: &Networks) -> Vec<String> {
    let mut candidates = Vec::new();
    for (iface_name, data) in networks {
        let addrs: Vec<IpAddr> = data.ip_networks().iter().map(|n| n.addr).collect();
        if is_physical_adapter_candidate(iface_name, &addrs) {
            let traffic = data.total_received().saturating_add(data.total_transmitted());
            candidates.push((iface_name.clone(), traffic));
        }
    }
    sort_physical_interfaces(candidates)
}

fn build_bypass_clash_rules() -> String {
    [
        "# 粘贴到宿主机 Clash / Mihomo 覆写规则（rules）最顶部：",
        "# 仅放行松松内置的 Mihomo 进程，不影响你日常走宿主机 TUN",
        "rules:",
        r"  - PROCESS-PATH-REGEX,.*proxy-engine.*mihomo(\.exe)?$,DIRECT",
    ]
    .join("\n")
}

pub fn classify_host_proxy_conflict(
    clash_processes: Vec<String>,
    tun_adapters: Vec<String>,
    fake_ip_detected: bool,
    system_proxy_enabled: bool,
    system_proxy_server: Option<String>,
    physical_interfaces: Vec<String>,
    managed_engine_path_hint: String,
) -> HostProxyConflictReport {
    let tun_active = !tun_adapters.is_empty() || fake_ip_detected;
    let recommended_physical_interface = physical_interfaces.first().cloned();
    let (risk_level, summary) = if tun_active {
        let mut hints = Vec::new();
        if !tun_adapters.is_empty() {
            hints.push(format!("虚拟网卡 {}", tun_adapters.join("、")));
        }
        if fake_ip_detected {
            hints.push("Fake-IP 网段 198.18.0.0/15".to_string());
        }
        let bypass_note = if let Some(ref nic) = recommended_physical_interface {
            format!("松松可自动直走物理网卡「{nic}」绕过 TUN，不用改 Clash 规则。")
        } else {
            "暂未识别到可用物理网卡，可在下方复制 Clash 放行规则兜底。".to_string()
        };
        (
            "tun_conflict".to_string(),
            format!("检测到宿主机 Clash TUN 模式（{}）：{bypass_note}", hints.join(" / ")),
        )
    } else if !clash_processes.is_empty() || system_proxy_enabled {
        (
            "info".to_string(),
            "检测到宿主机 Clash 或系统代理（未开 TUN）：可直接跟着本机代理走，多账号分流也互不冲突。".to_string(),
        )
    } else {
        (
            "none".to_string(),
            "未检测到宿主机 Clash 或 TUN 模式，当前为本机直连网络。".to_string(),
        )
    };

    HostProxyConflictReport {
        clash_processes,
        tun_adapters,
        tun_active,
        fake_ip_detected,
        system_proxy_enabled,
        system_proxy_server,
        physical_interfaces,
        recommended_physical_interface,
        risk_level,
        summary,
        bypass_clash_rules: build_bypass_clash_rules(),
        managed_engine_path_hint,
    }
}

#[cfg(target_os = "windows")]
fn read_windows_system_proxy() -> (bool, Option<String>) {
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let output = Command::new("reg.exe")
        .args([
            "query",
            r"HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings",
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .output();
    let Ok(out) = output else {
        return (false, None);
    };
    if !out.status.success() {
        return (false, None);
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let mut enabled = false;
    let mut server: Option<String> = None;
    for line in text.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("ProxyEnable") {
            if rest.contains("0x1") {
                enabled = true;
            }
        } else if let Some(rest) = trimmed.strip_prefix("ProxyServer") {
            let parts: Vec<&str> = rest.split_whitespace().collect();
            if parts.len() >= 2 {
                let value = parts[1..].join(" ").trim().to_string();
                if !value.is_empty() {
                    server = Some(value);
                }
            }
        }
    }
    (enabled, server)
}

#[cfg(not(target_os = "windows"))]
fn read_windows_system_proxy() -> (bool, Option<String>) {
    (false, None)
}

pub fn detect_host_proxy_environment(managed_engine_hint: Option<&str>) -> HostProxyConflictReport {
    let mut sys = System::new();
    sys.refresh_processes(sysinfo::ProcessesToUpdate::All, true);

    let mut clash_set = BTreeSet::new();
    for proc_info in sys.processes().values() {
        let name = proc_info.name().to_string_lossy().to_string();
        let name_lower = name.to_lowercase();
        let exe_lower = proc_info
            .exe()
            .map(|p| p.to_string_lossy().to_lowercase())
            .unwrap_or_default();
        if is_host_proxy_process(&name_lower, &exe_lower) {
            clash_set.insert(name);
        }
    }

    let networks = Networks::new_with_refreshed_list();
    let mut tun_set = BTreeSet::new();
    let mut fake_ip_detected = false;
    for (iface_name, data) in &networks {
        if is_tun_adapter_name(&iface_name.to_lowercase()) {
            tun_set.insert(iface_name.clone());
        }
        for net in data.ip_networks() {
            if is_fake_ip_v4(net.addr) {
                fake_ip_detected = true;
            }
        }
    }

    let physical_interfaces = detect_physical_interfaces_from_networks(&networks);
    let (system_proxy_enabled, system_proxy_server) = read_windows_system_proxy();
    let hint = managed_engine_hint
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("proxy-engine/mihomo")
        .to_string();

    classify_host_proxy_conflict(
        clash_set.into_iter().collect(),
        tun_set.into_iter().collect(),
        fake_ip_detected,
        system_proxy_enabled,
        system_proxy_server,
        physical_interfaces,
        hint,
    )
}

pub fn read_tun_bypass_config_at(path: &Path) -> TunBypassConfig {
    let Ok(raw) = fs::read_to_string(path) else {
        return TunBypassConfig::default();
    };
    serde_json::from_str::<TunBypassConfig>(&raw).unwrap_or_default()
}

pub fn save_tun_bypass_config_at(
    path: &Path,
    enabled: bool,
    interface_name: Option<String>,
) -> Result<TunBypassConfig, String> {
    let cleaned_iface = interface_name
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let cfg = TunBypassConfig {
        enabled,
        interface_name: cleaned_iface,
        updated_at: Utc::now().timestamp(),
    };
    let bytes = serde_json::to_vec_pretty(&cfg)
        .map_err(|e| format!("Failed to serialize TUN bypass config: {e}"))?;
    atomic_write_bytes(path, &bytes)?;
    Ok(cfg)
}

/// Lightweight check (no process scan, no reg.exe spawn) used right before Mihomo starts.
/// Returns the physical NIC name to bind via `interface-name` only when host TUN is active.
pub fn resolve_active_tun_bypass_interface(config: &TunBypassConfig) -> Option<String> {
    if !config.enabled {
        return None;
    }
    let networks = Networks::new_with_refreshed_list();
    let mut tun_active = false;
    for (iface_name, data) in &networks {
        if is_tun_adapter_name(&iface_name.to_lowercase()) {
            tun_active = true;
            break;
        }
        if data.ip_networks().iter().any(|net| is_fake_ip_v4(net.addr)) {
            tun_active = true;
            break;
        }
    }
    if !tun_active {
        return None;
    }
    if let Some(explicit) = config
        .interface_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return Some(explicit.to_string());
    }
    detect_physical_interfaces_from_networks(&networks)
        .into_iter()
        .next()
}

fn is_ignored_clash_filename(file_name_lower: &str) -> bool {
    matches!(
        file_name_lower,
        "merge.yaml"
            | "merge.yml"
            | "script.yaml"
            | "script.yml"
            | "clash-verge.yaml"
            | "clash-verge.yml"
            | "profiles.yaml"
            | "profiles.yml"
            | "dns_config.yaml"
            | "config.yaml"
            | "config.yml"
    )
}

/// Read-only discovery of local Clash client profile YAML files. Never modifies host files.
pub fn discover_local_clash_profiles() -> Vec<LocalClashProfileCandidate> {
    let Some(base) = dirs::config_dir() else {
        return Vec::new();
    };
    let sources: &[(&str, &str)] = &[
        ("Clash Verge Rev", "io.github.clash-verge-rev.clash-verge-rev/profiles"),
        ("Clash Verge", "clash-verge/profiles"),
        ("Mihomo Party", "mihomo-party/profiles"),
        ("FlClash", "com.follow.clash/profiles"),
        ("Clash Nyanpasu", "clash-nyanpasu/profiles"),
    ];

    let mut seen_paths = BTreeSet::new();
    let mut out = Vec::new();

    for (client, rel_dir) in sources {
        let dir: PathBuf = base.join(rel_dir);
        if !dir.is_dir() {
            continue;
        }
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let Some(ext) = path.extension().and_then(|e| e.to_str()) else {
                continue;
            };
            if !ext.eq_ignore_ascii_case("yaml") && !ext.eq_ignore_ascii_case("yml") {
                continue;
            }
            let file_name = entry.file_name().to_string_lossy().to_string();
            let file_name_lower = file_name.to_lowercase();
            if is_ignored_clash_filename(&file_name_lower) {
                continue;
            }
            let Ok(meta) = fs::metadata(&path) else {
                continue;
            };
            if meta.len() == 0 || meta.len() > MAX_CLASH_PROFILE_BYTES {
                continue;
            }
            let Ok(content) = fs::read_to_string(&path) else {
                continue;
            };
            if !content.contains("proxies:") && !content.contains("proxy-providers:") {
                continue;
            }
            let path_str = path.display().to_string();
            if seen_paths.insert(path_str.clone()) {
                let stem = path
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or(&file_name)
                    .to_string();
                out.push(LocalClashProfileCandidate {
                    client: (*client).to_string(),
                    name: stem,
                    path: path_str,
                });
            }
        }
    }

    out.sort_by(|a, b| a.client.cmp(&b.client).then_with(|| a.name.cmp(&b.name)));
    out
}

pub fn read_local_clash_profile_file(path: &Path) -> Result<String, String> {
    if !path.is_file() {
        return Err("未找到对应的 Clash 配置文件。".to_string());
    }
    let ext_ok = path
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("yaml") || e.eq_ignore_ascii_case("yml"));
    if !ext_ok {
        return Err("仅支持读取 .yaml / .yml 格式的 Clash 配置文件。".to_string());
    }
    let meta = fs::metadata(path).map_err(|e| format!("无法读取配置文件信息：{e}"))?;
    if meta.len() > MAX_CLASH_PROFILE_BYTES {
        return Err("配置文件过大（超过 4 MB），已中止读取。".to_string());
    }
    fs::read_to_string(path).map_err(|e| format!("读取 Clash 配置文件失败：{e}"))
}

pub fn check_expected_sha256(path: &Path, expected_sha256: Option<&str>) -> Result<(), String> {
    let Some(expected) = expected_sha256.map(|s| s.trim()).filter(|s| !s.is_empty()) else {
        return Ok(());
    };
    if !path.exists() {
        return Err(format!("目标文件已消失，拒绝覆盖：{}", path.display()));
    }
    let bytes = fs::read(path)
        .map_err(|e| format!("无法读取 {} 进行并发校验：{e}", path.display()))?;
    let current = sha256_hex(&bytes);
    if current != expected {
        return Err("检测到配置文件已被其他程序同时修改（SHA-256 不一致），已中止写入以避免覆盖。".to_string());
    }
    Ok(())
}

pub fn detect_config_drift(path: &Path, baseline_sha256: &str) -> ConfigDriftResult {
    if !path.exists() {
        return ConfigDriftResult {
            path: path.display().to_string(),
            exists: false,
            drifted: true,
            current_sha256: None,
            detail: "配置文件已丢失（可能被客户端升级或重置移除）。".to_string(),
        };
    }
    match fs::read(path) {
        Ok(bytes) => {
            let current = sha256_hex(&bytes);
            let drifted = current != baseline_sha256;
            ConfigDriftResult {
                path: path.display().to_string(),
                exists: true,
                drifted,
                current_sha256: Some(current),
                detail: if drifted {
                    "检测到配置内容已变化（可能由客户端升级或外部工具改写），需重新核验。".to_string()
                } else {
                    "与基线哈希一致，未发现漂移。".to_string()
                },
            }
        }
        Err(e) => ConfigDriftResult {
            path: path.display().to_string(),
            exists: true,
            drifted: true,
            current_sha256: None,
            detail: format!("无法读取配置文件（权限不足或被占用）：{e}"),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::Ipv4Addr;
    use tempfile::tempdir;

    #[test]
    fn concurrent_modification_check_rejects_stale_hash() {
        let dir = tempdir().expect("tempdir");
        let cfg = dir.path().join("config.toml");
        fs::write(&cfg, "analytics.enabled = false\n").expect("write v1");
        let hash_v1 = sha256_hex(&fs::read(&cfg).unwrap());

        assert!(check_expected_sha256(&cfg, Some(&hash_v1)).is_ok());

        // Simulate external concurrent edit
        fs::write(&cfg, "analytics.enabled = true\n").expect("external edit");
        assert!(check_expected_sha256(&cfg, Some(&hash_v1)).is_err());
    }

    #[test]
    fn config_drift_detects_client_upgrade_overwrite_and_deletion() {
        let dir = tempdir().expect("tempdir");
        let cfg = dir.path().join("settings.json");
        fs::write(&cfg, r#"{"env":{"DISABLE_TELEMETRY":"1"}}"#).expect("write baseline");
        let baseline = sha256_hex(&fs::read(&cfg).unwrap());

        assert!(!detect_config_drift(&cfg, &baseline).drifted);

        fs::write(&cfg, r#"{}"#).expect("simulate upgrade wipe");
        assert!(detect_config_drift(&cfg, &baseline).drifted);

        fs::remove_file(&cfg).expect("delete cfg");
        let missing = detect_config_drift(&cfg, &baseline);
        assert!(missing.drifted && !missing.exists);
    }

    #[test]
    fn classify_host_proxy_conflict_handles_tun_info_none_and_excludes_managed_engine() {
        assert!(!is_host_proxy_process(
            "mihomo.exe",
            r"c:\users\demo\appdata\roaming\cockpit\proxy-engine\mihomo.exe"
        ));
        assert!(is_host_proxy_process(
            "verge-mihomo.exe",
            r"c:\program files\clash verge\verge-mihomo.exe"
        ));

        let tun = classify_host_proxy_conflict(
            vec!["verge-mihomo.exe".to_string()],
            vec!["Meta".to_string()],
            true,
            true,
            Some("127.0.0.1:7897".to_string()),
            vec!["WLAN".to_string()],
            "proxy-engine/mihomo.exe".to_string(),
        );
        assert_eq!(tun.risk_level, "tun_conflict");
        assert!(tun.tun_active && tun.fake_ip_detected);
        assert_eq!(tun.recommended_physical_interface.as_deref(), Some("WLAN"));
        assert!(tun.bypass_clash_rules.contains("PROCESS-PATH-REGEX"));

        let info = classify_host_proxy_conflict(
            vec!["clash-verge.exe".to_string()],
            vec![],
            false,
            true,
            Some("127.0.0.1:7897".to_string()),
            vec!["WLAN".to_string()],
            "proxy-engine/mihomo.exe".to_string(),
        );
        assert_eq!(info.risk_level, "info");
        assert!(!info.tun_active);

        let clean = classify_host_proxy_conflict(
            vec![],
            vec![],
            false,
            false,
            None,
            vec!["WLAN".to_string()],
            "proxy-engine/mihomo.exe".to_string(),
        );
        assert_eq!(clean.risk_level, "none");
        assert!(!clean.tun_active);
    }

    #[test]
    fn physical_interface_filtering_excludes_tun_and_virtual_adapters() {
        let lan = [IpAddr::V4(Ipv4Addr::new(192, 168, 1, 10))];
        let fake = [IpAddr::V4(Ipv4Addr::new(198, 18, 0, 1))];
        let loopback = [IpAddr::V4(Ipv4Addr::new(127, 0, 0, 1))];
        let link_local = [IpAddr::V4(Ipv4Addr::new(169, 254, 1, 2))];

        assert!(is_physical_adapter_candidate("WLAN", &lan));
        assert!(is_physical_adapter_candidate("以太网", &lan));
        assert!(!is_physical_adapter_candidate("Meta", &fake));
        assert!(!is_physical_adapter_candidate("Clash Tunnel", &lan));
        assert!(!is_physical_adapter_candidate("vEthernet (WSL)", &lan));
        assert!(!is_physical_adapter_candidate("WLAN", &loopback));
        assert!(!is_physical_adapter_candidate("Ethernet", &link_local));

        let sorted = sort_physical_interfaces(vec![
            ("USB Adapter".to_string(), 900),
            ("WLAN".to_string(), 500),
            ("以太网".to_string(), 800),
        ]);
        assert_eq!(sorted[0], "以太网");
        assert_eq!(sorted[1], "WLAN");
        assert_eq!(sorted[2], "USB Adapter");
    }

    #[test]
    fn tun_bypass_config_roundtrip_defaults_disabled() {
        let dir = tempdir().expect("tempdir");
        let path = dir.path().join(TUN_BYPASS_FILE);

        let initial = read_tun_bypass_config_at(&path);
        assert!(!initial.enabled);
        assert!(initial.interface_name.is_none());

        let saved = save_tun_bypass_config_at(&path, true, Some("WLAN".to_string())).expect("save");
        assert!(saved.enabled);
        assert_eq!(saved.interface_name.as_deref(), Some("WLAN"));

        let loaded = read_tun_bypass_config_at(&path);
        assert!(loaded.enabled);
        assert_eq!(loaded.interface_name.as_deref(), Some("WLAN"));

        let disabled = save_tun_bypass_config_at(&path, false, None).expect("disable");
        assert!(!disabled.enabled);
        assert!(disabled.interface_name.is_none());
    }

    #[test]
    fn process_scanner_runs_without_panic() {
        let list = detect_running_client_processes();
        for item in list {
            assert!(item.env_reuse_risk);
            assert!(item.pid > 0);
        }
    }
}
