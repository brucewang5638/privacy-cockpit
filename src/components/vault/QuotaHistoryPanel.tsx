import { useEffect, useState } from 'react';
import type { UnifiedVaultAccount } from '../../services/vault/vaultTypes';
import { hasQuotaHistory, type HistoryDays } from '../../services/vault/quotaHistory';
import { forecastRemaining, type QuotaPoint } from '../../services/vault/quotaTrend';
import { useQuotaHistory } from './useQuotaHistory';
import { AntigravityForecast } from './AntigravityForecast';
import './QuotaHistoryPanel.css';

const clock = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
});

function Trend({ points }: { points: QuotaPoint[] }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const [expanded, setExpanded] = useState(false);
  const last = points[points.length - 1];
  const forecast = forecastRemaining(points, now);
  const estimate = {
    empty: '最近一次记录已用尽，请核对重置时间。',
    insufficient: '样本不足，暂时无法估算。',
    stale: '记录已过期或已到重置时间，请先刷新额度。',
    steady: '近期没有观察到下降，无法估算耗尽时间。',
    reset: '按近期速度，预计先到重置时间。',
    decline: forecast.until ? '若期间不重置，预计 ' + clock.format(forecast.until) + ' 左右用尽。'
      : '若保持近期速度，预计 24 小时内不会用尽。',
  }[forecast.kind];
  const first = points[0];
  const span = Math.max(1, last.observedAt - first.observedAt);
  // 横轴按采样时间定位。没有额度的点、重置和长时间空档不能连成一段消耗。
  let line = '';
  const dots: { x: number; y: number; text: string }[] = [];
  points.forEach((p, i) => {
    if (p.remaining == null) return;
    const prev = points[i - 1];
    const x = points.length === 1 ? 170 : 32 + (p.observedAt - first.observedAt) / span * 296;
    const y = 8 + (100 - p.remaining) * 0.78;
    const connected = prev?.remaining != null && p.remaining <= prev.remaining &&
      p.resetAt === prev.resetAt && p.observedAt - prev.observedAt <= 7_200_000;
    line += (connected ? 'L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1);
    dots.push({ x, y, text: clock.format(p.observedAt) + ' · ' + p.remaining + '%' });
  });
  const percent = (v: number | null) => v == null ? '未知' : v + '%';
  return <>
    <div className="ss-history-row"><strong>最近剩余 {percent(last.remaining)}</strong>
      <span>{clock.format(last.observedAt)}</span></div>
    <svg viewBox="0 0 340 111" role="img" aria-label={'剩余额度趋势，' + points.length + ' 条记录'}>
      {[100, 50, 0].map(p => <g key={p} transform={'translate(0 ' + (8 + (100 - p) * .78) + ')'}>
        <text y="4">{p}%</text><path d="M32 0H328" stroke="var(--dt-border)" />
      </g>)}
      <path d={line} fill="none" stroke="var(--dt-accent)" strokeWidth="1.7" />
      {dots.map(({ x, y, text }, i) => <circle key={i} cx={x} cy={y} r={dots.length > 150 ? 1.35 : 2.4}
        fill="var(--dt-accent)"><title>{text}</title></circle>)}
      <text x="32" y="105">{clock.format(first.observedAt)}</text>
      {points.length > 1 && <text x="328" y="105" textAnchor="end">{clock.format(last.observedAt)}</text>}
    </svg>
    <p><strong>趋势估算</strong>　{estimate}</p>
    <p>按最近 6 小时内至少 3 次、跨度不少于 30 分钟的连续记录估算。实际消耗和重置时间可能变化。</p>
    <details onToggle={e => setExpanded(e.currentTarget.open)}>
      <summary>查看本机记录（{points.length}）</summary>
      {expanded && <div className="ss-history-list">{[...points].reverse().map((p, i) => (
        <div key={i} className="ss-history-row"><span>{clock.format(p.observedAt)}</span>
          <span>{percent(p.remaining)}</span><span>{p.resetAt ? clock.format(p.resetAt) + ' 重置' : ''}</span></div>
      ))}</div>}
    </details>
  </>;
}

function History({ account }: { account: UnifiedVaultAccount }) {
  const [days, setDays] = useState<HistoryDays>(7);
  const [metric, setMetric] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const { data, error } = useQuotaHistory(account.platformId, account.id, days, metric,
    (account.quotaSnapshot?.lastSuccessAt ?? 0) + revision);
  return <>
    <div className="ss-history-row">
      <div className="dt-segmented" role="group" aria-label="历史范围">
        {([1, 7, 30] as const).map(range => <button key={range} type="button"
          className={'dt-seg-btn' + (days === range ? ' is-active' : '')} aria-pressed={days === range}
          onClick={() => setDays(range)}>{range === 1 ? '24 小时' : range + ' 天'}</button>)}
      </div>
      <button type="button" className="dt-btn" disabled={!data && !error}
        onClick={() => setRevision(n => n + 1)}>{error ? '重试' : '重读记录'}</button>
    </div>
    {data?.series.length ? <select className="dt-select" aria-label="额度指标"
      value={data.selected ?? ''} onChange={e => setMetric(e.target.value)}>
      {data.series.map(s => <option key={s.key} value={s.key}>{s.label}</option>)}
    </select> : null}
    {error ? <p role="alert">本机额度记录读取失败，请重试。</p>
      : !data ? <p role="status">正在读取本机记录…</p>
      : !data.points.length ? <p>这段时间没有记录。可扩大范围，或通过“刷新额度”积累样本。</p>
      : <Trend points={data.points} />}
    {account.platformId === 'codex' && <p>Codex 每 {days === 1 ? 5 : 15} 分钟取最后一次记录，历史不含重置时间。</p>}
    {(account.platformId === 'antigravity' || account.platformId === 'antigravity_ide') && <AntigravityForecast />}
  </>;
}

export function QuotaHistoryPanel({ account }: { account: UnifiedVaultAccount }) {
  const [open, setOpen] = useState(false);
  if (!hasQuotaHistory(account.platformId) || account.resourceStatus === 'unsupported') return null;
  return <section className="ss-drawer-sec ss-history">
    <button className="dt-btn" type="button" aria-expanded={open}
      onClick={() => setOpen(value => !value)}>{open ? '收起额度历史与预测' : '查看额度历史与预测'}</button>
    {open && <History account={account} />}
  </section>;
}
