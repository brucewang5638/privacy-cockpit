import test from 'node:test';
import assert from 'node:assert/strict';

import {
  formatExactInt,
  formatLargeNumber,
  formatTokensSafe,
  formatUsdSafe,
  VALUE_STATE_META,
} from '../utils/profilingFormat';
import {
  StaleProfilingRequestGuard,
  aggregateWeeklySeries,
  buildFactualOverviewSummary,
  buildKeyChangeInsights,
  buildOverviewDiscoveries,
  buildProfilingCacheKey,
  clearProfilingQueryCache,
  getCachedProfilingQuery,
  isProfilingResponseForScope,
  queryProfilingIndex,
  type ProfilingQueryResponse,
} from './profilingIndexService';

function makeSampleResponse(
  agentId: string,
  rangeDays: 7 | 30 | 90,
  totalTokens: number,
  prevCovered = true,
): ProfilingQueryResponse {
  const m = (value: number | null, state: 'ok' | 'zero' | 'missing_data' = 'ok') => ({
    value,
    credibility: 'measured' as const,
    state,
  });
  return {
    schemaVersion: 1,
    metricVersion: 1,
    agentId,
    rangeDays,
    projectFilter: null,
    modelFilter: null,
    windowStartDay: '2026-10-01',
    windowEndDay: '2026-12-29',
    dataFidelity: totalTokens > 0 ? 'tokens_and_behavior' : 'empty',
    status: {
      schemaVersion: 1,
      metricVersion: 1,
      totalFiles: 100,
      indexedFiles: 100,
      partialFiles: 0,
      deferredFiles: 0,
      failedFiles: 0,
      verifiedRecentDays: 90,
      isIndexing: false,
      isPaused: false,
      authorized: true,
      indexSizeBytes: 1_048_576,
      lastUpdatedAtMs: Date.now(),
      priorityAgent: null,
      agents: [],
    },
    current: {
      activeDays: m(12),
      sessions: m(totalTokens > 0 ? 42 : 0, totalTokens > 0 ? 'ok' : 'missing_data'),
      prompts: m(120),
      turns: m(400),
      totalTokens: m(totalTokens, totalTokens > 0 ? 'ok' : 'missing_data'),
      inputTokens: m(100),
      outputTokens: m(200),
      thinkingTokens: m(0, 'zero'),
      cacheReadTokens: m(totalTokens - 300),
      cacheWriteTokens: m(0, 'zero'),
      cacheHitPct: { value: 92.5, credibility: 'computed', state: 'ok' },
      estimatedUsd: { value: 123.45, credibility: 'estimated', state: 'ok' },
      cacheSavingsUsd: { value: 450.2, credibility: 'estimated', state: 'ok' },
      toolCalls: m(960),
      toolErrors: m(12),
      toolErrorRatePct: { value: 1.25, credibility: 'computed', state: 'ok' },
      avgToolCallsPerPrompt: { value: 8.0, credibility: 'computed', state: 'ok' },
      avgPromptsPerSession: { value: 2.86, credibility: 'computed', state: 'ok' },
      fileReads: m(300),
      fileEdits: m(180),
      commandsRun: m(120),
      testsRun: m(20),
      docsWritten: m(5),
      subagentCalls: m(8),
      mcpCalls: m(15),
      planModeUses: m(2),
      userAborts: m(1),
      compactionCount: m(3),
      activeDurationMs: { value: 3_600_000, credibility: 'estimated', state: 'ok' },
      distinctProjects: m(4),
      projectSwitches: m(11),
      maxConcurrentAgents: { value: 2, credibility: 'estimated', state: 'ok' },
      concurrentAgentMinutes: { value: 35.5, credibility: 'estimated', state: 'ok' },
      shortSessions: m(20),
      longSessions: m(5),
    },
    growth: {
      previousWindowDays: rangeDays,
      previousWindowStartDay: '2026-07-03',
      previousWindowEndDay: '2026-09-30',
      previousWindowCovered: prevCovered,
      previousCoverageGapDays: prevCovered ? 0 : 15,
      previousCoverageNote: prevCovered ? undefined : '距上周期起点尚缺 15 天历史数据',
      activeDays: { current: 12, previous: prevCovered ? 10 : null, deltaAbs: prevCovered ? 2 : null, deltaPct: prevCovered ? 20 : null, state: prevCovered ? 'ok' : 'missing_data' },
      sessions: { current: 42, previous: prevCovered ? 35 : null, deltaAbs: prevCovered ? 7 : null, deltaPct: prevCovered ? 20 : null, state: prevCovered ? 'ok' : 'missing_data' },
      totalTokens: { current: totalTokens, previous: prevCovered ? totalTokens / 2 : null, deltaAbs: prevCovered ? totalTokens / 2 : null, deltaPct: prevCovered ? 100 : null, state: prevCovered ? 'ok' : 'missing_data' },
      avgToolCallsPerPrompt: { current: 8, previous: prevCovered ? 6 : null, deltaAbs: prevCovered ? 2 : null, deltaPct: prevCovered ? 33.3 : null, state: prevCovered ? 'ok' : 'missing_data' },
      toolErrorRatePct: { current: 1.25, previous: prevCovered ? 2.5 : null, deltaAbs: prevCovered ? -1.25 : null, deltaPct: prevCovered ? -50 : null, state: prevCovered ? 'ok' : 'missing_data' },
      subagentCalls: { current: 8, previous: prevCovered ? 4 : null, deltaAbs: prevCovered ? 4 : null, deltaPct: prevCovered ? 100 : null, state: prevCovered ? 'ok' : 'missing_data' },
      distinctProjects: { current: 4, previous: prevCovered ? 3 : null, deltaAbs: prevCovered ? 1 : null, deltaPct: prevCovered ? 33.3 : null, state: prevCovered ? 'ok' : 'missing_data' },
    },
    dailySeries: [],
    previousDailySeries: [],
    calendar90d: [],
    hourWeekdayMatrix: [{ weekday: 1, hour: 21, tokens: 1000, prompts: 10, turns: 20, activeDurationMs: 60_000 }],
    weekdaySessions: 30,
    weekendSessions: 12,
    currentStreakDays: 5,
    longestStreakDays: 14,
    availableProjects: ['privacy-cockpit'],
    availableModels: ['gpt-5'],
    byModel: [{ model: 'gpt-5', tokens: totalTokens, estimatedUsd: 123.45, turns: 400, sharePct: 100 }],
    byProject: [{ project: 'privacy-cockpit', sessions: 42, prompts: 120, tokens: totalTokens, estimatedUsd: 123.45, activeDurationMs: 3_600_000, sharePct: 100 }],
    projectAgentMatrix: [],
    byAgent: [
      {
        agentId: 'codex',
        sessions: 25,
        prompts: 80,
        turns: 250,
        toolCalls: 600,
        toolErrors: 6,
        userAborts: 1,
        subagentCalls: 5,
        mcpCalls: 10,
        planModeUses: 1,
        totalTokens: totalTokens * 0.55,
        estimatedUsd: 70,
        activeDurationMs: 2_000_000,
        dataFidelity: 'tokens_and_behavior',
        sharePct: 55,
      },
      {
        agentId: 'claude_manager',
        sessions: 2,
        prompts: 40,
        turns: 150,
        toolCalls: 360,
        toolErrors: 6,
        userAborts: 0,
        subagentCalls: 3,
        mcpCalls: 5,
        planModeUses: 1,
        totalTokens: totalTokens * 0.45,
        estimatedUsd: 53.45,
        activeDurationMs: 1_600_000,
        dataFidelity: 'tokens_and_behavior',
        sharePct: 45,
      },
    ],
    byToolCategory: [],
    topSessions: [],
    diagnostics: [],
    earliestRecordMs: Date.now() - 30 * 86_400_000,
    queryElapsedMs: 18,
  };
}

