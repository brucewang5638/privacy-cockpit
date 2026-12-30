'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const OUT_DIR = path.join(ROOT, 'docs', 'baselines');
fs.mkdirSync(OUT_DIR, { recursive: true });

function sh(cmd) {
  return execSync(cmd, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

const commit = sh('git rev-parse --short HEAD').trim();
const rustc = sh('rustc --version').trim();
const generatedAt = new Date().toISOString();

console.log('Running cargo check --message-format=json ...');
let stdout = '';
try {
  stdout = sh('cargo check --manifest-path src-tauri/Cargo.toml --lib --bins --message-format=json');
} catch (err) {
  stdout = err.stdout || '';
  if (!stdout.trim()) throw err;
}

const byCrate = new Map();
const byCode = new Map();
const byFile = new Map();
const seen = new Set();
let total = 0;

for (const line of stdout.split(/\r?\n/)) {
  if (!line.trim().startsWith('{')) continue;
  let obj;
  try {
    obj = JSON.parse(line);
  } catch {
    continue;
  }
  if (obj.reason !== 'compiler-message' || !obj.message || obj.message.level !== 'warning') continue;
  const msg = obj.message;
  const crate = obj.target?.name || 'unknown';
  const code = msg.code?.code || 'uncategorized';
  const primary = (msg.spans || []).find((s) => s.is_primary) || (msg.spans || [])[0];
  const file = primary ? primary.file_name.replace(/\\/g, '/') : '<manifest/other>';
  const lineNo = primary ? primary.line_start : 0;
  const dedupeKey = `${crate}:${code}:${file}:${lineNo}:${msg.message}`;
  if (seen.has(dedupeKey)) continue;
  seen.add(dedupeKey);

  total++;
  byCrate.set(crate, (byCrate.get(crate) || 0) + 1);
  byCode.set(code, (byCode.get(code) || 0) + 1);
  byFile.set(file, (byFile.get(file) || 0) + 1);
}

const sortEntries = (map) => [...map.entries()].sort((a, b) => b[1] - a[1]);
const crateRows = sortEntries(byCrate);
const codeRows = sortEntries(byCode);
const topFiles = sortEntries(byFile).slice(0, 25);

const jsonOut = {
  generatedAt,
  commit,
  rustc,
  command: 'cargo check --manifest-path src-tauri/Cargo.toml --lib --bins --message-format=json',
  totalWarnings: total,
  byCrate: Object.fromEntries(crateRows),
  byCode: Object.fromEntries(codeRows),
  topFiles: topFiles.map(([file, count]) => ({ file, count })),
};

fs.writeFileSync(path.join(OUT_DIR, 'rust-warnings-baseline.json'), JSON.stringify(jsonOut, null, 2) + '\n');

const md = [
  '# Rust 编译警告分类基线',
  '',
  `- 生成时间：\`${generatedAt}\``,
  `- Git Commit：\`${commit}\``,
  `- Rust 工具链：\`${rustc}\``,
  '- 采集命令：`node scripts/baselines/collect_rust_warnings.cjs`（内部运行 `cargo check --manifest-path src-tauri/Cargo.toml --lib --bins --message-format=json`）',
  `- 去重后警告总数：**${total}**`,
  '',
  '## 按 Crate 统计',
  '',
  '| Crate | 警告数 | 占比 |',
  '|---|---:|---:|',
  ...crateRows.map(([k, v]) => `| \`${k}\` | ${v} | ${((v / (total || 1)) * 100).toFixed(1)}% |`),
  '',
  '## 按 Lint 类别统计',
  '',
  '| Lint / Code | 警告数 | 占比 |',
  '|---|---:|---:|',
  ...codeRows.map(([k, v]) => `| \`${k}\` | ${v} | ${((v / (total || 1)) * 100).toFixed(1)}% |`),
  '',
  '## Top 25 警告文件',
  '',
  '| 文件 | 警告数 |',
  '|---|---:|',
  ...topFiles.map(([f, v]) => `| \`${f}\` | ${v} |`),
  '',
  '## 治理原则（留待 P5/P6）',
  '',
  '- 本阶段仅建立只读基线，不批量清理历史警告，避免与 P0 可靠性修改混提交。',
  '- `dead_code` / `unused_imports` 需结合实际 `generate_handler![]` 注册与跨平台 `#[cfg(...)]` 条件编译核查，不可盲删。',
  '- `unused_dependencies`（Manifest 级警告）需先核查 feature / test / CLI / release 脚本依赖。',
  '',
].join('\n');

fs.writeFileSync(path.join(OUT_DIR, 'rust-warnings-baseline.md'), md);
console.log(`Wrote rust-warnings-baseline.{md,json} (${total} warnings)`);
