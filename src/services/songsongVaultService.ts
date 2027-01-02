import { updateAccountTags as updateWorkbuddyAiTags } from './workbuddyAiService';
import { executeAccountSwitch, type AccountSwitchResult } from './vault/executeAccountSwitch';
import { syncSwitchDevice } from './vault/syncSwitchDevice';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  applyRefreshOverlayToAccount,
  notifyActiveAccountChanged,
  quotaErrorText,
  quotaRefreshState,
  refreshVaultQuota,
  type QuotaRefreshMethods,
} from './vault/vaultQuotaRefresh';
import type { PlatformId } from '../types/platform';
import { isTauriRuntime } from './privacyShieldService';
import { useAccountStore } from '../stores/accounts/useAccountStore';
import { useCodexAccountStore } from '../stores/accounts/useCodexAccountStore';
import { useClaudeAccountStore } from '../stores/accounts/useClaudeAccountStore';
import { useCursorAccountStore } from '../stores/accounts/useCursorAccountStore';
import { useGitHubCopilotAccountStore } from '../stores/accounts/useGitHubCopilotAccountStore';
import { useWindsurfAccountStore } from '../stores/accounts/useWindsurfAccountStore';
import { useKiroAccountStore } from '../stores/accounts/useKiroAccountStore';
import { useGrokAccountStore } from '../stores/accounts/useGrokAccountStore';
import { useZedAccountStore } from '../stores/accounts/useZedAccountStore';
import { useTraeAccountStore } from '../stores/accounts/useTraeAccountStore';
import { useCodebuddyAccountStore } from '../stores/accounts/useCodebuddyAccountStore';
import { useCodebuddyCnAccountStore } from '../stores/accounts/useCodebuddyCnAccountStore';
import { useQoderAccountStore } from '../stores/accounts/useQoderAccountStore';
import { useQoderCnAccountStore } from '../stores/accounts/useQoderCnAccountStore';
import { useWorkbuddyAccountStore } from '../stores/accounts/useWorkbuddyAccountStore';
import { useWorkbuddyAiAccountStore } from '../stores/accounts/useWorkbuddyAiAccountStore';
import { useMinimaxCodeAccountStore } from '../stores/accounts/useMinimaxCodeAccountStore';
import { useZcodeAccountStore } from '../stores/accounts/useZcodeAccountStore';
import { useT3codeAccountStore } from '../stores/accounts/useT3codeAccountStore';
import { useGeminiAccountStore } from '../stores/accounts/useGeminiAccountStore';
import {
  refreshCodexSubscriptionInfo,
  importCodexFromJson,
  importCodexFromLocal,
  updateCodexAccountNote,
  updateCodexAccountTags,
} from './codexService';
import {
  importFromJson as importAgFromJson,
  importFromLocal as importAgFromLocal,
  syncFromExtension,
  updateAccountNotes as updateAgNotes,
  updateAccountTags as updateAgTags,
} from './accountService';
import {
  importClaudeCliFromLocal,
  importClaudeFromJson,
  updateClaudeAccountTags,
} from './claudeService';
import { importCursorFromJson, importCursorFromLocal, updateCursorAccountTags } from './cursorService';
import {
  importGitHubCopilotFromJson,
  importGitHubCopilotFromLocal,
  updateGitHubCopilotAccountTags,
} from './githubCopilotService';
import {
  importWindsurfFromJson,
  importWindsurfFromLocal,
  updateWindsurfAccountTags,
} from './windsurfService';
import { importKiroFromJson, importKiroFromLocal, updateKiroAccountTags } from './kiroService';
import { importGrokFromJson, importGrokFromLocal, updateGrokAccountTags } from './grokService';
import { importZedFromJson, importZedFromLocal, updateZedAccountTags } from './zedService';
import { importTraeFromJson, importTraeFromLocal, updateTraeAccountTags } from './traeService';
import {
  importCodebuddyFromJson,
  importCodebuddyFromLocal,
  updateCodebuddyAccountTags,
} from './codebuddyService';
import {
  importCodebuddyCnFromJson,
  importCodebuddyCnFromLocal,
  updateCodebuddyCnAccountTags,
} from './codebuddyCnService';
import { importQoderFromJson, importQoderFromLocal, updateQoderAccountTags } from './qoderService';
import {
  importQoderFromJson as importQoderCnFromJson,
  importQoderFromLocal as importQoderCnFromLocal,
  updateQoderAccountTags as updateQoderCnAccountTags,
} from './qoderCnService';
import {
  importWorkbuddyFromJson,
  importWorkbuddyFromLocal,
  updateWorkbuddyAccountTags,
} from './workbuddyService';
import {
  importMinimaxCodeFromJson,
  importMinimaxCodeFromLocal,
  updateMinimaxCodeAccountTags,
} from './minimaxCodeService';
import { importZcodeFromJson, importZcodeFromLocal, updateZcodeAccountTags } from './zcodeService';
import { importT3codeFromJson, importT3codeFromLocal, updateT3codeAccountTags } from './t3codeService';
import { updateGeminiDesktopAccountNote, updateGeminiDesktopAccountTags } from './geminiDesktopService';
import { emitMascotBusy, emitMascotFeedback, emitMascotIdle } from '../components/mascot/mascotStore';
import { maskAccountLabel } from '../utils/privacy';
import {
  adaptGenericAccount,
  getPlatformCapabilities,
} from './vault/platformAdapters';
import {
  runPlatformRefreshSchedule,
  type RefreshScheduleSummary,
} from './vault/vaultRefreshScheduler';
import {
  deleteDpapiCustomProvider,
  listDpapiCustomProviders,
  saveDpapiCustomProvider,
  setActiveDpapiCustomProvider,
} from './vault/vaultMigrationService';
import { accountIdentity, accountKeyForClient, type ActiveStates } from './vault/accountIdentity';
import {
  refreshAccountScope,
  activeAccountStore,
  isFlagshipActivePlatform,
  refreshFlagshipActiveAccounts,
  refreshPlatformActiveAccount,
} from './vault/activeAccountStore';
import type {
  CustomProviderItem,
  QuotaTone,
  UnifiedVaultAccount,
  VaultQuotaGroup,
  VaultQuotaMetric,
  VaultQuotaWindow,
} from './vault/vaultTypes';

