import { useEffect, useState } from 'react';
import { Download, Lock, Trash2 } from 'lucide-react';
import {
  inspectLocalStorageUsage,
  useSelfPrivacyStore,
  type RetentionDays,
} from '../../stores/useSelfPrivacyStore';
import { usePrivacyAuditStore } from '../../stores/usePrivacyAuditStore';
import { Eli5Tip } from '../common/Eli5Tip';

interface SelfPrivacyTabProps {
  onNotice: (text: string, error?: boolean) => void;
}

const RETENTION_OPTIONS: RetentionDays[] = [7, 30, 90, 180];

export function SelfPrivacyTab({ onNotice }: SelfPrivacyTabProps) {
  const basicStats = useSelfPrivacyStore((s) => s.basicUsageStatsEnabled);
  const localSemantic = useSelfPrivacyStore((s) => s.localSemanticAnalysisEnabled);
  const consentSyncing = useSelfPrivacyStore((s) => s.consentSyncing);
  const consentError = useSelfPrivacyStore((s) => s.consentError);
  const consentState = useSelfPrivacyStore((s) => s.consentState);
  const retentionDays = useSelfPrivacyStore((s) => s.retentionDays);
  const hydrateConsentFromBackend = useSelfPrivacyStore((s) => s.hydrateConsentFromBackend);
  const setConsentPref = useSelfPrivacyStore((s) => s.setConsentPref);
  const setPref = useSelfPrivacyStore((s) => s.setPref);
  const clearLocalProfilingData = useSelfPrivacyStore((s) => s.clearLocalProfilingData);
  const exportPrivacySettingsJson = useSelfPrivacyStore((s) => s.exportPrivacySettingsJson);
  const addEvent = usePrivacyAuditStore((s) => s.addEvent);

  const [storageInfo, setStorageInfo] = useState(inspectLocalStorageUsage);

  useEffect(() => {
    void hydrateConsentFromBackend();
  }, [hydrateConsentFromBackend]);

  const handleToggle = async (
    key: 'basicUsageStatsEnabled' | 'localSemanticAnalysisEnabled',
    next: boolean,
    label: string,
  ) => {
    const result = await setConsentPref(key, next);
    if (!result.ok) {
      addEvent({
        module: 'self',
        action: `${next ? '开启' : '关闭'}「${label}」授权失败`,
        resultStatus: 'risk',
        summary: result.error ?? '后端授权持久化失败。',
      });
      onNotice(
        !next
          ? `磁盘持久化失败，本次会话已强制暂停「${label}」：${result.error ?? '未知错误'}`
          : `保存授权失败，「${label}」保持关闭：${result.error ?? '未知错误'}`,
        true,
      );
      return;
    }
    addEvent({
      module: 'self',
      action: `${next ? '开启' : '关闭'}「${label}」授权`,
      resultStatus: 'configured',
      summary: next
        ? `已授权对象刻画中心恢复${label}。`
        : `已实际停止对象刻画中心的${label}入口。`,
    });
    onNotice(
      next
        ? `已开启「${label}」（已持久化至后端）。`
        : `已关闭「${label}」，对象刻画中心已实际停止对应采集与分析。`,
    );
  };

  const handleExport = () => {
    const json = exportPrivacySettingsJson();
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `songsong-privacy-settings-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    addEvent({
      module: 'self',
      action: '导出隐私偏好配置 JSON',
      resultStatus: 'configured',
      summary: '仅导出偏好开关，不含任何密钥或原文。',
    });
    onNotice('已导出隐私偏好配置文件（不含密钥或对话原文）。');
  };

  const handleClearProfiling = () => {
    const removed = clearLocalProfilingData();
    setStorageInfo(inspectLocalStorageUsage());
    addEvent({
      module: 'self',
      action: '清除本地对象刻画缓存',
      resultStatus: 'configured',
      summary: `已清理 ${removed} 项本地画像偏好与缓存键。`,
    });
    onNotice(`已清除 ${removed} 项本地对象刻画缓存。`);
  };

  return (
    <div className="ps-stack">
      {/* Live Authorization Switches Linked to Object Profiling Center */}
      <section className="dt-group">
        <div className="ps-card-head ps-pad-head">
          <div className="ps-card-head-left">
            <Lock size={15} style={{ color: 'var(--dt-ok)' }} />
            <span className="ps-card-title">隐私工作台自身数据处理授权（Rust 后端为唯一权威）</span>
            <Eli5Tip text="默认关闭。仅当你在本页明确授权并写入后端后才会开启本地统计；授权文件缺失或损坏时自动暂停。" />
          </div>
          <span className={`ps-badge ${basicStats ? 'is-safe' : 'is-warn'}`}>
            {consentState === 'corrupt'
              ? '授权损坏已暂停'
              : consentState === 'read_error'
                ? '读取失败已暂停'
                : consentState === 'session_paused'
                  ? '会话强制暂停'
                  : basicStats
                    ? '已授权'
                    : consentState === 'uninitialized'
                      ? '待授权'
                      : '已暂停'}
          </span>
        </div>

        {consentError && (
          <div className="dt-row dt-row-note" role="alert">
            <span style={{ color: 'var(--dt-err, #e5484d)' }}>授权同步异常：{consentError}</span>
          </div>
        )}

        <div className="dt-row">
          <div className="dt-row-info">
            <span className="dt-row-label">基础用量统计（本地计算）</span>
            <span className="dt-row-desc">控制「对象刻画中心」是否允许读取和聚合会话统计数据。</span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={basicStats}
            aria-label="基础用量统计授权"
            disabled={consentSyncing}
            className="dt-switch"
            onClick={() => void handleToggle('basicUsageStatsEnabled', !basicStats, '基础用量统计')}
          />
        </div>

        <div className="dt-row">
          <div className="dt-row-info">
            <span className="dt-row-label">本地会话语义分析</span>
            <span className="dt-row-desc">仅在本地推断任务类别与协作风格；关闭后只做基础频次统计。</span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={localSemantic}
            aria-label="本地会话语义分析授权"
            disabled={consentSyncing || !basicStats}
            className="dt-switch"
            onClick={() => void handleToggle('localSemanticAnalysisEnabled', !localSemantic, '本地会话语义分析')}
          />
        </div>

        <div className="dt-row">
          <div className="dt-row-info">
            <span className="dt-row-label">云端语义分析 / 产品遥测 / 原始对话长期保存</span>
            <span className="dt-row-desc">默认全部锁定关闭，松松不向任何第三方回传你的数据。</span>
          </div>
          <span className="ps-badge is-safe">默认关闭</span>
        </div>

        <div className="dt-row">
          <div className="dt-row-info">
            <span className="dt-row-label">本地统计保留期限</span>
            <span className="dt-row-desc">用于限定审计摘要与画像窗口保留范围。</span>
          </div>
          <div className="dt-seg">
            {RETENTION_OPTIONS.map((days) => (
              <button
                key={days}
                type="button"
                className={`dt-seg-btn${retentionDays === days ? ' is-active' : ''}`}
                onClick={() => setPref('retentionDays', days)}
              >
                {days} 天
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* Local Storage Usage Inspector + Export & Clear */}
      <section className="dt-group">
        <div className="ps-card-head ps-pad-head">
          <span className="ps-card-title">
            本地数据存储透视（{(storageInfo.totalBytes / 1024).toFixed(1)} KB）
          </span>
          <div className="ps-btn-row">
            <button type="button" className="dt-btn" onClick={() => setStorageInfo(inspectLocalStorageUsage())}>
              刷新容量
            </button>
            <button type="button" className="dt-btn" onClick={handleExport}>
              <Download size={12} />
              <span>导出配置</span>
            </button>
            <button type="button" className="dt-btn" onClick={handleClearProfiling}>
              <Trash2 size={12} />
              <span>清除刻画缓存</span>
            </button>
          </div>
        </div>
        {storageInfo.items.length > 0 ? (
          storageInfo.items.slice(0, 10).map((item) => (
            <div className="dt-row" key={item.key}>
              <div className="dt-row-info">
                <span className="dt-row-mono">{item.key}</span>
              </div>
              <div className="dt-row-control">
                <span className="dt-tag">{item.category}</span>
                <span className="ps-card-meta">{(item.bytes / 1024).toFixed(2)} KB</span>
              </div>
            </div>
          ))
        ) : (
          <div className="dt-row dt-row-note">
            <span>当前未检测到应用写入的 localStorage 键。</span>
          </div>
        )}
      </section>

      {/* Transparent Unimplemented / Unverifiable Capabilities Checklist */}
      <section className="dt-group">
        <div className="ps-card-head ps-pad-head">
          <span className="ps-card-title">尚未实现与无法验证能力清单（透明披露）</span>
          <span className="ps-card-meta">严格区分「未验证」与「尚未实现」</span>
        </div>
        {[
          { item: 'Windows DPAPI 安全凭据存储', status: '尚未实现', reason: 'P0-03 后端待实现，目前敏感凭据不得明文存 localStorage。' },
          { item: 'Codex / Claude Code 发送前 Hook 拦截', status: '尚未实现', reason: 'P0-07 待接入官方 Hook 测试；当前 DLP 仅限 L1 手动检测。' },
          { item: '敏感文件读取硬拒绝策略验证', status: '尚未实现', reason: 'P0-08 待实测文件工具是否被真实阻止。' },
          { item: '进程级网络出站观测 / 断网失效保护 / DNS 验证', status: '尚未实现', reason: 'P1 阶段能力；当前测 IP 仅证明松松自身测试程序连通。' },
          { item: 'Rust 本地编译与单元测试', status: '未验证', reason: '当前机器未安装 Rust/Cargo 工具链，已配置 Windows CI 工作流 rust-privacy-check.yml。' },
        ].map((row) => (
          <div className="dt-row" key={row.item}>
            <div className="dt-row-info">
              <span className="dt-row-label">{row.item}</span>
              <span className="dt-row-desc">{row.reason}</span>
            </div>
            <span className="ps-badge is-muted">{row.status}</span>
          </div>
        ))}
      </section>
    </div>
  );
}
