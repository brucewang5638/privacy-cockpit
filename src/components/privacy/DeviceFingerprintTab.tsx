import { normalizeFingerprintPlatform as normalizeTargetPlatform } from '../../services/vault/vaultAccountPrivacySummary';
import { useMemo, useState } from 'react';
import { Fingerprint, RefreshCw, ShieldCheck } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { PlatformId } from '../../types/platform';
import { getPlatformLabel, renderPlatformIcon } from '../../utils/platformMeta';
import { displayError } from '../../utils/displayError';
import {
  applyAccountFingerprint,
  generateAccountFingerprint,
  isTauriRuntime,
  type FingerprintProfileView,
  type PrivacyAuditReport,
} from '../../services/privacyShieldService';
import type { VaultAccountItem } from '../../services/songsongVaultService';
import { useSelfPrivacyStore } from '../../stores/useSelfPrivacyStore';
import { maskDeviceId } from '../../stores/useAccountPrivacyStore';

interface DeviceFingerprintTabProps {
  selectedAgent: PlatformId | 'all';
  report: PrivacyAuditReport | null;
  fingerprints: FingerprintProfileView[];
  accounts: VaultAccountItem[];
  highlightAccountId?: string | null;
  onFingerprintsUpdated: () => Promise<void>;
  onNotice: (text: string, error?: boolean) => void;
}

function formatAppliedTime(ts: number | null | undefined): string {
  if (!ts || !Number.isFinite(ts) || ts <= 0) return '';
  const ms = ts > 1e12 ? ts : ts * 1000;
  return new Date(ms).toLocaleString();
}