export type {
  CustomProviderItem,
  QuotaTone,
  UnifiedVaultAccount,
  VaultQuotaGroup,
  VaultQuotaMetric,
  VaultQuotaWindow,
};

/** Backwards-compatible alias for existing callers (PrivacyShieldPage, AgentProfileInsightsPage). */
export type VaultAccountItem = UnifiedVaultAccount;

export interface ProviderPreset {
  id: string;
  label: string;
  name: string;
  baseUrl: string;
  defaultModel: string;
}

export const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  {
    id: 'deepseek',
    label: 'DeepSeek',
    name: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    name: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'anthropic/claude-sonnet-4',
  },
  {
    id: 'ollama',
    label: '本地 Ollama',
    name: '本地 Ollama',
    baseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'qwen2.5-coder:14b',
  },
];

// Non-sensitive browser-preview fallback for custom provider metadata only (never accounts!).
const LOCAL_PROVIDERS_META_KEY = 'songsong.vault.providers.preview.v2';

interface AnyStoreState extends QuotaRefreshMethods {
  accounts?: unknown[];
  currentAccountId?: string | null;
  currentAccount?: { id?: string } | null;
  loading?: boolean;
  fetchAccounts?: () => Promise<unknown>;
  fetchCurrentAccountId?: () => Promise<unknown>;
  switchAccount?: (id: string) => Promise<unknown>;
  error?: string | boolean | null;
  deleteAccount?: (id: string) => Promise<unknown>;
  deleteAccounts?: (ids: string[]) => Promise<unknown>;
}

interface StoreHandle {
  getState: () => AnyStoreState;
  subscribe: (listener: () => void) => () => void;
}

