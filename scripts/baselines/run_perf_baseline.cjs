'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const OUT_DIR = path.join(ROOT, 'docs', 'baselines');
fs.mkdirSync(OUT_DIR, { recursive: true });

function sh(cmd) {
  return execSync(cmd, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

function timed(label, fn) {
  const start = performance.now();
  const result = fn();
  const ms = performance.now() - start;
  console.log(`[perf] ${label}: ${ms.toFixed(1)} ms`);
  return { ms, result };
}

const commit = sh('git rev-parse --short HEAD').trim();
const generatedAt = new Date().toISOString();
const nodeVersion = process.version;
const rustc = sh('rustc --version').trim();
const env = {
  platform: `${os.platform()} ${os.release()} (${os.arch()})`,
  cpus: os.cpus().length,
  cpuModel: os.cpus()[0]?.model || 'unknown',
  totalMemGB: Number((os.totalmem() / 1024 ** 3).toFixed(1)),
  nodeVersion,
  rustc,
};

// 1. TypeScript extendedDiagnostics
const tscRun = timed('tsc --noEmit --extendedDiagnostics', () =>
  sh('npx tsc --noEmit --extendedDiagnostics'),
);
const tscStats = {};
for (const line of tscRun.result.split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Za-z ]+):\s+([0-9.]+s?|[0-9]+K?)\s*$/);
  if (m) tscStats[m[1].trim()] = m[2].trim();
}

// 2. Vite production build asset sizes (avoid re-running tsc after extendedDiagnostics)
const buildRun = timed('npx vite build', () => sh('npx vite build'));
const assetsDir = path.join(ROOT, 'dist', 'assets');
let cssBytes = 0;
let jsBytes = 0;
let cssFiles = 0;
let jsFiles = 0;
let largestCss = { file: '', bytes: 0 };
let largestJs = { file: '', bytes: 0 };
if (fs.existsSync(assetsDir)) {
  for (const name of fs.readdirSync(assetsDir)) {
    const size = fs.statSync(path.join(assetsDir, name)).size;
    if (name.endsWith('.css')) {
      cssBytes += size;
      cssFiles++;
      if (size > largestCss.bytes) largestCss = { file: name, bytes: size };
    } else if (name.endsWith('.js')) {
      jsBytes += size;
      jsFiles++;
      if (size > largestJs.bytes) largestJs = { file: name, bytes: size };
    }
  }
}

// 3. Synthetic JS benchmarks (10,000 sessions grouping/search + 1,000 accounts sort)
const sessions10k = Array.from({ length: 10_000 }, (_, i) => ({
  id: `sess-${i}`,
  cwd: `C:\\Projects\\repo-${i % 80}`,
  title: `调试隐私防护与账号切换流程 #${i} (${i % 5 === 0 ? 'codex' : 'claude'})`,
  updatedAt: 1_700_000_000 + i * 17,
  bytes: (i % 50) * 1024 * 128,
}));
const sessionGroupBench = timed('10,000 sessions group by cwd', () => {
  const map = new Map();
  for (const s of sessions10k) {
    let arr = map.get(s.cwd);
    if (!arr) { arr = []; map.set(s.cwd, arr); }
    arr.push(s);
  }
  return map.size;
});
const sessionSearchBench = timed('10,000 sessions title+cwd search', () => {
  const q = 'codex';
  return sessions10k.filter((s) => s.title.toLowerCase().includes(q) || s.cwd.toLowerCase().includes(q)).length;
});

const accounts1k = Array.from({ length: 1_000 }, (_, i) => ({
  id: `acc-${i}`,
  active: i === 42,
  quotaPercent: (i * 37) % 101,
  tierRank: i % 5,
  resetAt: 1_760_000_000 + (i % 100) * 600,
  label: `user-${i}@example.test`,
}));
const accountSortBench = timed('1,000 accounts multi-key sort', () => {
  return [...accounts1k].sort((a, b) =>
    Number(b.active) - Number(a.active) ||
    b.quotaPercent - a.quotaPercent ||
    b.tierRank - a.tierRank ||
    a.resetAt - b.resetAt ||
    a.label.localeCompare(b.label),
  ).length;
});

