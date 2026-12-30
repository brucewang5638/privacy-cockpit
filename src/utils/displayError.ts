// 仅供界面最后一步展示。重试、冲突检测、诊断日志仍使用原始错误。
export function displayError(error: unknown): string {
  const message = (error instanceof Error ? error.message : String(error ?? ''))
    .replace(/^(?:(?:Error|Account error|Failed to invoke)[：:]\s*)+/i, '').trim();
  const zh = typeof document === 'undefined' || !document.documentElement?.lang ||
    document.documentElement.lang.toLowerCase().startsWith('zh');
  // 命令行和代理报错可能带请求地址、登录信息或用户目录，不能原样放进弹窗。
  const safe = message.split(/\r?\n/, 1)[0]
    .replace(/(?:https?|socks5h?):\/\/\S+|(?:[A-Za-z]:\\|\/(?:home|Users)\/)\S+/gi, '…')
    .replace(/(?:bearer\s+|(?:api[_-]?key|token|password|secret|authorization)["']?\s*[:=]\s*|sk-)\S+/gi, '…');
  if (!zh) return safe || 'Please try again.';
  if (/archive (?:not found|read failed)/i.test(message)) return '无法读取旧日志，请检查文件是否还在。';
  if (/could not refresh/i.test(message)) return '刷新失败，请稍后重试。';
  if (/folder unavailable/i.test(message)) return '文件夹不可用，请重新选择。';
  if (/ANTIGRAVITY_QUOTA_CLI_(REQUIRED|OUTDATED)/i.test(message)) return '请安装或更新 Antigravity 命令行工具。';
  if (/ANTIGRAVITY_QUOTA_CLI_FAILED/i.test(message)) return '请确认已登录 Antigravity，再检查账号的查询方式。';
  if (/invalid_grant|invalid_token|unauthorized|reauth_required|AUTH_REQUIRED|\b401\b/i.test(message)) return '登录已失效，请重新登录。';
  if (/too many requests|rate.limit|\b429\b/i.test(message)) return '请求过多，请稍后重试。';
  if (/EACCES|EPERM|access (?:is )?denied|permission denied|os error 5\b/i.test(message)) return '没有访问权限，请检查文件或文件夹权限。';
  if (/ENOSPC|disk full|os error 112\b/i.test(message)) return '磁盘空间不足，请先腾出一些空间。';
  if (/EBUSY|sharing violation|os error 32\b/i.test(message)) return '文件被占用，请关闭使用它的软件后重试。';
  if (/ENOENT|no such file|os error [23]\b/i.test(message)) return '找不到文件或程序，请检查路径。';
  if (/timeout|timed out|ETIMEDOUT/i.test(message)) return '等待超时，请稍后再试。';
  if (/offline|failed to fetch|network error|ECONN|ENOTFOUND|dns error|connection (closed|refused|reset)/i.test(message)) return '连接失败，请检查网络和代理设置。';
  if (/stale|conflict|已被修改|发生变化/i.test(message)) return '内容有变化，请重新加载并核对后再操作。';
  if (/invalid json|unexpected token|invalid format|parse error/i.test(message)) return '格式不正确，请检查内容是否完整。';
  if (/[\u3400-\u9fff]/.test(safe) && !/[A-Z]{3,}_[A-Z_]{3,}|^\s*[\[{]/.test(safe)) return safe;
  return '操作未完成。请重试，仍失败时到设置查看运行日志。';
}
