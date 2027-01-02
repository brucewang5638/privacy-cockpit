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

const files = [
  ...walk(path.join(ROOT, 'src'), ['.ts', '.tsx']).filter((f) => !f.includes('.test.')),
  ...walk(path.join(ROOT, 'src-tauri', 'src'), ['.rs']),
];

const timerSites = [];
const residualUpstreamRefs = [];
const keyNetworkFiles = [];

const NETWORK_FILES = [
  'src/App.tsx',
  'src/hooks/useAutoWarmupMonitor.ts',
  'src/services/remoteConfigService.ts',
  'src/services/sponsorService.ts',
  'src/stores/shell/useRemoteConfigStore.ts',
  'src/stores/shell/useSponsorStore.ts',
  'src/stores/shell/useTopRightAdStore.ts',
  'src/pages/FloatingCardWindow.tsx',
  'src/pages/useCodexAccountsBaseController.tsx',
  'src-tauri/src/modules/remote_config.rs',
  'src-tauri/src/commands/privacy_shield.rs',
];

for (const file of files) {
  const rel = path.relative(ROOT, file).replace(/\\/g, '/');
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/\bsetInterval\s*\(/.test(line) && rel.startsWith('src/')) {
      timerSites.push(`${rel}:${i + 1}: ${line.trim().slice(0, 120)}`);
    }
    if (
      rel.startsWith('src/') &&
      !rel.includes('Store.ts') &&
      !rel.includes('Service.ts') &&
      /\b(useRemoteConfigStore|useSponsorStore|useTopRightAdStore)\b/.test(line)
    ) {
      residualUpstreamRefs.push(`${rel}:${i + 1}: ${line.trim().slice(0, 120)}`);
    }
  }
}

