import { JetBrainsConnection } from '../settings/DesktopTools';
import { clientLabel } from '../../services/vault/accountIdentity';
import { QuotaHistoryPanel } from './QuotaHistoryPanel';
import { displayError } from '../../utils/displayError';
import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  Check,
  ExternalLink,
  Fingerprint,
  Flame,
  Globe,
  Play,
  RefreshCw,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AccountAuthStatus,
  AccountResourceStatus,
  AccountSyncStatus,
  UnifiedVaultAccount,
} from '../../services/vault/vaultTypes';
import type {
  AccountFingerprintSummary,
  AccountNetworkSummary,
} from '../../services/vault/vaultAccountPrivacySummary';
import { platformPlanBadgeClasses } from '../../presentation/platformPlanBadge';

const AUTH_LABELS: Record<AccountAuthStatus, { text: string; cls: string }> = {
  ok: { text: '认证正常', cls: 'is-ok' },
  reauth_required: { text: '需重新登录', cls: 'is-err' },
  verification_required: { text: '需身份验证', cls: 'is-err' },
  pending_oauth: { text: '待授权登录', cls: 'is-warn' },
  banned: { text: '已封禁/受限', cls: 'is-err' },
  disabled: { text: '已停用', cls: 'is-err' },
  unknown: { text: '未知', cls: 'is-muted' },
};

const RESOURCE_LABELS: Record<AccountResourceStatus, { text: string; cls: string }> = {
  healthy: { text: '额度充足', cls: 'is-ok' },
  low: { text: '额度偏低', cls: 'is-warn' },
  exhausted: { text: '额度耗尽', cls: 'is-err' },
  expired: { text: '订阅过期', cls: 'is-err' },
  overdue: { text: '存在欠费', cls: 'is-err' },
  unlimited: { text: '无限额度', cls: 'is-ok' },
  unsupported: { text: '暂不支持', cls: 'is-muted' },
  no_window: { text: '无时间窗口', cls: 'is-muted' },
  unknown: { text: '未知', cls: 'is-muted' },
};

const SYNC_LABELS: Record<AccountSyncStatus, { text: string; cls: string }> = {
  ok: { text: '同步成功', cls: 'is-ok' },
  syncing: { text: '同步中', cls: 'is-info' },
  stale: { text: '缓存过期', cls: 'is-warn' },
  error: { text: '同步失败', cls: 'is-err' },
  never: { text: '未同步', cls: 'is-muted' },
};

interface AccountDetailDrawerProps {
  account: UnifiedVaultAccount | null;
  onClose: () => void;
  onSwitch: (account: UnifiedVaultAccount) => void;
  onRefresh: (account: UnifiedVaultAccount) => void;
  onRefreshSubscription: (account: UnifiedVaultAccount) => void;
  onOpenPrivacy: (account: UnifiedVaultAccount) => void;
  onOpenNetwork?: (account: UnifiedVaultAccount) => void;
  onOpenFingerprint?: (account: UnifiedVaultAccount) => void;
  networkSummary?: AccountNetworkSummary;
  fingerprintSummary?: AccountFingerprintSummary;
  onExportAccount?: (account: UnifiedVaultAccount) => void;
  onWarmup?: (account: UnifiedVaultAccount) => void;
  warmingUp?: boolean;
  maskText?: (value: string) => string;
  removing?: boolean;
  onDelete?: (account: UnifiedVaultAccount) => void;
  onReauthorize?: (account: UnifiedVaultAccount) => void;
  onSaveTags: (account: UnifiedVaultAccount, tags: string[]) => Promise<void>;
  onSaveNote: (account: UnifiedVaultAccount, note: string) => Promise<void>;
}

