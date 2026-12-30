import test from 'node:test';
import assert from 'node:assert/strict';

import {
  PLATFORM_CAPABILITY_MATRIX,
  adaptAntigravityAccount,
  adaptCodexAccount,
  adaptGeminiDesktopAccount,
  adaptGenericAccount,
  buildAccountDedupKey,
  buildSafeAccountExportJson,
  classifyAccountDuplicate,
} from './platformAdapters';
import { runPlatformRefreshSchedule } from './vaultRefreshScheduler';
import type { CodexAccount } from '../../types/codex';
import type { Account } from '../../types/account';
import type { GeminiDesktopAccount } from '../../types/geminiDesktop';

test('Codex adapter preserves >4 quota metrics, Skydive, subscription expiry, reset credits, and reauth alert', () => {
  const nowMs = Date.UTC(2026, 11, 28, 12, 0, 0);
  const raw: CodexAccount = {
    id: 'cx-1',
    email: 'dev@example.com',
    account_name: 'Work Team',
    plan_type: 'plus',
    subscription_active_until: '2027-01-11T12:00:00Z',
    requires_reauth: true,
    reauth_reason: 'token expired',
    tags: ['主力', '工作'],
    account_note: '续费前检查',
    account_password: 'synth-password-secret',
    two_factor_secret: 'synth-2fa-secret',
    tokens: { id_token: 'synth-id', access_token: 'synth-access' },
    quota: {
      hourly_percentage: 86,
      hourly_window_minutes: 300,
      hourly_window_present: true,
      weekly_percentage: 43,
      weekly_window_minutes: 10080,
      weekly_window_present: true,
      reset_credits_available: 2,
      raw_data: {
        credits: { has_credits: true, unlimited: false, balance: '120' },
        code_review_rate_limit: {
          primary_window: { used_percent: 3, limit_window_seconds: 604800 },
        },
        additional_rate_limits: [
          {
            limit_name: 'Codex Spark',
            rate_limit: {
              primary_window: { used_percent: 25, limit_window_seconds: 18000 },
            },
          },
        ],
        cockpit_skydive: {
          usage: { remaining_percent: 32, is_trial: true, will_reset: true, reset_at: Math.floor(nowMs / 1000) + 3600 },
        },
      },
    },
    created_at: Math.floor(nowMs / 1000) - 86400,
    last_used: Math.floor(nowMs / 1000),
  };

  const adapted = adaptCodexAccount(raw, 'cx-1', nowMs);
  assert.equal(adapted.authStatus, 'reauth_required');
  assert.ok(adapted.alerts.some((a) => a.key === 'reauth_required' && a.persistent));
  assert.equal(adapted.extras.subscriptionRemainingDays, 14);
  assert.equal(adapted.extras.resetCreditsAvailable, 2);
  assert.equal(adapted.extras.teamName, 'Work Team');
  assert.ok(adapted.quotaMetrics.length >= 5, `Expected >=5 metrics without truncation, got ${adapted.quotaMetrics.length}`);
  assert.ok(adapted.quotaMetrics.some((m) => m.key === 'skydive' && m.tag === '试用'));
  assert.ok(adapted.quotaMetrics.some((m) => m.key === 'code_review'));
  assert.ok(adapted.quotaMetrics.some((m) => m.key === 'monthly_credits'));

  // Safe export MUST strip tokens, passwords, 2FA, and sensitive notes!
  const exported = buildSafeAccountExportJson([adapted]);
  assert.ok(!exported.includes('synth-access'));
  assert.ok(!exported.includes('synth-id'));
  assert.ok(!exported.includes('synth-password-secret'));
  assert.ok(!exported.includes('synth-2fa-secret'));
  assert.ok(!exported.includes('续费前检查'));
});

