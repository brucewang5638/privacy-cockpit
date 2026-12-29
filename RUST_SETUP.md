# Windows Rust 工具链安装与编译指南

当前仓库的前端（React / TypeScript / Vite）已可直接通过 Node.js 检查与构建；如需**完整编译、运行或打包 Tauri 桌面客户端（含 Rust 后端及新增的 `privacy_shield` 模块）**，请按以下步骤在 Windows 上安装 Rust 工具链。

---

## 1. 安装 Visual Studio Build Tools 2022（MSVC 编译器 + Windows SDK）

Tauri 与 Rust 的 `x86_64-pc-windows-msvc` 目标依赖 MSVC 链接器：

1. 下载并运行 **Microsoft C++ Build Tools**（Visual Studio 2022 Build Tools）：
   - 官方地址：`https://visualstudio.microsoft.com/visual-cpp-build-tools/`
   - 或使用 `winget`：
     ```powershell
     winget install Microsoft.VisualStudio.2022.BuildTools
     ```
2. 在安装器中勾选 **“使用 C++ 的桌面开发”（Desktop development with C++）**，确保包含：
   - MSVC v143 生成工具（x64/x86）
   - Windows 10 / 11 SDK

---

## 2. 安装 Rust（`rustup` / `cargo` / `rustc`）

使用 `winget` 或官方安装包安装：

```powershell
winget install Rustlang.Rustup
```

（或从 `https://rustup.rs/` 下载 `rustup-init.exe`，按默认选项选择 `1) Proceed with standard installation`。）

安装完成后**重新打开终端**，验证版本：

```powershell
rustc --version
cargo --version
rustup target list --installed
```

确保已安装目标 `x86_64-pc-windows-msvc`（默认会安装）。

---

## 3. 确认 WebView2 Runtime

Windows 11 默认已内置 Microsoft Edge WebView2 Runtime；若是 Windows 10 且缺失，请从 Microsoft 官方安装 Evergreen Bootstrapper。

---

## 4. 验证后端编译与启动完整桌面端

回到本仓库根目录：

```powershell
cd C:\Users\bruce\.gemini\antigravity\scratch\cockpit-tools

# 1. 仅检查 Rust 后端语法与依赖（推荐先跑这一步）
cargo check --manifest-path src-tauri/Cargo.toml

# 2. 启动 Tauri 开发模式（前端热更新 + Rust 后端联调）
npm run tauri:dev

# 3. 打包 Windows 安装包
npm run tauri build
```

---

## 5. 隐私加固说明（重要）

本分支新增的后端模块 [privacy_shield.rs](src-tauri/src/commands/privacy_shield.rs) 仅使用 `Cargo.toml` 中已有的依赖（零新增第三方 Crate），并且严格遵循安全边界：
- **不会**篡改 Windows 注册表 `MachineGuid` 或网卡驱动层物理 MAC 地址；
- 仅管理用户级代理设置、官方遥测开关（自动备份原文件）、随机本地安装 ID、防探测规则（`~/.codex/privacy-guard.md` / `.codexignore`）以及无用户名短路径工作区。
