import assert from 'node:assert/strict';
import test from 'node:test';
import { buildSwitchPreflightPlan } from './switchPreflightModel';
import {
  evaluateFlagshipSwitchConfirmation,
  REQUEST_SUPERSEDED_REASON_CODE,
  resolveSwitchUiFeedback,
} from './switchUiFeedback';
import type { PlatformActiveAccountState, UnifiedVaultAccount } from './vaultTypes';

function makeAccount(id: string, email: string, platformId: 'codex' | 'claude_manager' = 'codex'): UnifiedVaultAccount {
  return {
    id,
    platformId,
    label: email,
    active: false,
    authStatus: 'ok',
    resourceStatus: 'healthy',
    syncStatus: 'ok',
    capabilities: { label: platformId === 'codex' ? 'Codex' : 'Claude' },
    extras: { tags: [], note: '', detailFields: [] },
    provenance: { addedSource: 'manual' },
    alerts: [],
    quotaMetrics: [],
  } as unknown as UnifiedVaultAccount;
}

function makeActiveState(overrides: {
  localStatus: PlatformActiveAccountState['localConfig']['status'];
  localAccountId?: string | null;
  reasonCode?: string;
  detail?: string;
  runtimeStatus?: PlatformActiveAccountState['runtimeClient']['status'];
}): PlatformActiveAccountState {
  return {
    platformId: 'codex',
    localConfig: {
      status: overrides.localStatus,
      accountId: overrides.localAccountId ?? null,
      reasonCode: overrides.reasonCode,
      detail: overrides.detail,
    },
    runtimeClient: {
      status: overrides.runtimeStatus ?? 'not_checked',
    },
  } as unknown as PlatformActiveAccountState;
}

test('full switch flow: preflight -> confirmed readback -> fingerprint allowed -> masked success feedback', () => {
  const target = makeAccount('acc-b', 'bob.synthetic@example.invalid');
  const preflight = buildSwitchPreflightPlan({
    targetAccount: target,
    platformLabel: 'Codex',
    activeState: makeActiveState({ localStatus: 'confirmed', localAccountId: 'acc-a', runtimeStatus: 'confirmed' }),
    fingerprintSyncEnabled: true,
  });

  assert.equal(preflight.checks.length, 5);
  assert.doesNotMatch(preflight.maskedTargetLabel, /bob\.synthetic@example\.invalid/);
  assert.equal(preflight.unconfirmedCount, 1);

  // Confirm post-switch readback matches target ID.
  const decision = evaluateFlagshipSwitchConfirmation(
    makeActiveState({ localStatus: 'confirmed', localAccountId: 'acc-b' }),
    'acc-b',
  );
  assert.equal(decision.confirmed, true);
  assert.equal(decision.allowFingerprintSync, true);

  const feedback = resolveSwitchUiFeedback({
    result: {
      accountStatus: 'confirmed',
      message: '已切换至 bob.synthetic@example.invalid',
      isWarning: false,
    } as never,
    platformId: 'codex',
    platformLabel: 'Codex',
    accountLabel: target.label,
    supportsRestart: true,
  });
  assert.ok(feedback.banner);
  assert.equal(feedback.notice, null);
  assert.doesNotMatch(feedback.banner!.accountLabel, /bob\.synthetic@example\.invalid/);
  assert.doesNotMatch(feedback.banner!.extraNote ?? '', /bob\.synthetic@example\.invalid/);
});

test('switch failure paths: identity mismatch, conflict, read_error, and superseded refresh block fingerprint sync and never show green banner', () => {
  const target = makeAccount('acc-target', 'alice.synthetic@example.invalid');
  const cases = [
    {
      name: 'null refreshed state',
      state: null,
      expectedCode: 'SWITCH_UNCONFIRMED',
    },
    {
      name: 'superseded concurrent check',
      state: makeActiveState({ localStatus: 'confirmed', localAccountId: 'acc-target', reasonCode: REQUEST_SUPERSEDED_REASON_CODE }),
      expectedCode: REQUEST_SUPERSEDED_REASON_CODE,
    },
    {
      name: 'mismatched account id after write',
      state: makeActiveState({ localStatus: 'confirmed', localAccountId: 'acc-other' }),
      expectedCode: 'SWITCH_UNCONFIRMED',
    },
    {
      name: 'multiple matching accounts conflict',
      state: makeActiveState({ localStatus: 'conflict', detail: '检测到冲突账号 alice.synthetic@example.invalid' }),
      expectedCode: 'ACCOUNT_IDENTITY_CONFLICT',
    },
    {
      name: 'local config read error',
      state: makeActiveState({ localStatus: 'read_error', reasonCode: 'E_READ_DENIED' }),
      expectedCode: 'E_READ_DENIED',
    },
  ];

  for (const tc of cases) {
    const decision = evaluateFlagshipSwitchConfirmation(tc.state, target.id);
    assert.equal(decision.confirmed, false, tc.name);
    assert.equal(decision.allowFingerprintSync, false, `${tc.name} must forbid fingerprint sync`);
    assert.equal(decision.errorCode, tc.expectedCode, tc.name);

    const feedback = resolveSwitchUiFeedback({
      result: {
        accountStatus: 'unconfirmed',
        message: decision.message,
        isWarning: true,
      } as never,
      platformId: 'codex',
      platformLabel: 'Codex',
      accountLabel: target.label,
      supportsRestart: true,
    });
    assert.equal(feedback.banner, null, `${tc.name} must never render a green success banner`);
    assert.equal(feedback.notice?.error, true, tc.name);
    assert.doesNotMatch(feedback.notice?.text ?? '', /alice\.synthetic@example\.invalid/);
  }
});

test('preflight warns loudly on runtime conflict/read_error and unsupported fingerprint platform', () => {
  const claudeTarget = makeAccount('cl-1', 'carol.synthetic@example.invalid', 'claude_manager');
  const plan = buildSwitchPreflightPlan({
    targetAccount: claudeTarget,
    platformLabel: 'Claude',
    activeState: makeActiveState({ localStatus: 'confirmed', runtimeStatus: 'conflict', detail: '双进程冲突' }),
    fingerprintSyncEnabled: true,
  });
  const running = plan.checks.find((c) => c.id === 'running_tasks');
  assert.equal(running?.status, 'warn');
  assert.match(running?.summary ?? '', /冲突/);
  assert.equal(plan.checks.find((c) => c.id === 'history_sessions')?.status, 'warn');
  assert.ok(plan.unconfirmedCount >= 1);
});