test('formats token totals above int32 max without truncation', () => {
  clearProfilingQueryCache();
  const huge = 14_538_517_369;
  assert.ok(huge > 2 ** 31 - 1);
  assert.equal(formatExactInt(huge), '14,538,517,369');
  expectApprox(formatLargeNumber(huge), '145.4 亿');
  assert.equal(formatTokensSafe(1_320_695_672), '13.21 亿');
  assert.equal(formatUsdSafe(1234.56), '$1,235');
});

function expectApprox(actual: string, expected: string) {
  assert.equal(actual, expected);
}

test('isolates cache keys across agent, range, project, model, and version', async () => {
  clearProfilingQueryCache();
  const codexResp = makeSampleResponse('codex', 30, 2_154_425_811);
  const agyResp = makeSampleResponse('antigravity', 30, 3_732_672_385);

  assert.notEqual(
    buildProfilingCacheKey({ agentId: 'codex', rangeDays: 30 }, 1, 1),
    buildProfilingCacheKey({ agentId: 'antigravity', rangeDays: 30 }, 1, 1),
  );
  assert.notEqual(
    buildProfilingCacheKey({ agentId: 'codex', rangeDays: 30 }, 1, 1),
    buildProfilingCacheKey({ agentId: 'codex', rangeDays: 30 }, 1, 2),
  );

  await queryProfilingIndex({ agentId: 'codex', rangeDays: 30 }, async () => codexResp);
  await queryProfilingIndex({ agentId: 'antigravity', rangeDays: 30 }, async () => agyResp);

  assert.equal(getCachedProfilingQuery({ agentId: 'codex', rangeDays: 30 })?.current.totalTokens.value, 2_154_425_811);
  assert.equal(getCachedProfilingQuery({ agentId: 'antigravity', rangeDays: 30 })?.current.totalTokens.value, 3_732_672_385);
  assert.equal(getCachedProfilingQuery({ agentId: 'claude_manager', rangeDays: 30 }), null);
});

