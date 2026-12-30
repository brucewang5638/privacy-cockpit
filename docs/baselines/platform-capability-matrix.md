# 平台 × 功能 × 操作系统 × 客户端版本能力矩阵

- 生成时间：`2026-12-30T13:37:06.355Z`
- Git Commit：`943175e`
- 采集命令：`node scripts/baselines/generate_capability_matrix.cjs`
- 诚实声明：表格中「代码支持」仅表示仓库源码存在对应分支或实现，**不代表已完成真实客户端验收**。

## 一、主力与全部平台能力矩阵

| 平台 ID | 定位 | 设备编号 | OAuth | 预热 | 一键重启 | Windows 实测 | macOS 实测 | Linux 实测 | 验证版本 |
|---|---|---|---|---|---|---|---|---|---|
| `claude_manager` | 主力平台 | 不支持 | 代码支持 | 不支持 | 代码支持 | 待本机实测登记版本（核心链路主力） | 未在 macOS 真机实测 | 未在 Linux 真机实测 | 待实测记录 |
| `codex` | 主力平台 | 代码支持 | 代码支持 | 代码支持 | 代码支持 | 待本机实测登记版本（核心链路主力） | 未在 macOS 真机实测 | 未在 Linux 真机实测 | 待实测记录 |
| `codex_api_service` | 未验证平台 | 不支持 | 未接入 | 不支持 | 不支持 | 未验证（仅保留适配） | 未在 macOS 真机实测 | 未在 Linux 真机实测 | 待实测记录 |
| `antigravity` | 主力平台 | 代码支持 | 代码支持 | 代码支持 | 代码支持 | 待本机实测登记版本（经典版主力） | 未在 macOS 真机实测 | 未在 Linux 真机实测 | 待实测记录 |
| `antigravity_ide` | 主力平台 | 不支持 | 未接入 | 代码支持 | 代码支持 | 待独立目录实测（设备编号已 fail-closed 禁用） | 未在 macOS 真机实测 | 未在 Linux 真机实测 | 待实测记录 |
| `t3code` | 未验证平台 | 不支持 | 未接入 | 不支持 | 代码支持 | 未验证（仅保留适配） | 未在 macOS 真机实测 | 未在 Linux 真机实测 | 待实测记录 |
| `orca` | 未验证平台 | 不支持 | 未接入 | 不支持 | 代码支持 | 未验证（仅保留适配） | 未在 macOS 真机实测 | 未在 Linux 真机实测 | 待实测记录 |
| `zed` | 未验证平台 | 不支持 | 代码支持 | 不支持 | 代码支持 | 未验证（仅保留适配） | 未在 macOS 真机实测 | 未在 Linux 真机实测 | 待实测记录 |
| `github-copilot` | 未验证平台 | 不支持 | 代码支持 | 不支持 | 代码支持 | 未验证（仅保留适配） | 未在 macOS 真机实测 | 未在 Linux 真机实测 | 待实测记录 |
| `windsurf` | 未验证平台 | 代码支持 | 未接入 | 不支持 | 代码支持 | 未验证（仅保留适配） | 未在 macOS 真机实测 | 未在 Linux 真机实测 | 待实测记录 |
| `kiro` | 未验证平台 | 代码支持 | 代码支持 | 不支持 | 代码支持 | 未验证（仅保留适配） | 未在 macOS 真机实测 | 未在 Linux 真机实测 | 待实测记录 |
| `cursor` | 未验证平台 | 代码支持 | 代码支持 | 不支持 | 代码支持 | 未验证（仅保留适配） | 未在 macOS 真机实测 | 未在 Linux 真机实测 | 待实测记录 |
| `grok` | 未验证平台 | 不支持 | 代码支持 | 不支持 | 代码支持 | 未验证（仅保留适配） | 未在 macOS 真机实测 | 未在 Linux 真机实测 | 待实测记录 |
| `codebuddy` | 未验证平台 | 不支持 | 代码支持 | 不支持 | 代码支持 | 未验证（仅保留适配） | 未在 macOS 真机实测 | 未在 Linux 真机实测 | 待实测记录 |
| `codebuddy_cn` | 未验证平台 | 不支持 | 代码支持 | 不支持 | 代码支持 | 未验证（仅保留适配） | 未在 macOS 真机实测 | 未在 Linux 真机实测 | 待实测记录 |
| `qoder` | 未验证平台 | 不支持 | 代码支持 | 不支持 | 代码支持 | 未验证（仅保留适配） | 未在 macOS 真机实测 | 未在 Linux 真机实测 | 待实测记录 |
| `qoder_cn` | 未验证平台 | 不支持 | 未接入 | 不支持 | 不支持 | 未验证（仅保留适配） | 未在 macOS 真机实测 | 未在 Linux 真机实测 | 待实测记录 |
| `zcode` | 未验证平台 | 不支持 | 代码支持 | 不支持 | 代码支持 | 未验证（仅保留适配） | 未在 macOS 真机实测 | 未在 Linux 真机实测 | 待实测记录 |
| `trae` | 未验证平台 | 代码支持 | 代码支持 | 不支持 | 代码支持 | 未验证（仅保留适配） | 未在 macOS 真机实测 | 未在 Linux 真机实测 | 待实测记录 |
| `trae_solo` | 未验证平台 | 前后端差异(FE:false/RS:true) | 未接入 | 不支持 | 不支持 | 未验证（仅保留适配） | 未在 macOS 真机实测 | 未在 Linux 真机实测 | 待实测记录 |
| `trae_cn` | 未验证平台 | 前后端差异(FE:false/RS:true) | 代码支持 | 不支持 | 代码支持 | 未验证（仅保留适配） | 未在 macOS 真机实测 | 未在 Linux 真机实测 | 待实测记录 |
| `trae_solo_cn` | 未验证平台 | 前后端差异(FE:false/RS:true) | 未接入 | 不支持 | 不支持 | 未验证（仅保留适配） | 未在 macOS 真机实测 | 未在 Linux 真机实测 | 待实测记录 |
| `workbuddy` | 未验证平台 | 不支持 | 代码支持 | 不支持 | 代码支持 | 未验证（仅保留适配） | 未在 macOS 真机实测 | 未在 Linux 真机实测 | 待实测记录 |
| `workbuddy_ai` | 未验证平台 | 不支持 | 代码支持 | 不支持 | 代码支持 | 未验证（仅保留适配） | 未在 macOS 真机实测 | 未在 Linux 真机实测 | 待实测记录 |
| `minimaxcode` | 未验证平台 | 不支持 | 未接入 | 不支持 | 代码支持 | 未验证（仅保留适配） | 未在 macOS 真机实测 | 未在 Linux 真机实测 | 待实测记录 |
| `gemini_desktop` | 未验证平台 | 不支持 | 未接入 | 不支持 | 代码支持 | 未验证（仅保留适配） | 未在 macOS 真机实测 | 未在 Linux 真机实测 | 待实测记录 |

