import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { buildEmptySnapshot, loadDeepAnalyticsSnapshot } from './sessionAnalyticsService';
import { loadObjectProfileSnapshot } from './objectProfilingService';

test('agentPrivacyProfiles no longer exports DEMO_AGENT_ACCOUNTS', () => {
  const src = readFileSync(new URL('./agentPrivacyProfiles.ts', import.meta.url), 'utf8');
  assert.ok(!src.includes('DEMO_AGENT_ACCOUNTS'), 'DEMO_AGENT_ACCOUNTS must be removed');
});

test('extensionCoverageService contains no preview/mock catalog data', () => {
  const src = readFileSync(new URL('./extensionCoverageService.ts', import.meta.url), 'utf8');
  assert.ok(!src.includes('PREVIEW_CATALOG'), 'PREVIEW_CATALOG must be removed');
  assert.ok(!src.includes('buildPreviewCoverage'), 'buildPreviewCoverage must be removed');
  assert.ok(!src.includes('isPreview'), 'isPreview must be removed');
});

test('sessionAnalyticsService returns honest empty snapshot instead of demo fallback', async () => {
  const empty = buildEmptySnapshot({ rangeDays: 30, scopeLabel: '全部对象' });
  assert.equal(empty.source, 'empty');
  assert.equal(empty.hasData, false);
  assert.equal(empty.kpi.totalTokens, 0);
  assert.equal(empty.kpi.totalSessions, 0);
  assert.equal(empty.sessions.length, 0);
  assert.equal(empty.byModel.length, 0);
  assert.equal(empty.byTool.length, 0);

  const loaded = await loadDeepAnalyticsSnapshot({
    selectedAgent: 'all',
    selectedAccountId: null,
    rangeDays: 30,
    accounts: [],
    scopeLabel: '全部对象',
  });
  assert.equal(loaded.source, 'empty');
  assert.equal(loaded.hasData, false);
  assert.equal(loaded.kpi.totalTokens, 0);
});

test('objectProfilingService contains zero hardcoded demo projects or fake anomalies', async () => {
  const src = readFileSync(new URL('./objectProfilingService.ts', import.meta.url), 'utf8');
  for (const forbidden of ['hkinfo-zjg', 'BASE_TASKS', 'ALL_PROJECTS', 'task-db-compat', 'aiWorryFree: WorryFreeRow[] = [']) {
    assert.ok(!src.includes(forbidden), `Forbidden mock token found: ${forbidden}`);
  }

  const profile = await loadObjectProfileSnapshot({
    selectedAgent: 'all',
    selectedAccountId: null,
    rangeDays: 30,
    accounts: [],
    scopeLabel: '全部对象',
    filters: { project: 'all', taskId: 'all', model: 'all' },
    localSemanticEnabled: false,
  });
  assert.equal(profile.source, 'empty');
  assert.equal(profile.hasData, false);
  assert.equal(profile.availableProjects.length, 0);
  assert.equal(profile.availableTasks.length, 0);
  assert.equal(profile.coreFindings.length, 0);
  assert.equal(profile.diagnosisOptimize.featuredAnomaly, null);
  assert.equal(profile.diagnosisOptimize.anomalies.length, 0);
  assert.equal(profile.diagnosisOptimize.opportunities.length, 0);
  assert.equal(profile.valueCost.subscriptions.length, 0);
  assert.equal(profile.workOutcome.tasks.length, 0);
});

test('SongsongShell, PrivacyShieldPage, and AgentProfileInsightsPage do not import DEMO_AGENT_ACCOUNTS', () => {
  for (const rel of [
    '../components/shell/SongsongShell.tsx',
    '../pages/PrivacyShieldPage.tsx',
    '../pages/AgentProfileInsightsPage.tsx',
  ]) {
    const content = readFileSync(new URL(rel, import.meta.url), 'utf8');
    assert.ok(!content.includes('DEMO_AGENT_ACCOUNTS'), `${rel} must not reference DEMO_AGENT_ACCOUNTS`);
  }
});
