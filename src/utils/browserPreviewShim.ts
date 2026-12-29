// Lightweight Tauri runtime shim for pure-browser preview (`npm run dev`).
// Activates ONLY when running outside Tauri (`window.__TAURI_INTERNALS__` absent).

interface ShimWindow extends Record<string, unknown> {
  __COCKPIT_BROWSER_PREVIEW__?: boolean;
  __TAURI_INTERNALS__?: {
    metadata: {
      currentWindow: { label: string };
      currentWebview: { label: string; windowLabel: string };
    };
    transformCallback: (callback?: (response: unknown) => void, once?: boolean) => number;
    unregisterCallback: (id: number) => void;
    convertFileSrc: (filePath: string) => string;
    invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
  };
  __TAURI_EVENT_PLUGIN_INTERNALS__?: {
    unregisterListener: (event: string, eventId: number) => void;
  };
}

function handleShimInvoke(cmd: string): unknown {
  if (cmd === 'plugin:app|version') return '1.7.1-privacy-preview';
  if (cmd === 'plugin:event|listen') return 0;
  if (cmd === 'plugin:event|unlisten' || cmd === 'plugin:event|emit' || cmd === 'plugin:event|emit_to') {
    return null;
  }
  if (cmd.startsWith('plugin:window|') || cmd.startsWith('plugin:webview|')) {
    if (cmd.includes('|is_')) return false;
    return null;
  }
  if (cmd === 'get_general_config') {
    return {
      theme: 'dark',
      language: 'zh-CN',
      reduced_motion_enabled: false,
      ui_scale: 1,
      codex_launch_on_switch: false,
      opencode_app_path: '',
      antigravity_app_path: '',
      antigravity_legacy_app_path: '',
      codex_app_path: '',
      vscode_app_path: '',
      windsurf_app_path: '',
      kiro_app_path: '',
      cursor_app_path: '',
      claude_app_path: '',
      claude_app_scan_roots: '',
      codebuddy_app_path: '',
      codebuddy_cn_app_path: '',
      qoder_app_path: '',
      qoder_cn_app_path: '',
      trae_app_path: '',
      trae_solo_app_path: '',
      trae_cn_app_path: '',
      trae_solo_cn_app_path: '',
      trae_app_scan_roots: '',
      trae_solo_app_scan_roots: '',
      trae_cn_app_scan_roots: '',
      trae_solo_cn_app_scan_roots: '',
      workbuddy_app_path: '',
      minimax_code_app_path: '',
      workbuddy_ai_app_path: '',
      zcode_app_path: '',
      t3code_app_path: '',
      orca_app_path: '',
      minimax_code_auto_refresh_minutes: -1,
      minimax_code_region: 'cn',
      minimax_code_quota_alert_enabled: false,
      minimax_code_quota_alert_threshold: 20,
      zed_app_path: '',
    };
  }
  if (cmd === 'get_global_proxy_config') {
    return { enabled: false, url: '', no_proxy: 'localhost,127.0.0.1', platforms: null };
  }
  if (cmd === 'get_network_config') {
    return {
      ws_enabled: false,
      ws_port: 19528,
      actual_port: null,
      default_port: 19528,
      report_enabled: false,
      report_port: 18081,
      report_actual_port: null,
      report_default_port: 18081,
      report_token: '',
      global_proxy_enabled: false,
      global_proxy_url: '',
      global_proxy_no_proxy: 'localhost,127.0.0.1',
    };
  }
  if (cmd === 'announcement_get_state' || cmd === 'announcement_force_refresh') {
    return { announcements: [], unreadIds: [], popupAnnouncement: null };
  }
  if (cmd === 'announcement_get_top_right_ad' || cmd === 'announcement_force_refresh_top_right_ad') {
    return { ad: null, ads: [] };
  }
  if (cmd === 'announcement_get_sponsor_module' || cmd === 'announcement_force_refresh_sponsor_module') {
    return { sponsorModule: null };
  }
  if (cmd === 'announcement_sync_sponsor_routes') {
    return { changed: false };
  }
  if (cmd === 'remote_config_get_state' || cmd === 'remote_config_force_refresh') {
    return {
      version: '',
      codexOAuthAppVersion: '26.820.60940',
      updatedAt: 0,
      currentOs: 'windows',
      hiddenPlatformIds: [],
      appliedRules: [],
      refreshIntervalMs: 3600000,
      updatePromptMode: 'normal',
    };
  }
  if (cmd === 'wakeup_load_state' || cmd === 'wakeup_initialize_state') {
    return { enabled: true, tasks: [], rulesRevision: 0 };
  }
  if (
    cmd === 'client_extensions_get_mcp_snapshot' ||
    cmd === 'client_extensions_get_skills_snapshot'
  ) {
    return { targets: [], entries: [], warnings: [] };
  }
  if (cmd === 'get_available_terminals') {
    return ['system'];
  }
  if (
    cmd === 'get_account_groups' ||
    cmd === 'codex_list_instance_gateways' ||
    cmd.startsWith('list_') ||
    cmd.includes('_list_') ||
    cmd.endsWith('_list') ||
    cmd.endsWith('_accounts')
  ) {
    return [];
  }
  if (cmd === 'load_account_groups' || cmd === 'load_platform_account_groups') {
    return '[]';
  }
  if (cmd === 'load_account_group_snapshot') {
    return { revision: 0, data: '[]', groups: [] };
  }
  if (cmd === 'load_account_group_revision') {
    return 0;
  }
  if (cmd === 'codex_local_access_get_speed' || cmd.endsWith('_get_speed')) {
    return { speed: 'normal' };
  }
  if (cmd === 'load_ui_preferences' || cmd === 'get_ui_preferences') {
    return {};
  }
  return null;
}

if (typeof window !== 'undefined' && !('__TAURI_INTERNALS__' in window)) {
  const win = window as unknown as ShimWindow;
  const callbacks = new Map<number, (response: unknown) => void>();
  let nextCallbackId = 1;

  win.__COCKPIT_BROWSER_PREVIEW__ = true;
  win.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
    unregisterListener: () => {},
  };
  win.__TAURI_INTERNALS__ = {
    metadata: {
      currentWindow: { label: 'main' },
      currentWebview: { label: 'main', windowLabel: 'main' },
    },
    transformCallback: (callback, once = false) => {
      const id = nextCallbackId++;
      if (callback) {
        callbacks.set(id, (res) => {
          if (once) callbacks.delete(id);
          callback(res);
        });
      }
      return id;
    },
    unregisterCallback: (id) => {
      callbacks.delete(id);
    },
    convertFileSrc: (filePath) => filePath,
    invoke: async (cmd) => handleShimInvoke(cmd),
  };
}
