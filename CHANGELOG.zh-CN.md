# 更新日志

简体中文 · [English](CHANGELOG.md)

本文件记录 Privacy Cockpit（隐私工作台 / 松松工作台）的所有重要变更。

格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.0.0/)。

---

## [Unreleased]

## [0.1.2] - 2026-12-30

### 修复

- **截断私钥残留与误删边界加固（P0-1）**：统一 `privacyDlpService.ts` 与 `dlpCheckModel.ts` 的 PEM / OpenSSH / PGP 私钥块识别规则，完整覆盖缺少结束标记的短尾行、头部/正文间空行、缩进正文及部分截断尾部；为短尾行增加 Base64 特征约束，避免误删紧邻的 `return` / `finally` 等普通单行代码；联动处理重复命中与重叠行，防止单独删除残留私钥正文或复扫误报零命中，并恢复此前误删的 3 项有效 DLP 回归测试。
- **剪贴板拒绝写入保护与防过期覆盖（P0-2）**：调整 `PreSendTextChecker`「删除这些行并复制」执行顺序为**先写入剪贴板、成功后再更新输入框**；剪贴板写入失败时保留原文并展示明确 `role="alert"` 警告（提示系统剪贴板仍可能保留未清理原文）；增加 `editVersionRef` / `copySeqRef` 保护，防止异步复制回调覆盖用户新输入，并补齐模拟拒绝写入与并发输入回归测试。
- **账号展示与松松提示默认脱敏**：新增统一幂等的 `maskAccountLabel` / `maskEmailsInText` 工具，并在 `durableUiSettings` 默认保持隐私脱敏开启；统一覆盖账号中心、切号横幅与通知、松松助手提示气泡（`mascotStore` / `songsongVaultService`）、工作台首页、设备编号页、网络出口页、隐私核查下拉框及重授权弹窗（`AccountMigrationModal`），降低共享屏幕暴露完整邮箱的风险。
- **Windows 全量 Rust 测试 3 项失败修复与 CI 恢复**：修复 `t3_roots.rs` 在 Windows 下将非目录文件误判或路径格式不匹配导致的 2 项失败；移除 `process_timeout.rs` 中与 `CREATE_NO_WINDOW` 冲突导致 `powershell.exe` 死锁超时的 `-WindowStyle Hidden` 参数；将 `.github/workflows/build-matrix.yml` 中 Windows Rust 桌面端测试从定向筛选恢复为完整库测试。
- **PowerShell DLP Hook 并发加固与行号修复**：在 `privacy_dlp_hook.rs` 中使用共享读取重试应对 `dlp-policy.json` 并发原子更新，修复 `warn` 模式下 `$warnLine行` 因中文紧邻导致的变量插值漏印行号缺陷，兼容 `PGP PRIVATE KEY BLOCK`，并将 Hook 超时放宽至 10s；新增 4 线程屏障并发触发 + 并发策略写入单测，经 8 进程压测验证通过。
- **发布校验摘要格式规范化**：修正 `.github/workflows/release.yml` 中 `SHA256SUMS.txt` 的二进制前缀清洗规则，确保跨平台解析一致性。

### 测试

- **审计并恢复有效前端回归保护**：对 `v0.1.1` 重构减少的 126 个前端测试文件（675 个用例）进行 `src/main.tsx` 存活调用图审计，区分已下线旧 UI 测试与仍在使用的业务模块，恢复 7 套核心业务回归测试（扩展/MCP 矩阵、各平台套餐徽标、Codex 唤醒服务、Antigravity 额度状态与回退、CodeBuddy CN WXIDE OAuth、Antigravity API 服务账号与代理目录选路），前端回归套件由 186 文件 / 838 用例提升至 195 文件 / 890 用例。

## [0.1.1] - 2026-12-30

### 修复

