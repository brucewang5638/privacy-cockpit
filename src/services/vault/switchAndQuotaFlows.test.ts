import { executeAccountSwitch } from './executeAccountSwitch';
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
  // 登录身份与任务完成是两类独立证据，不能用前者给后者打勾。
  const task = preflight.checks.find(check => check.id === 'running_tasks')!;
  assert.equal(task.status, 'unknown');
  assert.match(task.summary, /无法确认.*任务/);
  assert.match(task.detail, /重启/);
  assert.equal(preflight.checks.find(c => c.id === 'next_request_account')?.status, 'warn');
  assert.equal(preflight.unconfirmedCount, 2);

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

test('切号只写一次，读回不匹配时跳过设备设置，保留不同平台的错误处理', async () => {
  for (const platform of ['codex', 'claude_manager'] as const) {
    const steps: string[] = [];
    const result = executeAccountSwitch(makeAccount('target', 'test@example.invalid', platform), {
      switchClient: async () => { steps.push('switch'); },
      verify: async () => {
        steps.push('check');
        return makeActiveState({ localStatus: 'confirmed', localAccountId: 'other' });
      },
      syncDevice: async () => { throw new Error('不应同步'); },
    });
    if (platform === 'codex') await assert.rejects(result);
    else assert.equal((await result).accountStatus, 'unconfirmed');
    assert.deepEqual(steps, ['switch', 'check']);
  }
});

test('本机授权已切换但可选设备设置失败时不重试切号，也不显示未脱敏的底层错误', async () => {
  const steps: string[] = [];
  const result = await executeAccountSwitch({ id: 'target', platformId: 'codex' }, {
    switchClient: async () => { steps.push('switch'); },
    verify: async () => {
      steps.push('verify');
      return makeActiveState({ localStatus: 'confirmed', localAccountId: 'target' });
    },
    syncDevice: async () => { steps.push('device'); throw new Error('private@example.org'); },
  });
  assert.deepEqual(steps, ['switch', 'verify', 'device']);
  assert.equal(result.accountStatus, 'confirmed');
  assert.equal(result.deviceOutcome, 'failed');
  assert.equal(result.isWarning, true);
  assert.doesNotMatch(result.message, /private@example/);
});

test('切号写入后读回异常时标明未确认，不重复切换、写设备或暴露底层错误', async () => {
  for (const platform of ['codex', 'claude_manager', 'antigravity'] as const) {
    const events: string[] = [];
    const result = await executeAccountSwitch({ id: 'target', platformId: platform }, {
      switchClient: async () => { events.push('write'); },
      verify: async () => { events.push('read'); throw Error('test-secret'); },
      syncDevice: async () => { events.push('device'); throw Error('unexpected'); },
    });
    assert.deepEqual(events, ['write', 'read']);
    assert.equal(result.accountStatus, 'unconfirmed');
    assert.match(result.message, /重新核对/);
    assert.doesNotMatch(result.message, /test-secret/);
  }
});
