import type { PlatformId } from '../../types/platform';

export interface PlatformRefreshResult {
  platformId: PlatformId;
  ok: boolean;
  error?: string;
  durationMs: number;
}

export interface RefreshScheduleSummary {
  total: number;
  completed: number;
  succeeded: number;
  failed: number;
  cancelled: boolean;
  results: PlatformRefreshResult[];
}

export interface RefreshSchedulerOptions {
  maxConcurrency?: number;
  signal?: AbortSignal;
  onProgress?: (summary: RefreshScheduleSummary) => void;
}

const inflightByPlatform = new Map<PlatformId, Promise<PlatformRefreshResult>>();

/**
 * Dynamic all-platform refresh scheduler:
 * - No hardcoded 6-platform limit
 * - Bounded concurrency pool (default 3)
 * - In-flight deduplication per platform
 * - Full AbortSignal cancellation
 * - Error isolation (one failing platform never aborts others)
 */
export async function runPlatformRefreshSchedule(
  platformIds: PlatformId[],
  runner: (platformId: PlatformId, signal?: AbortSignal) => Promise<void>,
  options: RefreshSchedulerOptions = {},
): Promise<RefreshScheduleSummary> {
  const unique = Array.from(new Set(platformIds));
  const maxConcurrency = Math.max(1, options.maxConcurrency ?? 3);
  const { signal, onProgress } = options;

  const summary: RefreshScheduleSummary = {
    total: unique.length,
    completed: 0,
    succeeded: 0,
    failed: 0,
    cancelled: false,
    results: [],
  };

  let cursor = 0;

  const worker = async () => {
    while (true) {
      if (signal?.aborted) {
        summary.cancelled = true;
        return;
      }
      const idx = cursor++;
      if (idx >= unique.length) return;
      const pid = unique[idx];

      let task = inflightByPlatform.get(pid);
      if (!task) {
        const started = Date.now();
        task = Promise.resolve()
          .then(() => runner(pid, signal))
          .then<PlatformRefreshResult>(() => ({
            platformId: pid,
            ok: true,
            durationMs: Date.now() - started,
          }))
          .catch<PlatformRefreshResult>((err) => ({
            platformId: pid,
            ok: false,
            error: err instanceof Error ? err.message : String(err),
            durationMs: Date.now() - started,
          }))
          .finally(() => {
            inflightByPlatform.delete(pid);
          });
        inflightByPlatform.set(pid, task);
      }

      const res = await task;
      summary.results.push(res);
      summary.completed += 1;
      if (res.ok) summary.succeeded += 1;
      else summary.failed += 1;
      onProgress?.({ ...summary, results: [...summary.results] });
    }
  };

  const workers = Array.from(
    { length: Math.min(maxConcurrency, unique.length) },
    () => worker(),
  );
  await Promise.all(workers);

  if (signal?.aborted) summary.cancelled = true;
  return summary;
}
