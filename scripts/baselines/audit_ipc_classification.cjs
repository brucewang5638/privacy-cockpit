'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const BASELINES_DIR = path.join(ROOT, 'docs', 'baselines');

// Ensure fresh IPC baseline json exists
const ipcJsonPath = path.join(BASELINES_DIR, 'ipc-contracts-and-models-baseline.json');
if (!fs.existsSync(ipcJsonPath)) {
  throw new Error('Missing ipc-contracts-and-models-baseline.json; run collect_ipc_and_models.cjs first.');
}

const ipc = JSON.parse(fs.readFileSync(ipcJsonPath, 'utf8'));
const commit = execSync('git rev-parse --short HEAD', { cwd: ROOT, encoding: 'utf8' }).trim();
const generatedAt = new Date().toISOString();

function classifyUnregistered(name) {
  if (name.startsWith('chatgpt_plan_')) return 'retired_chatgpt_plan';
  if (name.startsWith('codex_local_access_')) return 'codex_local_access_gateway';
  if (name.includes('wakeup')) return 'legacy_wakeup';
  if (name.startsWith('gemini_desktop_')) return 'platform_cfg_only';
  if (name.startsWith('antigravity_api_service')) return 'legacy_api_service';
  if (name.startsWith('codex_')) return 'codex_other_review';
  return 'other_review';
}

function classifyUncalled(name) {
  if (name.includes('_instance')) return 'instance_or_dynamic';
  if (name.startsWith('privacy_')) return 'privacy_module';
  if (name.startsWith('codex_')) return 'codex_internal_or_legacy';
  if (name.startsWith('antigravity_') || name.startsWith('agy_')) return 'antigravity_internal_or_legacy';
  if (name.startsWith('claude_')) return 'claude_internal_or_legacy';
  if (name.includes('tray') || name.includes('window') || name.includes('update')) return 'shell_window_updater';
  if (name.includes('backup') || name.includes('transfer') || name.includes('export') || name.includes('import')) return 'data_transfer';
  return 'other_verify';
}

const LABELS = {
  retired_chatgpt_plan: 'ChatGPT Plan 历史接口（禁止盲注册，待 P3/P5 核实调用入口后下线）',
  codex_local_access_gateway: 'Codex Local Access 网关接口（可能被动态/独立模块控制，留待 P5 核查）',
  legacy_wakeup: '旧版 Wakeup 任务接口（已有自动预热替代，待 P3 核实）',
  platform_cfg_only: '平台条件编译接口（#[cfg] 门控，静态正则解析未展开属正常）',
  legacy_api_service: '旧 API 服务接口（待 P5 核查）',
  codex_other_review: 'Codex 其他未匹配调用（需核查 #[cfg] 或命令重命名）',
  other_review: '其他需人工核实项（禁止批量注册或删除）',
  instance_or_dynamic: '多实例 / 动态平台拼装调用（可能经模板字符串调用）',
  privacy_module: '隐私防护命令（部分为后台/CLI/自测入口，保留）',
  codex_internal_or_legacy: 'Codex 已注册未见静态调用（可能跨窗口或旧页残留）',
  antigravity_internal_or_legacy: 'Antigravity 已注册未见静态调用（待 P5 逐项核对）',
  claude_internal_or_legacy: 'Claude 已注册未见静态调用（待 P5 逐项核对）',
  shell_window_updater: '托盘 / 窗口 / 更新生命周期接口（保留）',
  data_transfer: '导入导出 / 备份恢复接口（保留）',
  other_verify: '其他已注册未见静态调用项（待 P5 核实）',
};

const groupCounts = (items, fn) => {
  const map = new Map();
  for (const name of items) {
    const key = fn(name);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(name);
  }
  return [...map.entries()].sort((a, b) => b[1].length - a[1].length);
};

// Re-derive full uncalled/unregistered lists by running the exact same scan logic
const unregList = ipc.calledButNotRegistered || [];
// Note: collect_ipc_and_models.cjs saved sample (60); read full handler & FE invokes directly for complete audit!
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

const libSrc = fs.readFileSync(path.join(ROOT, 'src-tauri/src/lib.rs'), 'utf8');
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
  for (const raw of body.replace(/\/\/.*$/gm, '').replace(/#\[[^\]]*\]/g, '').split(',')) {
    const token = raw.trim();
    if (!token) continue;
    const parts = token.split('::');
    const name = parts[parts.length - 1].trim();
    if (/^[a-zA-Z0-9_]+$/.test(name)) registered.add(name);
  }
}

