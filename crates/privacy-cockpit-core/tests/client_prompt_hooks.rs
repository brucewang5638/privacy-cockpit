//! 仅显式运行。使用本机客户端和一次性用户目录，禁止对真实用户安装或信任 Hook。
#![cfg(windows)]

use privacy_cockpit_core::privacy_dlp_hook::{
    add_dlp_allowlist_entry_at, build_hook_command, default_dlp_policy, install_prompt_hooks_to,
    save_dlp_policy_at, uninstall_songsong_hook_from_json_settings, HOOK_SCRIPT_NAME,
};
use std::{env, fs, path::Path, process::Command};

#[test]
#[ignore = "需要 Windows、Node 和 COCKPIT_TEST_CODEX 指向真实 Codex CLI"]
fn codex_prompt_submission_with_local_provider() {
    check_client("codex", "COCKPIT_TEST_CODEX");
}

#[test]
#[ignore = "需要 Windows、Node 和 COCKPIT_TEST_CLAUDE 指向真实 Claude Code CLI"]
fn claude_prompt_submission_with_local_provider() {
    check_client("claude", "COCKPIT_TEST_CLAUDE");
}

fn check_client(client: &str, key: &str) {
    let executable = env::var_os(key).expect("需指定测试用客户端路径");
    assert!(Path::new(&executable).is_absolute() && Path::new(&executable).is_file());
    let fixture = tempfile::Builder::new()
        .prefix("cockpit-hook-")
        .tempdir()
        .unwrap();
    let root = fixture.path();
    let home = root.join(client);
    let scripts = root.join("test hooks");
    fs::create_dir(&home).unwrap();
    // 与产品使用同一安装器，测试路径包含空格，避免手拼测试配置掩盖错误。
    let settings = home.join("settings.json");
    let hooks = home.join("hooks.json");
    install_prompt_hooks_to(
        &scripts,
        "standard",
        (client == "claude").then_some(settings.as_path()),
        (client == "codex").then_some(hooks.as_path()),
    )
    .unwrap();
    // 用产品序列化逻辑准备例外和停用规则，逐轮只替换临时策略。
    add_dlp_allowlist_entry_at(
        &root.join("allow.json"),
        "env_secret",
        "API_KEY=synthetic-only",
        None,
    )
    .unwrap();
    let mut off = default_dlp_policy();
    off.category_actions
        .insert("env_secret".into(), "off".into());
    save_dlp_policy_at(&root.join("off.json"), off).unwrap();
    let script = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join(format!("../../scripts/verify-{client}-hook.cjs"));
    let result = Command::new("node")
        .arg(script)
        .arg(executable)
        .arg(build_hook_command(&scripts, "standard"))
        .current_dir(root)
        .status()
        .unwrap();
    assert!(result.success(), "{client} 回环验证失败");
}

#[test]
#[ignore = "需要 Windows、Node 和 COCKPIT_TEST_CLAUDE 指向真实 Claude Code CLI"]
fn claude_preserves_existing_prompt_hook_on_reinstall_and_removal() {
    coexist("claude", "COCKPIT_TEST_CLAUDE");
}

#[test]
#[ignore = "需要 Windows、Node 和 COCKPIT_TEST_CODEX 指向真实 Codex CLI"]
fn codex_preserves_existing_prompt_hook_on_reinstall_and_removal() {
    coexist("codex", "COCKPIT_TEST_CODEX");
}

fn coexist(client: &str, key: &str) {
    let executable = env::var_os(key).unwrap();
    assert!(Path::new(&executable).is_absolute() && Path::new(&executable).is_file());
    let fixture = tempfile::Builder::new()
        .prefix("cockpit-hook-")
        .tempdir()
        .unwrap();
    let root = fixture.path();
    let home = root.join(client);
    let scripts = root.join("test hooks");
    fs::create_dir(&home).unwrap();
    let claude = client == "claude";
    let config = home.join(if claude {
        "settings.json"
    } else {
        "hooks.json"
    });
    let hook = scripts.join(HOOK_SCRIPT_NAME);
    // 原有处理器将受管路径作为参数，绝不运行它。只留执行次数，不写入提示内容。
    let counter = root.join("counter.ps1");
    fs::write(
        &counter,
        r#"[Console]::In.ReadToEnd() | Out-Null
[IO.File]::AppendAllText((Join-Path $PSScriptRoot 'ran'), '1')"#,
    )
    .unwrap();
    let other = format!(
        r#"powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "{}" "{}""#,
        counter.display(),
        hook.display()
    );
    let before = serde_json::json!({"hooks":{"UserPromptSubmit":[
        {"hooks":[{"type":"command","command":other,"timeout":10}]}
    ]}});
    fs::write(&config, serde_json::to_vec(&before).unwrap()).unwrap();
    let submit = |phase: &str| {
        let result = Command::new("node")
            .arg(
                Path::new(env!("CARGO_MANIFEST_DIR"))
                    .join(format!("../../scripts/verify-{client}-hook.cjs")),
            )
            .arg(&executable)
            .arg(build_hook_command(&scripts, "standard"))
            .arg(phase)
            .current_dir(root)
            .status()
            .unwrap();
        assert!(result.success(), "{client} {phase} 回环验证失败");
    };
    for _ in 0..2 {
        install_prompt_hooks_to(
            &scripts,
            "standard",
            claude.then_some(config.as_path()),
            (!claude).then_some(config.as_path()),
        )
        .unwrap();
    }
    submit("coexist");
    assert!(uninstall_songsong_hook_from_json_settings(&config, &hook).unwrap());
    let restored: serde_json::Value = serde_json::from_slice(&fs::read(&config).unwrap()).unwrap();
    assert_eq!(restored, before);
    submit("restored");
}
