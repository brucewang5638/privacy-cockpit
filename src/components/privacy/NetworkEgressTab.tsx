import { useEffect, useState } from 'react';
import { AlertTriangle, Check, Copy, Globe, Info, ShieldCheck } from 'lucide-react';
import type { PlatformId } from '../../types/platform';
import {
  evaluateAccountNetworkStatus,
  isSocksProxyUrl,
  platformSupportsSocks5,
  type NetworkPolicyMode,
} from '../../services/privacyStatusModel';
import {
  auditAccountEgressConsistency,
  makeAccountPrivacyKey,
  useAccountPrivacyStore,
} from '../../stores/useAccountPrivacyStore';
import { usePrivacyAuditStore } from '../../stores/usePrivacyAuditStore';
import {
  exportTelemetryBlocklist,
  isTauriRuntime,
  saveGlobalProxyConfig,
  testEgressIp,
  type EgressIpTestResult,
} from '../../services/privacyShieldService';
import { Eli5Tip } from '../common/Eli5Tip';

interface NetworkEgressTabProps {
  selectedAgent: PlatformId | 'all';
  selectedAccountId: string | null;
  activeAccountLabel?: string;
  allAccounts: Array<{ platformId: PlatformId; id: string; label: string }>;
  globalProxyEnabled: boolean;
  globalProxyUrl: string;
  globalNoProxy: string;
  onChangeGlobalProxy: (next: { enabled: boolean; url: string }) => void;
  onNotice: (text: string, error?: boolean) => void;
}