const invokedStatic = new Set();
for (const file of walk(path.join(ROOT, 'src'), ['.ts', '.tsx']).filter((f) => !f.includes('.test.'))) {
  const text = fs.readFileSync(file, 'utf8');
  const invRe = /\binvoke(?:<[^>]*>)?\s*\(\s*(['"`])([a-zA-Z0-9_:-]+)\1/g;
  let m;
  while ((m = invRe.exec(text)) !== null) invokedStatic.add(m[2]);
}

const fullCalledNotReg = [...invokedStatic].filter((n) => !registered.has(n)).sort();
const fullRegNotCalled = [...registered].filter((n) => !invokedStatic.has(n)).sort();

const unregGroups = groupCounts(fullCalledNotReg, classifyUnregistered);
const uncalledGroups = groupCounts(fullRegNotCalled, classifyUncalled);

const jsonOut = {
  generatedAt,
  commit,
  note: 'Read-only classification audit; zero commands were registered or deleted.',
  calledButNotRegisteredTotal: fullCalledNotReg.length,
  calledButNotRegisteredByCategory: Object.fromEntries(unregGroups),
  registeredNotStaticallyCalledTotal: fullRegNotCalled.length,
  registeredNotStaticallyCalledByCategory: Object.fromEntries(uncalledGroups),
};

fs.writeFileSync(path.join(BASELINES_DIR, 'ipc-classification-audit.json'), JSON.stringify(jsonOut, null, 2) + '\n');

const md = [
  '# IPC 124 未见注册 / 227 未见调用分类审计（只读）',
  '',
  `- 生成时间：\`${generatedAt}\``,
  `- Git Commit：\`${commit}\``,
  '- 采集命令：`node scripts/baselines/audit_ipc_classification.cjs`',
  '- 约束声明：**本审计严格只读，未批量注册或删除任何 IPC 命令**。',
  '',
  `## 一、静态调用但未见 \`generate_handler![]\` 注册（共 ${fullCalledNotReg.length} 个）`,
  '',
  '| 分类 | 数量 | 处置建议 | 示例（最多 5 个） |',
  '|---|---:|---|---|',
  ...unregGroups.map(([k, arr]) => `| \`${k}\` | ${arr.length} | ${LABELS[k] || k} | ${arr.slice(0, 5).map((x) => `\`${x}\``).join(', ')} |`),
  '',
  `## 二、已注册但未见前端静态字符串调用（共 ${fullRegNotCalled.length} 个）`,
  '',
  '| 分类 | 数量 | 处置建议 | 示例（最多 5 个） |',
  '|---|---:|---|---|',
  ...uncalledGroups.map(([k, arr]) => `| \`${k}\` | ${arr.length} | ${LABELS[k] || k} | ${arr.slice(0, 5).map((x) => `\`${x}\``).join(', ')} |`),
  '',
  '## 三、跨进程写入风险核查摘要',
  '',
  '| 目标文件 | 当前并发保护 | 风险等级 | 后续动作 |',
  '|---|---|---|---|',
  '| `fingerprint_profiles.json`（应用受控目录） | 进程内 `Mutex` + OS 级 `.lock` 文件（30s 陈旧锁回收）+ SHA-256 冲突校验 + 损坏拒覆写 | **低** | 已于 P0-a/P1-1 完成加固 |',
  '| `~/.codex/installation_id`、IDE `storage.json` | 变更计划预检 SHA-256 + 原子写无 `.bak` 旁路 + 写后实时复核 | **中** | 运行中客户端仍可能覆盖；切号提示重启 |',
  '| `~/.codex/auth.json`、`~/.claude.json` | 外部客户端可能随时刷新 token；P1-1 身份识别严格只读 | **中** | 写操作保持仅在显式切号时触发 |',
  '| `change_journal.json`、`backup_manifest.json` | 原子写 + 逐文件独立备份 | **低-中** | P5 评估是否复用统一 OS `.lock` |',
  '',
].join('\n');

fs.writeFileSync(path.join(BASELINES_DIR, 'ipc-classification-audit.md'), md);
console.log(`Wrote ipc-classification-audit.{md,json} (unreg=${fullCalledNotReg.length}, uncalled=${fullRegNotCalled.length})`);