const STORE_MAP: Partial<Record<PlatformId, StoreHandle>> = {
  antigravity: useAccountStore as unknown as StoreHandle,
  antigravity_ide: useAccountStore as unknown as StoreHandle,
  codex: useCodexAccountStore as unknown as StoreHandle,
  claude_manager: useClaudeAccountStore as unknown as StoreHandle,
  cursor: useCursorAccountStore as unknown as StoreHandle,
  'github-copilot': useGitHubCopilotAccountStore as unknown as StoreHandle,
  windsurf: useWindsurfAccountStore as unknown as StoreHandle,
  kiro: useKiroAccountStore as unknown as StoreHandle,
  grok: useGrokAccountStore as unknown as StoreHandle,
  zed: useZedAccountStore as unknown as StoreHandle,
  trae: useTraeAccountStore as unknown as StoreHandle,
  trae_solo: useTraeAccountStore as unknown as StoreHandle,
  trae_cn: useTraeAccountStore as unknown as StoreHandle,
  trae_solo_cn: useTraeAccountStore as unknown as StoreHandle,
  codebuddy: useCodebuddyAccountStore as unknown as StoreHandle,
  codebuddy_cn: useCodebuddyCnAccountStore as unknown as StoreHandle,
  qoder: useQoderAccountStore as unknown as StoreHandle,
  qoder_cn: useQoderCnAccountStore as unknown as StoreHandle,
  workbuddy: useWorkbuddyAccountStore as unknown as StoreHandle,
  workbuddy_ai: useWorkbuddyAiAccountStore as unknown as StoreHandle,
  minimaxcode: useMinimaxCodeAccountStore as unknown as StoreHandle,
  zcode: useZcodeAccountStore as unknown as StoreHandle,
  t3code: useT3codeAccountStore as unknown as StoreHandle,
  gemini_desktop: useGeminiAccountStore as unknown as StoreHandle,
};

const ALL_UNIQUE_STORE_PLATFORMS: PlatformId[] = [
  'codex',
  'claude_manager',
  'antigravity',
  'cursor',
  'github-copilot',
  'windsurf',
  'kiro',
  'gemini_desktop',
  'grok',
  'zed',
  'trae',
  'codebuddy',
  'codebuddy_cn',
  'qoder',
  'qoder_cn',
  'workbuddy',
  'workbuddy_ai',
  'minimaxcode',
  'zcode',
  't3code',
];

function filterTraeVariant(pid: PlatformId, list: unknown[]): unknown[] {
  if (pid !== 'trae' && pid !== 'trae_solo' && pid !== 'trae_cn' && pid !== 'trae_solo_cn') {
    return list;
  }
  return list.filter((raw) => {
    if (!raw || typeof raw !== 'object') return false;
    const obj = raw as Record<string, unknown>;
    const variant = String(obj.platform || obj.trae_platform || obj.region || '').toLowerCase();
    if (!variant) return pid === 'trae';
    if (pid === 'trae_solo_cn') return variant.includes('solo') && variant.includes('cn');
    if (pid === 'trae_solo') return variant.includes('solo') && !variant.includes('cn');
    if (pid === 'trae_cn') return !variant.includes('solo') && variant.includes('cn');
    return !variant.includes('solo') && !variant.includes('cn');
  });
}

function readPreviewProviders(): CustomProviderItem[] {
  try {
    const raw = window.localStorage.getItem(LOCAL_PROVIDERS_META_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as CustomProviderItem[]) : [];
  } catch {
    return [];
  }
}

function writePreviewProviders(list: CustomProviderItem[]) {
  try {
    // Strip any plaintext API key before storing preview metadata.
    const sanitized = list.map(({ apiKey: _unused, ...rest }) => rest);
    window.localStorage.setItem(LOCAL_PROVIDERS_META_KEY, JSON.stringify(sanitized));
  } catch {}
}

export function maskApiKey(key?: string | null): string {
  const trimmed = (key ?? '').trim();
  if (!trimmed) return '未保存 Key';
  if (trimmed.length <= 8) return '••••••••';
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}