- **多行与截断私钥整段清理（P0-1）**：统一修复工作台与隐私防护页「主动粘贴检查」（`PreSendTextChecker` + `privacyDlpService`），支持完整与未闭合多行 PEM 私钥检测，将「删除这些行并复制」及单条命中删除改为整段移除 `[line..endLine]`，防止私钥 Base64 正文残留与误报零命中，并新增回归测试。
- **切号五态核验与结果互斥（P0-2）**：被新请求取代的账号状态检查返回显式 `REQUEST_SUPERSEDED` 哨兵（不再返回旧缓存身份）；切号服务严格落实五态决策表，非 `confirmed` 状态一律禁止同步设备编号；账号中心 UI 仅在 `accountStatus === 'confirmed'` 时展示成功横幅，彻底杜绝成功横幅与冲突/未确认警告并存。
- **Windows 便携包资源目录对齐（P0-3）**：将 `tauri.conf.json` 声明的全部 25 项 `bundle.resources` 直接打包至便携包根相对路径，与 Windows Tauri v2 `resource_dir()` 行为 100% 对齐，修复 Claude Desktop 登录辅助脚本与菜单图标路径错误，并以真实 ZIP 中央目录解析测试验证 25/25 匹配。
- **Windows PowerShell DLP Hook 稳定化（P0-4）**：采用 UTF-8 BOM 与显式 `UTF8Encoding($false)`、无控制台安全 `StreamWriter` 输出、`stdout` 置空、`stderr` 独立线程并发排空与 `-NoLogo` 参数，同时在测试内串行化 PowerShell 冷启动，严格保留 `10000ms` 超时阈值与全部拦截断言，Windows CI 全绿通过。
- **历史配置清理与 macOS 登录恢复（P1-5）**：恢复 `remove_api_service_overrides_for_account_switch` 历史回环/中转配置残留清理、sidecar 损坏拒写保护、ACP 指令迁移常量与 `build_provider_model_catalog_json` 纯格式化能力；`prepare_bound_service_launch` 对已下线的中转站统一返回不支持；移除 `macos_login_restore.rs` 中已删除的旧悬浮窗启动调用并切换至 `main_window_lifecycle`。
- **更新检查与便携包校验**：修复 `SHA256SUMS.txt` 自哈希，并更新文档发布下载地址为当前独立仓库。

### 优化

- **前端代码瘦身与模块化**：将 `SessionNavigator` 迁至 `src/components/data-manager/` 并解除对旧工作台 CSS 的依赖；清理 748 个严格不可达的历史 UI、CSS 与孤立测试/Hook 文件（净删约 23.3 万行），生产 CSS 体积减少 164 KB，`tsc --noEmit` 耗时由约 3m 11s 降至约 1m 01s；拆出 `src/app/navigation/pageRouting.ts` 与 `src/app/windows/MissingAppPathDialog.tsx`。
- **Rust 编译器警告治理**：清除全部 `unused_imports`、`private_interfaces`、`deprecated`、`unused_mut`、`unused_variables`、`unused_parens`、`unused_doc_comments`、`unreachable_code` 警告（总体警告由 928 条降至 787 条），并为 `unix`/`macos` 条件分支补齐精确 `#[cfg]` 门控。

## [0.1.0] - 2026-12-29

### 新增

- **隐私防护中心**：提供基于 Windows DPAPI 的系统加密凭据保险库、发送前 DLP 敏感信息拦截钩子、文件访问守卫与遥测开关加固，支持变更预览与历史回溯。
- **统一多平台账号库**：基于三层平台适配器架构统一管理多平台 AI 账号、状态与刷新调度，支持从本地应用、CLI 及扩展自动发现与迁移账号。
- **12 维对象刻画中心**：基于本地 SQLite 画像索引与 ECharts 呈现多维度用量、成本、习惯节奏、协作风格与诊断分析，严格受隐私授权开关控制。
- **技能与 MCP 统一管理**：集中管理多平台 MCP 服务与 Skills，提供能力目录、覆盖率检查与配置快照。
- **全 Agent 数据管理**：安全扫描各 Agent 本地数据占用（不跟随符号链接），提供受保护清理与滚动备份能力。
- **桌面工作台体验**：提供松松助手互动（支持安静模式）、四季昼夜外观切换、命令面板（`Ctrl+K`）及大白话使用指南。
- **自动更新与独立发布**：配置自有 minisign 公钥与 GitHub Releases 端点（`latest-{{target}}.json`）；识别到可更新版本即弹出提示并默认在后台自动下载，顶栏实时展示下载进度与「重启更新」，设置页新增「软件更新」分组与命令面板快捷检查，并打通 Windows x64 MSI / NSIS / Portable 签名草稿发布流水线。

### 安全与隔离

- 独立应用标识 `io.github.brucewang5638.privacycockpit`、独立数据目录（`~/.privacy_cockpit` / `~/.privacy_cockpit_dev`）、独立 Windows 隐私保险库目录（`%LOCALAPPDATA%\privacy-cockpit` / `%LOCALAPPDATA%\privacy-cockpit-dev`）及自有协议 `privacy-cockpit://`。
- 隐私授权默认关闭且严格遵循 fail-closed 策略（文件缺失、损坏或读取异常时暂停采集），由 Rust 后端作为唯一权威状态；配置文件与保险库采用原子写入并保留 `.bak` 滚动备份。
- 数据清理默认保护 `.bak` 备份、`worktrees`、`backups`、凭据保险库以及其它工具数据目录。
- 断开原版上游更新、公告、广告、赞助商与远程配置端点，所有外部能力均基于自有配置运行。
