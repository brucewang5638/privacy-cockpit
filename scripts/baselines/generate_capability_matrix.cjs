'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const OUT_DIR = path.join(ROOT, 'docs', 'baselines');
fs.mkdirSync(OUT_DIR, { recursive: true });

const commit = execSync('git rev-parse --short HEAD', { cwd: ROOT, encoding: 'utf8' }).trim();
const generatedAt = new Date().toISOString();

const platformTs = fs.readFileSync(path.join(ROOT, 'src/types/platform.ts'), 'utf8');
const verifyTs = fs.readFileSync(path.join(ROOT, 'src/utils/platformVerification.ts'), 'utf8');
const fpTs = fs.readFileSync(path.join(ROOT, 'src/services/vault/vaultAccountPrivacySummary.ts'), 'utf8');
const fpRs = fs.readFileSync(path.join(ROOT, 'crates/privacy-cockpit-core/src/privacy_fingerprint.rs'), 'utf8');
const oauthTs = fs.readFileSync(path.join(ROOT, 'src/services/vault/vaultOAuthService.ts'), 'utf8');
const warmupTs = fs.readFileSync(path.join(ROOT, 'src/services/vault/vaultWarmupService.ts'), 'utf8');
const restartTs = fs.readFileSync(path.join(ROOT, 'src/services/vault/vaultClientRestartService.ts'), 'utf8');

