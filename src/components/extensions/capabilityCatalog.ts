import type { Kind } from '../client-extensions/matrix';

export type CapabilityCategoryId =
  | 'dev'
  | 'review_test'
  | 'docs_office'
  | 'data'
  | 'web_auto'
  | 'design_media'
  | '3d_game'
  | 'project'
  | 'ops'
  | 'other';

export interface CapabilityCategoryMeta {
  id: CapabilityCategoryId;
  label: string;
}

export const CAPABILITY_CATEGORIES: CapabilityCategoryMeta[] = [
  { id: 'dev', label: '编程开发' },
  { id: 'review_test', label: '代码审查与测试' },
  { id: 'docs_office', label: '文档与办公' },
  { id: 'data', label: '数据分析' },
  { id: 'web_auto', label: '网页与自动化' },
  { id: 'design_media', label: '图片与设计' },
  { id: '3d_game', label: '三维与游戏开发' },
  { id: 'project', label: '项目管理' },
  { id: 'ops', label: '系统与运维' },
  { id: 'other', label: '其他' },
];

export const CATEGORY_LABEL_MAP: Record<CapabilityCategoryId, string> =
  Object.fromEntries(CAPABILITY_CATEGORIES.map((c) => [c.id, c.label])) as Record<
    CapabilityCategoryId,
    string
  >;

export interface PurposeSynonymGroup {
  triggers: string[];
  /** Tokens matched ONLY against rawName / displayTitle / zhTitle / tags (never descriptions). */
  titleTokens?: string[];
  /** Tokens matched against titles, tags, and (word-bounded) descriptions. */
  tokens: string[];
  /** Optional secondary skills relevant to the same task (scored below direct matches). */
  relatedIds?: string[];
  /** Suggestion label shown only when direct search hits 0. */
  suggestLabel?: string;
}

export const PURPOSE_SYNONYMS: PurposeSynonymGroup[] = [
  {
    triggers: [
      '审代码',
      '代码审查',
      '审查改动',
      '查改动',
      '看改动',
      '审本地改动',
      'code review',
      'code-review',
    ],
    titleTokens: ['code-review', 'code review', '代码审查', '审代码'],
    tokens: ['code-review', 'code review', '代码审查', '审代码', 'git diff'],
    suggestLabel: '审代码',
  },
  {
    triggers: [
      '查 pr',
      '查pr',
      '看 pr',
      '看pr',
      '查看 pr',
      '查看pr',
      '拉取请求',
      'pull request',
      '查看 pull request',
      'pr',
    ],
    // Match `github`/`gitlab` ONLY in title/tags so skill-installer's description
    // ("from a GitHub repo path") never leaks into `查 PR`!
    titleTokens: ['github', 'gitlab'],
    tokens: ['pull request', 'pull-request', 'pr', '拉取请求'],
    relatedIds: ['code-review'],
    suggestLabel: '查 PR',
  },
  {
    triggers: [
      '安装技能',
      '装技能',
      '从 github 安装技能',
      '从github安装技能',
      'github 安装技能',
      '下载技能',
      '获取技能',
    ],
    titleTokens: ['skill-installer', 'find-skills'],
    tokens: ['install', 'skill-installer', '安装技能'],
    suggestLabel: '安装技能',
  },
  {
    triggers: ['查文档', '看文档', '写文档', '技术文档', '文档'],
    tokens: ['docs', 'context7', 'documentation', 'readme', 'markdown', '文档'],
    suggestLabel: '文档',
  },
  {
    triggers: ['写测试', '测试', '自动化测试', '单测', 'e2e'],
    tokens: ['tdd', 'test', 'playwright', 'vitest', 'jest', 'qa', '测试'],
    suggestLabel: '测试',
  },
  {
    triggers: ['做三维', '三维', '建模', '3d', '游戏', 'blender', 'unity'],
    tokens: ['blender', 'unity', 'cocos', '3d', 'mesh', 'shader', 'animation', 'archviz', '建模', '三维', '游戏'],
    suggestLabel: '三维',
  },
  {
    triggers: ['处理表格', '表格', '办公', 'ppt', 'word', 'excel', 'pdf', '看板'],
    tokens: ['office', 'officecli', 'xlsx', 'docx', 'pptx', 'spreadsheet', 'pdf', 'dashboard', '表格', '幻灯片'],
    suggestLabel: '表格',
  },
  {
    triggers: ['交接', '换工具', '续聊', '切换会话', '接手'],
    tokens: ['handoff', 'claude-handoff', 'session', 'resume', '交接'],
    suggestLabel: '交接',
  },
  {
    triggers: ['调试', '排错', '修 bug', '故障', '报错', '性能', '内存'],
    tokens: ['debug', 'diagnos', 'bug', 'memory', 'devtools', 'trace', 'lcp', 'cookie', 'a11y', '调试', '排错'],
    suggestLabel: '调试',
  },
  {
    triggers: ['数据库', 'sql', '查询表', '建模表'],
    tokens: ['sql', 'postgres', 'sqlite', 'mysql', 'supabase', 'db', '数据库'],
    suggestLabel: '数据库',
  },
  {
    triggers: ['网页', '浏览器', '自动化', '抓取', '无障碍'],
    tokens: ['browser', 'playwright', 'chrome', 'devtools', 'puppeteer', 'a11y', '网页', '浏览器'],
    suggestLabel: '浏览器',
  },
  {
    triggers: ['版本控制', 'git', '冲突', '提交', '分支'],
    tokens: ['git', 'gitkraken', 'merge', 'commit', 'guardrail', '冲突', '分支'],
    suggestLabel: 'git',
  },
  {
    triggers: ['设计', '界面', 'ui', '原型', '图标'],
    tokens: ['design', 'ui', 'figma', 'prototype', 'mobbin', 'redesign', 'theme', '原型', '界面'],
    suggestLabel: '设计',
  },
];