test('drops stale responses on rapid Agent switches', () => {
  const guard = new StaleProfilingRequestGuard();
  const codexTok = guard.next();
  const claudeTok = guard.next();
  const agyTok = guard.next();

  assert.equal(guard.isLatest(codexTok), false);
  assert.equal(guard.isLatest(claudeTok), false);
  assert.equal(guard.isLatest(agyTok), true);
});

test('never falls back to mock data when IPC rejects', async () => {
  clearProfilingQueryCache();
  await assert.rejects(
    () =>
      queryProfilingIndex({ agentId: 'codex', rangeDays: 7 }, async () => {
        throw new Error('ipc failed');
      }),
    /ipc failed/,
  );
  assert.equal(getCachedProfilingQuery({ agentId: 'codex', rangeDays: 7 }), null);
});

test('cross-metric summary distinguishes session share vs token share and respects 180d gap', () => {
  const labels = Object.values(VALUE_STATE_META).map((v) => v.label);
  assert.equal(new Set(labels).size, 6);

  const labelFn = (id: string) => (id === 'codex' ? 'Codex' : 'Claude Code');

  const covered = buildFactualOverviewSummary(
    makeSampleResponse('all', 90, 14_538_517_369, true),
    labelFn,
  );
  assert.ok(covered.title.includes('Codex'));
  assert.ok(covered.bullets.some((b) => b.label === '日常主力' && b.text.includes('会话')));
  assert.ok(covered.bullets.some((b) => b.label === '高度集中' && b.text.includes('Claude Code')));
  assert.ok(covered.bullets.some((b) => b.label === '周期变化'));

  const uncovered = buildFactualOverviewSummary(
    makeSampleResponse('all', 90, 14_538_517_369, false),
    labelFn,
  );
  assert.ok(!uncovered.bullets.some((b) => b.label === '周期变化'));
  assert.ok(uncovered.bullets.some((b) => b.label === '历史覆盖' && b.text.includes('15 天')));

  const insCovered = buildKeyChangeInsights(makeSampleResponse('all', 90, 14_538_517_369, true));
  assert.ok(insCovered.length >= 3 && insCovered.length <= 5);

  const insUncovered = buildKeyChangeInsights(makeSampleResponse('all', 90, 14_538_517_369, false));
  assert.equal(insUncovered.length, 1);
  assert.equal(insUncovered[0].id, 'coverage-gap');
});