async function importLocalReal(pid: PlatformId): Promise<string> {
  switch (pid) {
    case 'codex':
      await importCodexFromLocal();
      return '已读取本机 Codex 登录账号。';
    case 'claude_manager':
      await importClaudeCliFromLocal();
      return '已读取本机 Claude CLI 登录账号。';
    case 'antigravity':
      await importAgFromLocal('antigravity');
      return '已读取本机 Antigravity 登录账号。';
    case 'antigravity_ide':
      await importAgFromLocal('antigravity_ide');
      return '已读取本机 Antigravity IDE 登录账号。';
    case 'cursor':
      await importCursorFromLocal();
      return '已读取本机 Cursor 登录账号。';
    case 'github-copilot':
      await importGitHubCopilotFromLocal();
      return '已读取本机 GitHub Copilot 登录账号。';
    case 'windsurf':
      await importWindsurfFromLocal();
      return '已读取本机 Windsurf 登录账号。';
    case 'kiro':
      await importKiroFromLocal();
      return '已读取本机 Kiro 登录账号。';
    case 'grok':
      await importGrokFromLocal();
      return '已读取本机 Grok 登录账号。';
    case 'zed':
      await importZedFromLocal();
      return '已读取本机 Zed 登录账号。';
    case 'trae':
    case 'trae_solo':
    case 'trae_cn':
    case 'trae_solo_cn':
      await importTraeFromLocal(pid);
      return `已读取本机 ${getPlatformCapabilities(pid).label} 登录账号。`;
    case 'codebuddy':
      await importCodebuddyFromLocal();
      return '已读取本机 CodeBuddy 登录账号。';
    case 'codebuddy_cn':
      await importCodebuddyCnFromLocal();
      return '已读取本机 CodeBuddy CN 登录账号。';
    case 'qoder':
      await importQoderFromLocal();
      return '已读取本机 Qoder 登录账号。';
    case 'qoder_cn':
      await importQoderCnFromLocal();
      return '已读取本机 Qoder CN 登录账号。';
    case 'workbuddy':
      await importWorkbuddyFromLocal();
      return '已读取本机 WorkBuddy 登录账号。';
    case 'minimaxcode':
      await importMinimaxCodeFromLocal();
      return '已读取本机 MiniMax Code 登录账号。';
    case 'zcode':
      await importZcodeFromLocal();
      return '已读取本机 ZCode 登录账号。';
    case 't3code':
      await importT3codeFromLocal();
      return '已读取本机 T3Code 登录账号。';
    default:
      throw new Error(`${getPlatformCapabilities(pid).label} 暂不支持本机登录自动导入：${getPlatformCapabilities(pid).unsupportedNotes || '请改用官方 OAuth 或手动方式添加。'}`);
  }
}

async function importJsonReal(pid: PlatformId, jsonContent: string): Promise<number> {
  switch (pid) {
    case 'codex': return (await importCodexFromJson(jsonContent)).length;
    case 'antigravity':
    case 'antigravity_ide': return (await importAgFromJson(jsonContent, false)).length;
    case 'claude_manager': return (await importClaudeFromJson(jsonContent)).length;
    case 'cursor': return (await importCursorFromJson(jsonContent)).length;
    case 'github-copilot': return (await importGitHubCopilotFromJson(jsonContent)).length;
    case 'windsurf': return (await importWindsurfFromJson(jsonContent)).length;
    case 'kiro': return (await importKiroFromJson(jsonContent)).length;
    case 'grok': return (await importGrokFromJson(jsonContent)).length;
    case 'zed': return (await importZedFromJson(jsonContent)).length;
    case 'trae':
    case 'trae_solo':
    case 'trae_cn':
    case 'trae_solo_cn': return (await importTraeFromJson(jsonContent)).length;
    case 'codebuddy': return (await importCodebuddyFromJson(jsonContent)).length;
    case 'codebuddy_cn': return (await importCodebuddyCnFromJson(jsonContent)).length;
    case 'qoder': return (await importQoderFromJson(jsonContent)).length;
    case 'qoder_cn': return (await importQoderCnFromJson(jsonContent)).length;
    case 'workbuddy':
    case 'workbuddy_ai': return (await importWorkbuddyFromJson(jsonContent)).length;
    case 'minimaxcode': return (await importMinimaxCodeFromJson(jsonContent)).length;
    case 'zcode': return (await importZcodeFromJson(jsonContent)).length;
    case 't3code': return (await importT3codeFromJson(jsonContent)).length;
    default:
      throw new Error(`${getPlatformCapabilities(pid).label} 暂不支持 JSON 批量导入。`);
  }
}