export function DeviceFingerprintTab({
  selectedAgent,
  report,
  fingerprints,
  accounts,
  highlightAccountId = null,
  onFingerprintsUpdated,
  onNotice,
}: DeviceFingerprintTabProps) {
  const { t } = useTranslation();
  const enabled = useSelfPrivacyStore((s) => s.syncFingerprintOnAccountSwitch);
  const setPref = useSelfPrivacyStore((s) => s.setPref);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const tauriLive = isTauriRuntime();
  const backendConnected = Boolean(report?.backendConnected);
  const localIds = report?.localIds ?? [];

  const scopeNormTarget =
    selectedAgent === 'all' ? null : normalizeTargetPlatform(selectedAgent);

  const fpByKey = useMemo(() => {
    const map = new Map<string, FingerprintProfileView>();
    for (const fp of fingerprints) {
      map.set(fp.accountKey, fp);
    }
    return map;
  }, [fingerprints]);

  const supportedAccounts = useMemo(() => {
    return accounts
      .map((account) => {
        const normPlatform = normalizeTargetPlatform(account.platformId);
        if (!normPlatform) return null;
        if (selectedAgent !== 'all' && normPlatform !== scopeNormTarget) return null;
        const accountKey = `${normPlatform}:${account.id}`;
        const profile = fpByKey.get(accountKey) ?? null;
        return { account, normPlatform, accountKey, profile };
      })
      .filter((row): row is NonNullable<typeof row> => row !== null);
  }, [accounts, fpByKey, scopeNormTarget, selectedAgent]);

  const handleResetId = async (row: {
    account: VaultAccountItem;
    normPlatform: string;
    accountKey: string;
    profile: FingerprintProfileView | null;
  }) => {
    if (!tauriLive) {
      onNotice('请在桌面应用中重置软件设备编号。', true);
      return;
    }
    setBusyKey(row.accountKey);
    try {
      await generateAccountFingerprint(
        row.normPlatform,
        row.account.id,
        row.account.label,
      );
      // 曾写入过的账号不一定仍在用。只有已开启联动且能复核本机身份时才立即写入。
      const shouldApplyNow = enabled && row.account.active && row.normPlatform === 'codex';
      if (shouldApplyNow) {
        const res = await applyAccountFingerprint(
          row.normPlatform,
          row.account.id,
          [row.normPlatform],
        );
        if (res.updatedFiles.length > 0 && res.skippedTargets.length === 0) {
          onNotice(
            `已重置「${row.account.label}」的软件设备编号并写入本机配置，重启对应软件后生效；可在「设置 → 备份与恢复」撤销。`,
          );
        } else {
          onNotice(
            `已为「${row.account.label}」生成新编号，但未写入本机配置（请确认对应软件已安装并关闭后重试）。`,
            true,
          );
        }
      } else {
        onNotice(
          `已为「${row.account.label}」生成新编号。` + (enabled ? '下次在账号中心切到该账号时写入。' : '自动切换已关闭，软件设置未改动。'),
        );
      }
      await onFingerprintsUpdated();
    } catch (err) {
      onNotice(`重置设备编号失败：${displayError(err)}`, true);
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div className="ps-stack">
      {/* 区块 A：单个自动切换开关 */}
      <section className="dt-group">
        <div className="dt-row">
          <div className="dt-row-info">
            <span className="dt-row-label">每个账号使用固定的软件设备编号</span>
            <span className="dt-row-desc" id="device-effect">
              开启后，在账号中心切换账号时自动写入。第一次生成，切回来沿用原编号。重启对应软件后生效。
            </span>
          </div>
          <button
            type="button"
            role="switch"
            className="dt-switch"
            aria-checked={enabled}
            disabled={!tauriLive}
            aria-label="切换账号时自动换设备编号"
            aria-describedby="device-effect device-scope"
            onClick={() => setPref('syncFingerprintOnAccountSwitch', !enabled)}
          />
        </div>
        <div className="dt-row dt-row-note" id="device-scope">
          <div className="dt-row-info">
            <span>
              支持默认目录的 Codex、Cursor、Windsurf、Antigravity 经典版、Kiro 和 Trae 国际版。只改软件设置，不改硬件和聊天记录。
            </span>
            <span>
              关闭后停止自动写入。要撤回已写入的编号，请在「设置 → 备份与恢复」中选择有效备份。
            </span>
          </div>
        </div>
      </section>

      {/* 区块 B：各账号软件设备编号（只读摘要 + 重置 ID） */}
      <section className="dt-group" aria-label="各账号软件设备编号">
        <div className="ps-card-head ps-pad-head">
          <div className="ps-card-head-left">
            <Fingerprint size={14} aria-hidden="true" />
            <span className="ps-card-title">各账号软件设备编号（{supportedAccounts.length}）</span>
          </div>
          <span className="ps-card-meta">只显示部分编号。重置后旧编号会被替换。</span>
        </div>

        {supportedAccounts.length > 0 ? (
          <div className="ps-file-list">
            {supportedAccounts.map((row) => {
              const { account, accountKey, profile } = row;
              const isBusy = busyKey === accountKey;
              const isHighlighted = Boolean(highlightAccountId && account.id === highlightAccountId);
              return (
                <div
                  key={accountKey}
                  className="dt-row"
                  style={{
                    alignItems: 'flex-start',
                    flexWrap: 'wrap',
                    gap: 10,
                    ...(isHighlighted
                      ? {
                          background: 'color-mix(in srgb, var(--dt-accent) 8%, var(--dt-surface))',
                          boxShadow: 'inset 3px 0 0 var(--dt-accent)',
                        }
                      : {}),
                  }}
                >
                  <div className="dt-row-info" style={{ minWidth: 240, flex: 1 }}>
                    <span
                      className="dt-row-label"
                      style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}
                    >
                      {renderPlatformIcon(account.platformId, 14)}
                      <span>{account.label}</span>
                      <span className="dt-tag">{getPlatformLabel(account.platformId, t)}</span>
                      {isHighlighted && <span className="ps-badge is-info">当前定位</span>}
                      {account.active && <span className="ps-badge is-safe">当前使用中</span>}
                      {profile?.matchesLocalConfig ? (
                        <span
                          className="ps-badge is-safe"
                          title={profile.appliedTargets.join('、') || undefined}
                        >
                          当前本机已写入
                        </span>
                      ) : profile && profile.appliedTargets.length > 0 ? (
                        <span
                          className="ps-badge is-info"
                          title={profile.appliedTargets.join('、')}
                        >
                          曾写入（当前本机为其他编号）
                        </span>
                      ) : profile ? (
                        <span className="ps-badge is-muted">已生成未写入</span>
                      ) : null}
                    </span>

                    {profile ? (
                      <>
                        <span className="dt-row-mono" style={{ wordBreak: 'break-all' }}>
                          install {profile.installationIdMasked} · machine {profile.machineIdMasked} ·
                          dev {profile.devDeviceIdMasked} · sqm {profile.sqmIdMasked}
                        </span>
                        {profile.lastAppliedAt ? (
                          <span className="ps-card-meta">
                            上次写入：{formatAppliedTime(profile.lastAppliedAt)}
                          </span>
                        ) : null}
                      </>
                    ) : (
                      <span className="dt-row-desc">
                        未生成（开启上方开关后首次切号自动生成）
                      </span>
                    )}
                  </div>

                  <div className="ps-btn-row">
                    <button
                      type="button"
                      className="dt-btn"
                      disabled={!tauriLive || busyKey !== null}
                      onClick={() => void handleResetId(row)}
                    >
                      <RefreshCw size={12} className={isBusy ? 'spin' : undefined} aria-hidden="true" />
                      <span>{isBusy ? '重置中…' : '重置 ID'}</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="dt-row dt-row-note">
            <span>
              {!tauriLive
                ? '请在桌面应用中查看和重置各账号的软件设备编号。'
                : selectedAgent !== 'all' && !scopeNormTarget
                  ? '当前选中的平台暂不支持软件设备编号管理。'
                  : '还没有可管理的账号，请先到「账号中心」添加支持的平台账号。'}
            </span>
          </div>
        )}
      </section>

      {/* 区块 C：当前本机软件标识（只读） */}
      <section className="dt-group" aria-label="当前本机软件标识">
        <div className="ps-card-head ps-pad-head">
          <div className="ps-card-head-left">
            <ShieldCheck size={14} aria-hidden="true" />
            <span className="ps-card-title">当前本机软件标识（只读）</span>
          </div>
          <span className="ps-badge is-muted">只读</span>
        </div>

        {localIds.length > 0 ? (
          <div className="ps-file-list">
            {localIds.map((item) => (
              <div className="dt-row" key={item.id}>
                <div className="dt-row-info">
                  <span className="dt-row-label">
                    {item.agent} · {item.label}
                  </span>
                  <span className="dt-row-mono">
                    {maskDeviceId(item.maskedValue || '')} · {item.path}
                  </span>
                </div>
                <span className="ps-badge is-muted">只读</span>
              </div>
            ))}
          </div>
        ) : (
          <div className="dt-row dt-row-note">
            <span>
              {backendConnected
                ? '未检测到可读的本机软件标识文件。'
                : '连接桌面端后可只读查看当前本机软件标识（不伪造、不修改系统硬件信息）。'}
            </span>
          </div>
        )}
      </section>
    </div>
  );
}