export function AccountDetailDrawer({
  account,
  onClose,
  onSwitch,
  onRefresh,
  onRefreshSubscription,
  onOpenPrivacy,
  onOpenNetwork,
  onOpenFingerprint,
  networkSummary,
  fingerprintSummary,
  onExportAccount,
  onWarmup,
  warmingUp = false,
  maskText,
  onDelete,
  removing,
  onReauthorize,
  onSaveTags,
  onSaveNote,
}: AccountDetailDrawerProps) {
  const [tagsDraft, setTagsDraft] = useState('');
  const [noteDraft, setNoteDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [emailRevealed, setEmailRevealed] = useState(false);

  useEffect(() => {
    if (!account) return;
    setTagsDraft(account.extras.tags.join(', '));
    setNoteDraft(account.extras.note);
    setMsg(null);
    setEmailRevealed(false);
  }, [account]);

  if (!account) return null;

  const authMeta = AUTH_LABELS[account.authStatus];
  const resMeta = RESOURCE_LABELS[account.resourceStatus];
  const syncMeta = SYNC_LABELS[account.syncStatus];

  const handleSaveMeta = async () => {
    setSaving(true);
    setMsg(null);
    try {
      const nextTags = tagsDraft
        .split(/[,，\n]/)
        .map((s) => s.trim())
        .filter(Boolean);
      const tasks: Promise<void>[] = [];
      if (account.capabilities.supportsTags) tasks.push(onSaveTags(account, nextTags));
      if (account.capabilities.supportsNotes && noteDraft !== account.extras.note) {
        tasks.push(onSaveNote(account, noteDraft));
      }
      await Promise.all(tasks);
      setMsg('已保存标签与备注。');
    } catch (err) {
      setMsg(`保存失败：${displayError(err)}`);
    } finally {
      setSaving(false);
    }
  };

  const displayLabel = emailRevealed || !maskText ? account.label : maskText(account.label);

  return (
    <div
      className="dt-modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside className="dt-drawer-panel ss-acc-drawer" role="dialog" aria-modal="true" aria-label="账号详情">
        <header className="dt-drawer-head ss-acc-drawer-head">
          <div>
            <button
              type="button"
              className="ss-drawer-email-btn"
              title={emailRevealed ? '点击隐藏邮箱' : '点击显示完整邮箱'}
              onClick={() => setEmailRevealed((v) => !v)}
            >
              <strong>{displayLabel}</strong>
            </button>
            <div className="ss-acc-drawer-sub">
              <span>{clientLabel(account, account.capabilities.label)}</span>
              {account.planBadge && (
                <span
                  className={`ss-acc-plan-badge ${platformPlanBadgeClasses(account.platformId, account.planClass || 'unknown')}`}
                  title={account.planTitle || account.planBadge}
                >
                  {account.planBadge}
                </span>
              )}
              {account.active && <span className="ss-acc-pill is-ok">{account.claudeClient ? '当前配置' : '当前使用中'}</span>}
            </div>
          </div>
          <button
            type="button"
            className="dt-btn-ghost dt-btn-icon"
            onClick={onClose}
            aria-label="关闭详情"
          >
            <X size={15} />
          </button>
        </header>

        <div className="dt-drawer-body ss-acc-drawer-body">
          {/* 3 Independent Status Axes */}
          <section className="ss-drawer-sec">
            <h3 className="ss-drawer-title">三维独立状态</h3>
            <div className="ss-status-triad">
              <div className="ss-triad-item">
                <span>认证状态</span>
                <span className={`ss-acc-pill ${authMeta.cls}`}>{authMeta.text}</span>
              </div>
              <div className="ss-triad-item">
                <span>资源状态</span>
                <span className={`ss-acc-pill ${resMeta.cls}`}>{resMeta.text}</span>
              </div>
              <div className="ss-triad-item">
                <span>同步状态</span>
                <span className={`ss-acc-pill ${syncMeta.cls}`}>{syncMeta.text}</span>
              </div>
            </div>
          </section>

          {/* Network Egress & Device Fingerprint Readable Config */}
          {(networkSummary || fingerprintSummary) && (
            <section className="ss-drawer-sec">
              <h3 className="ss-drawer-title">网络出口与设备指纹</h3>
              <div className="ss-drawer-privacy-grid">
                {networkSummary && (
                  <div className="ss-drawer-privacy-row">
                    <div className="ss-drawer-privacy-info">
                      <span className="ss-drawer-privacy-head">
                        <Globe size={12} aria-hidden="true" />
                        <strong>{networkSummary.shortText}</strong>
                      </span>
                      <span className="ss-drawer-privacy-desc">{networkSummary.detailText}</span>
                    </div>
                    <button
                      type="button"
                      className="dt-btn"
                      onClick={() => (onOpenNetwork ? onOpenNetwork(account) : onOpenPrivacy(account))}
                    >
                      去配置
                    </button>
                  </div>
                )}
                {fingerprintSummary && (
                  <div className="ss-drawer-privacy-row">
                    <div className="ss-drawer-privacy-info">
                      <span className="ss-drawer-privacy-head">
                        <Fingerprint size={12} aria-hidden="true" />
                        <strong>{fingerprintSummary.shortText}</strong>
                      </span>
                      <span className="ss-drawer-privacy-desc">{fingerprintSummary.detailText}</span>
                    </div>
                    {fingerprintSummary.supported && (
                      <button
                        type="button"
                        className="dt-btn"
                        onClick={() =>
                          onOpenFingerprint ? onOpenFingerprint(account) : onOpenPrivacy(account)
                        }
                      >
                        去配置
                      </button>
                    )}
                  </div>
                )}
              </div>
            </section>
          )}

          {/* Persistent Alerts */}
          {account.alerts.length > 0 && (
            <section className="ss-drawer-sec">
              <h3 className="ss-drawer-title">异常与提醒</h3>
              <div className="ss-drawer-alerts">
                {account.alerts.map((al) => (
                  <div key={al.key} className={`ss-drawer-alert is-${al.severity}`}>
                    <AlertTriangle size={13} aria-hidden="true" />
                    <div>
                      <strong>{al.label}</strong>
                      {al.detail && (
                        <div className="ss-drawer-alert-detail">
                          {al.key === 'quota_error' && !/[\u3400-\u9fff]/.test(al.detail)
                            ? displayError(al.detail)
                            : al.detail}
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* ALL Quota Metrics (zero truncation) */}
          <section className="ss-drawer-sec">
            <h3 className="ss-drawer-title">全部配额与资源（共 {account.quotaMetrics.length} 项）</h3>
            {account.quotaMetrics.length > 0 ? (
              <div className="ss-drawer-quotas">
                {account.quotaMetrics.map((m) => (
                  <div className="ss-drawer-q-row" key={m.key}>
                    <div className="ss-q-top">
                      <span className="ss-q-label">
                        <span>{m.label}</span>
                        {m.tag && <span className="ss-q-tag">{m.tag}</span>}
                      </span>
                      <span className={`ss-q-val is-${m.tone}`}>{m.valueText}</span>
                    </div>
                    {m.showProgress !== false && (
                      <div className="ss-q-track">
                        <div
                          className={`ss-q-fill is-${m.tone}`}
                          style={{ width: `${m.percentage}%` }}
                        />
                      </div>
                    )}
                    {(m.subText || m.hintText) && (
                      <div className="ss-q-sub">{m.subText || m.hintText}</div>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <p className="ss-vault-help">暂无配额数据，可点击下方「刷新额度」获取最新状态。</p>
            )}
          </section>

          {account.platformId === 'codebuddy_cn' && <JetBrainsConnection key={account.id} accountId={account.id} label={account.label} />}
          <QuotaHistoryPanel key={account.platformId + ':' + account.id} account={account} />

          {/* Platform Specific Detail Fields */}
          {account.extras.detailFields.length > 0 && (
            <section className="ss-drawer-sec">
              <h3 className="ss-drawer-title">平台专属信息</h3>
              <dl className="ss-drawer-dl">
                {account.extras.detailFields.map((f) => (
                  <div className="ss-drawer-dl-row" key={f.key}>
                    <dt>{f.label}</dt>
                    <dd className={f.mono ? 'is-mono' : undefined}>{f.value}</dd>
                  </div>
                ))}
              </dl>
            </section>
          )}

          {/* Tags & Notes */}
          <section className="ss-drawer-sec">
            <h3 className="ss-drawer-title">
              <Tag size={12} aria-hidden="true" /> 标签与备注
            </h3>
            <label className="ss-vault-field">
              <span>标签（逗号分隔）</span>
              <input
                type="text"
                className="dt-input"
                value={tagsDraft}
                disabled={!account.capabilities.supportsTags}
                onChange={(e) => setTagsDraft(e.target.value)}
                placeholder="例如：主力, 工作号, 备用"
              />
            </label>
            <label className="ss-vault-field" style={{ marginTop: 8 }}>
              <span>备注（迁移包可能包含备注，请妥善保管）</span>
              <textarea
                className="dt-input"
                rows={2}
                value={noteDraft}
                disabled={!account.capabilities.supportsNotes}
                onChange={(e) => setNoteDraft(e.target.value)}
                placeholder={
                  account.capabilities.supportsNotes
                    ? '记录用途或续费提醒…'
                    : '当前平台暂不支持后端备注持久化'
                }
              />
            </label>
            <div className="ss-drawer-save-row">
              <button
                type="button"
                className="dt-btn"
                disabled={saving || (!account.capabilities.supportsTags && !account.capabilities.supportsNotes)}
                onClick={() => void handleSaveMeta()}
              >
                <Check size={12} /> {saving ? '保存中…' : '保存标签与备注'}
              </button>
              {msg && <span className="ss-vault-help">{msg}</span>}
            </div>
          </section>

          {/* Provenance Timeline */}
          <section className="ss-drawer-sec">
            <h3 className="ss-drawer-title">来源追溯</h3>
            <dl className="ss-drawer-dl">
              <div className="ss-drawer-dl-row">
                <dt>添加来源</dt>
                <dd>{account.provenance.addedSource}</dd>
              </div>
              {account.provenance.createdAtText && (
                <div className="ss-drawer-dl-row">
                  <dt>首次添加</dt>
                  <dd>{account.provenance.createdAtText}</dd>
                </div>
              )}
              {account.provenance.lastSyncedAtText && (
                <div className="ss-drawer-dl-row">
                  <dt>最近同步</dt>
                  <dd>{account.provenance.lastSyncedAtText}</dd>
                </div>
              )}
              {account.provenance.lastRefreshedAtText && (
                <div className="ss-drawer-dl-row">
                  <dt>最近刷新</dt>
                  <dd>{account.provenance.lastRefreshedAtText}</dd>
                </div>
              )}
              {account.provenance.lastSwitchedAtText && (
                <div className="ss-drawer-dl-row">
                  <dt>最近使用</dt>
                  <dd>{account.provenance.lastSwitchedAtText}</dd>
                </div>
              )}
              {account.provenance.lastError && (
                <div className="ss-drawer-dl-row">
                  <dt>最近异常</dt>
                  <dd className="is-err">{displayError(account.provenance.lastError)}</dd>
                </div>
              )}
            </dl>
          </section>
        </div>

        <footer className="dt-drawer-foot ss-acc-drawer-foot">
          {onReauthorize &&
            account.capabilities.supportsOAuth &&
            (account.authStatus === 'pending_oauth' ||
              account.authStatus === 'reauth_required' ||
              account.authStatus === 'verification_required' ||
              account.syncStatus === 'error') && (
              <button
                type="button"
                className={
                  account.authStatus === 'pending_oauth' ||
                  account.authStatus === 'reauth_required' ||
                  account.authStatus === 'verification_required'
                    ? 'dt-btn-primary'
                    : 'dt-btn'
                }
                onClick={() => onReauthorize(account)}
              >
                <ExternalLink size={12} />{' '}
                {account.authStatus === 'pending_oauth' ? '去授权登录' : '重新授权'}
              </button>
            )}
          {!account.active && account.authStatus !== 'pending_oauth' && (
            <button
              type="button"
              className={
                onReauthorize &&
                (account.authStatus === 'reauth_required' ||
                  account.authStatus === 'verification_required')
                  ? 'dt-btn'
                  : 'dt-btn-primary'
              }
              onClick={() => onSwitch(account)}
            >
              <Play size={12} /> 切换为当前
            </button>
          )}
          <button type="button" className="dt-btn" onClick={() => onRefresh(account)}>
            <RefreshCw size={12} /> 刷新额度
          </button>
          {onWarmup &&
            account.authStatus !== 'pending_oauth' &&
            account.authStatus !== 'reauth_required' &&
            account.authStatus !== 'banned' &&
            account.authStatus !== 'disabled' && (
              <button
                type="button"
                className="dt-btn"
                disabled={warmingUp}
                onClick={() => onWarmup(account)}
              >
                <Flame size={12} /> {warmingUp ? '预热中…' : '手动预热'}
              </button>
            )}
          {account.capabilities.supportsSubscriptionRefresh && (
            <button type="button" className="dt-btn" onClick={() => onRefreshSubscription(account)}>
              刷新订阅
            </button>
          )}
          <button
            type="button"
            className="dt-btn"
            onClick={() => (onOpenNetwork ? onOpenNetwork(account) : onOpenPrivacy(account))}
          >
            <Globe size={12} /> 网络出口
          </button>
          {fingerprintSummary?.supported !== false && onOpenFingerprint && (
            <button type="button" className="dt-btn" onClick={() => onOpenFingerprint(account)}>
              <Fingerprint size={12} /> 设备指纹
            </button>
          )}
          {onExportAccount && (
            <button
              type="button"
              className="dt-btn"
              onClick={() => {
                onClose();
                onExportAccount(account);
              }}
            >
              <Archive size={12} /> 导出此账号
            </button>
          )}
          {onDelete && <button type="button" className="dt-btn dt-danger" disabled={removing} onClick={() => onDelete(account)}>
            <Trash2 size={12} /> 删除
          </button>}
        </footer>
      </aside>
    </div>
  );
}
