# Windows x64 独立发布与回滚指南（隐私工作台 / Privacy Cockpit）

本文档说明如何为 **隐私工作台（Privacy Cockpit）** 安全执行 Windows x64 独立打包、签名密钥配置、Draft Release 验收与版本回滚。

## 1. 安全前提（Fail-Closed 门禁）
- 在配置独立签名密钥之前，`src-tauri/tauri.conf.json` **不携带任何 `plugins.updater` 公钥或更新端点**，`bundle.createUpdaterArtifacts` 为 `false`。
- `.github/workflows/release.yml` 在 `publish=true` 时执行强制门禁：
  1. `v*` Tag 版本必须与 `package.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml` 三处版本完全一致；
  2. 必须存在仓库 Secret `TAURI_SIGNING_PRIVATE_KEY` **且** `src-tauri/tauri.conf.json` 已填入非空自有 `plugins.updater.pubkey` 与 `endpoints`，否则流程直接失败阻断，禁止发布未签名或指向原版的更新包。

## 2. 生成独立更新签名密钥（由松松工作室保管）
```bash
npx tauri signer generate -w ~/.privacy_cockpit_signing/privacy-cockpit.key
```
1. 将生成的 **私钥内容** 与 **密码** 分别写入 GitHub 仓库 Secrets：
   - `TAURI_SIGNING_PRIVATE_KEY`
   - `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`
2. 将生成的 **公钥（pubkey）** 与自有发布地址写入 `src-tauri/tauri.conf.json`：
   ```json
   "bundle": { "createUpdaterArtifacts": true },
   "plugins": {
     "updater": {
       "pubkey": "<YOUR_OWN_MINISIGN_PUBKEY>",
       "endpoints": [
         "https://github.com/brucewang5638/privacy-cockpit/releases/latest/download/latest-{{target}}.json",
         "https://github.com/brucewang5638/privacy-cockpit/releases/latest/download/latest.json"
       ]
     }
   }
   ```
3. 提交变更并保持私钥仅存在于本地离线备份与 GitHub Secrets 中，**严禁提交私钥到 Git 仓库**。

## 3. 执行验证构建（不发布）
通过 GitHub Actions 手动触发 `📦 Release` 工作流，`publish` 保持默认 `false`：
```bash
gh workflow run release.yml -R brucewang5638/privacy-cockpit -f publish=false
```
验证构建会生成并上传以下 Artifact：
- `Privacy.Cockpit_<version>_x64_en-US.msi`
- `Privacy.Cockpit_<version>_x64-setup.exe`
- `Privacy.Cockpit_<version>_x64-portable.zip`
- `SHA256SUMS.txt`
- 并执行 `scripts/release/verify-windows-runtime.ps1` 确保无外部 VC++ Redistributable 隐式依赖。

## 4. 正式发布流程（Draft-First）
1. 同步更新 `package.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml` 版本号，并在 `CHANGELOG.md` / `CHANGELOG.zh-CN.md` 写入对应 `## [x.y.z]` 小节。
2. 推送版本 Tag：`git tag v1.7.2 && git push origin v1.7.2`。
3. 工作流自动创建 **Draft Release**（标题 `Privacy Cockpit v1.7.2（隐私工作台）`），上传全部安装器、便携包、`SHA256SUMS.txt` 及已签名 `latest*.json`（若已配置自有 updater）。
4. 人工在 GitHub Releases 页面下载草稿包，核对 SHA-256 与干净 Windows 10/11 虚拟机安装/共存表现后，再点击 **Publish release** 公开。

## 5. 回滚流程
1. 若发现问题版本已发布，立即在 GitHub Releases 中将其编辑为 **Pre-release** 或 **Draft**（使其退出 `/releases/latest` 指向）。
2. 将上一稳定版本的 Release 保持为 `Latest`，或通过 `gh release upload` 恢复上一稳定版的 `latest.json` 与 `latest-windows-*.json` 清单。
3. 核对 `https://github.com/brucewang5638/privacy-cockpit/releases/latest` 指向正确稳定版后发布公告说明。

## 6. 未来跨平台扩展
当前 `release.yml` 以 **Windows x64** 为主发布目标；Homebrew Cask 发布与 macOS/Linux 正式安装包可在对应平台完成签名公证验收后，按独立 job 接回工作流。
