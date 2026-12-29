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
  ChevronDown,
  ChevronRight,
  Download,
  GripVertical,
  HardDrive,
  HelpCircle,
  Home,
  LayoutGrid,
  Minus,
  Puzzle,
  RefreshCw,
  ScrollText,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  Square,
  Users,
  X,
} from 'lucide-react';
import type { Page } from '../../types/navigation';
import type { UpdateAction } from '../../types/updater';
import {
  MENU_VISIBLE_PLATFORM_IDS,
  PLATFORM_PAGE_MAP,
  type PlatformId,
} from '../../types/platform';
import { renderPlatformIcon, getPlatformLabel } from '../../utils/platformMeta';
import { getAgentVerification } from '../../utils/platformVerification';
import { AgentVerificationBadge } from '../common/AgentVerificationBadge';
import { resolvePlatformIdFromPage } from '../../utils/accountSyncEvents';
import { subscribeTauriEvent } from '../../utils/tauriEventListener';
import { scanPrivacyAudit } from '../../services/privacyShieldService';
import { cycleAmbientPreview } from '../../services/songsongAmbient';
import { useVaultAccounts } from '../../services/songsongVaultService';
import { useExtensionCoverage } from '../../services/extensionCoverageService';
import { useAgentTreeStore } from '../../stores/useAgentTreeStore';
import {
  auditAccountEgressConsistency,
  makeAccountPrivacyKey,
  useAccountPrivacyStore,
} from '../../stores/useAccountPrivacyStore';
import {
  computePrivacyPillStatus,
  isSocksProxyUrl,
  platformSupportsSocks5,
  type TopbarPillState,
} from '../../services/privacyStatusModel';
import { SongsongMascot } from '../mascot/SongsongMascot';
import { GUIDE_SEEN_KEY, SongsongGuideModal, type GuideMode } from '../guide/SongsongGuideModal';
import { AmbientThemeSwitcher } from './AmbientThemeSwitcher';
import './SongsongShell.css';

interface SongsongShellProps {
  page: Page;
  setPage: (page: Page) => void;
  onOpenLogViewer: () => void;
  guideRequest?: GuideMode | null;
  onGuideRequestHandled?: () => void;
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
  guideRequest,
  onGuideRequestHandled,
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
  const privacyProfiles = useAccountPrivacyStore((s) => s.profiles);