export async function updateTagsReal(pid: PlatformId, id: string, tags: string[]): Promise<void> {
  switch (pid) {
    case 'codex': await updateCodexAccountTags(id, tags); return;
    case 'antigravity':
    case 'antigravity_ide': await updateAgTags(id, tags); return;
    case 'claude_manager': await updateClaudeAccountTags(id, tags); return;
    case 'cursor': await updateCursorAccountTags(id, tags); return;
    case 'github-copilot': await updateGitHubCopilotAccountTags(id, tags); return;
    case 'windsurf': await updateWindsurfAccountTags(id, tags); return;
    case 'kiro': await updateKiroAccountTags(id, tags); return;
    case 'grok': await updateGrokAccountTags(id, tags); return;
    case 'zed': await updateZedAccountTags(id, tags); return;
    case 'trae':
    case 'trae_solo':
    case 'trae_cn':
    case 'trae_solo_cn': await updateTraeAccountTags(id, tags); return;
    case 'codebuddy': await updateCodebuddyAccountTags(id, tags); return;
    case 'codebuddy_cn': await updateCodebuddyCnAccountTags(id, tags); return;
    case 'qoder': await updateQoderAccountTags(id, tags); return;
    case 'qoder_cn': await updateQoderCnAccountTags(id, tags); return;
    case 'workbuddy': await updateWorkbuddyAccountTags(id, tags); return;
    case 'workbuddy_ai': await updateWorkbuddyAiTags(id, tags); return;
    case 'minimaxcode': await updateMinimaxCodeAccountTags(id, tags); return;
    case 'zcode': await updateZcodeAccountTags(id, tags); return;
    case 't3code': await updateT3codeAccountTags(id, tags); return;
    case 'gemini_desktop': await updateGeminiDesktopAccountTags(id, tags); return;
    default:
      throw new Error(`${getPlatformCapabilities(pid).label} 暂不支持标签编辑。`);
  }
}

export async function updateNoteReal(pid: PlatformId, id: string, note: string): Promise<void> {
  switch (pid) {
    case 'codex': await updateCodexAccountNote(id, note); return;
    case 'antigravity':
    case 'antigravity_ide': await updateAgNotes(id, note); return;
    case 'gemini_desktop': await updateGeminiDesktopAccountNote(id, { note }); return;
    default:
      throw new Error(`${getPlatformCapabilities(pid).label} 暂不支持后端备注持久化。`);
  }
}

