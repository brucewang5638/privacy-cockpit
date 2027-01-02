import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';
import { useDialogControls } from '../../hooks/useDialogControls';
import { displayError } from '../../utils/displayError';
import {
  readQuotaPreferences, saveQuotaPreferences, validThreshold,
  type QuotaPreferences, type QuotaSettingsTarget,
} from '../../services/quotaAlertSettings';

type Props = { platform: QuotaSettingsTarget; label: string; onClose: () => void };

export function QuotaAlertSettingsDialog({ platform, label, onClose }: Props) {
  const { t } = useTranslation();
  const titleId = useId();
  const [saved, setSaved] = useState<QuotaPreferences | null>(null);
  const [draft, setDraft] = useState<QuotaPreferences | null>(null);
  const [undo, setUndo] = useState<QuotaPreferences | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const controls = useDialogControls(true, onClose, !busy);

  useEffect(() => {
    let active = true;
    setError('');
    void readQuotaPreferences(platform).then(value => {
      if (!active) return;
      setSaved(value);
      setDraft(value);
    }).catch(cause => { if (active) setError(displayError(cause)); });
    return () => { active = false; };
  }, [platform, retry]);

  const invalid = draft?.enabled && (!validThreshold(draft.primary)
    || (draft.weekly !== undefined && !validThreshold(draft.weekly)));
  const changed = saved && draft && (saved.enabled !== draft.enabled
    || saved.primary !== draft.primary || saved.weekly !== draft.weekly);

  async function save(next: QuotaPreferences, restoring = false) {
    if (!saved || busy) return;
    setBusy(true);
    setError('');
    try {
      await saveQuotaPreferences(platform, saved, next);
      setUndo(restoring ? null : saved);
      setSaved(next);
      setDraft(next);
    } catch (cause) {
      setError(displayError(cause));
    } finally {
      setBusy(false);
    }
  }

  const threshold = (field: 'primary' | 'weekly', name: string) => draft && (
    <label className="quota-alert-modal-row">
      <span>{name} (%)</span>
      <input className="dt-input" type="number" min={0} max={100} step={1}
        value={draft[field] ?? ''} disabled={busy}
        onChange={e => setDraft({ ...draft, [field]: e.target.value })} />
    </label>
  );

  return (
    <div className="modal-overlay global-modal-overlay">
      <div {...controls} className="modal global-modal-sm" aria-labelledby={titleId}>
        <div className="modal-header">
          <h2 id={titleId}>{label} · {t('quotaAlert.modal.title', '配额预警')}</h2>
          <button type="button" className="modal-close" disabled={busy} onClick={onClose}
            aria-label={t('common.close', '关闭')}><X /></button>
        </div>
        <div className="modal-body global-modal-body">
          <p className="global-modal-description">
            {t('quotaAlert.preferences.scope', '只修改这个平台的提醒，不会切换账号。保存后可在关闭窗口前撤销上一次修改。')}
          </p>
          {!draft && !error && <span role="status">{t('common.loading', '正在加载…')}</span>}
          {draft && saved && (
            <>
              <label className="quota-alert-modal-row">
                <span>{t('quotaAlert.preferences.enabled', '剩余额度较低时提醒我')}</span>
                <input type="checkbox" checked={draft.enabled} disabled={busy}
                  onChange={e => setDraft({ ...saved, enabled: e.target.checked })} />
              </label>
              {draft.enabled && threshold('primary', draft.weekly === undefined
                ? t('quotaAlert.modal.threshold', '预警阈值') : t('codex.thresholds.shortCycle', '短周期'))}
              {draft.enabled && draft.weekly !== undefined && threshold('weekly', t('codex.thresholds.weekly', '每周'))}
              {invalid && <span role="alert">{t('quickSettings.error.quotaAlertThresholdInvalid', '预警阈值需填写 0 到 100 的整数。')}</span>}
              {!changed && undo && (
                <div className="quota-alert-modal-row">
                  <span role="status">{t('common.saved', '已保存')}</span>
                  <button type="button" className="dt-btn" disabled={busy} onClick={() => void save(undo, true)}>
                    {t('common.undo', '撤销')}
                  </button>
                </div>
              )}
            </>
          )}
          {error && <span className="dt-notice is-error" role="alert">{error}</span>}
        </div>
        <div className="modal-footer global-modal-footer">
          <button type="button" className="dt-btn" disabled={busy} onClick={onClose}>
            {changed ? t('common.cancel', '取消') : t('common.close', '关闭')}
          </button>
          {!draft && error
            ? <button type="button" className="dt-btn-primary" onClick={() => setRetry(n => n + 1)}>{t('common.retry', '重试')}</button>
            : <button type="button" className="dt-btn-primary" disabled={!changed || invalid || busy}
                onClick={() => draft && void save(draft)}>
                {busy ? t('common.saving', '保存中…') : t('common.save', '保存')}
              </button>}
        </div>
      </div>
    </div>
  );
}