const jsonOut = {
  generatedAt,
  commit,
  env,
  typecheck: {
    wallMs: Number(tscRun.ms.toFixed(1)),
    diagnostics: tscStats,
  },
  viteBuild: {
    wallMs: Number(buildRun.ms.toFixed(1)),
    cssFiles,
    cssBytes,
    largestCss,
    jsFiles,
    jsBytes,
    largestJs,
  },
  syntheticBenchmarks: {
    sessionCount: 10_000,
    sessionGroupMs: Number(sessionGroupBench.ms.toFixed(2)),
    sessionGroups: sessionGroupBench.result,
    sessionSearchMs: Number(sessionSearchBench.ms.toFixed(2)),
    sessionSearchHits: sessionSearchBench.result,
    accountCount: 1_000,
    accountSortMs: Number(accountSortBench.ms.toFixed(2)),
  },
};

fs.writeFileSync(path.join(OUT_DIR, 'performance-baseline.json'), JSON.stringify(jsonOut, null, 2) + '\n');

const kb = (b) => `${(b / 1024).toFixed(1)} KB`;
const mb = (b) => `${(b / 1024 / 1024).toFixed(2)} MB`;

const md = [
  '# 构建与运行性能基线',
  '',
  `- 生成时间：\`${generatedAt}\``,
  `- Git Commit：\`${commit}\``,
  '- 采集命令：`node scripts/baselines/run_perf_baseline.cjs`',
  '',
  '## 一、测试环境',
  '',
  `- 系统：\`${env.platform}\``,
  `- CPU：\`${env.cpuModel}\`（${env.cpus} 核）`,
  `- 内存：\`${env.totalMemGB} GB\``,
  `- Node / Rust：\`${env.nodeVersion}\` / \`${env.rustc}\``,
  '',
  '## 二、TypeScript 类型检查诊断（`tsc --noEmit --extendedDiagnostics`）',
  '',
  `- 墙钟总耗时：**${(tscRun.ms / 1000).toFixed(2)} s**`,
  ...Object.entries(tscStats).map(([k, v]) => `- ${k}：\`${v}\``),
  '',
  '## 三、Vite 生产构建产物（`dist/assets/`）',
  '',
  `- 构建总耗时：**${(buildRun.ms / 1000).toFixed(2)} s**`,
  `- CSS 汇总：${cssFiles} 个文件，共 **${mb(cssBytes)}**（${cssBytes.toLocaleString()} bytes）；最大 \`${largestCss.file}\`（${kb(largestCss.bytes)}）`,
  `- JS 汇总：${jsFiles} 个文件，共 **${mb(jsBytes)}**（${jsBytes.toLocaleString()} bytes）；最大 \`${largestJs.file}\`（${kb(largestJs.bytes)}）`,
  '',
  '## 四、大规模数据纯 JS 合成基准（防算法退化基线）',
  '',
  '| 基准项 | 数据规模 | 耗时 | 结果 |',
  '|---|---|---:|---|',
  `| 会话按项目目录分组 | 10,000 条 | ${sessionGroupBench.ms.toFixed(2)} ms | ${sessionGroupBench.result} 个目录 |`,
  `| 会话标题与路径检索 | 10,000 条 | ${sessionSearchBench.ms.toFixed(2)} ms | 命中 ${sessionSearchBench.result} 条 |`,
  `| 账号智能多键排序 | 1,000 个 | ${accountSortBench.ms.toFixed(2)} ms | ${accountSortBench.result} 个已排序 |`,
  '',
  '## 五、待桌面端真机采集的运行期指标（尚未实测）',
  '',
  '| 指标 | 当前状态 | 建议采集方式 |',
  '|---|---|---|',
  '| 冷启动首屏可操作时间（TTFI） | 未实测 | 启动 Release 构建并记录窗口呈现到首个可点击状态耗时 |',
  '| 真实 15GB 上下文目录切号耗时与磁盘 IO | 未实测 | 在真实大上下文目录执行切号，记录前后文件复制量（目标零复制） |',
  '| 使用画像 JSONL 索引扫描（`profiling_index_m1`） | 未实测 | 单独运行 `cargo test --manifest-path src-tauri/Cargo.toml --test profiling_index_m1` |',
  '| 数据管理 500+ 真实会话首屏渲染与滚动帧率 | 未实测 | DevTools Performance 面板录帧 |',
  '| 松松待机空闲 CPU / 内存占用 | 未实测 | 任务管理器/Performance Monitor 静置 10 分钟采样 |',
  '',
].join('\n');

fs.writeFileSync(path.join(OUT_DIR, 'performance-baseline.md'), md);
console.log('Wrote performance-baseline.{md,json}');
