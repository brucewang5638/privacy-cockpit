'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const OUT_DIR = path.join(ROOT, 'docs', 'baselines');
fs.mkdirSync(OUT_DIR, { recursive: true });

function walk(dir, exts, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (['node_modules', 'target', 'dist', 'legacy-bak'].includes(entry.name)) continue;
      walk(full, exts, out);
    } else if (exts.some((e) => entry.name.endsWith(e))) {
      out.push(full);
    }
  }
  return out;
}

const commit = execSync('git rev-parse --short HEAD', { cwd: ROOT, encoding: 'utf8' }).trim();
const generatedAt = new Date().toISOString();

// 1. Collect #[tauri::command] definitions
const rustFiles = walk(path.join(ROOT, 'src-tauri', 'src'), ['.rs']);
const commandDefs = new Map();
for (const file of rustFiles) {
  const rel = path.relative(ROOT, file).replace(/\\/g, '/');
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].includes('#[tauri::command]')) continue;
    for (let j = i + 1; j < Math.min(i + 8, lines.length); j++) {
      const m = lines[j].match(/(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+([a-zA-Z0-9_]+)/);
      if (m) {
        if (!commandDefs.has(m[1])) commandDefs.set(m[1], []);
        commandDefs.get(m[1]).push(`${rel}:${j + 1}`);
        break;
      }
    }
  }
}