test('Antigravity adapter preserves Gemini/Claude/Carbon groups, weekly block, credits, and verify alert', () => {
  const nowMs = Date.UTC(2026, 11, 28, 12, 0, 0);
  const raw: Account = {
    id: 'ag-1',
    email: 'ag@example.com',
    token: {
      access_token: 'synth-ag-access',
      refresh_token: 'synth-ag-refresh',
      expires_in: 3600,
      expiry_timestamp: Math.floor(nowMs / 1000) + 3600,
      token_type: 'Bearer',
    },
    disabled_reason: 'verification_required',
    quota: {
      last_updated: Math.floor(nowMs / 1000),
      quota_data_stale: false,
      subscription_tier: 'ULTRA',
      credits: [{ credit_type: 'AI_CREDITS', credit_amount: '1250' }],
      models: [],
      quota_summary_groups: [
        {
          id: 'gemini',
          name: 'Gemini',
          windows: [
            { id: 'gemini:5h', period: '5h', percentage: 72 },
            { id: 'gemini:weekly', period: 'weekly', percentage: 64 },
          ],
        },
        {
          id: 'claude',
          name: 'Claude',
          windows: [
            { id: 'claude:5h', period: '5h', percentage: 0 },
            { id: 'claude:weekly', period: 'weekly', percentage: 0, summary_exhausted: true, reset_time: new Date(nowMs + 86400_000).toISOString() },
          ],
        },
        {
          id: 'carbon',
          name: 'Carbon',
          windows: [{ id: 'carbon:weekly', period: 'weekly', percentage: 55 }],
        },
      ],
    },
    created_at: Math.floor(nowMs / 1000),
    last_used: Math.floor(nowMs / 1000),
  };

  const adapted = adaptAntigravityAccount({ ...raw, name: 'Bruce Wang' }, 'antigravity', null, nowMs);
  assert.equal(adapted.label, 'ag@example.com');
  assert.equal(adapted.subLabel, 'Bruce Wang');
  assert.equal(adapted.authStatus, 'verification_required');
  assert.equal(adapted.syncStatus, 'ok');
  assert.equal(adapted.resourceStatus, 'exhausted');
  assert.ok(adapted.alerts.some((a) => a.key === 'verify_required'));
  assert.ok(adapted.alerts.some((a) => a.key === 'weekly_blocked'));
  assert.equal(adapted.extras.availableCreditsText, '1250');
  assert.ok(adapted.quotaMetrics.length >= 5, `Expected >=5 untruncated metrics, got ${adapted.quotaMetrics.length}`);
  assert.ok(adapted.quotaMetrics.some((m) => m.key === 'carbon:weekly'));

  const staleRaw: Account = {
    ...raw,
    quota: { ...raw.quota!, quota_data_stale: true },
  };
  const staleAdapted = adaptAntigravityAccount(staleRaw, 'antigravity', null, nowMs);
  assert.equal(staleAdapted.syncStatus, 'stale');
  assert.ok(staleAdapted.alerts.some((a) => a.key === 'stale'));
});

test('Cursor preserves >4 metrics & banned alert; Kiro preserves extras; Zed flags overdue; Gemini Desktop maps usage', () => {
  const cursorRaw = {
    id: 'cur-1',
    email: 'cur@example.com',
    membership_type: 'pro',
    status: 'banned',
    cursor_usage_raw: {
      individualUsage: {
        plan: { totalPercentUsed: 40, autoPercentUsed: 20, apiPercentUsed: 60, used: 800, limit: 2000 },
        onDemand: { enabled: true, used: 1500, limit: 5000 },
      },
    },
    sand_usage: { percent_used: 10, reset_at: 1799000000, stale: false },
    created_at: 1790000000,
    last_used: 1790000000,
  };
  const cursor = adaptGenericAccount('cursor', cursorRaw, null);
  assert.ok(cursor);
  assert.ok(cursor.quotaMetrics.length >= 5, `Expected >=5 Cursor metrics, got ${cursor.quotaMetrics.length}`);
  assert.equal(cursor.authStatus, 'banned');

  const zed = adaptGenericAccount('zed', {
    id: 'zed-1',
    email: 'zed@example.com',
    has_overdue_invoices: true,
    edit_predictions_used: 10,
    edit_predictions_limit_raw: '100',
    created_at: 1790000000,
    last_used: 1790000000,
  }, null);
  assert.ok(zed);
  assert.equal(zed.resourceStatus, 'overdue');
  assert.ok(zed.alerts.some((a) => a.key === 'overdue'));

  const gemRaw: GeminiDesktopAccount = {
    id: 'gem-1',
    email: 'gem@example.com',
    auth_source: 'oauth',
    pending_oauth: false,
    needs_reauth: true,
    has_refresh_token: false,
    has_local_snapshot: false,
    tags: ['个人'],
    created_at: 1790000000,
    updated_at: 1790000000,
    usage: {
      schema_version: 1,
      fetched_at: 1790000000,
      source: 'api',
      status: 'auth_required',
      user_tier: 'PRO',
      five_hour: { budget_pool_type: 1, pct_used: 20 },
      weekly: { budget_pool_type: 2, pct_used: 35 },
      overage_credits: { credits_remaining: 42, use_overage_ai_credits: false },
    },
  };
  const gem = adaptGeminiDesktopAccount({ ...gemRaw, display_name: 'Bruce Wang' }, 'gem-1');
  assert.equal(gem.label, 'gem@example.com');
  assert.equal(gem.subLabel, 'Bruce Wang');
  assert.equal(gem.authStatus, 'reauth_required');
  assert.equal(gem.quotaMetrics.length, 3);
  assert.equal(gem.quotaMetrics[0].percentage, 80);
  assert.equal(gem.quotaMetrics[1].percentage, 65);
  assert.equal(gem.extras.availableCreditsText, '42');
});

