# 构建与运行性能基线

- 生成时间：`2026-12-30T13:32:48.153Z`
- Git Commit：`88a7f81`（采集于提交前的 `943175e` 等价工作树，代码内容一致）
- 采集命令：`node scripts/baselines/run_perf_baseline.cjs`

## 一、测试环境

- 系统：`win32 10.0.19045 (x64)`
- CPU：`Intel(R) Xeon(R) CPU E5-2696 v2 @ 2.50GHz`（24 核）
- 内存：`31.9 GB`
- Node / Rust：`v24.18.0` / `rustc 1.101.0 (4fe83d837 2026-12-22)`

## 二、TypeScript 类型检查诊断（`tsc --noEmit --extendedDiagnostics`）

- 墙钟总耗时：**178.66 s**
- Files：`2049`
- Lines of Library：`40630`
- Lines of Definitions：`179646`
- Lines of TypeScript：`365542`
- Lines of JavaScript：`0`
- Lines of JSON：`42547`
- Lines of Other：`0`
- Identifiers：`948598`
- Symbols：`2199637`
- Types：`593768`
- Instantiations：`1820882`
- Memory used：`1915836K`
- Assignability cache size：`361671`
- Identity cache size：`64781`
- Subtype cache size：`17603`
- Strict subtype cache size：`17859`
- Parse time：`5.69s`
- ResolveModule time：`1.30s`
- ResolveTypeReference time：`0.03s`
- ResolveLibrary time：`0.03s`
- Program time：`8.41s`
- Bind time：`2.49s`
- Check time：`162.77s`
- printTime time：`0.00s`
- Emit time：`0.00s`
- Total time：`173.66s`

## 三、Vite 生产构建产物（`dist/assets/`）

- 构建总耗时：**203.91 s**
- CSS 汇总：14 个文件，共 **1.12 MB**（1,170,723 bytes）；最大 `App-C-rv6FtO.css`（994.0 KB）
- JS 汇总：31 个文件，共 **3.85 MB**（4,033,182 bytes）；最大 `i18n-core-DlG4-_NG.js`（1064.3 KB）

## 四、大规模数据纯 JS 合成基准（防算法退化基线）

| 基准项 | 数据规模 | 耗时 | 结果 |
|---|---|---:|---|
| 会话按项目目录分组 | 10,000 条 | 8.04 ms | 80 个目录 |
| 会话标题与路径检索 | 10,000 条 | 12.04 ms | 命中 2000 条 |
| 账号智能多键排序 | 1,000 个 | 1.47 ms | 1000 个已排序 |

## 五、待桌面端真机采集的运行期指标（尚未实测）

| 指标 | 当前状态 | 建议采集方式 |
|---|---|---|
| 冷启动首屏可操作时间（TTFI） | 未实测 | 启动 Release 构建并记录窗口呈现到首个可点击状态耗时 |
| 真实 15GB 上下文目录切号耗时与磁盘 IO | 未实测 | 在真实大上下文目录执行切号，记录前后文件复制量（目标零复制） |
| 使用画像 JSONL 索引扫描（`profiling_index_m1`） | 本地集成测试已通过（28 passed / 0 failed / 2 ignored，执行耗时 **0.75s**）；**`bench_real_local_dirs` 真实目录基准已通过**（详见第六节） | 仅 `audit_30_real_sessions_ground_truth` 仍为 `#[ignore]` 待人工核对 |
| 数据管理 500+ 真实会话首屏渲染与滚动帧率 | 未实测 | DevTools Performance 面板录帧 |
| 松松待机空闲 CPU / 内存占用 | 未实测 | 任务管理器/Performance Monitor 静置 10 分钟采样 |

## 六、真实本机目录索引基准（`bench_real_local_dirs`，2026-12-30 实测）

- 执行命令：`cargo test --manifest-path src-tauri/Cargo.toml --test profiling_index_m1 bench_real_local_dirs -- --ignored --exact --nocapture`
- 结果：`1 passed / 0 failed`（总耗时 **424.53s**，unoptimized debug 构建；隔离临时目录 SQLite，未触碰生产库）
- 发现文件：共 **639 个**（约 **7,801.1 MB**；`agy workspace map` 140 条）
  - `codex`：465 个文件（7,342.8 MB），覆盖 `465/466`（failed=0）
  - `claude_manager`：23 个文件（316.1 MB），覆盖 `23/23`（failed=0）
  - `antigravity`：151 个文件（142.2 MB），覆盖 `151/151`（failed=0）
- 索引阶段耗时与资源：
  - 首批 5 文件 + 查询：**1.67s**（sessions=5, tokens=318,858,206）
  - 7 天热窗口（51 文件）：**16.79s**
  - 全量冷索引（639 文件）：**341.66s**（parsed=639, errors=0）
  - 峰值 RSS：**35.0 MB**；CPU 快照：94.4%
  - 热重同步（Warm re-sync）：**183.03ms**（unmapped agy fallback checks=11, summary DB reopened=0）
  - SQLite 体积：checkpoint 前 `10.56 MB`（main `6.34 MB` + wal `4.19 MB` + shm `0.03 MB`），checkpoint 后 **`6.51 MB`**（main `6.48 MB` + wal `0.00 MB` + shm `0.03 MB`）
- 查询延迟（每组 100 次迭代）：

| 范围 | P50 | P95 | P99 | Max | 命中会话 / Tokens |
|---|---:|---:|---:|---:|---|
| `all` · 7d | 109.58 ms | 135.22 ms | 163.14 ms | 201.03 ms | 38 / 1,489,433,661 |
| `all` · 30d | 103.64 ms | 169.92 ms | 190.97 ms | 192.63 ms | 296 / 6,481,693,867 |
| `all` · 90d | 142.94 ms | 153.29 ms | 160.50 ms | 164.72 ms | 489 / 15,243,813,110 |
| `codex` · 7d | 19.12 ms | 22.96 ms | 27.44 ms | 28.54 ms | 11 / 283,346,128 |
| `codex` · 30d | 36.45 ms | 41.98 ms | 45.59 ms | 53.90 ms | 156 / 2,244,167,648 |
| `codex` · 90d | 68.87 ms | 75.41 ms | 79.42 ms | 81.34 ms | 332 / 8,957,351,842 |
| `claude_manager` · 7d | 6.77 ms | 8.26 ms | 9.50 ms | 10.05 ms | `None`（窗口内无新会话） |
| `claude_manager` · 30d | 8.07 ms | 9.10 ms | 12.09 ms | 12.67 ms | `None`（窗口内无新会话） |
| `claude_manager` · 90d | 16.34 ms | 23.27 ms | 25.04 ms | 25.54 ms | 6 / 1,320,695,672 |
| `antigravity` · 7d | 26.44 ms | 32.18 ms | 35.47 ms | 39.52 ms | 27 / 1,206,087,533 |
| `antigravity` · 30d | 50.85 ms | 56.33 ms | 60.58 ms | 62.33 ms | 140 / 4,237,526,219 |
| `antigravity` · 90d | 53.86 ms | 59.76 ms | 66.45 ms | 70.25 ms | 151 / 4,965,765,596 |

- 并发 WAL 读写（`all`, 90d, 60 iters）：P50 **241.29ms** / P95 **252.60ms** / Max **271.99ms**