test('isProfilingResponseForScope rejects mismatched agent, range, project, or model', () => {
  const resp = makeSampleResponse('codex', 30, 1_000_000);
  assert.equal(
    isProfilingResponseForScope(resp, { agentId: 'codex', rangeDays: 30, project: 'all', model: 'all' }),
    true,
  );
  assert.equal(
    isProfilingResponseForScope(resp, { agentId: 'claude_manager', rangeDays: 30, project: 'all', model: 'all' }),
    false,
  );
  assert.equal(
    isProfilingResponseForScope(resp, { agentId: 'codex', rangeDays: 90, project: 'all', model: 'all' }),
    false,
  );
  assert.equal(
    isProfilingResponseForScope(resp, { agentId: 'codex', rangeDays: 30, project: 'other-proj', model: 'all' }),
    false,
  );
  assert.equal(
    isProfilingResponseForScope(resp, { agentId: 'codex', rangeDays: 30, project: 'all', model: 'other-model' }),
    false,
  );
  assert.equal(
    isProfilingResponseForScope(null, { agentId: 'codex', rangeDays: 30, project: 'all', model: 'all' }),
    false,
  );
});

test('aggregates daily series into 7-day weekly buckets accurately', () => {
  const pts = Array.from({ length: 14 }, (_, i) => ({
    day: `2026-12-${String(i + 1).padStart(2, '0')}`,
    sessions: 1,
    prompts: 2,
    turns: 4,
    toolCalls: 10,
    toolErrors: 1,
    activeDurationMs: 60_000,
    inputTokens: 100,
    outputTokens: 50,
    thinkingTokens: 0,
    cacheReadTokens: 800,
    cacheWriteTokens: 50,
    totalTokens: 1000,
    estimatedUsd: 1.5,
    cacheSavingsUsd: 2.0,
  }));
  const weekly = aggregateWeeklySeries(pts);
  assert.equal(weekly.length, 2);
  assert.equal(weekly[0].totalTokens, 7000);
  assert.equal(weekly[1].sessions, 7);
});

test('never falls back from prompts to turns in human schedule summary and builds max 3 discoveries', () => {
  const aiNightOnly = makeSampleResponse('codex', 30, 5_000_000, false);
  aiNightOnly.hourWeekdayMatrix = [
    { weekday: 0, hour: 14, tokens: 1000, prompts: 10, turns: 10, activeDurationMs: 60_000 },
    { weekday: 0, hour: 23, tokens: 9000, prompts: 0, turns: 90, activeDurationMs: 300_000 },
  ];
  const sum = buildFactualOverviewSummary(aiNightOnly, () => 'Codex');
  // User prompts were 100% daytime (14:00), so summary MUST NOT claim user works at night!
  assert.ok(sum.title.includes('日间'), `expected daytime title, got: ${sum.title}`);
  assert.ok(sum.bullets.some((b) => b.text.includes('0%') && b.text.includes('90%')));

  const discs = buildOverviewDiscoveries(aiNightOnly, () => 'Codex');
  assert.ok(discs.length <= 3);
  assert.ok(discs.some((d) => d.id === 'ai-night-bg'));
});

test('zero-prompt response does not fabricate a night schedule title', () => {
  const zeroPrompt = makeSampleResponse('claude_manager', 30, 5_000_000, false);
  zeroPrompt.hourWeekdayMatrix = [
    { weekday: 1, hour: 22, tokens: 5000, prompts: 0, turns: 40, activeDurationMs: 120_000 },
  ];
  const sum = buildFactualOverviewSummary(zeroPrompt, () => 'Claude Code');
  assert.ok(sum.title.includes('AI 在夜间持续运行轮次较多'));
  assert.ok(!sum.title.includes('· 并习惯'));
});

test('drilldown startDay/endDay queries bypass outer cache', async () => {
  clearProfilingQueryCache();
  const base = makeSampleResponse('codex', 30, 1000);
  await queryProfilingIndex({ agentId: 'codex', rangeDays: 30 }, async () => base);
  const drill = makeSampleResponse('codex', 30, 200);
  drill.windowStartDay = '2026-12-01';
  drill.windowEndDay = '2026-12-01';
  await queryProfilingIndex(
    { agentId: 'codex', rangeDays: 30, startDay: '2026-12-01', endDay: '2026-12-01' },
    async () => drill,
  );
  // Outer cache MUST still hold 1000, NOT be overwritten by the drilldown 200!
  assert.equal(getCachedProfilingQuery({ agentId: 'codex', rangeDays: 30 })?.current.totalTokens.value, 1000);
  assert.equal(
    getCachedProfilingQuery({ agentId: 'codex', rangeDays: 30, startDay: '2026-12-01', endDay: '2026-12-01' }),
    null,
  );
});
