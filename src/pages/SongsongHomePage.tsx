import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Globe,
  RefreshCw,
  ShieldCheck,
  ShieldOff,
  Terminal,
} from 'lucide-react';
import type { Page } from '../types/navigation';
import {
  MENU_VISIBLE_PLATFORM_IDS,
  PLATFORM_PAGE_MAP,
  type PlatformId,
} from '../types/platform';
import { useAgentTreeStore } from '../stores/useAgentTreeStore';
import { renderPlatformIcon, getPlatformLabel } from '../utils/platformMeta';
import {
  applyTelemetryHardening,
  deployAntiprobeRules,
  getGlobalProxyConfig,
  isTauriRuntime,
  scanPrivacyAudit,
  testEgressIp,
  type PrivacyAuditReport,
} from '../services/privacyShieldService';
import {
  getAmbientState,
  subscribeAmbient,
  type AmbientState,
} from '../services/songsongAmbient';
import { SongsongMascot } from '../components/mascot/SongsongMascot';
import {
  emitMascotBusy,
  emitMascotFeedback,
  emitMascotIdle,
} from '../components/mascot/mascotStore';
import { Eli5Tip } from '../components/common/Eli5Tip';
import './SongsongHomePage.css';

interface SongsongHomePageProps {
  onNavigate: (page: Page) => void;
}

function stateTone(connected: boolean, highRisk: number): 'safe' | 'warning' | 'risk' {
  if (highRisk > 0) return 'risk';
  return connected ? 'warning' : 'warning';
}