export interface CuratedCapabilityEntry {
  zhTitle: string;
  summary: string;
  categories: CapabilityCategoryId[];
  tags: string[];
  whenToUse: string[];
  requiredInputs: string[];
  samplePrompt: string;
  expectedOutput: string;
  localOnlyNote?: string;
  verificationSteps?: string[];
}

export const CURATED_CAPABILITIES: Record<string, CuratedCapabilityEntry> = {
  'code-review': {
    zhTitle: '代码审查',
    summary: '按检查清单审查本地改动，列出风险和缺少的测试',
    categories: ['review_test', 'dev'],
    tags: ['审代码', '代码审查', '审查改动', '风险检查'],
    whenToUse: ['提交代码之前', '合并分支之前', '接手其他人编写的改动时'],
    requiredInputs: ['当前项目的本地代码改动（git diff 或未提交修改）', '可选：本次改动要满足的规范或需求文档'],
    samplePrompt:
      '请按代码审查清单检查当前未提交的改动，按风险排序，列出文件、原因和建议补充的测试。只给建议，不修改文件。',
    expectedOutput: '按风险排序的问题清单，包含涉及文件、问题原因、修改建议以及缺失的测试点。',
    localOnlyNote: '本地改动可直接交给 AI 审阅，无需额外接入 GitHub；只有需要读取远程 PR 时才需要 GitHub 服务。',
  },
  github: {
    zhTitle: 'GitHub 仓库与 PR',
    summary: '从 GitHub 读取仓库、Issue 与指定 PR 的改动（需另行授权）',
    categories: ['review_test', 'project', 'dev'],
    tags: ['查 PR', '看 PR', 'GitHub', '拉取请求', 'Issue'],
    whenToUse: ['需要查看远程 Pull Request 的具体改动', '检索仓库 Issue 或讨论上下文'],
    requiredInputs: ['GitHub 访问授权（Token 或对应工具授权）', '目标仓库与 PR / Issue 编号'],
    samplePrompt:
      '请查看我指定的 PR，列出行为变化、潜在回归和缺少的测试。先不要发布评论。',
    expectedOutput: 'PR 变更摘要、潜在回归风险点与建议补充的测试清单（默认只读，不代发评论）。',
    verificationSteps: [
      '确认目标 AI 工具已完成 GitHub 访问授权（Token 或账号登录）。',
      '重载或重启目标 AI 工具，确认已识别 GitHub 服务后再试下方只读请求。',
    ],
  },
  'github-mcp': {
    zhTitle: 'GitHub 仓库与 PR',
    summary: '从 GitHub 读取仓库、Issue 与指定 PR 的改动（需另行授权）',
    categories: ['review_test', 'project', 'dev'],
    tags: ['查 PR', '看 PR', 'GitHub', '拉取请求', 'Issue'],
    whenToUse: ['需要查看远程 Pull Request 的具体改动', '检索仓库 Issue 或讨论上下文'],
    requiredInputs: ['GitHub 访问授权（Token 或对应工具授权）', '目标仓库与 PR / Issue 编号'],
    samplePrompt:
      '请查看我指定的 PR，列出行为变化、潜在回归和缺少的测试。先不要发布评论。',
    expectedOutput: 'PR 变更摘要、潜在回归风险点与建议补充的测试清单（默认只读，不代发评论）。',
    verificationSteps: [
      '确认目标 AI 工具已完成 GitHub 访问授权（Token 或账号登录）。',
      '重载或重启目标 AI 工具，确认已识别 GitHub 服务后再试下方只读请求。',
    ],
  },
  'claude-handoff': {
    zhTitle: '会话交接',
    summary: '把当前对话进展整理成摘要，交给另一个 AI 接着做',
    categories: ['project', 'dev'],
    tags: ['交接', '换工具', '续聊', '总结上下文'],
    whenToUse: ['当前对话过长需要开启新会话', '想把正在做的任务切到另一个 AI 工具继续'],
    requiredInputs: ['当前正在进行的对话上下文'],
    samplePrompt: '请整理当前任务目标、已完成改动、未解决的问题和下一步计划，生成一份可直接交给新会话继续工作的交接说明。',
    expectedOutput: '结构化交接文档，新会话读取后可立刻接着推进。',
  },
  tdd: {
    zhTitle: '测试驱动开发',
    summary: '先写失败测试再实现功能，保证改动可验证',
    categories: ['review_test', 'dev'],
    tags: ['写测试', 'TDD', '单元测试', '重构'],
    whenToUse: ['开发新功能或修复有明确复现条件的 Bug', '想避免改代码引入回归'],
    requiredInputs: ['要实现的行为或要修复的缺陷描述', '目标模块或现有测试文件位置'],
    samplePrompt: '请按红-绿-重构流程为当前功能先编写一个能验证目标行为的测试，确认测试失败后再给出最小实现。',
    expectedOutput: '可运行的测试用例、最小化实现代码和验证结果。',
  },
  'diagnosing-bugs': {
    zhTitle: '故障排查与定位',
    summary: '按证据循环定位报错、崩溃或性能回归的根因',
    categories: ['dev', 'ops'],
    tags: ['调试', '排错', '修 bug', '故障定位'],
    whenToUse: ['遇到难以复现的报错或异常行为', '界面或接口突然变慢、测试间歇性失败'],
    requiredInputs: ['报错信息、日志片段或复现步骤', '预期行为与实际行为'],
    samplePrompt: '请不要直接猜原因，先列出最可能的假设并给出最小验证步骤，帮我一步步定位这个报错的根因。',
    expectedOutput: '假设清单、排查步骤、证据结论和修复建议。',
  },
  'resolving-merge-conflicts': {
    zhTitle: 'Git 合并冲突处理',
    summary: '逐个分析合并或变基冲突并给出安全保留方案',
    categories: ['dev', 'ops'],
    tags: ['git', '冲突', '合并', 'rebase'],
    whenToUse: ['git merge 或 git rebase 遇到冲突文件', '不确定两边改动该如何取舍'],
    requiredInputs: ['当前存在冲突的 Git 仓库状态'],
    samplePrompt: '请逐一查看当前 Git 冲突文件，说明双方改动意图并提出合并方案，确认后再写入。',
    expectedOutput: '逐文件冲突说明、建议合并结果和验证步骤。',
  },
  officecli: {
    zhTitle: 'Office 文档与表格处理',
    summary: '创建、检查、校对和修改 Word、Excel 与 PPT 文件',
    categories: ['docs_office', 'data'],
    tags: ['处理表格', '办公', 'Word', 'Excel', 'PPT', '文档'],
    whenToUse: ['需要批量检查或修改 docx / xlsx / pptx', '需要生成带格式和图表的办公文档'],
    requiredInputs: ['目标 Office 文件路径或要生成的内容要点'],
    samplePrompt: '请检查指定表格文件的格式、公式和汇总结果，列出发现的问题并说明修改建议。先不要覆盖原文件。',
    expectedOutput: '问题清单或处理后的新文档摘要。',
  },
  blender: {
    zhTitle: 'Blender 三维连接',
    summary: '让 AI 直接操作本机打开的 Blender 场景与建模流程',
    categories: ['3d_game', 'design_media'],
    tags: ['做三维', '三维', '建模', '3D', 'Blender'],
    whenToUse: ['想在 Blender 中批量创建、调整物体、材质或灯光', '需要 AI 读取当前场景结构给建议'],
    requiredInputs: ['本机已安装 uvx 与 Blender，并启用了对应插件'],
    samplePrompt: '请先读取当前 Blender 场景中的物体、材质和灯光列表，说明结构并给出一版优化建议。先不要修改场景。',
    expectedOutput: '当前场景概览及可执行的三维调整建议。',
    verificationSteps: [
      '确认本机已安装 uvx 启动程序，打开 Blender 并启用对应插件。',
      '在目标 AI 工具中查看已加载工具列表，确认看到 Blender 服务后再试下方只读请求。',
    ],
  },
  'unity-mcp': {
    zhTitle: 'Unity 游戏引擎连接',
    summary: '连接本机 Unity 编辑器，查看场景对象、资源与控制台日志',
    categories: ['3d_game', 'dev'],
    tags: ['Unity', '游戏', '三维', '编辑器'],
    whenToUse: ['需要 AI 检查 Unity 场景层级或脚本报错', '辅助自动化场景配置与资源整理'],
    requiredInputs: ['本机 Unity 编辑器正在运行且对应 MCP 插件已启动'],
    samplePrompt: '请先查看当前 Unity 控制台的报错与警告，按原因归类并给出修复建议。先不要改动场景。',
    expectedOutput: '按类别整理的 Unity 日志摘要和排查建议。',
    verificationSteps: [
      '确认本机 Unity 编辑器已打开，且对应 MCP 插件桥接服务已启动。',
      '在目标 AI 工具中确认已加载 Unity 服务，再试下方只读请求。',
    ],
  },
  unity_mcp: {
    zhTitle: 'Unity 游戏引擎连接',
    summary: '连接本机 Unity 编辑器，查看场景对象、资源与控制台日志',
    categories: ['3d_game', 'dev'],
    tags: ['Unity', '游戏', '三维', '编辑器'],
    whenToUse: ['需要 AI 检查 Unity 场景层级或脚本报错', '辅助自动化场景配置与资源整理'],
    requiredInputs: ['本机 Unity 编辑器正在运行且对应 MCP 插件已启动'],
    samplePrompt: '请先查看当前 Unity 控制台的报错与警告，按原因归类并给出修复建议。先不要改动场景。',
    expectedOutput: '按类别整理的 Unity 日志摘要和排查建议。',
    verificationSteps: [
      '确认本机 Unity 编辑器已打开，且对应 MCP 插件桥接服务已启动。',
      '在目标 AI 工具中确认已加载 Unity 服务，再试下方只读请求。',
    ],
  },
  gitkraken: {
    zhTitle: 'GitKraken 仓库工具',
    summary: '通过本机 GitKraken 服务辅助查看分支、提交记录和仓库状态',
    categories: ['dev', 'project'],
    tags: ['git', '分支', '提交', '版本控制'],
    whenToUse: ['想快速回顾最近分支提交或对比改动', '辅助管理 Git 仓库工作流'],
    requiredInputs: ['本机 GitKraken 扩展已安装且仓库可访问'],
    samplePrompt: '请列出当前仓库最近 10 次提交和未提交改动摘要，只做读取分析。',
    expectedOutput: '清晰的提交历史与工作区状态摘要。',
    verificationSteps: [
      '确认本机 GitKraken 命令行或编辑器扩展已安装且可执行。',
      '在目标 AI 工具中确认已加载该服务后，再试下方只读请求。',
    ],
  },
  context7: {
    zhTitle: '最新技术文档查询',
    summary: '按库名检索最新官方 API 与框架文档，减少过时写法',
    categories: ['docs_office', 'dev'],
    tags: ['查文档', '文档', 'API', '技术文档'],
    whenToUse: ['查询 React、Tauri、Rust 等第三方库的最新用法', '不确定某个 API 是否已弃用'],
    requiredInputs: ['库名称以及想确认的具体接口或功能问题'],
    samplePrompt: '请先查询该库最新官方文档，说明推荐写法和常见注意事项，并附上关键参数说明。',
    expectedOutput: '基于最新文档整理的用法说明和示例代码。',
    verificationSteps: [
      '确认目标 AI 工具可以访问文档服务地址（或本机网络允许外联）。',
      '在目标 AI 工具中确认已识别 Context7 服务，再试下方查询请求。',
    ],
  },
  playwright: {
    zhTitle: 'Playwright 网页自动化',
    summary: '驱动浏览器执行打开页面、交互操作与端到端测试',
    categories: ['web_auto', 'review_test'],
    tags: ['网页', '浏览器', '自动化测试', 'E2E'],
    whenToUse: ['需要自动操作网页并验证交互流程', '排查页面渲染或端到端测试问题'],
    requiredInputs: ['目标页面地址（本地服务或允许访问的站点）'],
    samplePrompt: '请打开指定本地页面，检查主流程是否能正常走通，并报告任何控制台错误或异常提示。',
    expectedOutput: '交互验证结果、发现的问题和控制台日志摘要。',
    verificationSteps: [
      '确认本机已安装 Node/npx 与对应浏览器内核。',
      '在目标 AI 工具中确认已加载 Playwright 工具后再试打开只读页面。',
    ],
  },
  'chrome-devtools': {
    zhTitle: 'Chrome 开发者工具',
    summary: '检查网页元素、网络请求、性能指标与无障碍问题',
    categories: ['web_auto', 'review_test', 'ops'],
    tags: ['调试', '网页', '浏览器', '性能', '网络'],
    whenToUse: ['排查前端接口失败、Cookie 或性能慢问题', '做无障碍（a11y）检查'],
    requiredInputs: ['待排查的网页地址或已连接的 Chrome 实例'],
    samplePrompt: '请检查当前页面的控制台报错、失败的网络请求以及首屏加载耗时瓶颈。',
    expectedOutput: '按优先级排序的报错、请求问题与性能优化建议。',
    verificationSteps: [
      '确认本机 Chrome / 调试端口已开启并可连接。',
      '在目标 AI 工具中确认已加载开发者工具服务，再试下方只读检查。',
    ],
  },
  'cocos-creator': {
    zhTitle: 'Cocos Creator 本机连接',
    summary: '通过本机端口连接 Cocos Creator 编辑器辅助游戏开发',
    categories: ['3d_game', 'dev'],
    tags: ['游戏', 'Cocos', '三维'],
    whenToUse: ['需要 AI 读取或协助操作本机 Cocos Creator 项目'],
    requiredInputs: ['本机 Cocos Creator 已开启并监听对应端口'],
    samplePrompt: '请先查看当前 Cocos 项目结构或场景节点，说明主要组件，先不要做破坏性修改。',
    expectedOutput: '项目或场景结构说明与后续修改建议。',
    verificationSteps: [
      '确认本机 Cocos Creator 编辑器已打开并监听对应本机端口。',
      '在目标 AI 工具中确认已加载该服务后再试下方只读请求。',
    ],
  },
  idea: {
    zhTitle: 'IntelliJ IDEA 本机连接',
    summary: '连接本机 IDEA 端口，共享编辑器项目上下文与代码能力',
    categories: ['dev'],
    tags: ['IDE', 'IDEA', '编程开发'],
    whenToUse: ['想让 AI 读取本机 IDEA 当前打开的项目与文件上下文'],
    requiredInputs: ['本机 IDEA 处于打开状态且内置 MCP 端口已监听'],
    samplePrompt: '请先列出当前打开的项目目录与最近编辑的文件，帮我梳理模块关系。',
    expectedOutput: '项目模块与上下文摘要。',
    verificationSteps: [
      '确认 IntelliJ IDEA 已打开项目且内置 MCP 端口已监听。',
      '在目标 AI 工具中确认已加载该服务后再试下方只读请求。',
    ],
  },
  node_repl: {
    zhTitle: '本机 Node 运行环境',
    summary: '提供本机 JavaScript / Node 代码片段执行能力',
    categories: ['dev', 'ops'],
    tags: ['Node', '脚本', '调试'],
    whenToUse: ['需要快速验证一段数据处理或 JS 逻辑'],
    requiredInputs: ['本机已提供对应的 node_repl 可执行文件'],
    samplePrompt: '请用简洁的 JS 片段验证这段转换逻辑在空值与边界输入下的输出。',
    expectedOutput: '执行结果与边界情况检查结论。',
    verificationSteps: [
      '确认配置中的 node_repl 启动程序在本机存在且可执行。',
      '在目标 AI 工具中确认已加载该服务后再试只读片段。',
    ],
  },
  'cockpit-tools': {
    zhTitle: '工作台内置连接',
    summary: '提供Privacy Cockpit自身的本地查询与配合能力',
    categories: ['ops', 'dev'],
    tags: ['内置', '工作台'],
    whenToUse: ['需要让 AI 工具读取工作台提供的本地状态'],
    requiredInputs: ['本机已安装工作台内置命令行组件'],
    samplePrompt: '请先查询工作台当前支持的只读信息并做简要汇总。',
    expectedOutput: '当前本机状态摘要。',
  },
  'cockpit-local': {
    zhTitle: '工作台状态查询技能',
    summary: '指导 AI 查看本机账号、额度和客户端状态（只读为主）',
    categories: ['ops'],
    tags: ['内置', '工作台', '状态'],
    whenToUse: ['想用对话方式查询账号状态或剩余额度'],
    requiredInputs: ['工作台本地服务与命令行组件可用'],
    samplePrompt: '请查看当前各账号状态与剩余额度并列成简洁清单。只做查询，不切换账号。',
    expectedOutput: '清晰的账号状态与额度汇总表。',
  },
  'codebase-design': {
    zhTitle: '代码模块设计',
    summary: '帮助梳理深模块边界、接口简化与可测试性设计',
    categories: ['dev'],
    tags: ['架构', '重构', '模块设计'],
    whenToUse: ['设计新模块接口或准备做结构重构时'],
    requiredInputs: ['目标模块的职责说明或现有代码路径'],
    samplePrompt: '请检查这个模块的职责边界，指出过度拆分或耦合的地方，并给出更简洁的接口方案。',
    expectedOutput: '模块边界评估与重构建议。',
  },
  'domain-modeling': {
    zhTitle: '业务概念建模',
    summary: '统一项目术语、核心实体关系与架构决策记录',
    categories: ['project', 'docs_office', 'dev'],
    tags: ['建模', '术语', '文档', '架构'],
    whenToUse: ['项目术语混乱或准备编写 CONTEXT.md / ADR 文档'],
    requiredInputs: ['当前业务场景描述或相关文档'],
    samplePrompt: '请梳理这个业务模块里的核心概念、边界与容易混淆的术语，整理成简明的术语表。',
    expectedOutput: '统一术语表与关键概念关系说明。',
  },
  grilling: {
    zhTitle: '方案追问与压测',
    summary: '通过连续追问找出计划或设计中的盲点与未决选项',
    categories: ['project', 'review_test'],
    tags: ['评审', '方案', '需求'],
    whenToUse: ['准备定稿一个复杂功能方案，想提前暴露遗漏'],
    requiredInputs: ['初步方案、想法或需求说明'],
    samplePrompt: '请从风险、边界条件和用户真实体验出发，向我逐一提出最关键的待确认问题。',
    expectedOutput: '聚焦关键风险与决策点的追问清单。',
  },
  'find-skills': {
    zhTitle: '查找可用技能',
    summary: '根据手头任务推荐或定位本机与生态中匹配的技能',
    categories: ['ops', 'project'],
    tags: ['找技能', '发现', '推荐'],
    whenToUse: ['不确定是否有现成技能能解决某类问题'],
    requiredInputs: ['想完成的具体任务描述'],
    samplePrompt: '我想完成这项任务，请帮我判断有没有匹配的技能或工具可以用，并说明各自适合什么场景。',
    expectedOutput: '候选技能列表及适用场景对比。',
  },
};

