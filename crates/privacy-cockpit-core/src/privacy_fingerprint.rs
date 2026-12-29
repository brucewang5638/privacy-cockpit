//! Per-account clean / simulated software-level device fingerprint isolation.
//!
//! Hard safety redline:
//! - NEVER modifies host Windows `HKLM\SOFTWARE\Microsoft\Cryptography\MachineGuid`
//! - NEVER modifies physical NIC MAC driver settings
//! - ONLY writes user-space software telemetry identifiers (`~/.codex/installation_id`
//!   and existing VS Code-family `globalStorage/storage.json` files) with automatic
//!   `.privacy-backup-<ts>` backups before every write so `操作记录` can roll them back.
//! - Optionally exports a Windows Sandbox (`.wsb`) launch config for true OS-level
//!   fresh `MachineGuid` and virtual MAC isolation.

use std::fs;
use std::path::{Path, PathBuf};

use chrono::Utc;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::privacy_vault::{atomic_write_bytes, sha256_hex};

pub const FINGERPRINT_PROFILES_FILE: &str = "fingerprint_profiles.json";

const IDE_TARGETS: &[(&str, &str)] = &[
    ("vscode", "Code"),
    ("cursor", "Cursor"),
    ("windsurf", "Windsurf"),
    ("antigravity", "Antigravity"),
    ("kiro", "Kiro"),
    ("trae", "Trae"),
];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SimulatedFingerprintProfile {
    pub account_key: String,
    pub platform_id: String,
    pub account_id: String,
    pub account_label: String,
    /// "simulated" | "follow_local"
    pub mode: String,
    pub installation_id: String,
    pub machine_id: String,
    pub dev_device_id: String,
    pub sqm_id: String,
    pub mac_machine_id: String,
    #[serde(default)]
    pub applied_targets: Vec<String>,
    pub created_at: i64,
    pub updated_at: i64,
    pub last_applied_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FingerprintProfileView {
    pub account_key: String,
    pub platform_id: String,
    pub account_id: String,
    pub account_label: String,
    pub mode: String,
    pub installation_id_masked: String,
    pub machine_id_masked: String,
    pub dev_device_id_masked: String,
    pub sqm_id_masked: String,
    pub applied_targets: Vec<String>,
    pub created_at: i64,
    pub updated_at: i64,
    pub last_applied_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyFingerprintResult {
    pub account_key: String,
    pub updated_files: Vec<String>,
    pub backups_created: Vec<String>,
    pub skipped_targets: Vec<String>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportSandboxResult {
    pub wsb_path: String,
    pub mapped_workspace: Option<String>,
    pub message: String,
}

pub fn make_account_key(platform_id: &str, account_id: &str) -> String {
    let p = platform_id.trim();
    let a = account_id.trim();
    if p.is_empty() || a.is_empty() {
        "local:default".to_string()
    } else {
        format!("{p}:{a}")
    }
}

fn mask_id(raw: &str) -> String {
    let trimmed = raw.trim();
    let chars: Vec<char> = trimmed.chars().collect();
    if chars.len() <= 10 {
        return "****".to_string();
    }
    let head: String = chars.iter().take(6).collect();
    let tail: String = chars
        .iter()
        .rev()
        .take(4)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect();
    format!("{head}…{tail}")
}

impl SimulatedFingerprintProfile {
    pub fn to_view(&self) -> FingerprintProfileView {
        FingerprintProfileView {
            account_key: self.account_key.clone(),
            platform_id: self.platform_id.clone(),
            account_id: self.account_id.clone(),
            account_label: self.account_label.clone(),
            mode: self.mode.clone(),
            installation_id_masked: mask_id(&self.installation_id),
            machine_id_masked: mask_id(&self.machine_id),
            dev_device_id_masked: mask_id(&self.dev_device_id),
            sqm_id_masked: mask_id(&self.sqm_id),
            applied_targets: self.applied_targets.clone(),
            created_at: self.created_at,
            updated_at: self.updated_at,
            last_applied_at: self.last_applied_at,
        }
    }
}

fn fresh_hex_64() -> String {
    let seed = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
    sha256_hex(seed.as_bytes())
}

pub fn generate_fresh_profile(
    platform_id: &str,
    account_id: &str,
    account_label: &str,
) -> SimulatedFingerprintProfile {
    let p = if platform_id.trim().is_empty() {
        "local"
    } else {
        platform_id.trim()
    };
    let a = if account_id.trim().is_empty() {
        "default"
    } else {
        account_id.trim()
    };
    let label = if account_label.trim().is_empty() {
        "本机通用默认配置"
    } else {
        account_label.trim()
    };
    let now = Utc::now().timestamp();
    SimulatedFingerprintProfile {
        account_key: make_account_key(p, a),
        platform_id: p.to_string(),
        account_id: a.to_string(),
        account_label: label.to_string(),
        mode: "simulated".to_string(),
        installation_id: Uuid::new_v4().to_string(),
        machine_id: fresh_hex_64(),
        dev_device_id: Uuid::new_v4().to_string(),
        sqm_id: format!("{{{}}}", Uuid::new_v4().to_string().to_uppercase()),
        mac_machine_id: fresh_hex_64(),
        applied_targets: Vec::new(),
        created_at: now,
        updated_at: now,
        last_applied_at: None,
    }
}

pub fn list_profiles_at(path: &Path) -> Vec<SimulatedFingerprintProfile> {
    let Ok(raw) = fs::read_to_string(path) else {
        return Vec::new();
    };
    serde_json::from_str::<Vec<SimulatedFingerprintProfile>>(&raw).unwrap_or_default()
}

pub fn save_profiles_at(path: &Path, profiles: &[SimulatedFingerprintProfile]) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(profiles)
        .map_err(|e| format!("Failed to serialize fingerprint profiles: {e}"))?;
    atomic_write_bytes(path, &bytes)
}

pub fn upsert_generated_profile_at(
    path: &Path,
    platform_id: &str,
    account_id: &str,
    account_label: &str,
) -> Result<SimulatedFingerprintProfile, String> {
    let mut list = list_profiles_at(path);
    let fresh = generate_fresh_profile(platform_id, account_id, account_label);
    if let Some(pos) = list.iter().position(|p| p.account_key == fresh.account_key) {
        list[pos] = fresh.clone();
    } else {
        list.push(fresh.clone());
    }
    save_profiles_at(path, &list)?;
    Ok(fresh)
}

pub fn mark_profile_applied_at(
    path: &Path,
    account_key: &str,
    applied_targets: &[String],
) -> Result<(), String> {
    let mut list = list_profiles_at(path);
    let now = Utc::now().timestamp();
    if let Some(item) = list.iter_mut().find(|p| p.account_key == account_key) {
        item.applied_targets = applied_targets.to_vec();
        item.last_applied_at = Some(now);
        item.updated_at = now;
        save_profiles_at(path, &list)?;
    }
    Ok(())
}

fn backup_file_for_rollback(path: &Path) -> Result<Option<String>, String> {
    if !path.exists() {
        return Ok(None);
    }
    let ts = Utc::now().format("%Y%m%d%H%M%S");
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("config");
    let backup = path.with_file_name(format!("{file_name}.privacy-backup-{ts}"));
    fs::copy(path, &backup)
        .map_err(|e| format!("无法创建备份文件 {}: {e}", backup.display()))?;
    Ok(Some(backup.display().to_string()))
}

fn target_selected(selected_targets: Option<&[String]>, target_id: &str) -> bool {
    match selected_targets {
        None => true,
        Some(list) if list.is_empty() => true,
        Some(list) => list.iter().any(|t| t.eq_ignore_ascii_case(target_id)),
    }
}

pub fn apply_profile_to_clients(
    profile: &SimulatedFingerprintProfile,
    home: &Path,
    config_dir: Option<&Path>,
    selected_targets: Option<&[String]>,
) -> Result<ApplyFingerprintResult, String> {
    let mut updated_files = Vec::new();
    let mut backups_created = Vec::new();
    let mut skipped_targets = Vec::new();

    // 1. Codex: ~/.codex/installation_id (only if ~/.codex already exists)
    if target_selected(selected_targets, "codex") {
        let codex_dir = home.join(".codex");
        if codex_dir.is_dir() {
            let install_id_path = codex_dir.join("installation_id");
            if let Some(backup) = backup_file_for_rollback(&install_id_path)? {
                backups_created.push(backup);
            }
            atomic_write_bytes(&install_id_path, profile.installation_id.as_bytes())?;
            updated_files.push(install_id_path.display().to_string());
        } else {
            skipped_targets.push("codex".to_string());
        }
    }

    // 2. VS Code-family IDEs: only update already-existing globalStorage/storage.json
    if let Some(cfg_root) = config_dir {
        for (target_id, folder) in IDE_TARGETS {
            if !target_selected(selected_targets, target_id) {
                continue;
            }
            let storage_path: PathBuf = cfg_root
                .join(folder)
                .join("User")
                .join("globalStorage")
                .join("storage.json");
            if !storage_path.is_file() {
                skipped_targets.push((*target_id).to_string());
                continue;
            }
            let raw = match fs::read_to_string(&storage_path) {
                Ok(text) => text,
                Err(_) => {
                    skipped_targets.push((*target_id).to_string());
                    continue;
                }
            };
            let Ok(mut json_val) = serde_json::from_str::<serde_json::Value>(&raw) else {
                skipped_targets.push((*target_id).to_string());
                continue;
            };
            let Some(obj) = json_val.as_object_mut() else {
                skipped_targets.push((*target_id).to_string());
                continue;
            };
            if let Some(backup) = backup_file_for_rollback(&storage_path)? {
                backups_created.push(backup);
            }
            obj.insert(
                "telemetry.machineId".to_string(),
                serde_json::Value::String(profile.machine_id.clone()),
            );
            obj.insert(
                "telemetry.devDeviceId".to_string(),
                serde_json::Value::String(profile.dev_device_id.clone()),
            );
            obj.insert(
                "telemetry.sqmId".to_string(),
                serde_json::Value::String(profile.sqm_id.clone()),
            );
            obj.insert(
                "telemetry.macMachineId".to_string(),
                serde_json::Value::String(profile.mac_machine_id.clone()),
            );
            let encoded = serde_json::to_vec_pretty(&json_val)
                .map_err(|e| format!("Failed to serialize {}: {e}", storage_path.display()))?;
            atomic_write_bytes(&storage_path, &encoded)?;
            updated_files.push(storage_path.display().to_string());
        }
    }

    let message = if updated_files.is_empty() {
        "未检测到可写入的 AI 客户端配置文件（不会凭空创建软件目录）。".to_string()
    } else {
        format!(
            "已将模拟软件指纹应用到 {} 个客户端配置（已自动备份，可在「操作记录」一键撤销；重启客户端后生效）。",
            updated_files.len()
        )
    };

    Ok(ApplyFingerprintResult {
        account_key: profile.account_key.clone(),
        updated_files,
        backups_created,
        skipped_targets,
        message,
    })
}

fn xml_escape(input: &str) -> String {
    input
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

pub fn export_windows_sandbox_wsb_at(
    output_dir: &Path,
    workspace_path: Option<&Path>,
) -> Result<ExportSandboxResult, String> {
    fs::create_dir_all(output_dir)
        .map_err(|e| format!("无法创建沙盒配置目录 {}: {e}", output_dir.display()))?;

    let valid_ws = workspace_path
        .filter(|p| !p.as_os_str().is_empty() && p.is_dir())
        .map(|p| p.display().to_string());

    let mapped_block = if let Some(ref host_folder) = valid_ws {
        let escaped = xml_escape(host_folder);
        format!(
            r#"  <MappedFolders>
    <MappedFolder>
      <HostFolder>{escaped}</HostFolder>
      <SandboxFolder>C:\Users\WDAGUtilityAccount\Desktop\workspace</SandboxFolder>
      <ReadOnly>false</ReadOnly>
    </MappedFolder>
  </MappedFolders>
"#
        )
    } else {
        String::new()
    };

    let xml = format!(
        r#"<Configuration>
  <VGpu>Default</VGpu>
  <Networking>Enable</Networking>
  <AudioInput>Disable</AudioInput>
  <VideoInput>Disable</VideoInput>
  <ClipboardRedirection>Disable</ClipboardRedirection>
  <ProtectedClient>Enable</ProtectedClient>
{mapped_block}</Configuration>
"#
    );

    let wsb_path = output_dir.join("songsong-clean-sandbox.wsb");
    atomic_write_bytes(&wsb_path, xml.as_bytes())?;

    Ok(ExportSandboxResult {
        wsb_path: wsb_path.display().to_string(),
        mapped_workspace: valid_ws,
        message: "已导出 Windows Sandbox 隔离配置（.wsb）。双击启动即可获得全新系统级 MachineGuid 与虚拟网卡，不影响宿主机。".to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn generate_fresh_profile_produces_valid_distinct_ids() {
        let a = generate_fresh_profile("codex", "acc-1", "A@test.com");
        let b = generate_fresh_profile("codex", "acc-1", "A@test.com");

        assert!(Uuid::parse_str(&a.installation_id).is_ok());
        assert!(Uuid::parse_str(&a.dev_device_id).is_ok());
        assert_eq!(a.machine_id.len(), 64);
        assert_eq!(a.mac_machine_id.len(), 64);
        assert!(a.sqm_id.starts_with('{') && a.sqm_id.ends_with('}'));
        assert_ne!(a.installation_id, b.installation_id);
        assert_ne!(a.machine_id, b.machine_id);
        assert_ne!(a.dev_device_id, b.dev_device_id);
    }

    #[test]
    fn persistence_roundtrip_and_upsert() {
        let dir = tempdir().expect("tempdir");
        let path = dir.path().join(FINGERPRINT_PROFILES_FILE);

        let p1 = upsert_generated_profile_at(&path, "codex", "u1", "User 1").expect("upsert 1");
        let p2 = upsert_generated_profile_at(&path, "cursor", "u2", "User 2").expect("upsert 2");
        assert_eq!(list_profiles_at(&path).len(), 2);

        let p1_new = upsert_generated_profile_at(&path, "codex", "u1", "User 1").expect("rotate 1");
        let list = list_profiles_at(&path);
        assert_eq!(list.len(), 2);
        assert_ne!(p1.machine_id, p1_new.machine_id);
        assert!(list.iter().any(|p| p.account_key == p2.account_key));
    }

    #[test]
    fn apply_profile_backs_up_preserves_unrelated_json_and_skips_missing_ides() {
        let home_dir = tempdir().expect("home");
        let cfg_dir = tempdir().expect("cfg");

        let codex_dir = home_dir.path().join(".codex");
        fs::create_dir_all(&codex_dir).expect("codex dir");
        let install_file = codex_dir.join("installation_id");
        fs::write(&install_file, "old-install-id").expect("write old id");

        let cursor_storage = cfg_dir
            .path()
            .join("Cursor")
            .join("User")
            .join("globalStorage")
            .join("storage.json");
        fs::create_dir_all(cursor_storage.parent().unwrap()).expect("cursor storage dir");
        fs::write(
            &cursor_storage,
            r#"{"theme":"dark","telemetry.machineId":"real-host-id","keepMe":true}"#,
        )
        .expect("write cursor storage");

        let profile = generate_fresh_profile("cursor", "acc-x", "Account X");
        let res = apply_profile_to_clients(&profile, home_dir.path(), Some(cfg_dir.path()), None)
            .expect("apply");

        assert_eq!(res.updated_files.len(), 2);
        assert_eq!(res.backups_created.len(), 2);
        assert!(res.backups_created.iter().all(|b| b.contains(".privacy-backup-")));
        assert!(res.skipped_targets.contains(&"kiro".to_string()));
        assert_eq!(fs::read_to_string(&install_file).unwrap(), profile.installation_id);

        let updated_json: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&cursor_storage).unwrap()).unwrap();
        assert_eq!(updated_json["theme"], "dark");
        assert_eq!(updated_json["keepMe"], true);
        assert_eq!(updated_json["telemetry.machineId"], profile.machine_id);
        assert_eq!(updated_json["telemetry.devDeviceId"], profile.dev_device_id);
        assert_eq!(updated_json["telemetry.sqmId"], profile.sqm_id);
        assert_eq!(updated_json["telemetry.macMachineId"], profile.mac_machine_id);
    }

    #[test]
    fn export_windows_sandbox_wsb_escapes_xml_chars() {
        assert_eq!(xml_escape("A&B <proj> \"x\" 'y'"), "A&amp;B &lt;proj&gt; &quot;x&quot; &apos;y&apos;");

        let out_dir = tempdir().expect("out");
        let ws = out_dir.path().join("A&B 'proj'");
        fs::create_dir_all(&ws).expect("ws dir");

        let res = export_windows_sandbox_wsb_at(out_dir.path(), Some(&ws)).expect("export");
        let xml = fs::read_to_string(&res.wsb_path).expect("read wsb");
        assert!(xml.contains("<Configuration>"));
        assert!(xml.contains("<ClipboardRedirection>Disable</ClipboardRedirection>"));
        assert!(xml.contains("A&amp;B &apos;proj&apos;"));
        assert!(!xml.contains("A&B 'proj'"));
    }
}