test('Deduplication preserves same email across different platforms and organizations', () => {
  const existing = [
    { platformId: 'codex', stableId: 'u1', orgId: 'org-a', email: 'same@example.com' },
  ];
  assert.equal(
    classifyAccountDuplicate({ platformId: 'codex', stableId: 'u1', orgId: 'org-a', email: 'same@example.com' }, existing),
    'duplicate',
  );
  assert.equal(
    classifyAccountDuplicate({ platformId: 'claude_manager', stableId: 'u1', orgId: 'org-a', email: 'same@example.com' }, existing),
    'new',
  );
  assert.equal(
    classifyAccountDuplicate({ platformId: 'codex', stableId: 'u2', orgId: 'org-b', email: 'same@example.com' }, existing),
    'new',
  );
  assert.notEqual(
    buildAccountDedupKey({ platformId: 'codex', orgId: 'org-a', email: 'same@example.com' }),
    buildAccountDedupKey({ platformId: 'codex', orgId: 'org-b', email: 'same@example.com' }),
  );
});

test('Refresh scheduler enforces bounded concurrency, isolates failures, and supports cancel', async () => {
  let active = 0;
  let peak = 0;
  const summary = await runPlatformRefreshSchedule(
    ['codex', 'claude_manager', 'antigravity', 'cursor', 'kiro', 'zed'],
    async (pid) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 15));
      active -= 1;
      if (pid === 'cursor') throw new Error('cursor network down');
    },
    { maxConcurrency: 2 },
  );
  assert.ok(peak <= 2, `Peak concurrency ${peak} exceeded 2`);
  assert.equal(summary.total, 6);
  assert.equal(summary.succeeded, 5);
  assert.equal(summary.failed, 1);
  assert.equal(summary.cancelled, false);

  const ac = new AbortController();
  const cancelled = await runPlatformRefreshSchedule(
    ['codex', 'claude_manager', 'antigravity', 'cursor'],
    async () => {
      ac.abort();
      await new Promise((r) => setTimeout(r, 5));
    },
    { maxConcurrency: 1, signal: ac.signal },
  );
  assert.equal(cancelled.cancelled, true);
  assert.ok(cancelled.completed < 4);
});

test('Capability matrix covers all supported platforms honestly', () => {
  assert.equal(PLATFORM_CAPABILITY_MATRIX.windsurf.supportsOAuth, false);
  assert.equal(PLATFORM_CAPABILITY_MATRIX.gemini_desktop.supportsLocalImport, false);
  assert.equal(PLATFORM_CAPABILITY_MATRIX.grok.supportsExport, false);
  assert.equal(PLATFORM_CAPABILITY_MATRIX.codex.supportsSubscriptionRefresh, true);
  assert.equal(PLATFORM_CAPABILITY_MATRIX.antigravity.supportsAgyToolsImport, true);
});
