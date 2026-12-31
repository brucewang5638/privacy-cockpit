# Changelog

English · [简体中文](CHANGELOG.zh-CN.md)

All notable changes to Privacy Cockpit (`隐私工作台 / 松松工作台`) are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/).

---

## [Unreleased]

## [0.1.2] - 2026-12-30

### Fixed

- **Truncated private key leaks & safe tail boundaries (P0-1)**: Unified PEM / OpenSSH / PGP private key block detection across `privacyDlpService.ts` and `dlpCheckModel.ts` to cover short tail lines, blank lines between headers/body, indented bodies, and partial END footers. Tightened short-tail matching with Base64 character cues so plain code lines like `return` / `finally` immediately after a truncated key are preserved. Added overlap expansion so deleting any single finding never orphans key body bytes, and restored the 3 valid DLP tests previously dropped.
- **Clipboard write-before-clear & stale-async guard (P0-2)**: Updated `PreSendTextChecker` to write cleaned text to the clipboard before modifying the textarea; when clipboard access is denied, original input is preserved and an explicit `role="alert"` warning notes the clipboard may still contain sensitive text. Added `editVersionRef` / `copySeqRef` guards so stale async copy completions cannot overwrite newer user input, with dedicated regression tests.
- **Default account label masking across UI and mascot**: Added idempotent `maskAccountLabel` / `maskEmailsInText` helpers and preserved privacy masking by default in `durableUiSettings`. Applied consistent masking across the Account Center, switch banners/notices, Songsong mascot feedback (`mascotStore` / `songsongVaultService`), Workbench home, Device Fingerprint tab, Network Egress tab, Privacy Checklist selectors, and `AccountMigrationModal` reauth prompts.
- **Windows full Rust library test fixes & CI coverage**: Fixed the 2 Windows `t3_roots.rs` directory-failure path checks and removed `-WindowStyle Hidden` from `process_timeout.rs` (which deadlocked with `CREATE_NO_WINDOW` in headless `powershell.exe` calls). Restored `.github/workflows/build-matrix.yml` to run the full Windows `privacy-cockpit` Rust library suite instead of a filtered subset.
- **Concurrent PowerShell DLP Hook hardening**: Added shared-read retry loops for concurrent `dlp-policy.json` atomic updates, fixed the `$warnLine` Chinese-suffix variable interpolation bug in `warn` mode, added `PGP PRIVATE KEY BLOCK` matching, raised hook timeout to 10s, and added a 4-thread barrier concurrency test alongside 8-process host stress verification.
- **Release checksum hygiene**: Normalized binary prefix formatting in `.github/workflows/release.yml` when generating `SHA256SUMS.txt`.

### Tests

- **Deleted-test audit & active capability restoration**: Audited all 126 removed frontend test files (675 cases) against the live `src/main.tsx` import graph and restored 7 active-capability regression suites (extensions/MCP matrix, platform plan badges, Codex wakeup service, Antigravity quota refresh notices, CodeBuddy CN WXIDE OAuth, Antigravity API service accounts, and proxy catalog selection), bringing the frontend suite from 186 files / 838 tests to 195 files / 890 tests.

## [0.1.1] - 2026-12-30

### Fixed

- **Full multiline & truncated private key removal (P0-1)**: Updated `PreSendTextChecker` and `privacyDlpService` to detect both complete and truncated PEM private key blocks with `endLine` tracking, and changed both "remove all and copy" and single-finding removal to drop the entire `[line..endLine]` span so Base64 key material can never leak into clipboard or show a false zero-finding rescan.
- **Five-state switch confirmation & banner exclusivity (P0-2)**: Superseded active-account checks now return an explicit `REQUEST_SUPERSEDED` sentinel instead of stale cached identity. Switch confirmation strictly forbids device fingerprint sync for every non-`confirmed` state, and the Account Center UI suppresses the success banner whenever `accountStatus !== 'confirmed'`.
- **Windows portable resource layout (P0-3)**: Placed all 25 declared `bundle.resources` entries at root-relative archive paths matching Windows Tauri v2 `resource_dir()`, including `scripts/claude-desktop-auth-helper.cjs`, verified against the generated ZIP central directory (25/25).
- **Windows PowerShell DLP Hook reliability (P0-4)**: Added UTF-8 BOM, headless-safe UTF-8 `StreamWriter` stderr output, `Stdio::null()` stdout, concurrent stderr drain thread, `-NoLogo`, and serialized PowerShell launches inside unit tests while keeping the strict `10000ms` timeout and all assertions intact.
- **Legacy relay cleanup, fail-closed sidecar, and macOS restore (P1-5)**: Restored `remove_api_service_overrides_for_account_switch` loopback/override cleanup, fail-closed handling on corrupt `codex_local_access.json`, ACP migration instructions constant, and pure catalog JSON formatting; ensured `prepare_bound_service_launch` returns unsupported; removed the deleted floating-card startup call from `macos_login_restore.rs`.
- **Release hygiene**: Fixed `SHA256SUMS.txt` self-hashing and updated release download links to `brucewang5638/privacy-cockpit/releases`.

### Changed

- **Frontend slimming & modularization**: Extracted `SessionNavigator` into `src/components/data-manager/`, detached legacy workspace/layout providers and CSS from `App.tsx`, pruned 748 strictly unreachable legacy UI/CSS/test/orphan-hook files (-233K lines, -164 KB CSS bundle, `tsc --noEmit` ~3.1x faster), and extracted `src/app/navigation/pageRouting.ts` and `src/app/windows/MissingAppPathDialog.tsx`.
- **Rust warning cleanup**: Eliminated all `unused_imports`, `private_interfaces`, `deprecated`, `unused_mut`, `unused_variables`, `unused_parens`, `unused_doc_comments`, and `unreachable_code` warnings (total warnings 928 -> 787) with proper `#[cfg(unix)]` / `#[cfg(target_os = "macos")]` guards.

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
