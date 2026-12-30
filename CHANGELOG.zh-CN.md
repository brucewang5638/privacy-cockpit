# 更新日志

简体中文 · [English](CHANGELOG.md)

本文件记录 Privacy Cockpit（隐私工作台 / 松松工作台）的所有重要变更。

格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.0.0/)。

---

## [Unreleased]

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