export function useVaultAccounts(target: PlatformId | 'all') {
  const [items, setItems] = useState<UnifiedVaultAccount[]>([]);
  const [activeStates, setActiveStates] = useState<
    ActiveStates
  >(() => activeAccountStore.getState().states);
  const [loading, setLoading] = useState(false);
  const [refreshSummary, setRefreshSummary] = useState<RefreshScheduleSummary | null>(null);
  const refreshAbortRef = useRef<AbortController | null>(null);

  const readSnapshot = useCallback((): UnifiedVaultAccount[] => {
    // P0: ZERO fake preview accounts! Return real store accounts only.
    if (!isTauriRuntime()) {
      return [];
    }

    const activeStateMap = activeAccountStore.getState().states;

    const collectFor = (pid: PlatformId): UnifiedVaultAccount[] => {
      const handle = STORE_MAP[pid];
      if (!handle) return [];
      const state = handle.getState();
      const storeSelected = state.currentAccountId ?? state.currentAccount?.id ?? null;
      const rawList = Array.isArray(state.accounts) ? state.accounts : [];
      const list = filterTraeVariant(pid, rawList);
      const refreshState = quotaRefreshState.getState();
      return list
        .map((r) => adaptGenericAccount(pid, r, null))
        .filter((x): x is UnifiedVaultAccount => x !== null)
        .map((row) => {
          const runtime = refreshState[`${pid}:${row.id}`];
          const overlaid = applyRefreshOverlayToAccount(row, runtime, state.error);
          return {
            ...overlaid,
            ...accountIdentity(row, activeStateMap, storeSelected),
          };
        });
    };

    if (target === 'all') {
      const seen = new Set<string>();
      const out: UnifiedVaultAccount[] = [];
      ALL_UNIQUE_STORE_PLATFORMS.forEach((pid) => {
        collectFor(pid).forEach((item) => {
          const key = `${item.platformId}:${item.id}`;
          if (!seen.has(key)) {
            seen.add(key);
            out.push(item);
          }
        });
      });
      return out;
    }
    return collectFor(target);
  }, [target]);

  useEffect(() => {
    setItems(readSnapshot());
    setActiveStates(activeAccountStore.getState().states);
    if (!isTauriRuntime()) return;
    const handles =
      target === 'all'
        ? Array.from(new Set(Object.values(STORE_MAP).filter(Boolean) as StoreHandle[]))
        : STORE_MAP[target]
          ? [STORE_MAP[target]!]
          : [];
    const unsubs = handles.map((h) => h.subscribe(() => setItems(readSnapshot())));
    unsubs.push(quotaRefreshState.subscribe(() => setItems(readSnapshot())));
    unsubs.push(
      activeAccountStore.subscribe((st) => {
        setActiveStates(st.states);
        setItems(readSnapshot());
      }),
    );
    if (target === 'all') {
      void refreshFlagshipActiveAccounts();
    } else if (isFlagshipActivePlatform(target)) {
      void refreshAccountScope(target);
    }
    return () => {
      unsubs.forEach((fn) => fn());
    };
  }, [readSnapshot, target]);

  const cancelRefresh = useCallback(() => {
    refreshAbortRef.current?.abort();
  }, []);

  const refresh = useCallback(async () => {
    refreshAbortRef.current?.abort();
    const controller = new AbortController();
    refreshAbortRef.current = controller;
    setLoading(true);
    try {
      if (isTauriRuntime()) {
        const targets: PlatformId[] =
          target === 'all' ? ALL_UNIQUE_STORE_PLATFORMS : [target];
        const summary = await runPlatformRefreshSchedule(
          targets,
          async (pid) => {
            const h = STORE_MAP[pid];
            if (!h) return;
            await h.getState().fetchAccounts?.();
            if (pid === 'codex') {
              await Promise.all([
                useCodexAccountStore.getState().fetchCurrentAccount(),
                refreshPlatformActiveAccount('codex'),
              ]);
            } else if (pid === 'antigravity' || pid === 'antigravity_ide') {
              await Promise.all([
                useAccountStore.getState().fetchCurrentAccount(pid, { fresh: true, allowEmpty: true }),
                refreshPlatformActiveAccount(pid),
              ]);
            } else if (pid !== 'claude_manager') {
              // Claude 在 fetchAccounts 内已分别核对两端，避免重复探测及覆盖新回执。
              await h.getState().fetchCurrentAccountId?.();
            }
          },
          {
            maxConcurrency: 3,
            signal: controller.signal,
            onProgress: (prog) => setRefreshSummary(prog),
          },
        );
        setRefreshSummary(summary);
      }
      setItems(readSnapshot());
    } finally {
      setLoading(false);
    }
  }, [readSnapshot, target]);

  const refreshAccount = useCallback(
    async (item: UnifiedVaultAccount) => {
      if (!isTauriRuntime()) {
        throw new Error('当前为浏览器预览环境，请在桌面端刷新实时配额。');
      }
      const maskedLabel = maskAccountLabel(item.label);
      emitMascotBusy(`正在刷新「${maskedLabel}」额度…`);
      try {
        const handle = STORE_MAP[item.platformId];
        const result = await refreshVaultQuota(item.platformId, item.id, handle?.getState(), () => {
          // 从平台重新取值，不能拿点击前的行或“刷新中”的展示状态判断成功。
          const state = handle?.getState();
          if (!state || state.error) return undefined;
          const raw = state.accounts?.find((r) => (r as { id?: string } | null)?.id === item.id);
          return adaptGenericAccount(item.platformId, raw, state.currentAccountId ?? state.currentAccount?.id ?? null) ?? undefined;
        });
        setItems(readSnapshot());
        // If user switched active account or a newer request superseded this one, keep quiet for the new context.
        if (result.outcome === 'stale_discarded' || result.contextChanged) {
          return;
        }
        emitMascotFeedback('success', `「${maskedLabel}」额度已更新`);
      } catch (err) {
        const message = quotaErrorText(item.platformId, err);
        emitMascotFeedback('attention', message);
        throw new Error(message);
      }
    },
    [readSnapshot],
  );

  const refreshSubscription = useCallback(
    async (item: UnifiedVaultAccount) => {
      if (!isTauriRuntime() || item.platformId !== 'codex') {
        throw new Error('当前平台暂不支持独立刷新订阅信息。');
      }
      await refreshCodexSubscriptionInfo(item.id);
      await STORE_MAP.codex?.getState().fetchAccounts?.();
      setItems(readSnapshot());
    },
    [readSnapshot],
  );

  const switchTo = useCallback(
    async (item: UnifiedVaultAccount): Promise<AccountSwitchResult> => {
      if (!isTauriRuntime()) throw new Error('当前为浏览器预览环境，请在桌面端执行账号切换。');
      const maskedLabel = maskAccountLabel(item.label);
      emitMascotBusy(`正在切换到「${maskedLabel}」…`);
      try {
        const result = await executeAccountSwitch(item, {
          switchClient: async () => {
            const switchAccount = STORE_MAP[item.platformId]?.getState().switchAccount;
            if (!switchAccount) throw new Error('此工具暂不支持切换账号。');
            // 两个客户端共用账号源，但必须把实际切换目标传给底层。
            if (item.platformId === 'antigravity' || item.platformId === 'antigravity_ide') {
              await useAccountStore.getState().switchAccount(item.id, item.platformId);
            } else if (item.platformId === 'claude_manager') {
              if (!item.claudeClient) throw new Error('请重新核对 Claude 客户端。');
              await useClaudeAccountStore.getState().switchAccount(item.id, item.claudeClient);
            } else await switchAccount(item.id);
            notifyActiveAccountChanged(item.platformId, item.id);
          },
          verify: isFlagshipActivePlatform(item.platformId)
            ? () => refreshPlatformActiveAccount(accountKeyForClient(item)) : undefined,
          syncDevice: () => syncSwitchDevice(item),
        });
        setItems(readSnapshot());
        emitMascotFeedback(result.isWarning ? 'attention' : 'success', result.message || `已切换到「${maskedLabel}」`);
        return result;
      } catch (err) {
        emitMascotFeedback('attention', '未确认切换结果，请检查当前账号。');
        throw err;
      }
    },
    [readSnapshot],
  );

  const canRemove = useCallback((pid: PlatformId) => {
    const state = STORE_MAP[pid]?.getState();
    return Boolean(state?.deleteAccounts || state?.deleteAccount);
  }, []);

  const removeMany = useCallback(
    async (list: UnifiedVaultAccount[]) => {
      if (!isTauriRuntime()) throw new Error('浏览器预览环境不支持删除操作。');
      const byPlatform = new Map<PlatformId, string[]>();
      list.forEach((a) => {
        const arr = byPlatform.get(a.platformId) ?? [];
        arr.push(a.id);
        byPlatform.set(a.platformId, arr);
      });
      // 混合平台先统一检查支持范围，不能跳过某个平台后显示全部成功。
      for (const pid of byPlatform.keys()) {
        if (!canRemove(pid)) throw new Error('所选平台中有账号暂不支持移除。请按平台分别操作。');
      }
      for (const [pid, ids] of byPlatform.entries()) {
        const st = STORE_MAP[pid]?.getState();
        if (st?.deleteAccounts) await st.deleteAccounts(ids);
        else if (st?.deleteAccount) {
          for (const id of ids) await st.deleteAccount(id);
        }
      }
      setItems(readSnapshot());
    },
    [readSnapshot, canRemove],
  );

  const updateTags = useCallback(
    async (item: UnifiedVaultAccount, tags: string[]) => {
      if (!isTauriRuntime()) throw new Error('浏览器预览环境无法保存标签。');
      await updateTagsReal(item.platformId, item.id, tags);
      await STORE_MAP[item.platformId]?.getState().fetchAccounts?.();
      setItems(readSnapshot());
    },
    [readSnapshot],
  );

  const updateNote = useCallback(
    async (item: UnifiedVaultAccount, note: string) => {
      if (!isTauriRuntime()) throw new Error('浏览器预览环境无法保存备注。');
      await updateNoteReal(item.platformId, item.id, note);
      await STORE_MAP[item.platformId]?.getState().fetchAccounts?.();
      setItems(readSnapshot());
    },
    [readSnapshot],
  );

  const importFromLocal = useCallback(
    async (pid: PlatformId): Promise<string> => {
      if (!isTauriRuntime()) {
        throw new Error('当前为浏览器预览环境，请在桌面端读取本机登录账号（已禁用假示例回退）。');
      }
      emitMascotBusy(`正在读取本机 ${getPlatformCapabilities(pid).label} 登录…`);
      try {
        const msg = await importLocalReal(pid);
        await STORE_MAP[pid]?.getState().fetchAccounts?.();
        setItems(readSnapshot());
        emitMascotFeedback('success', msg);
        return msg;
      } catch (err) {
        emitMascotIdle();
        throw err;
      }
    },
    [readSnapshot],
  );

  const importFromJson = useCallback(
    async (pid: PlatformId, jsonContent: string): Promise<number> => {
      if (!isTauriRuntime()) {
        throw new Error('当前为浏览器预览环境，请在桌面端执行 JSON 导入。');
      }
      const count = await importJsonReal(pid, jsonContent);
      await STORE_MAP[pid]?.getState().fetchAccounts?.();
      setItems(readSnapshot());
      return count;
    },
    [readSnapshot],
  );

  const importAntigravityExtension = useCallback(async (): Promise<number> => {
    if (!isTauriRuntime()) throw new Error('请在桌面端从扩展同步 Antigravity 账号。');
    const count = await syncFromExtension();
    await STORE_MAP.antigravity?.getState().fetchAccounts?.();
    setItems(readSnapshot());
    return count;
  }, [readSnapshot]);

  return {
    items,
    activeStates,
    loading,
    refreshSummary,
    refresh,
    cancelRefresh,
    refreshAccount,
    refreshSubscription,
    switchTo,
    canRemove,
    removeMany,
    updateTags,
    updateNote,
    importFromLocal,
    importFromJson,
    importAntigravityExtension,
  };
}