function extractQuotedList(text, anchorRegex) {
  const m = text.match(anchorRegex);
  if (!m) return [];
  return [...m[1].matchAll(/['"]([a-zA-Z0-9_-]+)['"]/g)].map((x) => x[1]);
}

const allPlatforms = extractQuotedList(platformTs, /const PLATFORM_IDS[^=]*=\s*\[([\s\S]*?)\]/);
const verifiedPlatforms = new Set(extractQuotedList(verifyTs, /VERIFIED_AGENT_IDS[^=]*=\s*new Set(?:<[^>]*>)?\(\[([\s\S]*?)\]\)/));
const feFpTargets = new Set(extractQuotedList(fpTs, /SUPPORTED_FINGERPRINT_TARGET_MAP[^=]*=\s*\{([\s\S]*?)\}/).filter((_, i, a) => i % 2 === 0 || a.includes(_)));
const feFpKeys = new Set();
const fpObjMatch = fpTs.match(/SUPPORTED_FINGERPRINT_TARGET_MAP[^=]*=\s*\{([\s\S]*?)\}/);
if (fpObjMatch) {
  for (const m of fpObjMatch[1].matchAll(/^\s*['"]?([a-zA-Z0-9_-]+)['"]?\s*:/gm)) {
    feFpKeys.add(m[1]);
  }
}

const rsNormMatch = fpRs.match(/fn normalize_fingerprint_target[\s\S]*?\n\}/);
const rsFpKeys = new Set();
if (rsNormMatch) {
  for (const m of rsNormMatch[0].matchAll(/"([a-zA-Z0-9_-]+)"/g)) {
    if (!['vscode', 'code'].includes(m[1])) rsFpKeys.add(m[1]);
  }
}

const hasIdInBlock = (src, fnName, id) => {
  const idx = src.indexOf(`function ${fnName}`);
  if (idx < 0) return false;
  const slice = src.slice(idx, idx + 800);
  return new RegExp(`['"]${id.replace(/-/g, '\\-')}['"]`).test(slice);
};

const restartKeys = new Set();
const restartMatch = restartTs.match(/const RESTART_HANDLERS[^=]*=\s*\{([\s\S]*?)\n\};/);
if (restartMatch) {
  for (const m of restartMatch[1].matchAll(/^\s*['"]?([a-zA-Z0-9_-]+)['"]?\s*:\s*async/gm)) {
    restartKeys.add(m[1]);
  }
}

const oauthKeys = new Set();
const oauthMatch = oauthTs.match(/export const OAUTH_PLATFORMS[^=]*=\s*\[([\s\S]*?)\];/);
if (oauthMatch) {
  for (const m of oauthMatch[1].matchAll(/id:\s*['"]([a-zA-Z0-9_-]+)['"]/g)) {
    oauthKeys.add(m[1]);
  }
}

const rows = allPlatforms.map((id) => {
  const isVerifiedTier = verifiedPlatforms.has(id);
  const fpFe = feFpKeys.has(id);
  const fpRs = rsFpKeys.has(id);
  const fpState = fpFe && fpRs ? '代码支持' : !fpFe && !fpRs ? '不支持' : `前后端差异(FE:${fpFe}/RS:${fpRs})`;
  const oauth = oauthKeys.has(id);
  const warmup = hasIdInBlock(warmupTs, 'supportsVaultWarmup', id);
  const restart = restartKeys.has(id);

  let clientVerify = '未验证（仅保留适配）';
  if (id === 'codex') clientVerify = '待本机实测登记版本（核心链路主力）';
  if (id === 'claude_manager') clientVerify = '待本机实测登记版本（核心链路主力）';
  if (id === 'antigravity') clientVerify = '待本机实测登记版本（经典版主力）';
  if (id === 'antigravity_ide') clientVerify = '待独立目录实测（设备编号已 fail-closed 禁用）';

  return {
    platformId: id,
    tier: isVerifiedTier ? '主力平台' : '未验证平台',
    fingerprint: fpState,
    oauth: oauth ? '代码支持' : '未接入',
    warmup: warmup ? '代码支持' : '不支持',
    restart: restart ? '代码支持' : '不支持',
    windowsStatus: clientVerify,
    macosStatus: '未在 macOS 真机实测',
    linuxStatus: '未在 Linux 真机实测',
    clientVersion: '待实测记录',
  };
});

const jsonOut = {
  generatedAt,
  commit,
  totalPlatforms: rows.length,
  feFingerprintKeys: [...feFpKeys].sort(),
  rsFingerprintKeys: [...rsFpKeys].sort(),
  rows,
};

fs.writeFileSync(path.join(OUT_DIR, 'platform-capability-matrix.json'), JSON.stringify(jsonOut, null, 2) + '\n');

const md = [
  '# 平台 × 功能 × 操作系统 × 客户端版本能力矩阵',
  '',
  `- 生成时间：\`${generatedAt}\``,
  `- Git Commit：\`${commit}\``,
  '- 采集命令：`node scripts/baselines/generate_capability_matrix.cjs`',
  '- 诚实声明：表格中「代码支持」仅表示仓库源码存在对应分支或实现，**不代表已完成真实客户端验收**。',
  '',
  '## 一、主力与全部平台能力矩阵',
  '',
  '| 平台 ID | 定位 | 设备编号 | OAuth | 预热 | 一键重启 | Windows 实测 | macOS 实测 | Linux 实测 | 验证版本 |',
  '|---|---|---|---|---|---|---|---|---|---|',
  ...rows.map((r) => `| \`${r.platformId}\` | ${r.tier} | ${r.fingerprint} | ${r.oauth} | ${r.warmup} | ${r.restart} | ${r.windowsStatus} | ${r.macosStatus} | ${r.linuxStatus} | ${r.clientVersion} |`),
  '',
  '## 二、Antigravity IDE 独立适配计划（禁止永久遗漏）',
  '',
  '> 当前状态：P0-a 已取消 Rust 侧 `"antigravity_ide" => Some("antigravity")` 别名映射，前后端与隐私概览统一对 `antigravity_ide` 返回 `unsupported`（诚实禁用，杜绝误写经典版 `Antigravity` 目录）。',
  '',
  '后续独立适配需按以下步骤推进与验收：',
  '',
  '1. **目录契约确认**：复用 `src-tauri/src/modules/antigravity_paths.rs` 中的 `ide_user_data_dir()`（Windows `%APPDATA%\\Antigravity IDE`、macOS `~/Library/Application Support/Antigravity IDE`、Linux `~/.config/Antigravity IDE`），禁止与经典版 `Antigravity` 混用。',
  '2. **配置文件与字段核验**：在真实 `Antigravity IDE` 客户端上确认 `User/globalStorage/storage.json` 内的 telemetry 字段名、读写时机与重启生效行为。',
  '3. **备份与恢复回归**：新增独立单测与变更计划测试，确认对 `antigravity_ide` 的写入只改动 `Antigravity IDE` 目录，且恢复时逐字节一致、绝不影响经典版。',
  '4. **双端能力表同步**：待真机验收通过后，同步更新 `SUPPORTED_FINGERPRINT_TARGET_MAP`、`normalize_fingerprint_target` 与本矩阵，并记录实测 OS 与客户端版本号。',
  '',
  '## 三、已知前后端设备编号映射差异（留待 P1/P2 收敛）',
  '',
  `- 前端 \`SUPPORTED_FINGERPRINT_TARGET_MAP\`：\`${[...feFpKeys].sort().join(', ')}\``,
  `- Rust \`normalize_fingerprint_target\`：\`${[...rsFpKeys].sort().join(', ')}\``,
  '',
  '*(差异项如 `trae_cn` / `trae_solo` / `trae_solo_cn` 需在 P1 明确各变体目录后再决定是否对齐或独立声明。)*',
  '',
].join('\n');

fs.writeFileSync(path.join(OUT_DIR, 'platform-capability-matrix.md'), md);
console.log(`Wrote platform-capability-matrix.{md,json} (${rows.length} platforms)`);
