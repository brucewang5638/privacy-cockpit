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
| 使用画像 JSONL 索引扫描（`profiling_index_m1`） | 本地集成测试已通过（28 passed / 0 failed / 2 ignored，执行耗时 **0.75s**；编译含文件锁等待 14m48s） | 2 个真实本机目录/30 会话基准用例（`audit_30_real_sessions_ground_truth`、`bench_real_local_dirs`）为 `#[ignore]`，待真机数据采样 |
| 数据管理 500+ 真实会话首屏渲染与滚动帧率 | 未实测 | DevTools Performance 面板录帧 |
| 松松待机空闲 CPU / 内存占用 | 未实测 | 任务管理器/Performance Monitor 静置 10 分钟采样 |
