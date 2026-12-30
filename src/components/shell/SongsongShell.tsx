import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { TauriEvent } from '@tauri-apps/api/event';
import { useTranslation } from 'react-i18next';
import {
  Activity,
  Archive,
  ChevronDown,
  ChevronRight,
  Download,
  Fingerprint,
  Flame,
  Globe,
  GripVertical,
  HardDrive,
  HelpCircle,
  History,
  Home,
  LayoutGrid,
  Minus,
  Plus,
  Puzzle,
  RefreshCw,
  ScanText,
  ScrollText,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  Square,
  Users,
  X,
} from 'lucide-react';
import {
  buildGlobalSearchCatalog,
  searchGlobalCatalog,
  type GlobalSearchAction,
  type GlobalSearchIconKind,
} from '../../services/globalSearchCatalog';
import type { Page } from '../../types/navigation';
import type { UpdateAction } from '../../types/updater';
import {
  MENU_VISIBLE_PLATFORM_IDS,
  PLATFORM_PAGE_MAP,
  type PlatformId,
} from '../../types/platform';
import { renderPlatformIcon, getPlatformLabel } from '../../utils/platformMeta';
import { isAgentVerified } from '../../utils/platformVerification';
import { AgentVerificationBadge } from '../common/AgentVerificationBadge';
import { SearchInput } from '../ui/SearchInput';
import { resolvePlatformIdFromPage } from '../../utils/accountSyncEvents';
import { subscribeTauriEvent } from '../../utils/tauriEventListener';
import { useVaultAccounts } from '../../services/songsongVaultService';
import { useExtensionCoverage } from '../../services/extensionCoverageService';
import { useAgentTreeStore } from '../../stores/useAgentTreeStore';
import { usePrivacyOverview, usePrivacyOverviewStore } from '../../stores/usePrivacyOverviewStore';
import { useReturnTaskStore } from '../../stores/useReturnTaskStore';
import { SongsongMascot } from '../mascot/SongsongMascot';
import {
  getMascotPerchEnabled,
  subscribeMascot,
} from '../mascot/mascotStore';
import type { MascotQuickActionId } from '../mascot/mascotContext';
import { invoke } from '@tauri-apps/api/core';
import { isTauriRuntime } from '../../services/privacyShieldService';
import { requestOpenVaultAddModal } from '../../pages/SongsongAccountVaultPage';
import { AmbientThemeSwitcher } from './AmbientThemeSwitcher';
import './SongsongShell.css';

interface SongsongShellProps {
  page: Page;
  setPage: (page: Page) => void;
  onOpenLogViewer: () => void;
  updateAction?: UpdateAction;
  updateRemindersEnabled?: boolean;
  onOpenUpdateModal?: () => void;
  children: ReactNode;
}

type TreeSection = 'vault' | 'privacy' | 'insights' | 'extensions' | 'data' | 'other';

const PLATFORM_PAGES = new Set<Page>([
  'overview',
  'claude-cli',
  'gemini-desktop',
  ...(Object.values(PLATFORM_PAGE_MAP) as Page[]),
]);

function resolveTreeSection(page: Page): TreeSection {
  if (page === 'privacy-shield') return 'privacy';
  if (page === 'usage-forecast') return 'insights';
  if (page === 'extensions-hub' || page === 'mcp-manager' || page === 'skills-manager') {
    return 'extensions';
  }
  if (page === 'data-manager') return 'data';
  if (page === 'codex-api-service' || page === 'model-providers') return 'other';
  if (PLATFORM_PAGES.has(page)) return 'vault';
  return 'other';
}

function resolveCurrentWindowSafe() {
  try {
    return getCurrentWindow();
  } catch {
    return null;
  }
}

interface PaletteItem {
  id: string;
  label: string;
  group: string;
  hint?: string;
  icon?: ReactNode;
  run: () => void;
}