export function SongsongHomePage({
  onNavigate,
}: SongsongHomePageProps) {
  const { t } = useTranslation();
  const primaryAgents = useAgentTreeStore((s) => s.primaryAgents);
  const [ambient, setAmbient] = useState<AmbientState>(getAmbientState);
  const [report, setReport] = useState<PrivacyAuditReport | null>(null);
  const [proxyEnabled, setProxyEnabled] = useState(false);
  const [proxyUrl, setProxyUrl] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [showAllPlatforms, setShowAllPlatforms] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);

  useEffect(() => subscribeAmbient(setAmbient), []);

  const loadSnapshot = useCallback(async (withFeedback = false) => {
    setLoading(true);
    if (withFeedback) emitMascotBusy('正在做 6 项隐私体检…');
    try {
      const [audit, proxyCfg] = await Promise.all([
        scanPrivacyAudit(),
        getGlobalProxyConfig(),
      ]);
      setReport(audit);
      setProxyEnabled(proxyCfg.enabled);
      setProxyUrl(proxyCfg.url);
      if (withFeedback) {
        emitMascotFeedback(
          audit.backendConnected ? 'nod' : 'attention',
          audit.backendConnected
            ? '体检完成，详情请到隐私防护中心逐项核验。'
            : '当前为浏览器预览，未连接桌面后端，无法真实体检。',
        );
      }
    } catch (err) {
      setNotice({ text: `体检失败：${String(err)}`, error: true });
      if (withFeedback) emitMascotIdle();
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSnapshot(false);
  }, [loadSnapshot]);

  const handleCloseTelemetry = async () => {
    setBusy('telemetry');
    emitMascotBusy('正在帮你关掉官方数据收集…');
    try {
      const res = await applyTelemetryHardening();
      setNotice({ text: res.message });
      emitMascotFeedback('success', '已关掉官方收集，原设置已自动备份。');
      await loadSnapshot(false);
    } catch (err) {
      setNotice({ text: `操作失败：${String(err)}`, error: true });
      emitMascotFeedback('attention', '关闭时遇到点小问题。');
    } finally {
      setBusy(null);
    }
  };

  const handleDeployRules = async () => {
    setBusy('rules');
    emitMascotBusy('正在放上防偷看命令规则…');
    try {
      const res = await deployAntiprobeRules(report?.workspace.workspacePath ?? '');
      setNotice({ text: `已放好防探测规则：${res.rulesPath}` });
      emitMascotFeedback('success', '防偷看规则已经生效。');
      await loadSnapshot(false);
    } catch (err) {
      setNotice({ text: `部署失败：${String(err)}`, error: true });
      emitMascotFeedback('attention', '规则没放成功，请再试一次。');
    } finally {
      setBusy(null);
    }
  };

  const handleQuickIpTest = async () => {
    setBusy('ip');
    emitMascotBusy('正在帮你查对外显示的 IP…');
    try {
      const res = await testEgressIp(proxyEnabled && Boolean(proxyUrl.trim()), proxyUrl);
      if (res.ok) {
        const msg = `当前对外 IP：${res.ip ?? '未知'}（${res.latencyMs}ms · ${res.viaProxy ? '走代理' : '直连'}）`;
        setNotice({ text: msg });
        emitMascotFeedback('success', `查到了：${res.ip ?? '未知'}`);
      } else {
        setNotice({ text: res.error || '没测通，请检查网络或代理地址。', error: true });
        emitMascotFeedback('attention', '没测通，看看代理地址填对没。');
      }
    } catch (err) {
      setNotice({ text: `测速失败：${String(err)}`, error: true });
      emitMascotIdle();
    } finally {
      setBusy(null);
    }
  };

  const accountPlatforms = useMemo<PlatformId[]>(
    () => MENU_VISIBLE_PLATFORM_IDS.filter((id) => id !== 'codex_api_service'),
    [],
  );

  const displayedPlatforms = useMemo(() => {
    if (showAllPlatforms) return accountPlatforms;
    return primaryAgents.filter((id) => accountPlatforms.includes(id));
  }, [accountPlatforms, primaryAgents, showAllPlatforms]);

  const highRiskCount = report?.dimensions.filter((d) => d.status === 'risk').length ?? 0;
  const telemetryDone =
    Boolean(report?.backendConnected) &&
    Boolean(report?.environment.doNotTrack) &&
    Boolean(report?.environment.otelDisabled) &&
    Boolean(report?.environment.disableTelemetry);

  const dimensionRows: Array<{
    key: string;
    title: string;
    tip: string;
    detail: string;
    statusText: string;
    state: 'safe' | 'warning' | 'risk';
    actionLabel: string;
  }> = [
    {
      key: 'egress-ip',
      title: '上网出口 IP',
      tip: '就是 AI 服务器看到的你的“网上门牌号”。填一个代理地址就能藏起真实宽带 IP。',
      detail: proxyEnabled && proxyUrl ? `已填代理：${proxyUrl}` : '当前直连（会显示真实网络 IP）',
      statusText: proxyEnabled && proxyUrl ? '走代理' : '直连',
      state: proxyEnabled && proxyUrl ? 'safe' : 'warning',
      actionLabel: '去设置',
    },
    {
      key: 'device-id',
      title: '软件追踪编号与数据收集',
      tip: '软件自己生成的一串随机编号，用来认出是不是同一台电脑；可以安全换新，不影响系统。',
      detail: report ? `找到 ${report.localIds.length} 个本地编号 · 收集开关${telemetryDone ? '已关' : '未关'}` : '扫描中…',
      statusText: telemetryDone ? '已关' : '待关闭',
      state: telemetryDone ? 'safe' : 'warning',
      actionLabel: '去处理',
    },
    {
      key: 'workspace-path',
      title: '文件夹路径与用户名',
      tip: '如果项目放在 C:\\Users\\你的真名\\ 下，AI 可能会顺带看到你的电脑用户名。',
      detail: report?.workspace.workspacePath
        ? `${report.workspace.workspacePath}${report.workspace.exposesUsernameInPath ? '（含用户名）' : ''}`
        : '建议用短路径工作区，如 C:\\work',
      statusText: report?.workspace.exposesUsernameInPath ? '露真名' : '安全',
      state: report?.workspace.exposesUsernameInPath ? 'warning' : 'safe',
      actionLabel: '去处理',
    },
    {
      key: 'os-env',
      title: '电脑系统与环境变量',
      tip: '检查电脑里有没有敏感 Key 或特征变量容易被误读出去。',
      detail: report ? `${report.environment.os} / ${report.environment.arch} · 敏感项 ${report.environment.sensitiveEnvKeyCount} 个` : '检测中…',
      statusText: report && report.environment.sensitiveEnvKeyCount > 6 ? '偏多' : '正常',
      state: report && report.environment.sensitiveEnvKeyCount > 6 ? 'warning' : 'safe',
      actionLabel: '看明细',
    },
    {
      key: 'lan-ip',
      title: '内网地址防偷看',
      tip: '放一条安全规则，拦住 AI 偷偷跑 ipconfig / arp 查看你家里局域网地址。',
      detail: report?.environment.antiprobeRulesInstalled ? '防探测规则已生效' : '还没放防探测规则',
      statusText: report?.environment.antiprobeRulesInstalled ? '已拦' : '未开',
      state: report?.environment.antiprobeRulesInstalled ? 'safe' : 'warning',
      actionLabel: '去开启',
    },
    {
      key: 'mac-machine-guid',
      title: '硬件身份证保护',
      tip: 'Windows MachineGuid 和网卡 MAC 是电脑底层身份证，乱改容易蓝屏或掉授权，我们只做防偷看和隔离指导。',
      detail: '安全红线：绝不篡改注册表和网卡驱动',
      statusText: '只读护航',
      state: 'safe',
      actionLabel: '看指南',
    },
  ];

  const tauriLive = isTauriRuntime();

  return (
    <div className="dt-page">
      <header className="dt-toolbar">
        <div className="dt-toolbar-left">
          <h1 className="dt-toolbar-title">工作台</h1>
          <span className="dt-toolbar-sep" aria-hidden="true" />
          <span className="dt-status">
            <span className="dt-dot" style={{ background: ambient.dotColor, opacity: 1 }} />
            <span>{ambient.shortLabel}</span>
          </span>
          {!tauriLive && <span className="dt-tag">预览模式</span>}
        </div>
        <div className="dt-toolbar-right">
          <button
            type="button"
            className="dt-btn"
            disabled={loading || busy !== null}
            onClick={() => void loadSnapshot(true)}
          >
            <RefreshCw size={13} className={loading ? 'spin' : undefined} aria-hidden="true" />
            <span>重新体检</span>
          </button>
          <button
            type="button"
            className="dt-btn-primary"
            onClick={() => onNavigate('privacy-shield')}
          >
            <ShieldCheck size={13} aria-hidden="true" />
            <span>一键管隐私</span>
          </button>
        </div>
      </header>

      <div className="dt-body">
        {notice && (
          <div className={`dt-notice${notice.error ? ' is-error' : ''}`} role="status">
            <span>{notice.text}</span>
            <button type="button" className="dt-btn-ghost" onClick={() => setNotice(null)}>
              关闭
            </button>
          </div>
        )}

        {/* Compact Songsong Companion Bar */}
        <section className="dt-group ss-wb-companion">
          <div className="ss-wb-companion-left">
            <SongsongMascot
              variant="workbench"
              size={128}
              statusHint={ambient.speech}
            />
          </div>
          <div className="ss-wb-companion-actions">
            <button
              type="button"
              className="dt-btn"
              disabled={busy !== null}
              onClick={() => void handleCloseTelemetry()}
            >
              <ShieldOff size={13} aria-hidden="true" />
              <span>关数据收集</span>
            </button>
            <button
              type="button"
              className="dt-btn"
              disabled={busy !== null}
              onClick={() => void handleDeployRules()}
            >
              <Terminal size={13} aria-hidden="true" />
              <span>防偷看规则</span>
            </button>
            <button
              type="button"
              className="dt-btn"
              disabled={busy !== null}
              onClick={() => void handleQuickIpTest()}
            >
              <Globe size={13} aria-hidden="true" />
              <span>测出口 IP</span>
            </button>
          </div>
        </section>

        {/* 4-Cell KPI Strip */}
        <section className="dt-kpi-strip" aria-label="状态速览">
          <div className="dt-kpi-cell">
            <span className="dt-kpi-label">隐私防护状态</span>
            <span className="dt-kpi-value">
              <span
                className="dt-dot"
                style={{
                  opacity: 1,
                  background: loading
                    ? 'var(--dt-fg-3)'
                    : !report?.backendConnected
                      ? 'var(--dt-fg-3)'
                      : stateTone(true, highRiskCount) === 'risk'
                        ? 'var(--dt-err)'
                        : 'var(--dt-warn)',
                }}
              />
              {loading
                ? '—'
                : !report?.backendConnected
                  ? '尚未检查'
                  : highRiskCount > 0
                    ? `${highRiskCount} 项高风险`
                    : '待验证'}
            </span>
            <span className="dt-kpi-sub">已取消百分制分数</span>
          </div>

          <div className="dt-kpi-cell">
            <span className="dt-kpi-label">网络出口</span>
            <span className="dt-kpi-value">{proxyEnabled && proxyUrl ? '走代理' : '直连'}</span>
            <span className="dt-kpi-sub">{proxyEnabled && proxyUrl ? proxyUrl : '点「一键管隐私」可填'}</span>
          </div>

          <div className="dt-kpi-cell">
            <span className="dt-kpi-label">保护范围</span>
            <span className="dt-kpi-value">6 项</span>
            <span className="dt-kpi-sub">不改系统硬件身份证</span>
          </div>

          <div className="dt-kpi-cell">
            <span className="dt-kpi-label">支持平台</span>
            <span className="dt-kpi-value">{accountPlatforms.length} 个</span>
            <span className="dt-kpi-sub">默认只露 {primaryAgents.length} 个主力</span>
          </div>
        </section>

        {/* 6-Dimension Privacy Check Table (Concise ELI5 + ? tip) */}
        <section className="dt-section">
          <div className="dt-section-head">
            <h2 className="dt-section-label">六项隐私检查</h2>
            <button
              type="button"
              className="dt-btn-ghost"
              onClick={() => onNavigate('privacy-shield')}
            >
              <span>全部细节</span>
              <ChevronRight size={13} aria-hidden="true" />
            </button>
          </div>
          <div className="dt-group">
            {dimensionRows.map((row) => (
              <div className="dt-row" key={row.key}>
                <div className="dt-row-info">
                  <span className="dt-row-label" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <span>{row.title}</span>
                    <Eli5Tip text={row.tip} />
                  </span>
                  <span className="dt-row-mono">{row.detail}</span>
                </div>
                <div className="dt-row-control">
                  <span className="dt-status" data-state={row.state}>
                    <span className="dt-dot" aria-hidden="true" />
                    <span>{row.statusText}</span>
                  </span>
                  <button
                    type="button"
                    className="dt-btn"
                    onClick={() => onNavigate('privacy-shield')}
                  >
                    {row.actionLabel}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* Primary 7 Platforms + Folded 16 More */}
        <section className="dt-section">
          <div className="dt-section-head">
            <h2 className="dt-section-label">
              {showAllPlatforms
                ? `全部 AI 平台 (${accountPlatforms.length})`
                : `常用主力平台 (${primaryAgents.length})`}
            </h2>
            <button
              type="button"
              className="dt-btn-ghost"
              onClick={() => setShowAllPlatforms((v) => !v)}
            >
              <span>
                {showAllPlatforms
                  ? '收起冷门平台'
                  : `展开更多 (${Math.max(0, accountPlatforms.length - primaryAgents.length)})`}
              </span>
              {showAllPlatforms ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
            </button>
          </div>
          <div className="dt-group ss-platform-matrix">
            {displayedPlatforms.length > 0 ? (
              displayedPlatforms.map((id) => (
                <button
                  key={id}
                  type="button"
                  className="ss-platform-chip"
                  onClick={() => onNavigate(PLATFORM_PAGE_MAP[id])}
                >
                  <span className="ss-platform-chip-icon">
                    {renderPlatformIcon(id, 16)}
                  </span>
                  <span className="ss-platform-chip-label">{getPlatformLabel(id, t)}</span>
                </button>
              ))
            ) : (
              <div className="dt-row dt-row-note" style={{ gridColumn: '1 / -1' }}>
                <span>当前未设置主力 Agent，可在任意带左侧导航树的页面拖动加入，或点上方「展开更多」。</span>
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