export function NetworkEgressTab({
  selectedAgent,
  selectedAccountId,
  activeAccountLabel,
  allAccounts,
  globalProxyEnabled,
  globalProxyUrl,
  globalNoProxy,
  onChangeGlobalProxy,
  onNotice,
}: NetworkEgressTabProps) {
  const profiles = useAccountPrivacyStore((s) => s.profiles);
  const ensureProfile = useAccountPrivacyStore((s) => s.ensureProfile);
  const updateProfile = useAccountPrivacyStore((s) => s.updateProfile);
  const addEvent = usePrivacyAuditStore((s) => s.addEvent);

  const [directIp, setDirectIp] = useState<EgressIpTestResult | null>(null);
  const [proxyIp, setProxyIp] = useState<EgressIpTestResult | null>(null);
  const [blockFormat, setBlockFormat] = useState<'clash' | 'hosts' | 'domains'>('clash');
  const [blocklist, setBlocklist] = useState('');
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  // Selected account draft
  const isAccountScope = selectedAgent !== 'all' && Boolean(selectedAccountId);
  const accKey = isAccountScope ? makeAccountPrivacyKey(selectedAgent, selectedAccountId!) : '';
  const storedAcc = accKey ? profiles[accKey] : undefined;
  const [accPolicy, setAccPolicy] = useState<NetworkPolicyMode>('standard');
  const [accUseCustom, setAccUseCustom] = useState(false);
  const [accProxyUrl, setAccProxyUrl] = useState('');

  useEffect(() => {
    if (isAccountScope && selectedAccountId) {
      const p = ensureProfile(selectedAgent, selectedAccountId, activeAccountLabel || selectedAccountId);
      setAccPolicy(p.networkPolicy);
      setAccUseCustom(p.useCustomProxy);
      setAccProxyUrl(p.proxyUrl);
    }
  }, [activeAccountLabel, ensureProfile, isAccountScope, selectedAccountId, selectedAgent]);

  useEffect(() => {
    void exportTelemetryBlocklist(blockFormat).then(setBlocklist).catch(() => {});
  }, [blockFormat]);

  const egressAudit = auditAccountEgressConsistency(
    profiles,
    allAccounts.map((a) => ({ key: makeAccountPrivacyKey(a.platformId, a.id), label: a.label })),
  );

  const currentEval = isAccountScope
    ? evaluateAccountNetworkStatus({
        platformId: selectedAgent,
        policy: accPolicy,
        useCustomProxy: accUseCustom,
        proxyUrl: accProxyUrl,
        lastTestedIp: storedAcc?.lastTestedIp,
        lastTestOk: storedAcc?.lastTestOk,
        lastTestError: storedAcc?.lastTestError,
        sameIpAccounts: egressAudit.sameTestedIpMap.get(accKey) ?? [],
        clientConnectionVerified: storedAcc?.clientConnectionVerified,
      })
    : null;

  const isClaudeSocksError =
    isAccountScope &&
    accUseCustom &&
    !platformSupportsSocks5(selectedAgent) &&
    isSocksProxyUrl(accProxyUrl);

  const handleSaveAccount = () => {
    if (!isAccountScope || !selectedAccountId) return;
    const trimmed = accProxyUrl.trim();
    updateProfile(selectedAgent, selectedAccountId, activeAccountLabel || selectedAccountId, {
      networkPolicy: accPolicy,
      useCustomProxy: accUseCustom,
      proxyUrl: trimmed,
      lastTestOk: undefined,
      clientConnectionVerified: false,
    });
    addEvent({
      module: 'network',
      action: `保存账号网络策略（${accPolicy === 'dedicated_egress' ? '独立出口' : '普通模式'}）`,
      resultStatus:
        accUseCustom && !platformSupportsSocks5(selectedAgent) && isSocksProxyUrl(trimmed)
          ? 'unsupported'
          : 'unverified',
      summary: `已更新「${activeAccountLabel || selectedAccountId}」策略；尚未验证客户端实际连接。`,
    });
    if (accUseCustom && !platformSupportsSocks5(selectedAgent) && isSocksProxyUrl(trimmed)) {
      onNotice('配置异常：Claude Code 官方不支持 SOCKS5 代理，请改用 http:// 或 https://。', true);
    } else {
      onNotice('已保存本账号网络策略（提示：保存不等于客户端已生效）。');
    }
  };

  const handleTestAccountIp = async () => {
    if (!isAccountScope || !selectedAccountId) return;
    const trimmed = accProxyUrl.trim();
    if (!trimmed) {
      onNotice('请先输入代理地址再测试连通性。', true);
      return;
    }
    if (!platformSupportsSocks5(selectedAgent) && isSocksProxyUrl(trimmed)) {
      onNotice('Claude Code 官方不支持 SOCKS5，已阻止测试。', true);
      return;
    }
    setBusy('acc-test');
    try {
      const res = await testEgressIp(true, trimmed);
      updateProfile(selectedAgent, selectedAccountId, activeAccountLabel || selectedAccountId, {
        networkPolicy: accPolicy,
        useCustomProxy: true,
        proxyUrl: trimmed,
        lastTestOk: res.ok,
        lastTestedIp: res.ip ?? undefined,
        lastTestedLatencyMs: res.latencyMs,
        lastTestError: res.error ?? undefined,
        lastTestedAt: Date.now(),
        clientConnectionVerified: false,
      });
      onNotice(
        res.ok
          ? `松松测试程序测得出口 ${res.ip}（${res.latencyMs}ms）；仍需验证目标客户端实际连接。`
          : res.error || '代理测试失败。',
        !res.ok,
      );
    } finally {
      setBusy(null);
    }
  };

  const handleSaveGlobal = async () => {
    setBusy('global-save');
    try {
      await saveGlobalProxyConfig({
        enabled: globalProxyEnabled,
        url: globalProxyUrl,
        no_proxy: globalNoProxy,
      });
      addEvent({
        module: 'network',
        action: '更新全局兜底代理配置',
        resultStatus: 'unverified',
        summary: globalProxyEnabled ? '已保存全局代理地址（尚未验证客户端实际连接）。' : '已切换为全局直连。',
      });
      onNotice(
        isTauriRuntime()
          ? '已保存全局代理配置（仍需验证客户端实际连接）。'
          : '浏览器预览模式未修改桌面配置。',
        !isTauriRuntime(),
      );
    } finally {
      setBusy(null);
    }
  };

  const handleTestGlobal = async () => {
    setBusy('global-test');
    try {
      const [dRes, pRes] = await Promise.all([
        testEgressIp(false),
        globalProxyUrl.trim() ? testEgressIp(true, globalProxyUrl) : Promise.resolve(null),
      ]);
      setDirectIp(dRes);
      setProxyIp(pRes);
      onNotice(dRes.ok ? '测试程序出口对比完成（不代表客户端实际连接已验证）。' : dRes.error || '检测失败。', !dRes.ok);
    } finally {
      setBusy(null);
    }
  };

  const handleCopyList = async () => {
    try {
      await navigator.clipboard.writeText(blocklist);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {}
  };

  const ladder = [
    { label: '1. 代理配置已保存', status: (isAccountScope ? accProxyUrl.trim() : globalProxyUrl.trim()) ? 'configured' : 'na', desc: '仅证明用户完成了设置输入' },
    { label: '2. 代理连接测试成功', status: (isAccountScope ? storedAcc?.lastTestOk : proxyIp?.ok) ? 'verified' : 'unverified', desc: '仅证明松松测试程序能连通该代理' },
    { label: '3. 客户端配置已应用', status: 'not_implemented', desc: '需留意 VS Code/Electron 复用已有进程环境变量' },
    { label: '4. 实际连接已观测', status: 'not_implemented', desc: '尚未实现进程级出站连接观测' },
    { label: '5. 失效保护已验证', status: 'not_implemented', desc: '代理断开时是否阻断直连尚未验证' },
    { label: '6. DNS 路径已验证', status: 'not_implemented', desc: '尚未单独检查 DNS 解析路径' },
  ];

  return (
    <div className="ps-stack">
      {/* Honest 6-Step Network Verification Ladder */}
      <section className="dt-group ps-card">
        <div className="ps-card-head">
          <div className="ps-card-head-left">
            <Globe size={15} style={{ color: 'var(--dt-accent)' }} />
            <span className="ps-card-title">网络验证六层阶梯（拒绝假绿标）</span>
            <Eli5Tip text="测通松松自己的网络测试不代表 AI 客户端实际走了代理！后续启动的 VS Code/Electron 实例也可能复用旧进程的环境变量。" />
          </div>
        </div>
        <div className="ps-ladder-grid">
          {ladder.map((step) => (
            <div key={step.label} className="ps-ladder-cell">
              <div className="ps-ladder-top">
                <span>{step.label}</span>
                <span
                  className={`ps-badge ${
                    step.status === 'verified'
                      ? 'is-safe'
                      : step.status === 'configured'
                        ? 'is-info'
                        : 'is-muted'
                  }`}
                >
                  {step.status === 'verified'
                    ? '已验证'
                    : step.status === 'configured'
                      ? '已配置'
                      : step.status === 'na'
                        ? '未配置'
                        : step.status === 'unverified'
                          ? '未验证'
                          : '尚未实现'}
                </span>
              </div>
              <span className="ps-ladder-desc">{step.desc}</span>
            </div>
          ))}
        </div>
        <div className="ps-inline-tip">
          <Info size={13} style={{ flexShrink: 0 }} />
          <span>VS Code / Electron 注意：修改代理后请完全退出所有窗口再重新启动，避免复用旧实例环境变量。</span>
        </div>
      </section>

      {/* Account-Level Network Policy Editor */}
      {isAccountScope && (
        <section className="dt-group">
          <div className="ps-card-head ps-pad-head">
            <div className="ps-card-head-left">
              <ShieldCheck size={15} />
              <span className="ps-card-title">账号网络策略 · {activeAccountLabel}</span>
            </div>
            {currentEval && (
              <span className={`ps-badge is-${currentEval.tone}`}>{currentEval.label}</span>
            )}
          </div>

          <div className="dt-row">
            <div className="dt-row-info">
              <span className="dt-row-label">网络策略模式</span>
              <span className="dt-row-desc">
                普通模式下同 IP 仅作蓝色信息提示；设为「独立出口」且实测同 IP 才会红色告警。
              </span>
            </div>
            <div className="dt-seg">
              <button
                type="button"
                className={`dt-seg-btn${accPolicy === 'standard' ? ' is-active' : ''}`}
                onClick={() => setAccPolicy('standard')}
              >
                普通模式
              </button>
              <button
                type="button"
                className={`dt-seg-btn${accPolicy === 'dedicated_egress' ? ' is-active' : ''}`}
                onClick={() => setAccPolicy('dedicated_egress')}
              >
                独立出口
              </button>
            </div>
          </div>

          <div className="dt-row">
            <div className="dt-row-info">
              <span className="dt-row-label">启用本账号专属代理</span>
              <span className="dt-row-desc">
                {platformSupportsSocks5(selectedAgent)
                  ? '支持 http://、https://、socks5://。'
                  : '注意：Claude Code 官方不支持 SOCKS5，仅支持 http:// 与 https://。'}
              </span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={accUseCustom}
              aria-label="启用本账号专属代理"
              className="dt-switch"
              onClick={() => setAccUseCustom((v) => !v)}
            />
          </div>

          <div className="dt-row">
            <div className="dt-row-info">
              <label htmlFor="net-acc-proxy" className="dt-row-label">专属代理地址</label>
              <span className="dt-row-mono">
                {storedAcc?.lastTestedIp
                  ? `上次测试出口：${storedAcc.lastTestedIp}（非客户端实测）`
                  : '严禁把代理地址不同直接等同于实际出口不同'}
              </span>
            </div>
            <div className="ps-inline-inputs">
              <input
                id="net-acc-proxy"
                type="text"
                className="dt-input dt-input-mono"
                value={accProxyUrl}
                onChange={(e) => setAccProxyUrl(e.target.value)}
                placeholder={platformSupportsSocks5(selectedAgent) ? 'socks5://127.0.0.1:1081' : 'http://127.0.0.1:7891'}
              />
              <button type="button" className="dt-btn-primary" onClick={handleSaveAccount}>
                保存
              </button>
              <button type="button" className="dt-btn" disabled={busy !== null} onClick={() => void handleTestAccountIp()}>
                {busy === 'acc-test' ? '测试中…' : '测连通'}
              </button>
            </div>
          </div>

          {isClaudeSocksError && (
            <div className="dt-row">
              <div className="dt-notice is-error" style={{ width: '100%' }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <AlertTriangle size={14} />
                  配置异常：Claude Code 官方不支持 SOCKS5 代理，请改用 http:// 或 https:// 代理。
                </span>
              </div>
            </div>
          )}

          {currentEval && !isClaudeSocksError && (
            <div className="dt-row dt-row-note">
              <span>{currentEval.detail}</span>
            </div>
          )}
        </section>
      )}

      {/* Global Fallback Proxy */}
      <section className="dt-group">
        <div className="ps-card-head ps-pad-head">
          <span className="ps-card-title">全局默认出口代理（兜底）</span>
          <span className={`ps-badge ${globalProxyEnabled ? 'is-info' : 'is-muted'}`}>
            {globalProxyEnabled ? '已配置' : '直连'}
          </span>
        </div>

        <div className="dt-row">
          <div className="dt-row-info">
            <span className="dt-row-label">启用全局默认代理</span>
            <span className="dt-row-desc">供未单独配置代理的账号兜底使用。</span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={globalProxyEnabled}
            aria-label="启用全局默认代理"
            className="dt-switch"
            onClick={() => onChangeGlobalProxy({ enabled: !globalProxyEnabled, url: globalProxyUrl })}
          />
        </div>

        <div className="dt-row">
          <div className="dt-row-info">
            <label htmlFor="net-global-proxy" className="dt-row-label">代理地址</label>
          </div>
          <div className="ps-inline-inputs">
            <input
              id="net-global-proxy"
              type="text"
              className="dt-input dt-input-mono"
              value={globalProxyUrl}
              onChange={(e) => onChangeGlobalProxy({ enabled: globalProxyEnabled, url: e.target.value })}
              placeholder="http://127.0.0.1:7890"
            />
            <button type="button" className="dt-btn-primary" disabled={busy !== null} onClick={() => void handleSaveGlobal()}>
              保存
            </button>
            <button type="button" className="dt-btn" disabled={busy !== null} onClick={() => void handleTestGlobal()}>
              {busy === 'global-test' ? '检测中…' : '测出口 IP'}
            </button>
          </div>
        </div>

        <div className="dt-row">
          <div className="dt-row-info">
            <span className="dt-row-label">测试程序出口对比</span>
          </div>
          <div className="ps-ip-readout">
            <span className="ps-ip-pair">
              <span className="ps-ip-key">直连</span>
              <span>{directIp ? (directIp.ok ? `${directIp.ip} (${directIp.latencyMs}ms)` : '失败') : '未测'}</span>
            </span>
            <span className="ps-ip-pair">
              <span className="ps-ip-key">代理</span>
              <span>{proxyIp ? (proxyIp.ok ? `${proxyIp.ip} (${proxyIp.latencyMs}ms)` : '失败') : '未测'}</span>
            </span>
          </div>
        </div>

        <div className="dt-row dt-row-stack">
          <div className="ps-block-head">
            <div className="dt-row-info">
              <span className="dt-row-label">纯遥测域名屏蔽清单</span>
              <span className="dt-row-desc">仅拦截上报域名，不影响正常对话。</span>
            </div>
            <div className="dt-row-control">
              <div className="dt-segmented">
                {(['clash', 'hosts', 'domains'] as const).map((fmt) => (
                  <button
                    key={fmt}
                    type="button"
                    className={`dt-seg-btn${blockFormat === fmt ? ' is-active' : ''}`}
                    onClick={() => setBlockFormat(fmt)}
                  >
                    {fmt === 'clash' ? 'Clash' : fmt === 'hosts' ? 'Hosts' : '域名'}
                  </button>
                ))}
              </div>
              <button type="button" className="dt-btn" onClick={() => void handleCopyList()}>
                {copied ? <Check size={12} /> : <Copy size={12} />}
                <span>{copied ? '已复制' : '复制'}</span>
              </button>
            </div>
          </div>
          <pre className="dt-code">{blocklist || '# 加载中…'}</pre>
        </div>
      </section>
    </div>
  );
}