## 二、Antigravity IDE 独立适配计划（禁止永久遗漏）

> 当前状态：P0-a 已取消 Rust 侧 `"antigravity_ide" => Some("antigravity")` 别名映射，前后端与隐私概览统一对 `antigravity_ide` 返回 `unsupported`（诚实禁用，杜绝误写经典版 `Antigravity` 目录）。

后续独立适配需按以下步骤推进与验收：

1. **目录契约确认**：复用 `src-tauri/src/modules/antigravity_paths.rs` 中的 `ide_user_data_dir()`（Windows `%APPDATA%\Antigravity IDE`、macOS `~/Library/Application Support/Antigravity IDE`、Linux `~/.config/Antigravity IDE`），禁止与经典版 `Antigravity` 混用。
2. **配置文件与字段核验**：在真实 `Antigravity IDE` 客户端上确认 `User/globalStorage/storage.json` 内的 telemetry 字段名、读写时机与重启生效行为。
3. **备份与恢复回归**：新增独立单测与变更计划测试，确认对 `antigravity_ide` 的写入只改动 `Antigravity IDE` 目录，且恢复时逐字节一致、绝不影响经典版。
4. **双端能力表同步**：待真机验收通过后，同步更新 `SUPPORTED_FINGERPRINT_TARGET_MAP`、`normalize_fingerprint_target` 与本矩阵，并记录实测 OS 与客户端版本号。

## 三、已知前后端设备编号映射差异（留待 P1/P2 收敛）

- 前端 `SUPPORTED_FINGERPRINT_TARGET_MAP`：`antigravity, codex, cursor, kiro, trae, windsurf`
- Rust `normalize_fingerprint_target`：`antigravity, codex, cursor, kiro, trae, trae_cn, trae_solo, trae_solo_cn, windsurf`

*(差异项如 `trae_cn` / `trae_solo` / `trae_solo_cn` 需在 P1 明确各变体目录后再决定是否对齐或独立声明。)*
