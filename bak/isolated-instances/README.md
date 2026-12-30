# Archived Isolated Multi-Instance UI (`bak/isolated-instances/`)

本目录归档了「应用多开 / 独立实例启动」的前端界面文件（共 17 个），避免界面上保留冗余入口。

## 已归档文件
- `src/pages/*InstancesPage.tsx`（全部 14 个平台的独立实例管理页）
- `src/components/InstancesManager.tsx`
- `src/components/InstancesManager.polling.test.ts`
- `src/components/platform/PlatformInstancesContent.tsx`

## 刻意保留（未移动）的共享依赖
以下文件仍被**普通单账号切换、悬浮卡片窗、会话管理、存储清理和默认客户端启动**引用，因此保留在原位以避免破坏核心功能：
- `src/stores/use*InstanceStore.ts`（`FloatingCardWindow.tsx` 等引用）
- `src/services/*InstanceService.ts`（`CodexSessionManager.tsx`、`sessionAnalyticsService.ts`、`T3codePrivacySettings.tsx` 等引用）
- `src/components/SettingsInstanceCleanupSection.tsx`（`SettingsStorageOverviewSection.tsx` 引用）
- `src/components/AntigravityInstanceLaunchDialog.tsx`、`src/components/CodexInstanceLaunchProgressModal.tsx`、`src/components/CodexInstanceGatewaysModal.tsx`
- `src/styles/pages/instances.css`（`pages.css` 全局样式表引用）
- `src/types/instance.ts`
- 后端 `src-tauri/src/modules/*_instance.rs` 与 `commands/*_instance.rs`（`commands/account.rs`、`commands/cursor.rs` 等正常切号复用其 `__default__` 默认启动逻辑）

## 恢复方式
将对应文件移回仓库根目录相同的相对路径，并在对应 `*AccountsPage.tsx` 与 `src/components/platform/PlatformOverviewTabsHeader.tsx` 恢复 `'instances'` 页签引用即可。
