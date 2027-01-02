export type QuotaPoint = { observedAt: number; remaining: number | null; resetAt: number | null };
type Projection = { kind: 'insufficient' | 'stale' | 'empty' | 'steady' | 'reset' | 'decline'; until: number | null };
const hour = 3_600_000;

// 用近期连续下降的样本做线性外推。成功刷新记录中的空值、补量和周期变化都截断当前序列。
export function forecastRemaining(points: readonly QuotaPoint[], now: number): Projection {
  const last = points[points.length - 1];
  if (!last || last.remaining === null) return { kind: 'insufficient', until: null };
  if (last.observedAt > now || now - last.observedAt > 2 * hour ||
      (last.resetAt !== null && last.resetAt <= now)) return { kind: 'stale', until: null };
  if (last.remaining === 0) return { kind: 'empty', until: null };
  let i = points.length - 1;
  while (i > 0) {
    const prev = points[i - 1], current = points[i];
    if (prev.remaining === null || current.remaining === null || prev.remaining < current.remaining ||
        prev.resetAt !== last.resetAt || prev.observedAt >= current.observedAt ||
        current.observedAt - prev.observedAt > 2 * hour || last.observedAt - prev.observedAt > 6 * hour) break;
    i--;
  }
  const first = points[i];
  const span = last.observedAt - first.observedAt;
  if (points.length - i < 3 || span < hour / 2 || first.remaining === null) {
    return { kind: 'insufficient', until: null };
  }
  const drop = first.remaining - last.remaining;
  if (drop === 0) return { kind: 'steady', until: null };
  const until = last.observedAt + last.remaining * span / drop;
  if (until <= now) return { kind: 'stale', until: null };
  if (last.resetAt !== null && last.resetAt <= until) return { kind: 'reset', until: null };
  // 很远的耗尽时间对用户没有可靠的指导意义。
  return { kind: 'decline', until: until - now <= 24 * hour ? until : null };
}
