# Cockpit Tools / 隐私工作台（Privacy Cockpit）

Cockpit Tools（中文名：隐私工作台 / Privacy Cockpit）是面向个人开发者的本地 AI 编程工作台，管理受支持 AI 开发工具的本地账号、供应商连接、隐私防护、用量复盘、扩展与数据。

产品设计准则与按需参考索引见 [AGENTS.md](AGENTS.md) 与 [docs/product-design-principles.md](docs/product-design-principles.md)。

## Language

**Official provider preset**:
A bundled provider definition whose protocol and capabilities follow that provider's published integration documentation.
_Avoid_: Custom provider

**Custom provider**:
A user-defined endpoint and protocol configuration that is not constrained by an official provider preset.
_Avoid_: Official provider preset

**网络连接 / 出口配置**:
如实描述客户端或账号实际配置的代理线路、监听端口、系统路径与当前验证证据，并说明共享范围。
_Avoid_: 账号分身、彼此不串号、像在不同电脑上使用

**客户端已确认拦截**:
目标 AI 客户端实际调用检查并在发送前阻止提交的证据状态；与本地脚本自测通过、主动粘贴检查明确区分。
_Avoid_: 已完全防泄密、消息一定没发出去（无客户端证据时）

**主动粘贴检查**:
客户端无法接入时提供的手动检查替代路径，用于帮助用户在发送前自查文本中的敏感信息。
_Avoid_: 自动拦截

**本地存储分类（数据管理）**:
严格区分「可重建缓存」、「保留的对话和附件」、「用途尚未确认（暂不处理）」三类数据，以及移入回收站与实际释放磁盘空间。
_Avoid_: 一键释放（未区分回收站与未备份项时）