export interface CapabilityUsageGuide {
  whenToUse: string[];
  requiredInputs: string[];
  samplePrompt: string;
  expectedOutput: string;
  isGenericPrompt: boolean;
  localOnlyNote?: string;
  verificationSteps?: string[];
}

export interface ResolvedCapabilityProfile {
  zhTitle: string | null;
  summary: string;
  categories: CapabilityCategoryId[];
  tags: string[];
  usageGuide: CapabilityUsageGuide;
  isCurated: boolean;
}

export function normalizeCapabilityKey(raw: string): string {
  return raw.trim().toLowerCase();
}

export interface IntentExpansion {
  titleTokens: string[];
  tokens: string[];
  relatedIds: string[];
}

function queryMatchesTrigger(q: string, compact: string, trig: string): boolean {
  const t = trig.toLowerCase();
  const tCompact = t.replace(/\s+/g, '');
  if (q === t || compact === tCompact) return true;
  if (q.split(/[\s,，、/]+/).includes(t)) return true;
  if (q.length <= 14 && q.includes(t) && t.length / q.length >= 0.45) return true;
  if (compact.length <= 18 && compact.includes(tCompact) && tCompact.length / compact.length >= 0.45) {
    return true;
  }
  return false;
}

export function resolveIntentExpansion(rawQuery: string): IntentExpansion {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return { titleTokens: [], tokens: [], relatedIds: [] };
  const compact = q.replace(/\s+/g, '');
  const titleTokens = new Set<string>();
  const tokens = new Set<string>();
  const relatedIds = new Set<string>();
  for (const group of PURPOSE_SYNONYMS) {
    if (group.triggers.some((trig) => queryMatchesTrigger(q, compact, trig))) {
      for (const tok of group.titleTokens ?? []) titleTokens.add(tok.toLowerCase());
      for (const tok of group.tokens) tokens.add(tok.toLowerCase());
      for (const rid of group.relatedIds ?? []) relatedIds.add(rid.toLowerCase());
    }
  }
  return {
    titleTokens: [...titleTokens],
    tokens: [...tokens],
    relatedIds: [...relatedIds],
  };
}