export function useVaultProviders(target: PlatformId | 'all') {
  const [providers, setProviders] = useState<CustomProviderItem[]>([]);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      if (isTauriRuntime()) {
        const list = await listDpapiCustomProviders();
        setProviders(target === 'all' ? list : list.filter((p) => p.platformId === target));
        return;
      }
      const preview = readPreviewProviders();
      setProviders(target === 'all' ? preview : preview.filter((p) => p.platformId === target));
    } finally {
      setLoading(false);
    }
  }, [target]);

  useEffect(() => {
    void load();
  }, [load]);

  const saveProvider = useCallback(
    async (
      pid: PlatformId,
      input: {
        id?: string;
        name: string;
        baseUrl: string;
        apiKey: string;
        defaultModel: string;
        modelMapping?: Record<string, string>;
        notes?: string;
      },
    ) => {
      if (isTauriRuntime()) {
        await saveDpapiCustomProvider({
          id: input.id,
          platformId: pid,
          name: input.name,
          baseUrl: input.baseUrl,
          apiKey: input.apiKey,
          defaultModel: input.defaultModel,
          modelMapping: input.modelMapping,
          notes: input.notes,
        });
        await load();
        emitMascotFeedback('success', `供应商「${input.name}」已保存（Key 已 DPAPI 加密）`);
        return;
      }

      const all = readPreviewProviders();
      const now = Date.now();
      const nextItem: CustomProviderItem = {
        id: input.id || `prov-${now}`,
        platformId: pid,
        name: input.name,
        baseUrl: input.baseUrl,
        defaultModel: input.defaultModel,
        modelMapping: input.modelMapping,
        notes: input.notes,
        source: 'manual',
        apiKeyMasked: input.apiKey ? maskApiKey(input.apiKey) : undefined,
        hasApiKeyStored: false,
        active: false,
        updatedAt: now,
      };
      const updated = input.id
        ? all.map((p) => (p.id === input.id ? { ...p, ...nextItem } : p))
        : [nextItem, ...all];
      writePreviewProviders(updated);
      await load();
    },
    [load],
  );

  const removeProvider = useCallback(
    async (item: CustomProviderItem) => {
      if (isTauriRuntime()) {
        await deleteDpapiCustomProvider(item.id);
        await load();
        return;
      }
      writePreviewProviders(readPreviewProviders().filter((p) => p.id !== item.id));
      await load();
    },
    [load],
  );

  const setActiveProvider = useCallback(
    async (item: CustomProviderItem) => {
      if (isTauriRuntime()) {
        await setActiveDpapiCustomProvider(item.platformId, item.id);
        await load();
        return;
      }
      const next = readPreviewProviders().map((p) =>
        p.platformId === item.platformId ? { ...p, active: p.id === item.id } : p,
      );
      writePreviewProviders(next);
      await load();
    },
    [load],
  );

  return {
    providers,
    loading,
    reload: load,
    saveProvider,
    removeProvider,
    setActiveProvider,
  };
}