  const [maximized, setMaximized] = useState(false);
  const [moreExpanded, setMoreExpanded] = useState(false);
  const [drawerQuery, setDrawerQuery] = useState('');
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteQuery, setPaletteQuery] = useState('');
  const [paletteIndex, setPaletteIndex] = useState(0);
  const [privacyReport, setPrivacyReport] = useState<{
    scanned: boolean;
    backendConnected: boolean;
    highRiskCount: number;
    pendingCount: number;
    partialCount: number;
    unverifiedCount: number;
    allRequiredVerified: boolean;
  }>({
    scanned: false,
    backendConnected: false,
    highRiskCount: 0,
    pendingCount: 0,
    partialCount: 0,
    unverifiedCount: 0,
    allRequiredVerified: false,
  });
  const [guideOpen, setGuideOpen] = useState(false);
  const [guideMode, setGuideMode] = useState<GuideMode>('manual');
  const paletteInputRef = useRef<HTMLInputElement | null>(null);

  // First-launch 3-step ELI5 onboarding modal.
  useEffect(() => {
    try {
      if (window.localStorage.getItem(GUIDE_SEEN_KEY) !== '1') {
        setGuideMode('onboarding');
        setGuideOpen(true);
      }
    } catch {}
  }, []);

  useEffect(() => {
    if (guideRequest) {
      setGuideMode(guideRequest);
      setGuideOpen(true);
      onGuideRequestHandled?.();
    }
  }, [guideRequest, onGuideRequestHandled]);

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
    let active = true;
    void scanPrivacyAudit()
      .then((res) => {
        if (!active) return;
        const riskCount = res.dimensions.filter((d) => d.status === 'risk').length;
        const pendingCount = res.telemetrySwitches.filter((s) => !s.hardened).length;
        setPrivacyReport({
          scanned: res.backendConnected,
          backendConnected: res.backendConnected,
          highRiskCount: riskCount,
          pendingCount,
          partialCount: 0,
          unverifiedCount: res.backendConnected ? 1 : 0,
          allRequiredVerified: false,
        });
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [page]);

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

  const allActiveAccountKeys = useMemo(() => {
    const out: Array<{ key: string; label: string }> = [];
    accountsByAgent.forEach((list, pid) => {
      list.forEach((acc) => {
        out.push({ key: makeAccountPrivacyKey(pid, acc.id), label: acc.label });
      });
    });
    return out;
  }, [accountsByAgent]);

  const egressAudit = useMemo(
    () => auditAccountEgressConsistency(privacyProfiles, allActiveAccountKeys),
    [allActiveAccountKeys, privacyProfiles],
  );

  const unsupportedProxyCount = useMemo(() => {
    let count = 0;
    Object.values(privacyProfiles).forEach((p) => {
      if (p.useCustomProxy && p.proxyUrl.trim() && !platformSupportsSocks5(p.platformId) && isSocksProxyUrl(p.proxyUrl)) {
        count += 1;
      }
    });
    return count;
  }, [privacyProfiles]);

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
        title: '刻画对象树',
        allLabel: '全部对象',
        allIcon: <Activity size={14} />,
      };
    }
    if (section === 'extensions') {
      return {
        title: '技能与 MCP',
        allLabel: '全部 MCP 与技能',
        allIcon: <Puzzle size={14} />,
      };
    }
    if (section === 'data') {
      return {
        title: '全局 · 数据占用',
        allLabel: '全部 Agent 数据',
        allIcon: <HardDrive size={14} />,
      };
    }
    return {
      title: `账号库 (${accountPlatforms.length})`,
      allLabel: '账号总览',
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
      label: '账号库',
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

  const paletteItems = useMemo<PaletteItem[]>(() => {
    const core: PaletteItem[] = [
      { id: 'nav-dashboard', label: '工作台', group: '核心功能', hint: '首页一览', icon: <Home size={14} />, run: () => setPage('dashboard') },
      { id: 'nav-overview', label: '账号库', group: '核心功能', hint: `${accountPlatforms.length} 平台`, icon: <Users size={14} />, run: () => { setSelectedAgent('all'); setPage('overview'); } },
      { id: 'nav-privacy', label: '隐私防护', group: '核心功能', hint: '全局 + 分 Agent', icon: <ShieldCheck size={14} />, run: () => { setPage('privacy-shield'); } },
      { id: 'nav-insights', label: '对象刻画中心', group: '核心功能', hint: '12 维多对象画像', icon: <Activity size={14} />, run: () => { setPage('usage-forecast'); } },
      { id: 'nav-extensions', label: '技能与 MCP', group: '核心功能', hint: '全局 + 覆盖检查', icon: <Puzzle size={14} />, run: () => { setSelectedAgent('all'); setPage('extensions-hub'); } },
      { id: 'nav-data-manager', label: '数据管理', group: '核心功能', hint: '全 Agent 占用与清理', icon: <HardDrive size={14} />, run: () => { setSelectedAgent('all'); setPage('data-manager'); } },
      { id: 'nav-settings', label: '设置', group: '核心功能', icon: <Settings size={14} />, run: () => setPage('settings') },
      { id: 'act-guide', label: '打开大白话使用指南', group: '快捷操作', icon: <HelpCircle size={14} />, run: () => { setGuideMode('manual'); setGuideOpen(true); } },
      { id: 'act-check-update', label: '检查软件更新', group: '快捷操作', hint: '自动下载', icon: <Download size={14} />, run: () => { window.dispatchEvent(new CustomEvent('update-check-requested', { detail: { source: 'manual' } })); } },
      { id: 'act-ambient', label: '切换下一天光时段', group: '快捷操作', hint: '四季昼夜', run: () => { cycleAmbientPreview(); } },
      { id: 'act-logs', label: '打开运行日志', group: '快捷操作', icon: <ScrollText size={14} />, run: onOpenLogViewer },
    ];
    const platforms: PaletteItem[] = accountPlatforms.map((id) => ({
      id: `pf-${id}`,
      label: getPlatformLabel(id, t),
      group: 'AI 平台',
      hint: `${id} · ${getAgentVerification(id).pillLabel}`,
      icon: renderPlatformIcon(id, 14),
      run: () => {
        setSelectedAgent(id);
        setPage(PLATFORM_PAGE_MAP[id]);
      },
    }));
    const all = [...core, ...platforms];
    const q = paletteQuery.trim().toLowerCase();
    if (!q) return all;
    return all.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        item.group.toLowerCase().includes(q) ||
        (item.hint && item.hint.toLowerCase().includes(q)),
    );
  }, [accountPlatforms, onOpenLogViewer, paletteQuery, setPage, setSelectedAgent, t]);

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
          className={`ss-drawer-item${active ? ' is-active' : ''}`}
          title={
            zone === 'primary'
              ? '拖动排序，或拖到「更多平台」收起'
              : '拖动到「主力 Agent」即可设为主力'
          }
          onClick={() => handleSelectAgent(item.id, item.targetPage)}
        >
          {!filteredPlatforms.searching && (
            <GripVertical size={11} className="ss-drag-grip" aria-hidden="true" />
          )}
          <span className="ss-drawer-item-icon">{renderPlatformIcon(item.id, 15)}</span>
          <span className="ss-drawer-item-label">{item.label}</span>
          {section !== 'extensions' && section !== 'privacy' && (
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

  const pillState: TopbarPillState = computePrivacyPillStatus({
    scanned: privacyReport.scanned || egressAudit.policyConflictCount > 0 || unsupportedProxyCount > 0,
    backendConnected: privacyReport.backendConnected,
    highRiskCount: privacyReport.highRiskCount + egressAudit.policyConflictCount + unsupportedProxyCount,
    pendingCount: privacyReport.pendingCount,
    partialCount: privacyReport.partialCount,
    unverifiedCount: privacyReport.unverifiedCount,
    allRequiredVerified: privacyReport.allRequiredVerified,
  });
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
            title="返回松松工作台"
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
            <span className="ss-brand-name">松松工作台</span>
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
            title="点击打开隐私防护中心"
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
            <span className="ss-cmd-placeholder">搜平台、功能或隐私项…</span>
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
          <AmbientThemeSwitcher />

          <button
            type="button"
            className="ss-guide-tb-btn"
            onClick={() => {
              setGuideMode('manual');
              setGuideOpen(true);
            }}
            title="一页式大白话使用指南"
            aria-label="打开使用指南"
          >
            <HelpCircle size={13} aria-hidden="true" />
            <span>指南</span>
          </button>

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
            <SongsongMascot variant="rail" size={50} />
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
          <aside className="ss-drawer" aria-label="Agent 导航树">
            <div className="ss-drawer-head">
              <span className="ss-drawer-title">{drawerMeta.title}</span>
            </div>

            <div className="ss-drawer-search">
              <Search size={12} className="ss-drawer-search-icon" aria-hidden="true" />
              <input
                type="text"
                value={drawerQuery}
                onChange={(e) => setDrawerQuery(e.target.value)}
                placeholder="筛选 Agent…"
                aria-label="筛选 Agent"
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
                    主力 Agent ({filteredPlatforms.primary.length})
                  </div>
                  {filteredPlatforms.primary.map((item) => renderPlatformNode(item, 'primary'))}
                  {filteredPlatforms.primary.length === 0 && !filteredPlatforms.searching && (
                    <div className="ss-drop-empty">从下方拖入设为常用主力</div>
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
                    title="点击展开或收起；除三个主力外其余平台均为待社区验证状态，可拖入主力 Agent"
                    onClick={() => setMoreExpanded((v) => !v)}
                  >
                    {showOthers ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                    <span>更多平台 ({filteredPlatforms.others.length})</span>
                  </button>
                  {showOthers && filteredPlatforms.others.map((item) => renderPlatformNode(item, 'others'))}
                </div>
              ) : null}

              {filteredPlatforms.primary.length === 0 && filteredPlatforms.others.length === 0 && (
                <div className="ss-drawer-empty">未找到匹配 Agent</div>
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
          <div className="main-wrapper ss-main-inner">{children}</div>
        </main>
      </div>

      {/* ELI5 Onboarding & One-Page Visual Guide */}
      <SongsongGuideModal
        open={guideOpen}
        mode={guideMode}
        onClose={() => setGuideOpen(false)}
        onNavigate={(target) => {
          if (target === 'overview') {
            setSelectedAgent('all');
          }
          setPage(target);
        }}
      />

      {/* Built-in Ctrl+K Command Palette */}
      {paletteOpen && (
        <div
          className="ss-palette-backdrop"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setPaletteOpen(false);
          }}
        >
          <div className="ss-palette" role="dialog" aria-label="快速跳转命令面板">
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
                placeholder="输入平台名（如 Codex / Cursor）或功能…"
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
                paletteItems.map((item, idx) => (
                  <button
                    key={item.id}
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
                    <span className="ss-palette-item-group">
                      {item.hint ? `${item.hint} · ` : ''}
                      {item.group}
                    </span>
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
