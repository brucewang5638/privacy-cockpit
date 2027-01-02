import { useEffect, useState } from 'react';
import { useAccountStore } from '../../stores/accounts/useAccountStore';
import { analyzeAntigravityQuotaCapacity } from '../../services/antigravityTokenUsageService';
import { buildAntigravityQuotaForecast, quotaForecastHistoryRange } from '../../utils/antigravityQuotaForecast';

const labels = { covered: '预计够用', gap: '可能不足', unknown: '待确认' };
const day = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric' });

export function AntigravityForecast() {
  const accounts = useAccountStore(state => state.accounts);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [result, setResult] = useState<ReturnType<typeof buildAntigravityQuotaForecast>>();
  useEffect(() => {
    if (!result) return;
    const timer = window.setTimeout(() => setResult(undefined), Math.max(0, result.nextRefreshAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [result]);
  useEffect(() => { setResult(undefined); }, [accounts]);

  async function calculate() {
    setLoading(true);
    setError(false);
    setResult(undefined);
    try {
      // 跨账号预测需要读取本地用量，只有用户主动要求时才调用原有分析服务。
      const now = Date.now();
      const data = await analyzeAntigravityQuotaCapacity({ tier: 'pro', ...quotaForecastHistoryRange(now) });
      if (accounts === useAccountStore.getState().accounts) {
        setResult(buildAntigravityQuotaForecast(data, accounts, now));
      } else setError(true);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }

  return <div className="ss-history-pro">
    <strong>全部 Antigravity Pro 账号 · 未来 14 天</strong>
    <p>按过去 14 个完整日的使用量预测。点击后会读取本机用量与额度历史，可能扫描本机使用记录。</p>
    <button type="button" className="dt-btn" onClick={() => void calculate()} disabled={loading}>
      {loading ? '分析中…' : '估算全部 Pro 账号'}</button>
    {error && <p role="alert">无法确认最新用量，请重新估算。</p>}
    {result && (result.dailyDemand === null || !result.confirmedAccounts
      ? <p>近期可归属的用量或有效额度不足，暂时无法预测。请先检查 Pro 账号额度。</p>
      : <><p>有 {result.confirmedAccounts} 个账号的额度可用作估算。无法确认后续重置时，结果显示为待确认。</p>
        <div className="ss-history-days">{result.days.map(d =>
          <div key={d.from} data-state={d.status}>{day.format(d.from)}<br />{labels[d.status]}</div>
        )}</div></>)}
  </div>;
}
