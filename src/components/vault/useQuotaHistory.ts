import { useEffect, useState } from 'react';
import type { PlatformId } from '../../types/platform';
import { readQuotaHistory, type HistoryDays, type QuotaHistory } from '../../services/vault/quotaHistory';

interface Result {
  key: string;
  data?: QuotaHistory;
  error?: boolean;
}

export function useQuotaHistory(platform: PlatformId, id: string, days: HistoryDays, metric: string | null, revision: number) {
  const key = JSON.stringify([platform, id, days, metric, revision]);
  const [result, setResult] = useState<Result>();
  useEffect(() => {
    let current = true;
    readQuotaHistory(platform, id, days, metric, Date.now()).then(
      data => { if (current) setResult({ key, data }); },
      () => { if (current) setResult({ key, error: true }); },
    );
    return () => { current = false; };
  }, [platform, id, days, metric, key]);
  // 在新请求的 effect 执行前也不能短暂展示前一账号的历史。
  return result?.key === key ? result : { key };
}
