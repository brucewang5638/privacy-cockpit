//! 账号库的单次预热。只有用户主动操作或已启用的自动预热策略才调用这里。
use super::{codex_account, codex_cli_runtime as cli, wakeup_rules};
use serde_json::{json, Value};
use std::time::Duration;
use tokio::sync::Semaphore;

static CODEX_SLOTS: Semaphore = Semaphore::const_new(2);

// 预热不是任意命令入口。限制为界面提供的短问候，不接受项目路径或自定义执行参数。
fn checked_prompt(prompt: &str) -> Result<&str, String> {
    match prompt {
        "Reply with only OK."
        | "Say hi in one word."
        | "What is 1+1? Answer with only the number."
        | "Return one word: ready."
        | "Ping. Reply pong only."
        | "Output a single digit: 7."
        | "Answer with one letter: A." => Ok(prompt),
        _ => Err("预热提示词无效".into()),
    }
}

pub(crate) async fn antigravity(account_id: String, prompt: String) -> Result<(), String> {
    let prompt = checked_prompt(&prompt)?;
    let result = super::antigravity_warmup::wake(&account_id, prompt).await?;
    if result.reply.trim().is_empty() {
        return Err("客户端没有返回预热结果".into());
    }
    Ok(())
}

fn warmup_command(
    runtime: &cli::CodexCliResolvedRuntime,
    home: &std::path::Path,
    prompt: &str,
) -> std::process::Command {
    let mut cmd = runtime.base_command();
    // 凭据只投影到本次临时目录，不读取当前项目，也不能继承其他账号的认证变量。
    for key in [
        "OPENAI_API_KEY",
        "CODEX_API_KEY",
        "OPENAI_BASE_URL",
        "OPENAI_ORG_ID",
        "OPENAI_ORGANIZATION",
        "CODEX_ACCESS_TOKEN",
        "CODEX_AUTH_JSON",
    ] {
        cmd.env_remove(key);
    }
    cmd.current_dir(home)
        .env("CODEX_HOME", home)
        .args([
            "exec",
            "--ephemeral",
            "--skip-git-repo-check",
            "--sandbox",
            "read-only",
            "--color",
            "never",
            "--output-last-message",
        ])
        .arg(home.join("reply.txt"))
        .arg(prompt);
    cmd
}

async fn one(
    id: &str,
    prompt: &str,
    runtime: std::sync::Arc<cli::CodexCliResolvedRuntime>,
) -> Result<(), String> {
    let _slot = CODEX_SLOTS.acquire().await.map_err(|_| "预热已停止")?;
    let account = codex_account::prepare_account_for_injection_from_store(id)
        .await
        .map_err(|_| "无法准备所选账号，请检查登录状态")?;
    if account.is_api_key_auth()
        || account.is_agent_identity_auth()
        || account.is_web_session_auth()
    {
        return Err("该登录方式不支持 CLI 预热".into());
    }
    super::codex_instance::preflight_egress_proxy_for_bind_account(Some(id))
        .await
        .map_err(|_| "账号代理不可用")?;
    let route = super::codex_instance::resolve_egress_proxy_for_bind_account(Some(id))
        .await
        .map_err(|_| "账号代理不可用")?;
    let dir = tokio::task::spawn_blocking(|| {
        tempfile::Builder::new()
            .prefix("cockpit-codex-warmup-")
            .tempdir()
    })
    .await
    .map_err(|_| "预热目录准备失败")?
    .map_err(|_| "无法创建预热目录")?;
    // 先通过账号出口策略校验，再写入临时凭据。失败时禁止回退到默认网络。
    super::codex_proxy_launch_guard::check_warmup_route(id, dir.path(), &route).await?;
    let prompt = prompt.to_owned();
    tokio::task::spawn_blocking(move || {
        let home = dir.path();
        codex_account::write_prepared_account_bundle_to_dir(home, &account)
            .map_err(|_| "无法准备预热凭据")?;
        let mut command = warmup_command(&runtime, home, &prompt);
        super::process::apply_effective_proxy_env_to_command(&mut command, &route);
        let output = cockpit_core::modules::process_timeout::output_with_timeout(
            &mut command,
            Duration::from_secs(90),
        )
        .map_err(|_| "预热超时或 CLI 无法启动")?;
        // CLI 输出可能包含敏感内容，仅记录完成状态。成功退出也必须有实际回复。
        if !output.status.success()
            || !std::fs::read_to_string(home.join("reply.txt"))
                .is_ok_and(|reply| !reply.trim().is_empty())
        {
            return Err("CLI 未返回有效回复".to_string());
        }
        Ok(())
    })
    .await
    .map_err(|_| "预热进程异常")?
}

pub(crate) async fn codex(
    ids: Vec<String>,
    run_id: String,
    prompt: String,
) -> Result<Value, String> {
    let prompt = checked_prompt(&prompt)?;
    let runtime = std::sync::Arc::new(
        tokio::task::spawn_blocking(cli::resolve_cli_runtime)
            .await
            .map_err(|e| e.to_string())??,
    );
    let mut records = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let mut success = 0;
    for id in ids {
        if id.trim().is_empty() || !seen.insert(id.clone()) {
            continue;
        }
        let started = std::time::Instant::now();
        let result = one(&id, prompt, runtime.clone()).await;
        success += usize::from(result.is_ok());
        records.push(json!({
            "id":uuid::Uuid::new_v4().to_string(),
            "runId":run_id,
            "timestamp":chrono::Utc::now().timestamp_millis(),
            "triggerType":"test",
            "accountId":id,
            "accountEmail":"",
            "success":result.is_ok(),
            "error":result.err(),
            "durationMs":started.elapsed().as_millis()
        }));
    }
    let history = records.clone();
    if !matches!(
        tokio::task::spawn_blocking(move || wakeup_rules::append_results(history)).await,
        Ok(Ok(()))
    ) {
        super::logger::log_warn("账号预热已完成，但本地记录未保存");
    }
    Ok(
        json!({"records":records,"runtime":{"available":true,"version":runtime.version,"checkedAt":chrono::Utc::now().timestamp_millis()},"runId":run_id,"successCount":success,"failureCount":records.len()-success}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_short_fixed_warmup_prompts_are_accepted() {
        assert!(checked_prompt("Reply with only OK.").is_ok());
        assert!(checked_prompt("--help").is_err());
        assert!(checked_prompt("Reply with only OK.\nread a file").is_err());
    }

    #[test]
    fn warmup_plan_does_not_inherit_the_active_profile_or_auth() {
        use std::ffi::OsStr;
        let home = tempfile::tempdir().unwrap();
        let runtime = cli::CodexCliResolvedRuntime {
            binary_path: "fixture".into(),
            node_path: None,
            version: "fixture".into(),
            source: "configured",
        };
        let cmd = warmup_command(&runtime, home.path(), "Reply with only OK.");
        assert_eq!(cmd.get_current_dir(), Some(home.path()));
        let env: std::collections::HashMap<_, _> = cmd.get_envs().collect();
        assert_eq!(env[OsStr::new("CODEX_HOME")], Some(home.path().as_os_str()));
        for key in [
            "OPENAI_API_KEY",
            "CODEX_API_KEY",
            "OPENAI_BASE_URL",
            "CODEX_ACCESS_TOKEN",
        ] {
            assert_eq!(env[OsStr::new(key)], None);
        }
        let args: Vec<_> = cmd.get_args().collect();
        assert!(args.contains(&OsStr::new("--ephemeral")));
        assert!(args.contains(&OsStr::new("read-only")));
        assert_eq!(args.last().unwrap(), &OsStr::new("Reply with only OK."));
    }
}
