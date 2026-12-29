import test from 'node:test';
import assert from 'node:assert/strict';

import {
  mapAntigravityBundleToSnapshot,
  mapCodexReportToSnapshot,
  mapDiskSessionsToSnapshot,
  mapT3codeSummaryToSnapshot,
  mergeDeepAnalyticsSnapshots,
  type DeepAnalyticsLoaders,
  type DiskSessionListResponse,
} from './sessionAnalyticsService';
import { loadObjectProfileSnapshot } from './objectProfilingService';
import type { DashboardBundleResponse } from '../types/antigravityTokenUsage';
import type { CodexSessionUsageReport, CodexSessionUsageRequest } from '../types/codex';
import type { T3CodeUsageSummary } from '../types/t3codeUsage';

function todayIso(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function makeAntigravityBundle(): DashboardBundleResponse {
  const today = todayIso();
  return {
    summary: {
      scan: {
        dataDir: '/ag',
        dataDirExists: true,
        scannedAt: new Date().toISOString(),
        scanDurationMs: 10,
        totalDbFiles: 1,
        cacheHits: 0,
        cacheMisses: 1,
        rpcCacheSessionsFound: 0,
        brainDirsFound: 1,
        warnings: [],
      },
      filters: {
        preset: '30d',
        from: null,
        to: null,
        granularity: 'day',
        model: '',
        workspace: '',
        kind: '',
        search: '',
        tzOffsetMinutes: 0,
      },
      catalog: { models: [], workspaces: [], minDate: today, maxDate: today },
      kpi: {
        exact: {
          inputTokens: 10_000,
          outputTokens: 2_000,
          thinkingTokens: 500,
          cacheReadTokens: 30_000,
          cacheWriteTokens: 1_000,
          totalTokens: 43_500,
        },
        estimated: { inputTokens: 0, outputTokens: 0, totalTokens: 0, estimatedTurnCount: 0 },
        totalConversations: 2,
        mainConversations: 2,
        swarmConversations: 0,
        subagentConversations: 0,
        totalSteps: 20,
        totalTurns: 12,
        exactTurns: 12,
        estimatedTurns: 0,
        exactCoveragePercent: 100,
        activeDays: 1,
        avgExactTokensPerActiveDay: 43_500,
        avgExactTokensPerConversation: 21_750,
        estimatedCostUsd: 1.25,
        cacheSavingsUsd: 0.4,
      },
      timeSeries: [
        {
          bucketKey: today,
          label: today.slice(5),
          startDate: today,
          endDate: today,
          turnCount: 12,
          conversationCount: 2,
          exact: {
            inputTokens: 10_000,
            outputTokens: 2_000,
            thinkingTokens: 500,
            cacheReadTokens: 30_000,
            cacheWriteTokens: 1_000,
            totalTokens: 43_500,
          },
          estimatedTotalTokens: 0,
          estimatedCostUsd: 1.25,
        },
      ],
      heatmap: [
        {
          date: today,
          totalTokens: 43_500,
          inputTokens: 10_000,
          outputTokens: 2_000,
          thinkingTokens: 500,
          cacheTokens: 30_000,
          turnCount: 12,
          conversationCount: 2,
          estimatedCostUsd: 1.25,
          level: 2,
        },
      ],
      byModel: [
        {
          modelId: 'gemini-2.5-pro',
          modelDisplayName: 'Gemini 2.5 Pro',
          apiProvider: 'google',
          conversationCount: 2,
          turnCount: 12,
          exactTurnCount: 12,
          estimatedTurnCount: 0,
          exact: {
            inputTokens: 10_000,
            outputTokens: 2_000,
            thinkingTokens: 500,
            cacheReadTokens: 30_000,
            cacheWriteTokens: 1_000,
            totalTokens: 43_500,
          },
          estimatedTotalTokens: 0,
          sharePercent: 100,
          estimatedCostUsd: 1.25,
          cacheSavingsUsd: 0.4,
        },
      ],
      byWorkspace: [
        {
          workspaceKey: 'ag-ws-1',
          workspacePath: 'C:/Projects/alpha-app',
          workspaceName: 'alpha-app',
          conversationCount: 2,
          turnCount: 12,
          exact: {
            inputTokens: 10_000,
            outputTokens: 2_000,
            thinkingTokens: 500,
            cacheReadTokens: 30_000,
            cacheWriteTokens: 1_000,
            totalTokens: 43_500,
          },
          estimatedTotalTokens: 0,
          sharePercent: 100,
          estimatedCostUsd: 1.25,
          lastActiveTime: `${today}T10:00:00Z`,
        },
      ],
      byKind: [],
    },
    conversations: {
      items: [
        {
          conversationId: 'ag-c1',
          title: 'AG Alpha Task',
          displayTitle: 'AG Alpha Task',
          preview: '',
          kind: 'main',
          hasSwarmChildren: false,
          agentName: 'Antigravity',
          parentConversationId: '',
          parentTitle: '',
          nestingDepth: 0,
          workspaceUri: '',
          workspacePath: 'C:/Projects/alpha-app',
          workspaceName: 'alpha-app',
          projectId: 'p1',
          status: 'done',
          createdAt: `${today}T09:00:00Z`,
          lastModifiedTime: `${today}T10:00:00Z`,
          stepCount: 10,
          turnCount: 6,
          exactTurnCount: 6,
          estimatedTurnCount: 0,
          primaryModelId: 'gemini-2.5-pro',
          primaryModelDisplayName: 'Gemini 2.5 Pro',
          models: ['gemini-2.5-pro'],
          modelDisplayNames: ['Gemini 2.5 Pro'],
          dataSource: 'sqlite_db',
          exact: {
            inputTokens: 6_000,
            outputTokens: 1_200,
            thinkingTokens: 300,
            cacheReadTokens: 18_000,
            cacheWriteTokens: 600,
            totalTokens: 26_100,
          },
          estimated: { inputTokens: 0, outputTokens: 0, totalTokens: 0, estimatedTurnCount: 0 },
          estimatedCostUsd: 0.75,
          cacheSavingsUsd: 0.25,
        },
        {
          conversationId: 'ag-c2',
          title: 'AG Beta Task',
          displayTitle: 'AG Beta Task',
          preview: '',
          kind: 'main',
          hasSwarmChildren: false,
          agentName: 'Antigravity',
          parentConversationId: '',
          parentTitle: '',
          nestingDepth: 0,
          workspaceUri: '',
          workspacePath: 'C:/Projects/beta-lib',
          workspaceName: 'beta-lib',
          projectId: 'p2',
          status: 'done',
          createdAt: `${today}T11:00:00Z`,
          lastModifiedTime: `${today}T12:00:00Z`,
          stepCount: 10,
          turnCount: 6,
          exactTurnCount: 6,
          estimatedTurnCount: 0,
          primaryModelId: 'gemini-2.5-pro',
          primaryModelDisplayName: 'Gemini 2.5 Pro',
          models: ['gemini-2.5-pro'],
          modelDisplayNames: ['Gemini 2.5 Pro'],
          dataSource: 'sqlite_db',
          exact: {
            inputTokens: 4_000,
            outputTokens: 800,
            thinkingTokens: 200,
            cacheReadTokens: 12_000,
            cacheWriteTokens: 400,
            totalTokens: 17_400,
          },
          estimated: { inputTokens: 0, outputTokens: 0, totalTokens: 0, estimatedTurnCount: 0 },
          estimatedCostUsd: 0.5,
          cacheSavingsUsd: 0.15,
        },
      ],
      totalItems: 2,
      page: 1,
      pageSize: 50,
      totalPages: 1,
      sort: 'lastModifiedTime',
      order: 'desc',
    },
    settings: {
      customDataDir: null,
      effectiveDataDir: '/ag',
      defaultDataDir: '/ag',
      isCustomDataDir: false,
    },
  };
}

function makeCodexFixtures(): {
  report: CodexSessionUsageReport;
  requests: CodexSessionUsageRequest[];
} {
  const today = todayIso();
  const nowSec = Math.floor(Date.now() / 1000);
  const report: CodexSessionUsageReport = {
    totals: {
      inputTokens: 20_000,
      cachedInputTokens: 40_000,
      outputTokens: 5_000,
      totalTokens: 65_000,
      requestCount: 4,
      estimatedCostUsd: 2.5,
    },
    byModel: [
      {
        key: 'gpt-5.2-codex',
        label: 'GPT-5.2 Codex',
        inputTokens: 20_000,
        cachedInputTokens: 40_000,
        outputTokens: 5_000,
        totalTokens: 65_000,
        requestCount: 4,
        estimatedCostUsd: 2.5,
      },
    ],
    byInstance: [],
    byProject: [
      {
        key: 'C:/Projects/codex-core',
        label: 'codex-core',
        inputTokens: 20_000,
        cachedInputTokens: 40_000,
        outputTokens: 5_000,
        totalTokens: 65_000,
        requestCount: 4,
        estimatedCostUsd: 2.5,
      },
    ],
    projectsPending: false,
    modelOptions: [],
    projectOptions: [],
    byDay: [
      {
        key: today,
        label: today,
        inputTokens: 20_000,
        cachedInputTokens: 40_000,
        outputTokens: 5_000,
        totalTokens: 65_000,
        requestCount: 4,
        estimatedCostUsd: 2.5,
      },
    ],
    instances: [{ id: 'inst-1', name: 'codex-main' }],
    filesTracked: 2,
    eventCount: 4,
    deferredFiles: 0,
    lastErrorCount: 0,
  };
  const requests: CodexSessionUsageRequest[] = [
    {
      timestamp: nowSec,
      requestId: 'r1',
      instanceId: 'inst-1',
      instanceName: 'codex-main',
      sessionId: 'cx-s1',
      sessionTitle: 'Fix Codex Scoping',
      projectPath: 'C:/Projects/codex-core',
      model: 'GPT-5.2 Codex',
      inputTokens: 12_000,
      cachedInputTokens: 25_000,
      outputTokens: 3_000,
      estimatedCostUsd: 1.5,
    },
    {
      timestamp: nowSec - 60,
      requestId: 'r2',
      instanceId: 'inst-1',
      instanceName: 'codex-main',
      sessionId: 'cx-s1',
      sessionTitle: 'Fix Codex Scoping',
      projectPath: 'C:/Projects/codex-core',
      model: 'GPT-5.2 Codex',
      inputTokens: 8_000,
      cachedInputTokens: 15_000,
      outputTokens: 2_000,
      estimatedCostUsd: 1.0,
    },
  ];
  return { report, requests };
}

function makeT3Summary(): T3CodeUsageSummary {
  const today = todayIso();
  return {
    contractVersion: 1,
    readAt: new Date().toISOString(),
    timeZone: 'UTC',
    sinceDay: today,
    untilDay: today,
    sources: [],
    buckets: [
      {
        day: today,
        hourStart: `${today}T14:00:00Z`,
        provider: 'claude',
        model: 'claude-sonnet-4',
        totals: {
          uncachedInputTokens: 5_000,
          cachedInputTokens: 10_000,
          cacheCreationTokens: 0,
          outputTokens: 1_500,
          reasoningTokens: 0,
        },
        costUsd: 0.6,
        cacheSavingsUsd: 0.1,
        records: 3,
        unpricedRecords: 0,
        sessions: 1,
      },
    ],
  };
}

function makeClaudeDiskSessions(): DiskSessionListResponse {
  return {
    agentId: 'claude_manager',
    agentName: 'Claude',
    totalCount: 2,
    totalBytes: 4096,
    sessions: [
      {
        sessionId: 'cl-1',
        agentId: 'claude_manager',
        title: 'Claude Architecture Review',
        workspacePath: 'C:/Projects/claude-notes',
        updatedAtMs: Date.now() - 1000 * 60 * 15,
        sizeBytes: 2048,
        messageCount: 9,
      },
      {
        sessionId: 'cl-2',
        agentId: 'claude_manager',
        title: 'Claude Refactor Plan',
        workspacePath: 'C:/Projects/claude-notes',
        updatedAtMs: Date.now() - 1000 * 60 * 60 * 24,
        sizeBytes: 2048,
        messageCount: 7,
      },
    ],
  };
}

function makeTestLoaders(calls: { agAccountIds: Array<string | undefined> }): DeepAnalyticsLoaders {
  const agBundle = makeAntigravityBundle();
  const codex = makeCodexFixtures();
  const t3 = makeT3Summary();
  const claudeDisk = makeClaudeDiskSessions();
  return {
    queryAntigravity: async (params) => {
      calls.agAccountIds.push(params.accountId);
      if (params.accountId === 'empty-acc') {
        return {
          ...agBundle,
          summary: {
            ...agBundle.summary,
            kpi: { ...agBundle.summary.kpi, totalConversations: 0 },
          },
          conversations: { ...agBundle.conversations, items: [], totalItems: 0 },
        };
      }
      return agBundle;
    },
    queryCodexReport: async () => codex.report,
    queryCodexRequests: async () => codex.requests,
    queryT3codeSummary: async () => t3,
    listDiskSessions: async (agentId) => {
      if (agentId === 'claude_manager') return claudeDisk;
      return null;
    },
  };
}

test('individual mappers tag platformId, extract real byProject/byModel/byAgent, and preserve fidelity', () => {
  const ag = mapAntigravityBundleToSnapshot(makeAntigravityBundle(), {
    rangeDays: 30,
    scopeLabel: 'Antigravity',
  });
  assert.equal(ag.dataFidelity, 'tokens_and_sessions');
  assert.ok(ag.sessions.every((s) => s.platformId === 'antigravity'));
  assert.deepEqual(ag.byAgent.map((a) => a.platformId), ['antigravity']);
  assert.deepEqual(ag.byProject.map((p) => p.project), ['alpha-app']);

  const { report, requests } = makeCodexFixtures();
  const cx = mapCodexReportToSnapshot(report, requests, {
    rangeDays: 30,
    scopeLabel: 'Codex',
  });
  assert.equal(cx.dataFidelity, 'tokens_and_sessions');
  assert.ok(cx.sessions.every((s) => s.platformId === 'codex'));
  assert.deepEqual(cx.byAgent.map((a) => a.platformId), ['codex']);
  assert.deepEqual(cx.byProject.map((p) => p.project), ['codex-core']);
  assert.equal(cx.kpi.totalTokens, 65_000);

  const t3 = mapT3codeSummaryToSnapshot(makeT3Summary(), {
    rangeDays: 30,
    scopeLabel: 'T3 Code',
  });
  assert.equal(t3.dataFidelity, 'tokens_and_sessions');
  assert.ok(t3.sessions.every((s) => s.platformId === 't3code'));
  assert.deepEqual(t3.byAgent.map((a) => a.platformId), ['t3code']);

  const cl = mapDiskSessionsToSnapshot(makeClaudeDiskSessions(), {
    platformId: 'claude_manager',
    platformLabel: 'Claude',
    rangeDays: 30,
    scopeLabel: 'Claude',
  });
  assert.equal(cl.dataFidelity, 'sessions_only');
  assert.equal(cl.kpi.totalTokens, 0);
  assert.equal(cl.kpi.estimatedUsd, 0);
  assert.equal(cl.kpi.totalSessions, 2);
  assert.deepEqual(cl.byProject.map((p) => p.project), ['claude-notes']);
  assert.ok(cl.sessions.every((s) => s.platformId === 'claude_manager'));
});

test('mergeDeepAnalyticsSnapshots produces a true multi-agent union distinct from single agents', () => {
  const ag = mapAntigravityBundleToSnapshot(makeAntigravityBundle(), {
    rangeDays: 30,
    scopeLabel: 'Antigravity',
  });
  const { report, requests } = makeCodexFixtures();
  const cx = mapCodexReportToSnapshot(report, requests, {
    rangeDays: 30,
    scopeLabel: 'Codex',
  });
  const cl = mapDiskSessionsToSnapshot(makeClaudeDiskSessions(), {
    platformId: 'claude_manager',
    platformLabel: 'Claude',
    rangeDays: 30,
    scopeLabel: 'Claude',
  });

  const merged = mergeDeepAnalyticsSnapshots([ag, cx, cl], {
    rangeDays: 30,
    scopeLabel: '全部对象',
  });
  assert.equal(merged.hasData, true);
  assert.equal(merged.dataFidelity, 'tokens_and_sessions');
  assert.equal(merged.kpi.totalTokens, 43_500 + 65_000);
  assert.equal(merged.kpi.totalSessions, ag.kpi.totalSessions + cx.kpi.totalSessions + cl.kpi.totalSessions);
  assert.deepEqual(
    merged.byAgent.map((a) => a.platformId).sort(),
    ['antigravity', 'claude_manager', 'codex'],
  );
  assert.deepEqual(
    merged.byProject.map((p) => p.project).sort(),
    ['alpha-app', 'claude-notes', 'codex-core'],
  );
  assert.ok(merged.scopeNote?.includes('Claude'));
});

test('loadObjectProfileSnapshot strictly scopes to left-tree selection and isolates agents', async () => {
  const calls = { agAccountIds: [] as Array<string | undefined> };
  const loaders = makeTestLoaders(calls);

  const allSnap = await loadObjectProfileSnapshot({
    selectedAgent: 'all',
    selectedAccountId: null,
    rangeDays: 30,
    accounts: [],
    scopeLabel: '对象刻画中心',
    platformLabel: '全部对象',
    filters: { project: 'all', taskId: 'all', model: 'all' },
    localSemanticEnabled: true,
    loaders,
  });
  assert.equal(allSnap.scopeKind, 'all');
  assert.equal(allSnap.deep.byAgent.length, 4);

  const codexSnap = await loadObjectProfileSnapshot({
    selectedAgent: 'codex',
    selectedAccountId: null,
    rangeDays: 30,
    accounts: [],
    scopeLabel: 'Codex 对象刻画',
    platformLabel: 'Codex',
    filters: { project: 'all', taskId: 'all', model: 'all' },
    localSemanticEnabled: true,
    loaders,
  });
  assert.equal(codexSnap.scopeKind, 'agent');
  assert.equal(codexSnap.scopeKey, 'codex:all');
  assert.ok(codexSnap.deep.sessions.every((s) => s.platformId === 'codex'));
  assert.deepEqual(codexSnap.availableProjects, ['codex-core']);
  assert.deepEqual(codexSnap.availableModels, ['GPT-5.2 Codex']);
  assert.ok(codexSnap.coreFindings.every((f) => !f.detail.includes('alpha-app')));

  const claudeSnap = await loadObjectProfileSnapshot({
    selectedAgent: 'claude_manager',
    selectedAccountId: null,
    rangeDays: 30,
    accounts: [],
    scopeLabel: 'Claude 对象刻画',
    platformLabel: 'Claude',
    filters: { project: 'all', taskId: 'all', model: 'all' },
    localSemanticEnabled: true,
    loaders,
  });
  assert.equal(claudeSnap.dataFidelity, 'sessions_only');
  assert.equal(claudeSnap.deep.kpi.totalTokens, 0);
  assert.deepEqual(claudeSnap.availableProjects, ['claude-notes']);
  assert.equal(claudeSnap.workOutcome.projectsCount, 1);
  assert.ok(claudeSnap.deep.sessions.every((s) => s.platformId === 'claude_manager'));
  assert.ok(!claudeSnap.coreFindings.some((f) => f.id.startsWith('f-cache')));

  // antigravity_ide routes cleanly to antigravity scope via matchesAgentScope
  const agIdeSnap = await loadObjectProfileSnapshot({
    selectedAgent: 'antigravity_ide',
    selectedAccountId: null,
    rangeDays: 30,
    accounts: [],
    scopeLabel: 'Antigravity IDE',
    platformLabel: 'Antigravity IDE',
    filters: { project: 'all', taskId: 'all', model: 'all' },
    localSemanticEnabled: true,
    loaders,
  });
  assert.equal(agIdeSnap.hasData, true);
  assert.deepEqual(agIdeSnap.availableProjects, ['alpha-app']);

  // Account scoping: Antigravity forwards accountId; unattributable platform returns honest empty
  calls.agAccountIds.length = 0;
  const agEmptyAcc = await loadObjectProfileSnapshot({
    selectedAgent: 'antigravity',
    selectedAccountId: 'empty-acc',
    rangeDays: 30,
    accounts: [],
    scopeLabel: 'Empty AG',
    platformLabel: 'Antigravity',
    accountLabel: 'Empty AG',
    filters: { project: 'all', taskId: 'all', model: 'all' },
    localSemanticEnabled: true,
    loaders,
  });
  assert.deepEqual(calls.agAccountIds, ['empty-acc']);
  assert.equal(agEmptyAcc.scopeKind, 'account');
  assert.equal(agEmptyAcc.hasData, false);
  assert.ok(agEmptyAcc.scopeNote?.includes('账号'));

  const claudeAcc = await loadObjectProfileSnapshot({
    selectedAgent: 'claude_manager',
    selectedAccountId: 'acc-x',
    rangeDays: 30,
    accounts: [],
    scopeLabel: 'Claude Account X',
    platformLabel: 'Claude',
    accountLabel: 'Claude Account X',
    filters: { project: 'all', taskId: 'all', model: 'all' },
    localSemanticEnabled: true,
    loaders,
  });
  assert.equal(claudeAcc.hasData, false);
  assert.ok(claudeAcc.scopeNote?.includes('不支持按单个账号拆分'));
});

test('project and model filters narrow KPIs cleanly and ignore stale out-of-scope filters', async () => {
  const calls = { agAccountIds: [] as Array<string | undefined> };
  const loaders = makeTestLoaders(calls);

  const staleFilterSnap = await loadObjectProfileSnapshot({
    selectedAgent: 'codex',
    selectedAccountId: null,
    rangeDays: 30,
    accounts: [],
    scopeLabel: 'Codex 对象刻画',
    platformLabel: 'Codex',
    filters: { project: 'alpha-app', taskId: 'all', model: 'Gemini 2.5 Pro' },
    localSemanticEnabled: true,
    loaders,
  });
  assert.equal(staleFilterSnap.hasData, true);
  assert.equal(staleFilterSnap.deep.kpi.totalTokens, 65_000);

  const narrowed = await loadObjectProfileSnapshot({
    selectedAgent: 'antigravity',
    selectedAccountId: null,
    rangeDays: 30,
    accounts: [],
    scopeLabel: 'Antigravity',
    platformLabel: 'Antigravity',
    deepOverride: mapAntigravityBundleToSnapshot(
      {
        ...makeAntigravityBundle(),
        summary: {
          ...makeAntigravityBundle().summary,
          byWorkspace: [
            ...makeAntigravityBundle().summary.byWorkspace,
            {
              workspaceKey: 'ag-ws-2',
              workspacePath: 'C:/Projects/beta-lib',
              workspaceName: 'beta-lib',
              conversationCount: 1,
              turnCount: 6,
              exact: {
                inputTokens: 4_000,
                outputTokens: 800,
                thinkingTokens: 200,
                cacheReadTokens: 12_000,
                cacheWriteTokens: 400,
                totalTokens: 17_400,
              },
              estimatedTotalTokens: 0,
              sharePercent: 40,
              estimatedCostUsd: 0.5,
              lastActiveTime: `${todayIso()}T12:00:00Z`,
            },
          ],
        },
      },
      { rangeDays: 30, scopeLabel: 'Antigravity' },
    ),
    filters: { project: 'beta-lib', taskId: 'all', model: 'all' },
    localSemanticEnabled: true,
  });
  assert.equal(narrowed.hasData, true);
  assert.equal(narrowed.deep.sessions.length, 1);
  assert.equal(narrowed.deep.sessions[0].project, 'beta-lib');
  assert.equal(narrowed.deep.kpi.totalTokens, 17_400);
  assert.equal(narrowed.workOutcome.projectsCount, 1);
});
