# Changelog

English · [简体中文](CHANGELOG.zh-CN.md)

All notable changes to Privacy Cockpit (`隐私工作台 / 松松工作台`) are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/).

---

## [Unreleased]

## [0.1.0] - 2026-12-29

### Added

- **Privacy Shield Center**: Windows DPAPI-encrypted secret vault, pre-send DLP hook, file access guard, and telemetry hardening with change preview and history tracking.
- **Unified Account Vault**: Three-layer platform adapter architecture for multi-platform AI accounts, status modeling, bounded refresh scheduling, and auto-first local migration from apps, CLIs, and extensions.
- **12-Dimension Object Profiling Center**: Local SQLite profiling index and ECharts views covering usage, cost, habit rhythm, collaboration style, and diagnostics, strictly gated by local privacy consent.
- **Extensions Hub (MCP & Skills)**: Unified MCP and Skills management with capability catalog, coverage checks, and configuration snapshots.
- **All-Agent Data Manager**: Safe disk usage scanning (no symlink traversal) and guarded cleanup with core file protection.
- **Desktop Workbench Experience**: Songsong mascot (with quiet mode), seasonal/daylight ambient theme switcher, `Ctrl+K` command palette, and plain-language onboarding guide.
- **Auto-Updates & Independent Releases**: Dedicated minisign public key and GitHub Releases updater endpoint (`latest-{{target}}.json`). Detected updates immediately prompt the user and download in the background by default, with live progress and one-click restart in the titlebar pill, a Software Updates section in Settings, a command palette shortcut, and a signed Windows x64 MSI/NSIS/portable draft release pipeline.

### Security & Isolation

- Independent app identifier `io.github.brucewang5638.privacycockpit`, isolated data directories (`~/.privacy_cockpit`, `~/.privacy_cockpit_dev`), isolated Windows DPAPI vault directories (`%LOCALAPPDATA%\privacy-cockpit`, `%LOCALAPPDATA%\privacy-cockpit-dev`), and deep-link scheme `privacy-cockpit://`.
- Fail-closed privacy consent enabled by default (disabled until opted in; missing, corrupt, or unreadable consent pauses collection), with Rust backend as the single source of truth and atomic writes with rolling `.bak` backups.
- Cleanup protects `.bak` backups, `worktrees`, `backups`, credential vaults, and other tool data directories by default.
- Disconnected legacy upstream update, announcement, ad, sponsor, and remote-config endpoints.