export function expandQueryTerms(rawQuery: string): string[] {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return [];
  const terms = new Set<string>([q]);
  for (const part of q.split(/[\s,，、/]+/)) {
    if (part.trim()) terms.add(part.trim());
  }
  const expansion = resolveIntentExpansion(q);
  for (const tok of expansion.titleTokens) terms.add(tok);
  for (const tok of expansion.tokens) terms.add(tok);
  return [...terms];
}

/**
 * Only called when direct search returns 0 results.
 * Returns opt-in keyword suggestions contained in a long zero-hit query
 * (e.g. `不存在的测试能力xyz` -> `['测试']`). Never mixed into direct hits.
 */
export function suggestAlternativeQueries(rawQuery: string): string[] {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return [];
  const suggestions = new Set<string>();
  for (const group of PURPOSE_SYNONYMS) {
    const matched = group.triggers.some((trig) => {
      const t = trig.toLowerCase();
      return t.length >= 2 && q.includes(t) && q !== t;
    });
    if (matched && group.suggestLabel) {
      suggestions.add(group.suggestLabel);
    }
  }
  return [...suggestions].slice(0, 3);
}

function inferCategoriesFromKeywords(haystack: string): CapabilityCategoryId[] {
  const h = haystack.toLowerCase();
  const cats: CapabilityCategoryId[] = [];
  const add = (id: CapabilityCategoryId) => {
    if (!cats.includes(id)) cats.push(id);
  };
  if (/\b(review|lint|audit|tdd|test|jest|vitest|pytest|spec)\b/.test(h)) add('review_test');
  if (/\b(blender|unity|cocos|3d|shader|mesh|animation|archviz|voxel|low-poly|game)\b/.test(h)) add('3d_game');
  if (/\b(docx|xlsx|pptx|office|pdf|readme|markdown|docs|documentation)\b/.test(h)) add('docs_office');
  if (/\b(sql|postgres|sqlite|mysql|supabase|analytics|dashboard|csv|excel)\b/.test(h)) add('data');
  if (/\b(browser|playwright|puppeteer|chrome|devtools|a11y|cookie|lcp|web)\b/.test(h)) add('web_auto');
  if (/\b(design|figma|mobbin|ui|ux|theme|image|photo|illustration|anime|style)\b/.test(h)) add('design_media');
  if (/\b(git|docker|k8s|ci|deploy|cli|ops|debug|diagnos|memory)\b/.test(h)) add('ops');
  if (/\b(code|refactor|typescript|python|rust|api|sdk|ide|repl|node)\b/.test(h)) add('dev');
  if (/\b(plan|roadmap|issue|pr|pull request|handoff|jira|linear)\b/.test(h)) add('project');
  return cats.slice(0, 3);
}