// 2. Collect generate_handler![...] registrations in src-tauri/src/lib.rs (bracket-depth aware)
const libPath = path.join(ROOT, 'src-tauri', 'src', 'lib.rs');
const libSrc = fs.readFileSync(libPath, 'utf8');
const registered = new Set();
const handlerStart = libSrc.indexOf('generate_handler![');
if (handlerStart >= 0) {
  let i = handlerStart + 'generate_handler!['.length;
  let depth = 1;
  let body = '';
  while (i < libSrc.length && depth > 0) {
    const ch = libSrc[i];
    if (ch === '[') depth++;
    else if (ch === ']') depth--;
    if (depth > 0) body += ch;
    i++;
  }
  const cleaned = body.replace(/\/\/.*$/gm, '').replace(/#\[[^\]]*\]/g, '');
  for (const raw of cleaned.split(',')) {
    const token = raw.trim();
    if (!token) continue;
    const parts = token.split('::');
    const name = parts[parts.length - 1].trim();
    if (/^[a-zA-Z0-9_]+$/.test(name)) registered.add(name);
  }
}

// 3. Scan frontend invoke() and event listen/emit calls
const feFiles = walk(path.join(ROOT, 'src'), ['.ts', '.tsx']).filter(
  (f) => !f.endsWith('.test.ts') && !f.endsWith('.test.tsx'),
);
const invokedStatic = new Map();
let dynamicInvokeCount = 0;
const listenedEvents = new Set();
const emittedEvents = new Set();

for (const file of feFiles) {
  const rel = path.relative(ROOT, file).replace(/\\/g, '/');
  const text = fs.readFileSync(file, 'utf8');
  const invRe = /\binvoke(?:<[^>]*>)?\s*\(\s*(['"`])([a-zA-Z0-9_:-]+)\1/g;
  let m;
  while ((m = invRe.exec(text)) !== null) {
    if (!invokedStatic.has(m[2])) invokedStatic.set(m[2], new Set());
    invokedStatic.get(m[2]).add(rel);
  }
  const dynRe = /\binvoke(?:<[^>]*>)?\s*\(\s*(?!['"`])/g;
  while ((m = dynRe.exec(text)) !== null) dynamicInvokeCount++;

  const listenRe = /\b(?:listen|subscribeTauriEvent)\s*\(\s*(['"])([^'"]+)\1/g;
  while ((m = listenRe.exec(text)) !== null) listenedEvents.add(m[2]);

  const emitRe = /\bemit\s*\(\s*(['"])([^'"]+)\1/g;
  while ((m = emitRe.exec(text)) !== null) emittedEvents.add(m[2]);
}

// 4. Rust emitted events
const rustEmittedEvents = new Set();
for (const file of rustFiles) {
  const text = fs.readFileSync(file, 'utf8');
  const re = /\.emit(?:_to)?\s*\([^)]*?["']([a-zA-Z0-9_:-]+)["']/g;
  let m;
  while ((m = re.exec(text)) !== null) rustEmittedEvents.add(m[1]);
}

const definedNames = new Set(commandDefs.keys());
const registeredAndCalled = [...registered].filter((n) => invokedStatic.has(n)).sort();
const registeredNotStaticallyCalled = [...registered].filter((n) => !invokedStatic.has(n)).sort();
const calledButNotRegistered = [...invokedStatic.keys()].filter((n) => !registered.has(n)).sort();
const definedButNotRegistered = [...definedNames].filter((n) => !registered.has(n)).sort();

const authoritativeModels = [
  { area: '统一账号身份与能力', file: 'src/services/vault/vaultTypes.ts', symbols: 'UnifiedVaultAccount, VaultPlatformCapabilities, AccountAuthStatus, AccountResourceStatus, AccountSyncStatus' },
  { area: '账号中心服务与切号结果', file: 'src/services/songsongVaultService.ts', symbols: 'AccountSwitchResult, VaultAccountItem, useVaultAccounts' },
  { area: '设备编号与本机核对（前端）', file: 'src/services/privacyShieldService.ts', symbols: 'LocalConfigStatus, FingerprintApplyOutcome, FingerprintProfileView, ApplyFingerprintResult' },
  { area: '设备编号摘要与读取态', file: 'src/services/vault/vaultAccountPrivacySummary.ts', symbols: 'FingerprintLoadState, AccountFingerprintSummary, AccountNetworkSummary, hasAppliedFingerprintTarget' },
  { area: '隐私能力八态模型', file: 'src/services/privacyStatusModel.ts', symbols: 'CapabilityStatus (verified/configured/partial/risk/unverified/not_implemented/unsupported/na)' },
  { area: '平台验证标记', file: 'src/utils/platformVerification.ts', symbols: 'VERIFIED_AGENT_IDS, getAgentVerification, isAgentVerified' },
  { area: '套餐徽标与未知状态', file: 'src/presentation/platformPlanBadge.ts', symbols: 'PlanBadge (isUnknown), getPlatformPlanBadge, getSnapshotPlanBadge' },
  { area: '设备编号档案与本机核对（Rust）', file: 'crates/privacy-cockpit-core/src/privacy_fingerprint.rs', symbols: 'ProfileReadError, LocalConfigStatus, ApplyOutcome, try_list_profiles_at, inspect_local_config_status, quarantine_corrupt_profiles_archive_at' },
  { area: '隐私变更计划与备份恢复（Rust）', file: 'crates/privacy-cockpit-core/src/privacy_change_plan.rs', symbols: 'build_change_plan_full_at, apply_change_plan_full_at, restore_operation_at' },
  { area: 'Antigravity 双目录解析（Rust）', file: 'src-tauri/src/modules/antigravity_paths.rs', symbols: 'default_user_data_dir, ide_user_data_dir, legacy_default_user_data_dir' },
];

const jsonOut = {
  generatedAt,
  commit,
  counts: {
    rustTauriCommandDefs: definedNames.size,
    registeredInGenerateHandler: registered.size,
    staticallyInvokedFromFrontend: invokedStatic.size,
    dynamicInvokeSites: dynamicInvokeCount,
    registeredAndCalled: registeredAndCalled.length,
    registeredNotStaticallyCalled: registeredNotStaticallyCalled.length,
    calledButNotRegistered: calledButNotRegistered.length,
    definedButNotRegistered: definedButNotRegistered.length,
    frontendListenedEvents: listenedEvents.size,
    rustEmittedEvents: rustEmittedEvents.size,
  },
  calledButNotRegistered,
  definedButNotRegisteredSample: definedButNotRegistered.slice(0, 60),
  registeredNotStaticallyCalledSample: registeredNotStaticallyCalled.slice(0, 60),
  authoritativeModels,
  frontendListenedEvents: [...listenedEvents].sort(),
  rustEmittedEvents: [...rustEmittedEvents].sort(),
};

fs.writeFileSync(path.join(OUT_DIR, 'ipc-contracts-and-models-baseline.json'), JSON.stringify(jsonOut, null, 2) + '\n');

const md = [
  '# 前后端通信契约与现有业务模型基线',
  '',
  `- 生成时间：\`${generatedAt}\``,
  `- Git Commit：\`${commit}\``,
  '- 采集命令：`node scripts/baselines/collect_ipc_and_models.cjs`',
  '',
  '## 一、Tauri 命令真实规模（消除“1,204 个命令等于全部暴露”的误解）',
  '',
  '| 指标 | 数量 | 说明 |',
  '|---|---:|---|',
  `| \`#[tauri::command]\` 定义数 | **${definedNames.size}** | 全仓库 \`src-tauri/src/\` 源码定义 |`,
  `| \`generate_handler![]\` 实际注册数 | **${registered.size}** | \`src-tauri/src/lib.rs\` 实际注册（含条件编译项） |`,
  `| 前端静态 \`invoke('...')\` 命令数 | **${invokedStatic.size}** | 非测试 \`src/**/*.{ts,tsx}\` 静态字符串字面量 |`,
  `| 前端动态 \`invoke(expr)\` 调用点 | **${dynamicInvokeCount}** | 需 P5 人工核查的间接调用 |`,
  `| 已注册且被静态调用 | **${registeredAndCalled.length}** | 高置信度活跃命令 |`,
  `| 已注册但未见静态调用 | **${registeredNotStaticallyCalled.length}** | 可能为动态调用、独立窗口或历史残留 |`,
  `| 被静态调用但未见注册 | **${calledButNotRegistered.length}** | 需核查（可能为条件编译/误判/已移除命令） |`,
  `| 定义但未见注册 | **${definedButNotRegistered.length}** | 仅源码存在或通过其他宏/cfg 注册 |`,
  '',
  calledButNotRegistered.length
    ? `### 静态调用但未在 \`generate_handler![]\` 中匹配到的命令（${calledButNotRegistered.length}）\n\n${calledButNotRegistered.map((c) => `- \`${c}\``).join('\n')}`
    : '### 静态调用但未在 `generate_handler![]` 中匹配到的命令\n\n- 无',
  '',
  '## 二、事件通道概览',
  '',
  `- 前端 \`listen / subscribeTauriEvent\` 静态事件名：**${listenedEvents.size}**`,
  `- Rust \`.emit / .emit_to\` 静态事件名：**${rustEmittedEvents.size}**`,
  `- 前端主动 \`emit\` 静态事件名：**${emittedEvents.size}**`,
  '',
  '## 三、现有权威业务模型清单（P1 应在其上演进，避免再造第三套模型）',
  '',
  '| 领域 | 现有文件 | 核心符号 |',
  '|---|---|---|',
  ...authoritativeModels.map((m) => `| ${m.area} | \`${m.file}\` | \`${m.symbols}\` |`),
  '',
  '## 四、已知契约分裂点（P1 优先收敛目标）',
  '',
  '1. **额度刷新与缓存并发态**：目前各平台 Store 与 `UnifiedVaultAccount` 之间仍存在多套刷新时间/错误状态字段，P1 需收口为多维 `QuotaSnapshot`（同时保留历史成功值 + 本次刷新态 + 授权态 + 错误码）。',
  '2. **账号当前活跃态**：Codex、Antigravity 与其他平台各自有独立的“本机正在使用账号”判定路径，P1 需统一为可验证的 `ActiveAccount` 契约。',
  '3. **设备编号前后端类型**：当前仍依赖手工同步 Rust serde `rename_all` 与 TS 接口，P1/P5 应补齐契约测试防止字段漂移。',
  '4. **Antigravity 双客户端目录**：`antigravity_paths.rs` 明确区分 `Antigravity` 与 `Antigravity IDE`，P0-a 已让设备编号对 `antigravity_ide` fail-closed，P1 需把该区分推广到全部能力声明。',
  '',
].join('\n');

fs.writeFileSync(path.join(OUT_DIR, 'ipc-contracts-and-models-baseline.md'), md);
console.log('Wrote ipc-contracts-and-models-baseline.{md,json}', jsonOut.counts);
