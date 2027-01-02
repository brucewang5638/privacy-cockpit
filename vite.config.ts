import { localeChunks } from './scripts/locale-chunks';
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { codexModelProjection } from "./scripts/codex-model-projection";
import { assertReactSingleton } from "./scripts/react-singleton";

// Resolve linked checkouts and Windows SUBST aliases through one physical root.
const projectRoot = fs.realpathSync.native(path.dirname(fileURLToPath(import.meta.url)));
const host = process.env.TAURI_DEV_HOST;

// https://vite.dev/config/
export default defineConfig(async () => ({
  root: projectRoot,
  plugins: [localeChunks(), codexModelProjection(projectRoot), react(), assertReactSingleton()],
  resolve: {
    dedupe: ["react", "react-dom", "scheduler"],
    preserveSymlinks: false,
  },
  base: "./",
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.startsWith("\0virtual:cockpit-codex-locale/")) return "locale-codex-" + id.split("/").pop();
          if (id.endsWith(".cockpit-locale.js")) return "locale-" + id.split("/").pop()!.split(".")[0];
          if (id.includes("/node_modules/echarts/")) return "charts";
          if (id.includes("/node_modules/zrender/")) return "chart-renderer";
          if (id.includes("/resources/codex/")) return "codex-resources";

          if (id.includes("node_modules")) {
            if (
              id.includes("/react/") ||
              id.includes("/react-dom/") ||
              id.includes("/scheduler/")
            ) {
              return "react-vendor";
            }
            if (
              id.includes("/i18next/") ||
              id.includes("/react-i18next/")
            ) {
              return "i18n-vendor";
            }
            if (id.includes("/@tauri-apps/")) {
              return "tauri-vendor";
            }
            if (id.includes("/lucide-react/")) {
              return "ui-vendor";
            }
            return "vendor";
          }

          // 数据模型可由多个入口共享，独立拆包避免把服务和账号状态互相拉入。
          if (id.includes("/src/types/")) return "models";
          if (id.includes("/src/services/") && !/\/(apiKeyFunVault|vault\/|updateService|scheduledBackupService)/.test(id)) {
            return "services";
          }
          if (id.includes("/src/i18n/")) {
            return "i18n-core";
          }

          if (
            id.includes("/src/services/updateService") ||
            id.includes("/src/components/UpdateNotification") ||
            id.includes("/src/components/VersionJumpNotification") ||
            id.includes("/src/utils/updater")
          ) {
            return "update-flow";
          }
        },
      },
    },
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri` and the cargo build output
      //    (`target/`), which otherwise triggers EBUSY on Windows while compiling.
      ignored: ["**/src-tauri/**", "**/target/**"],
    },
  },
}));