export function resolveCapabilityProfile(
  kind: Kind,
  rawId: string,
  rawTitle: string,
  description: string | null | undefined,
  previewBadge?: string,
): ResolvedCapabilityProfile {
  const curated =
    CURATED_CAPABILITIES[normalizeCapabilityKey(rawId)] ??
    CURATED_CAPABILITIES[normalizeCapabilityKey(rawTitle)] ??
    null;

  if (curated) {
    return {
      zhTitle: curated.zhTitle,
      summary: curated.summary,
      categories: curated.categories,
      tags: curated.tags,
      isCurated: true,
      usageGuide: {
        whenToUse: curated.whenToUse,
        requiredInputs: curated.requiredInputs,
        samplePrompt: curated.samplePrompt,
        expectedOutput: curated.expectedOutput,
        isGenericPrompt: false,
        localOnlyNote: curated.localOnlyNote,
        verificationSteps: curated.verificationSteps,
      },
    };
  }

  const desc = (description ?? '').trim();
  const inferredCats = inferCategoriesFromKeywords(`${rawId} ${rawTitle} ${desc}`);

  if (kind === 'mcp') {
    const defaultSteps =
      previewBadge === '联网服务'
        ? [
            '确认目标 AI 工具已完成对应服务的访问授权或令牌配置。',
            '在目标 AI 工具内确认已加载该服务，再试下方只读请求。',
          ]
        : previewBadge === '本机服务'
          ? [
              '确认提供该端口的本机软件已经打开并正在监听。',
              '在目标 AI 工具内确认已加载该服务，再试下方只读请求。',
            ]
          : [
              '确认配置中的本机启动程序已安装且可执行。',
              '在目标 AI 工具内确认已加载该服务，再试下方只读请求。',
            ];
    return {
      zhTitle: null,
      summary: desc || (previewBadge ? `${previewBadge} · 点击查看连接方式与验证步骤` : '点击查看连接方式与验证步骤'),
      categories: inferredCats,
      tags: [],
      isCurated: false,
      usageGuide: {
        whenToUse: ['需要让 AI 工具连接并读取该服务提供的能力时'],
        requiredInputs: ['目标 AI 工具已正确加载该 MCP 服务配置（如需联网，还需对应授权）'],
        samplePrompt: `请先说明「${rawTitle}」当前提供了哪些可用操作，并给出一个只读的安全示例。先不要执行修改。`,
        expectedOutput: '当前工具已发现的操作说明（具体可用能力以目标 AI 实际加载为准）。',
        isGenericPrompt: true,
        verificationSteps: defaultSteps,
      },
    };
  }

  return {
    zhTitle: null,
    summary: desc || '暂无说明 · 点击可补充中文用途与示例',
    categories: inferredCats,
    tags: [],
    isCurated: false,
    usageGuide: {
      whenToUse: ['当你的任务与该技能说明描述的场景匹配时'],
      requiredInputs: ['相关文件、项目上下文或你希望处理的输入内容'],
      samplePrompt: `请先阅读「${rawTitle}」的说明，用简单的话告诉我它适合解决什么问题、需要我提供什么材料。`,
      expectedOutput: '基于技能文档整理的使用建议与下一步提问方式。',
      isGenericPrompt: true,
    },
  };
}