export function SongsongShell({
  page,
  setPage,
  onOpenLogViewer,
  updateAction,
  updateRemindersEnabled = true,
  onOpenUpdateModal,
  children,
}: SongsongShellProps) {
  const { t } = useTranslation();
  const currentWindow = useMemo(resolveCurrentWindowSafe, []);
  const section = resolveTreeSection(page);
  const isTreeSection = section !== 'other';

  const selectedAgent = useAgentTreeStore((s) => s.selectedAgent);
  const primaryAgents = useAgentTreeStore((s) => s.primaryAgents);
  const setSelectedAgent = useAgentTreeStore((s) => s.setSelectedAgent);
  const promoteToPrimary = useAgentTreeStore((s) => s.promoteToPrimary);
  const demoteFromPrimary = useAgentTreeStore((s) => s.demoteFromPrimary);

  const [draggingId, setDraggingId] = useState<PlatformId | null>(null);
  const [dropZone, setDropZone] = useState<'primary' | 'others' | null>(null);
  const [dropBeforeId, setDropBeforeId] = useState<PlatformId | null>(null);

  const vaultAll = useVaultAccounts('all');
  const coverage = useExtensionCoverage();
  const { privacy, refresh: refreshPrivacy } = usePrivacyOverview(vaultAll.items);

  const [maximized, setMaximized] = useState(false);
  const [perchEnabled, setPerchEnabled] = useState<boolean>(getMascotPerchEnabled);
  const [perchMode, setPerchMode] = useState<'perched' | 'docked' | 'hidden'>(() =>
    isTauriRuntime() ? 'hidden' : 'docked',
  );
  const [perchAnchorRight, setPerchAnchorRight] = useState<number>(250);
  const perchSlotRef = useRef<HTMLSpanElement | null>(null);
  const [moreExpanded, setMoreExpanded] = useState(false);
  const [drawerQuery, setDrawerQuery] = useState('');
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteQuery, setPaletteQuery] = useState('');
  const [paletteIndex, setPaletteIndex] = useState(0);
  const paletteInputRef = useRef<HTMLInputElement | null>(null);
  const returnTask = useReturnTaskStore((s) => s.returnTask);
  const clearReturnTask = useReturnTaskStore((s) => s.clearReturnTask);

  // Principle 01 (Value First): never block first launch with an onboarding modal.
  // Clear return-to-task bar automatically once the user arrives back at the target page.
  useEffect(() => {
    if (returnTask && page === returnTask.targetPage) {
      clearReturnTask();
    }
  }, [clearReturnTask, page, returnTask]);

  // Listen for lightweight in-app navigation requests (e.g. from Privacy Shield "松松的数据" modal).
  useEffect(() => {
    const onNav = (e: Event) => {
      const target = (e as CustomEvent<{ page?: Page }>).detail?.page;
      if (target) setPage(target);
    };
    window.addEventListener('songsong-navigate', onNav);
    return () => window.removeEventListener('songsong-navigate', onNav);
  }, [setPage]);


  const accountPlatforms = useMemo<PlatformId[]>(
    () => MENU_VISIBLE_PLATFORM_IDS.filter((id) => id !== 'codex_api_service'),
    [],
  );

  // Sync selected Agent when switching between platform vault pages.
  useEffect(() => {
    if (section === 'vault') {
      if (page === 'overview') {
        const cur = useAgentTreeStore.getState().selectedAgent;
        if (cur !== 'antigravity' && cur !== 'antigravity_ide' && cur !== 'all') {
          setSelectedAgent('all');
        }
      } else {
        const pid = resolvePlatformIdFromPage(page) as PlatformId | null;
        if (pid) {
          setSelectedAgent(pid);
          if (!primaryAgents.includes(pid)) setMoreExpanded(true);
        }
      }
    }
  }, [isTreeSection, page, primaryAgents, section, setSelectedAgent]);

  useEffect(() => {
    return subscribeMascot((event) => {
      if (event.type === 'perch') setPerchEnabled(event.enabled);
    });
  }, []);

  useEffect(() => {
    if (!isTauriRuntime()) {
      setPerchMode(page === 'dashboard' ? 'hidden' : 'docked');
      return;
    }
    const unlisten = subscribeTauriEvent<{ mode: 'perched' | 'docked' | 'hidden'; anchorRightPx: number }>(
      'mascot-perch:mode',
      (event) => {
        if (!event.payload) return;
        setPerchMode(event.payload.mode);
        if (typeof event.payload.anchorRightPx === 'number') {
          setPerchAnchorRight(event.payload.anchorRightPx);
        }
      },
    );
    return () => {
      unlisten();
    };
  }, [page]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    const suppressed = page === 'dashboard';
    const syncSlot = () => {
      const slot = perchSlotRef.current;
      const rightInsetPx =
        slot && !suppressed
          ? Math.max(0, Math.round(window.innerWidth - slot.getBoundingClientRect().right))
          : undefined;
      void invoke<{ mode: 'perched' | 'docked' | 'hidden'; anchorRightPx: number }>(
        'sync_mascot_perch',
        { enabled: perchEnabled, suppressed, rightInsetPx },
      )
        .then((res) => {
          if (!res) return;
          setPerchMode(res.mode);
          if (typeof res.anchorRightPx === 'number') {
            setPerchAnchorRight(res.anchorRightPx);
          }
        })
        .catch(() => {
          setPerchMode(suppressed ? 'hidden' : 'docked');
        });
    };
    const raf = window.requestAnimationFrame(syncSlot);
    window.addEventListener('resize', syncSlot);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener('resize', syncSlot);
    };
  }, [page, perchEnabled, perchMode]);

  const handleMascotQuickAction = (actionId: MascotQuickActionId) => {
    switch (actionId) {
      case 'check_text':
        try {
          sessionStorage.setItem('songsong.privacy_open_tab', 'redact');
        } catch {}
        setPage('privacy-shield');
        break;
      case 'open_leak_help':
        setPage('privacy-shield');
        break;
      case 'open_accounts':
        setPage('overview');
        break;
      case 'add_account':
        requestOpenVaultAddModal();
        setPage('overview');
        break;
      case 'open_privacy':
        setPage('privacy-shield');
        break;
      case 'open_settings':
        setPage('settings');
        break;
      case 'open_home':
      case 'rescan':
      default:
        setPage('dashboard');
        break;
    }
  };

  useEffect(() => {
    // 非首页启动时也使用相同的检查流程；首页和防护页已有自己的刷新入口。
    const current = usePrivacyOverviewStore.getState();
    if (page !== 'dashboard' && page !== 'privacy-shield' && !current.report && !current.checking) {
      void refreshPrivacy().catch(() => {});
    }
  }, [page, refreshPrivacy]);

  useEffect(() => {
    if (!currentWindow) return;
    let active = true;
    const refresh = () => {
      void currentWindow
        .isMaximized()
        .then((v) => {
          if (active) setMaximized(v);
        })
        .catch(() => {});
    };
    const unsubscribe = subscribeTauriEvent(TauriEvent.WINDOW_RESIZED, refresh, {
      target: { kind: 'Window', label: currentWindow.label },
    });
    refresh();
    return () => {
      active = false;
      unsubscribe();
    };
  }, [currentWindow]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((prev) => {
          const next = !prev;
          if (next) {
            setPaletteQuery('');
            setPaletteIndex(0);
          }
          return next;
        });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    if (paletteOpen) {
      window.setTimeout(() => paletteInputRef.current?.focus(), 0);
    }
  }, [paletteOpen]);

  const filteredPlatforms = useMemo(() => {
    const q = drawerQuery.trim().toLowerCase();
    const byId = new Map<PlatformId, { id: PlatformId; label: string; targetPage: Page }>(
      accountPlatforms.map((id) => [
        id,
        { id, label: getPlatformLabel(id, t), targetPage: PLATFORM_PAGE_MAP[id] },
      ]),
    );
    const primaryOrdered = primaryAgents
      .map((id) => byId.get(id))
      .filter((x): x is { id: PlatformId; label: string; targetPage: Page } => Boolean(x));
    const primarySet = new Set<PlatformId>(primaryAgents);
    const othersOrdered = accountPlatforms
      .filter((id) => !primarySet.has(id))
      .map((id) => byId.get(id))
      .filter((x): x is { id: PlatformId; label: string; targetPage: Page } => Boolean(x));
    const matchFn = (item: { id: PlatformId; label: string }) =>
      !q || item.label.toLowerCase().includes(q) || item.id.toLowerCase().includes(q);
    return {
      primary: primaryOrdered.filter(matchFn),
      others: othersOrdered.filter(matchFn),
      searching: Boolean(q),
    };
  }, [accountPlatforms, drawerQuery, primaryAgents, t]);

  // Build expandable account child nodes for 画像用量 view.
  const accountsByAgent = useMemo(() => {
    const map = new Map<PlatformId, Array<{ id: string; label: string }>>();
    const seen = new Set<string>();
    vaultAll.items.forEach((item) => {
      const treeAgent: PlatformId =
        item.platformId === 'antigravity_ide' ? 'antigravity' : item.platformId;
      const dedupeKey = `${treeAgent}:${item.id}`;
      if (seen.has(dedupeKey)) return;
      seen.add(dedupeKey);
      const list = map.get(treeAgent) ?? [];
      list.push({ id: item.id, label: item.label });
      map.set(treeAgent, list);
    });
    return map;
  }, [vaultAll.items]);

  const handleSelectTopAll = () => {
    setSelectedAgent('all');
    if (section === 'vault') setPage('overview');
  };

  const handleSelectAgent = (id: PlatformId, targetPage: Page) => {
    setSelectedAgent(id);
    if (section === 'vault') {
      setPage(targetPage);
    } else if (section === 'other') {
      setPage(targetPage);
    }
  };

  const drawerMeta = useMemo(() => {
    if (section === 'privacy') {
      return {
        title: '防护范围',
        allLabel: '全局默认',
        allIcon: <ShieldCheck size={14} />,
      };
    }
    if (section === 'insights') {
      return {
        title: '选择平台',
        allLabel: '全部平台',
        allIcon: <Activity size={14} />,
      };
    }
    if (section === 'extensions') {
      return {
        title: '技能与 MCP',
        allLabel: '全部技能和工具',
        allIcon: <Puzzle size={14} />,
      };
    }
    if (section === 'data') {
      return {
        title: '数据管理',
        allLabel: '全部平台',
        allIcon: <HardDrive size={14} />,
      };
    }
    return {
      title: `账号中心 (${accountPlatforms.length})`,
      allLabel: '全部账号',
      allIcon: <LayoutGrid size={14} />,
    };
  }, [accountPlatforms.length, section]);

  const railItems: Array<{
    id: string;
    label: string;
    page: Page;
    icon: ReactNode;
    active: boolean;
    onClick?: () => void;
  }> = [
    {
      id: 'dashboard',
      label: '工作台',
      page: 'dashboard',
      icon: <Home size={18} strokeWidth={1.8} />,
      active: page === 'dashboard',
    },
    {
      id: 'overview',
      label: '账号中心',
      page: 'overview',
      icon: <Users size={18} strokeWidth={1.8} />,
      active: section === 'vault',
      onClick: () => {
        if (selectedAgent !== 'all') {
          setPage(PLATFORM_PAGE_MAP[selectedAgent]);
        } else {
          setPage('overview');
        }
      },
    },
    {
      id: 'privacy-shield',
      label: '隐私防护',
      page: 'privacy-shield',
      icon: <ShieldCheck size={18} strokeWidth={1.8} />,
      active: section === 'privacy',
      onClick: () => {
        setPage('privacy-shield');
      },
    },
    {
      id: 'usage-forecast',
      label: '对象刻画',
      page: 'usage-forecast',
      icon: <Activity size={18} strokeWidth={1.8} />,
      active: section === 'insights',
      onClick: () => {
        setPage('usage-forecast');
      },
    },
    {
      id: 'extensions-hub',
      label: '技能MCP',
      page: 'extensions-hub',
      icon: <Puzzle size={18} strokeWidth={1.8} />,
      active: section === 'extensions',
      onClick: () => {
        setPage('extensions-hub');
      },
    },
    {
      id: 'data-manager',
      label: '数据管理',
      page: 'data-manager',
      icon: <HardDrive size={18} strokeWidth={1.8} />,
      active: section === 'data',
      onClick: () => {
        setPage('data-manager');
      },
    },
  ];

  const renderSearchIcon = (kind: GlobalSearchIconKind, platformId?: PlatformId) => {
    switch (kind) {
      case 'home': return <Home size={14} />;
      case 'users': return <Users size={14} />;
      case 'shield': return <ShieldCheck size={14} />;
      case 'activity': return <Activity size={14} />;
      case 'puzzle': return <Puzzle size={14} />;
      case 'hard-drive': return <HardDrive size={14} />;
      case 'settings': return <Settings size={14} />;
      case 'plus': return <Plus size={14} />;
      case 'globe': return <Globe size={14} />;
      case 'fingerprint': return <Fingerprint size={14} />;
      case 'archive': return <Archive size={14} />;
      case 'history': return <History size={14} />;
      case 'flame': return <Flame size={14} />;
      case 'download': return <Download size={14} />;
      case 'log': return <ScrollText size={14} />;
      case 'scan': return <ScanText size={14} />;
      case 'account':
      default:
        return platformId ? renderPlatformIcon(platformId, 14) : <Users size={14} />;
    }
  };

  const executeSearchAction = (action: GlobalSearchAction) => {
    switch (action.kind) {
      case 'open_add_account':
        requestOpenVaultAddModal();
        setSelectedAgent('all');
        setPage('overview');
        break;
      case 'privacy_tab':
        try {
          window.sessionStorage.setItem('songsong.privacy_open_tab', action.tab);
        } catch {}
        window.dispatchEvent(new CustomEvent('songsong:privacy:set-tab', { detail: { tab: action.tab } }));
        setPage('privacy-shield');
        break;
      case 'privacy_support_scope':
        setPage('privacy-shield');
        window.setTimeout(() => {
          window.dispatchEvent(new CustomEvent('privacy-open-support-scope'));
        }, 60);
        break;
      case 'settings_focus':
        try {
          if (action.focus === 'recovery') {
            window.sessionStorage.setItem('songsong.settings.recovery', '1');
          } else {
            window.sessionStorage.setItem('songsong.settings.focus', 'backup');
          }
        } catch {}
        setPage('settings');
        break;
      case 'check_update':
        window.dispatchEvent(new CustomEvent('update-check-requested', { detail: { source: 'manual' } }));
        break;
      case 'open_logs':
        onOpenLogViewer();
        break;
      case 'account': {
        const treeAgent: PlatformId =
          action.platformId === 'antigravity_ide' ? 'antigravity' : action.platformId;
        setSelectedAgent(treeAgent);
        setPage(PLATFORM_PAGE_MAP[treeAgent] ?? 'overview');
        break;
      }
      case 'page':
        if (action.selectAgent) setSelectedAgent(action.selectAgent);
        if (action.page.startsWith('pf:')) {
          const pid = action.page.slice(3) as PlatformId;
          setPage(PLATFORM_PAGE_MAP[pid] ?? 'overview');
        } else {
          setPage(action.page as Page);
        }
        break;
    }
  };

  const paletteItems = useMemo<PaletteItem[]>(() => {
    const platformLabels: Partial<Record<PlatformId, string>> = {};
    for (const id of accountPlatforms) {
      platformLabels[id] = getPlatformLabel(id, t);
    }
    const catalog = buildGlobalSearchCatalog({
      platformLabels,
      accounts: vaultAll.items.map((acc) => ({
        id: acc.id,
        platformId: acc.platformId,
        label: acc.label,
        subLabel: acc.subLabel,
        planBadge: acc.planBadge,
        tags: acc.extras.tags,
        active: acc.active,
      })),
    });
    return searchGlobalCatalog(catalog, paletteQuery).map((entry) => ({
      id: entry.id,
      label: entry.label,
      group: entry.group,
      hint: entry.hint,
      icon: renderSearchIcon(entry.iconKind, entry.platformId),
      run: () => executeSearchAction(entry.action),
    }));
  }, [accountPlatforms, onOpenLogViewer, paletteQuery, setPage, setSelectedAgent, t, vaultAll.items]);

  const handlePaletteKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      setPaletteOpen(false);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setPaletteIndex((i) => Math.min(Math.max(paletteItems.length - 1, 0), i + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setPaletteIndex((i) => Math.max(0, i - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const target = paletteItems[paletteIndex];
      if (target) {
        target.run();
        setPaletteOpen(false);
      }
    }
  };

  const renderCoverageBadge = (pid: PlatformId) => {
    if (section !== 'extensions') return null;
    const cov = coverage.byAgent[pid];
    if (!cov) return null;
    const installed = cov.mcpInstalled + cov.skillsInstalled;
    if (installed <= 0) return null;
    return (
      <span
        className="ss-drawer-count"
        title={`已启用 ${cov.mcpInstalled} 个 MCP · ${cov.skillsInstalled} 个技能`}
      >
        {installed}
      </span>
    );
  };

  const clearDragState = () => {
    setDraggingId(null);
    setDropZone(null);
    setDropBeforeId(null);
  };

  const handleDropToPrimary = (e: React.DragEvent, beforeId?: PlatformId) => {
    e.preventDefault();
    e.stopPropagation();
    const rawId = (e.dataTransfer.getData('text/plain') || draggingId) as PlatformId;
    if (rawId && accountPlatforms.includes(rawId)) {
      promoteToPrimary(rawId, beforeId);
    }
    clearDragState();
  };

  const handleDropToOthers = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const rawId = (e.dataTransfer.getData('text/plain') || draggingId) as PlatformId;
    if (rawId && accountPlatforms.includes(rawId)) {
      demoteFromPrimary(rawId);
    }
    clearDragState();
  };

  const renderPlatformNode = (
    item: { id: PlatformId; label: string; targetPage: Page },
    zone: 'primary' | 'others',
  ) => {
    const active =
      selectedAgent === item.id &&
      (section !== 'vault' || page === item.targetPage || (item.id === 'claude_manager' && page === 'claude-cli'));
    const verified = isAgentVerified(item.id);
    const childAccounts = section === 'privacy' ? (accountsByAgent.get(item.id) ?? []) : [];
    const isDragging = draggingId === item.id;
    const isInsertBefore = zone === 'primary' && dropZone === 'primary' && dropBeforeId === item.id && draggingId !== item.id;

    return (
      <div
        key={item.id}
        className={`ss-drawer-node${isDragging ? ' is-dragging' : ''}${isInsertBefore ? ' is-drop-before' : ''}`}
        onDragOver={
          zone === 'primary'
            ? (e) => {
                e.preventDefault();
                e.stopPropagation();
                setDropZone('primary');
                setDropBeforeId(item.id);
              }
            : undefined
        }
        onDrop={zone === 'primary' ? (e) => handleDropToPrimary(e, item.id) : undefined}
      >
        <button
          type="button"
          draggable={!filteredPlatforms.searching}
          onDragStart={(e) => {
            setDraggingId(item.id);
            e.dataTransfer.effectAllowed = 'move';
            e.dataTransfer.setData('text/plain', item.id);
          }}
          onDragEnd={clearDragState}
          className={`ss-drawer-item${active ? ' is-active' : ''}${verified ? '' : ' is-unverified'}`}
          title={
            verified
              ? zone === 'primary'
                ? '拖动排序，或拖到「更多平台」收起'
                : '拖到「常用平台」即可置顶'
              : '未做过实测验证，暂不清楚实际表现与可用情况'
          }
          onClick={() => handleSelectAgent(item.id, item.targetPage)}
        >
          {!filteredPlatforms.searching && (
            <GripVertical size={11} className="ss-drag-grip" aria-hidden="true" />
          )}
          <span className="ss-drawer-item-icon">{renderPlatformIcon(item.id, 15)}</span>
          <span className="ss-drawer-item-label">{item.label}</span>
          {!verified && (
            <AgentVerificationBadge platformId={item.id} variant="compact" />
          )}
          {renderCoverageBadge(item.id)}
          {section === 'privacy' && childAccounts.length > 0 && (
            <span className="ss-drawer-count">{childAccounts.length}</span>
          )}
        </button>
      </div>
    );
  };

  const pillState = {
    label: privacy.scope === 'all' ? privacy.conclusion.pillLabel
      : `${getPlatformLabel(privacy.scope, t)} · ${privacy.conclusion.pillLabel}`,
    tone: privacy.conclusion.pillTone,
  };
  const scoreState =
    pillState.tone === 'safe' ? 'safe' : pillState.tone === 'warning' ? 'warning' : pillState.tone === 'risk' ? 'risk' : undefined;
  const showOthers = filteredPlatforms.searching || moreExpanded;
  const showUpdatePill = Boolean(
    updateAction
    && updateAction.state !== 'hidden'
    && (updateRemindersEnabled || updateAction.state !== 'available'),
  );
  const updatePillLabel = updateAction
    ? updateAction.state === 'downloading'
      ? `更新中 ${Math.max(0, Math.min(100, Math.round(updateAction.progress)))}%`
      : updateAction.state === 'ready'
        ? `重启更新${updateAction.version ? ` v${updateAction.version}` : ''}`
        : updateAction.state === 'installing' || updateAction.state === 'authorizing'
          ? '正在安装更新…'
          : `新版本${updateAction.version ? ` v${updateAction.version}` : ''}`
    : '';

  return (
    <div className="ss-shell">
      {/* Zone 1: Unified 42px Native Titlebar */}
      <header className="ss-titlebar" data-tauri-drag-region>
        <div className="ss-tb-left">
          <button
            type="button"
            className="ss-brand-btn"
            onClick={() => setPage('dashboard')}
            title="返回 Privacy Cockpit"
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path
                d="M12 2.4L4.4 5.6v5.7c0 4.9 3.2 9.4 7.6 10.7 4.4-1.3 7.6-5.8 7.6-10.7V5.6L12 2.4z"
                fill="currentColor"
                fillOpacity="0.16"
                stroke="currentColor"
                strokeWidth="1.65"
                strokeLinejoin="round"
              />
              <path
                d="M14.6 8.3c-1.8-.3-3.5.7-4.1 2.4-.5 1.4-.1 3 .9 4 .8.8 2 1.1 3.1.8-1-.3-1.7-1.1-1.8-2.1-.1-1.2.6-2.3 1.7-2.6.6-.2 1.2-.1 1.7.2-.2-1.3-.7-2.5-1.5-2.7z"
                fill="currentColor"
              />
              <circle cx="9.6" cy="9.2" r="1.15" fill="currentColor" />
            </svg>
            <span className="ss-brand-name">Privacy Cockpit</span>
          </button>

          <span className="ss-tb-divider" aria-hidden="true" />

          <button
            type="button"
            className="ss-score-pill"
            data-state={scoreState}
            onClick={() => {
              setSelectedAgent('all');
              setPage('privacy-shield');
            }}
            title="打开隐私防护"
          >
            <span className="ss-score-dot" aria-hidden="true" />
            <span>{pillState.label}</span>
          </button>
        </div>

        <div className="ss-tb-center" data-tauri-drag-region>
          <button
            type="button"
            className="ss-cmd-trigger"
            onClick={() => {
              setPaletteQuery('');
              setPaletteIndex(0);
              setPaletteOpen(true);
            }}
            aria-label="打开命令面板"
          >
            <Search size={13} aria-hidden="true" />
            <span className="ss-cmd-placeholder">搜功能、操作或设置…</span>
            <kbd className="ss-kbd">Ctrl K</kbd>
          </button>
        </div>

        <div className="ss-tb-right">
          {showUpdatePill && updateAction && (
            <button
              type="button"
              className="ss-update-pill"
              data-state={updateAction.state === 'authorizing' ? 'installing' : updateAction.state}
              onClick={() => onOpenUpdateModal?.()}
              disabled={updateAction.state === 'installing'}
              title={updatePillLabel}
              aria-label={updatePillLabel}
            >
              {updateAction.state === 'downloading'
                || updateAction.state === 'installing'
                || updateAction.state === 'authorizing' ? (
                <RefreshCw size={12} className="ss-update-spin" aria-hidden="true" />
              ) : updateAction.state === 'ready' ? (
                <Sparkles size={12} aria-hidden="true" />
              ) : (
                <Download size={12} aria-hidden="true" />
              )}
              <span>{updatePillLabel}</span>
            </button>
          )}
          {page !== 'dashboard' && perchMode === 'perched' ? (
            <span ref={perchSlotRef} className="ss-perch-slot" aria-hidden="true" />
          ) : page !== 'dashboard' ? (
            <SongsongMascot
              variant="topbar"
              page={page}
              onQuickAction={handleMascotQuickAction}
            />
          ) : null}
          <AmbientThemeSwitcher />

          <div className="ss-win-controls" aria-label="窗口控制">
            <button
              type="button"
              className="ss-win-btn"
              title="最小化"
              aria-label="最小化"
              onClick={() => void currentWindow?.minimize().catch(() => {})}
            >
              <Minus size={12} />
            </button>
            <button
              type="button"
              className="ss-win-btn"
              title={maximized ? '还原' : '最大化'}
              aria-label={maximized ? '还原' : '最大化'}
              onClick={() => void currentWindow?.toggleMaximize().catch(() => {})}
            >
              <Square size={10} />
            </button>
            <button
              type="button"
              className="ss-win-btn is-close"
              title="关闭"
              aria-label="关闭"
              onClick={() => void currentWindow?.close().catch(() => {})}
            >
              <X size={13} />
            </button>
          </div>
        </div>
      </header>

      {/* Main Body: Slim 6-item Rail + Shared 216px Agent Tree + Canvas */}
      <div className="ss-body">
        {page !== 'dashboard' && perchMode === 'perched' && (
          <SongsongMascot
            variant="perch-popover"
            page={page}
            anchorRightPx={perchAnchorRight}
            onQuickAction={handleMascotQuickAction}
          />
        )}
        <nav className="ss-rail" aria-label="主导航">
          <div className="ss-rail-top">
            {railItems.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`ss-rail-item${item.active ? ' is-active' : ''}`}
                aria-current={item.active ? 'page' : undefined}
                onClick={() => {
                  if (item.onClick) item.onClick();
                  else setPage(item.page);
                }}
              >
                <span className="ss-rail-icon">{item.icon}</span>
                <span className="ss-rail-label">{item.label}</span>
              </button>
            ))}
          </div>

          <div className="ss-rail-bottom">
            <button
              type="button"
              className={`ss-rail-item${page === 'settings' ? ' is-active' : ''}`}
              aria-current={page === 'settings' ? 'page' : undefined}
              onClick={() => setPage('settings')}
            >
              <span className="ss-rail-icon">
                <Settings size={18} strokeWidth={1.8} />
              </span>
              <span className="ss-rail-label">设置</span>
            </button>
          </div>
        </nav>

        {/* Zone 3: Shared 216px Agent Navigation Tree (pinned open on Agent workspaces) */}
        {isTreeSection && (
          <aside className="ss-drawer" aria-label="选择平台">
            <div className="ss-drawer-head">
              <span className="ss-drawer-title">{drawerMeta.title}</span>
            </div>

            <div className="ss-drawer-search">
              <SearchInput
                value={drawerQuery}
                onChange={setDrawerQuery}
                placeholder="搜索平台"
                ariaLabel="搜索平台"
              />
            </div>

            <div className="ss-drawer-list">
              <button
                type="button"
                className={`ss-drawer-item${selectedAgent === 'all' ? ' is-active' : ''}`}
                onClick={handleSelectTopAll}
              >
                <span className="ss-drawer-item-icon">{drawerMeta.allIcon}</span>
                <span className="ss-drawer-item-label">{drawerMeta.allLabel}</span>
              </button>

              {!filteredPlatforms.searching || filteredPlatforms.primary.length > 0 ? (
                <div
                  className={`ss-drawer-group ss-drop-zone${dropZone === 'primary' ? ' is-drop-active' : ''}`}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDropZone('primary');
                    setDropBeforeId(null);
                  }}
                  onDragLeave={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                      setDropZone(null);
                      setDropBeforeId(null);
                    }
                  }}
                  onDrop={(e) => handleDropToPrimary(e)}
                >
                  <div className="ss-drawer-group-label">
                    常用平台 ({filteredPlatforms.primary.length})
                  </div>
                  {filteredPlatforms.primary.map((item) => renderPlatformNode(item, 'primary'))}
                  {filteredPlatforms.primary.length === 0 && !filteredPlatforms.searching && (
                    <div className="ss-drop-empty">把常用平台拖到这里</div>
                  )}
                </div>
              ) : null}

              {!filteredPlatforms.searching || filteredPlatforms.others.length > 0 ? (
                <div
                  className={`ss-drawer-group ss-drop-zone${dropZone === 'others' ? ' is-drop-active' : ''}`}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDropZone('others');
                    setDropBeforeId(null);
                  }}
                  onDragLeave={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                      setDropZone(null);
                    }
                  }}
                  onDrop={handleDropToOthers}
                >
                  <button
                    type="button"
                    className="ss-drawer-fold-btn"
                    aria-expanded={showOthers}
                    title="展开更多平台。拖到「常用平台」即可置顶。"
                    onClick={() => setMoreExpanded((v) => !v)}
                  >
                    {showOthers ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                    <span>更多平台 ({filteredPlatforms.others.length})</span>
                  </button>
                  {showOthers && filteredPlatforms.others.map((item) => renderPlatformNode(item, 'others'))}
                </div>
              ) : null}

              {filteredPlatforms.primary.length === 0 && filteredPlatforms.others.length === 0 && (
                <div className="ss-drawer-empty">没找到平台，请换个关键词</div>
              )}

              {section === 'privacy' && (
                <div className="ss-drawer-group" style={{ marginTop: 'auto', paddingTop: 10, borderTop: '1px solid var(--dt-border)' }}>
                  <button
                    type="button"
                    className="ss-drawer-item"
                    onClick={() => window.dispatchEvent(new CustomEvent('privacy-open-support-scope'))}
                  >
                    <span className="ss-drawer-item-icon"><HelpCircle size={14} /></span>
                    <span className="ss-drawer-item-label">支持范围</span>
                  </button>
                  <button
                    type="button"
                    className="ss-drawer-item"
                    onClick={() => setPage('settings')}
                  >
                    <span className="ss-drawer-item-icon"><Settings size={14} /></span>
                    <span className="ss-drawer-item-label">松松的数据</span>
                  </button>
                </div>
              )}
            </div>
          </aside>
        )}

        <main className="ss-main">
          {returnTask && page !== returnTask.targetPage && (
            <div className="ss-return-bar" role="region" aria-label="返回原任务">
              <button
                type="button"
                className="dt-btn dt-btn-sm ss-return-btn"
                onClick={() => {
                  const target = returnTask.targetPage;
                  clearReturnTask();
                  setPage(target);
                }}
              >
                ← 返回{returnTask.label}
              </button>
              {returnTask.contextHint && (
                <span className="ss-return-hint">{returnTask.contextHint}</span>
              )}
              <button
                type="button"
                className="dt-btn-ghost dt-btn-icon ss-return-close"
                aria-label="关闭返回提示"
                onClick={clearReturnTask}
              >
                <X size={13} aria-hidden="true" />
              </button>
            </div>
          )}
          <div className="main-wrapper ss-main-inner">{children}</div>
        </main>
      </div>

      {/* Built-in Ctrl+K Command Palette */}
      {paletteOpen && (
        <div
          className="ss-palette-backdrop"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setPaletteOpen(false);
          }}
        >
          <div className="ss-palette" role="dialog" aria-label="快速跳转">
            <div className="ss-palette-input-row">
              <Search size={15} className="ss-palette-search-icon" aria-hidden="true" />
              <input
                ref={paletteInputRef}
                type="text"
                value={paletteQuery}
                onChange={(e) => {
                  setPaletteQuery(e.target.value);
                  setPaletteIndex(0);
                }}
                onKeyDown={handlePaletteKeyDown}
                placeholder="搜功能、操作或设置（如 去敏 / 指纹 / 代理 / 预热 / 备份）…"
                aria-label="命令搜索"
              />
              <button
                type="button"
                className="ss-palette-esc"
                onClick={() => setPaletteOpen(false)}
              >
                ESC
              </button>
            </div>
            <div className="ss-palette-list" role="listbox">
              {paletteItems.length === 0 ? (
                <div className="ss-palette-empty">无匹配结果</div>
              ) : (
                paletteItems.map((item, idx) => {
                  const showGroupHead = idx === 0 || paletteItems[idx - 1].group !== item.group;
                  return (
                    <div key={item.id}>
                      {showGroupHead && (
                        <div className="ss-palette-group-head">{item.group}</div>
                      )}
                      <button
                        type="button"
                        role="option"
                        aria-selected={idx === paletteIndex}
                        className={`ss-palette-item${idx === paletteIndex ? ' is-selected' : ''}`}
                        onMouseEnter={() => setPaletteIndex(idx)}
                        onClick={() => {
                          item.run();
                          setPaletteOpen(false);
                        }}
                      >
                        <span className="ss-palette-item-icon">{item.icon}</span>
                        <span className="ss-palette-item-label">{item.label}</span>
                        {item.hint && (
                          <span className="ss-palette-item-group">{item.hint}</span>
                        )}
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