for (const rel of NETWORK_FILES) {
  const full = path.join(ROOT, rel);
  if (!fs.existsSync(full)) continue;
  const text = fs.readFileSync(full, 'utf8');
  const urls = [...new Set((text.match(/https?:\/\/[a-zA-Z0-9._~:/?#[\]@!$&'()*+,;=-]+/g) || []))];
  keyNetworkFiles.push({ file: rel, urlCount: urls.length, urls: urls.slice(0, 12) });
}

const scenarioTable = [
  {
    scenario: '启动 (Startup)',
    requests: [
      '自动更新检查（Tauri updater / GitHub Releases，受更新提醒偏好控制）',
      '【已于 P0-a 移除】`App.tsx` 启动时的 `fetchTopRightAdState()` / `fetchSponsorModuleState()` / `fetchRemoteConfigState(true)`',
      '本机状态只读读取（账号列表、本机设备编号档案、隐私配置检查 — 无外网请求）',
    ],
    status: '静态审计完成；需桌面端抓包复核',
  },
  {
    scenario: '空闲 (Idle)',
    requests: [
      '自动预热监控（`useAutoWarmupMonitor.ts`）：仅在用户显式开启「自动预热」开关且检测到周期重置时发送短请求',
      '【已于 P0-a 移除】`App.tsx` 每 10 分钟 `setInterval` 轮询广告/赞助状态及每小时远端配置刷新',
      '注意：若打开已废弃的旧悬浮窗 `FloatingCardWindow.tsx`，其内部仍残留 `fetchRemoteConfigState` 调用（留待 P3 下线）',
    ],
    status: '静态审计完成；需空闲抓包复核',
  },
  {
    scenario: '切号 (Account Switch)',
    requests: [
      '切换目标平台账号并写入本机认证/配置；Codex 切号后回读本机 OAuth 身份确认',
      '若开启设备编号联动：仅读写本机文件并复核 `LocalConfigStatus`（纯本地，无外网请求）',
    ],
    status: '静态审计完成；需真实客户端切号验证',
  },
  {
    scenario: '额度刷新 (Quota Refresh)',
    requests: [
      '仅用户主动点击刷新（或显式预热/单号刷新）时请求对应官方/本地 CLI 接口（Codex / Claude / Antigravity 等）',
      'Antigravity 默认不走高风险 Token 直查（已移除 UI 入口并禁用 `direct_quota`）',
    ],
    status: '静态审计完成；需逐平台实测',
  },
  {
    scenario: '隐私诊断 (Privacy Diagnostics)',
    requests: [
      '默认本地只读检查（Hook 健康、文件规则、MCP 配置、设备编号核对）不发送外网流量',
      '仅在用户主动触发「测出口 IP / DNS 检测」时访问外部探测地址（如 `ipify` / `ifconfig.me` / DoH）',
    ],
    status: '静态审计完成；需逐项确认触发提示',
  },
];

const removalImpactAudit = [
  { item: '自动更新 (Auto Updater)', impact: '无影响', evidence: '`src/App.tsx:2399` 已直接使用本地 `openAutomaticUpdatePrompt(update.version, \"popup\")`，不依赖 `remoteConfig.updatePromptMode`。' },
  { item: '缓存线路加载 (Cached Relay Routes)', impact: '无主动加载', evidence: '`App.tsx` 移除了 `fetchRemoteConfigState`，不再启动时触发 `remote_config_cached_routes` / `sponsor-routes-updated`；用户现有本地代理/自定义供应商配置不受影响。' },
  { item: 'Codex OAuth App Version', impact: '使用安全默认值', evidence: '`src-tauri/src/modules/remote_config.rs` 仍保留 `DEFAULT_CODEX_OAUTH_APP_VERSION = \"26.820.60940\"` 与本地缓存回退；`SettingsCodexPlatformPanel.tsx` / `QuickSettingsPopover.tsx` 仅只读 store 默认值。' },
  { item: '账号刷新 (Account Refresh)', impact: '无影响', evidence: '不再因 `sponsor-routes-updated` 事件在后台额外触发 `codex/claude fetchAccounts()`；手动刷新与切号刷新链路完整保留。' },
  { item: '残留旧页面引用（留待 P3）', impact: '需知情', evidence: '其他旧页面仍静态引用了这三个 store（详见下方清单），且 Rust `remote_config.rs` 已断开上游 feed。' },
];

const jsonOut = {
  generatedAt,
  commit,
  frontendIntervalSiteCount: timerSites.length,
  timerSitesSample: timerSites.slice(0, 40),
  residualUpstreamRefs,
  keyNetworkFiles,
  scenarioTable,
  removalImpactAudit,
};

fs.writeFileSync(path.join(OUT_DIR, 'network-requests-baseline.json'), JSON.stringify(jsonOut, null, 2) + '\n');

const md = [
  '# 实际网络请求与定时器审计基线',
  '',
  `- 生成时间：\`${generatedAt}\``,
  `- Git Commit：\`${commit}\``,
  '- 采集命令：`node scripts/baselines/audit_network_endpoints.cjs`',
  '- 说明：本文档为**静态源码审计基线**，不等同于真实桌面端运行时抓包验证。',
  '',
  '## 一、P0-a 移除 `App.tsx` 广告/赞助/远端配置启动调用的影响核查',
  '',
  '| 影响域 | 结论 | 源码依据 |',
  '|---|---|---|',
  ...removalImpactAudit.map((r) => `| ${r.item} | **${r.impact}** | ${r.evidence} |`),
  '',
  '## 二、按用户场景梳理的网络行为',
  '',
  ...scenarioTable.flatMap((s) => [
    `### ${s.scenario}`,
    '',
    `- 验证状态：${s.status}`,
    ...s.requests.map((x) => `- ${x}`),
    '',
  ]),
  `## 三、仍残留引用旧 store 的源码位置（共 ${residualUpstreamRefs.length} 处，留待 P3 审计清理）`,
  '',
  ...residualUpstreamRefs.map((l) => `- \`${l}\``),
  '',
  `## 四、前端 \`setInterval\` 定时任务总览（共 ${timerSites.length} 处，展示前 40 处）`,
  '',
  ...timerSites.slice(0, 40).map((l) => `- \`${l}\``),
  '',
  '## 五、重点文件内的外网 URL 静态扫描',
  '',
  '| 文件 | URL 数 | 示例（最多 5 条） |',
  '|---|---:|---|',
  ...keyNetworkFiles.map((k) => `| \`${k.file}\` | ${k.urlCount} | ${k.urls.slice(0, 5).map((u) => `\`${u}\``).join(', ') || '无'} |`),
  '',
  '## 六、待真机补验项',
  '',
  '- 在 Windows 桌面端开启系统代理/抓包工具，实测冷启动后 0–15 分钟空闲期间的真实出站域名清单。',
  '- 验证「自动预热」关闭状态下零后台模型请求。',
  '- 验证隐私页「本地只读检查」期间零外部 IP/DNS 探测请求。',
  '',
].join('\n');

fs.writeFileSync(path.join(OUT_DIR, 'network-requests-baseline.md'), md);
console.log(`Wrote network-requests-baseline.{md,json} (${timerSites.length} intervals, ${residualUpstreamRefs.length} residual refs)`);
