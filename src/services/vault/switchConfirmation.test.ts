import assert from 'node:assert/strict';
import test from 'node:test';
import {
  REQUEST_SUPERSEDED_REASON_CODE,
  evaluateFlagshipSwitchConfirmation,
  resolveSwitchUiFeedback,
  visibleSwitchNotice,
} from './switchUiFeedback';
import type { ActiveAccountStatus, PlatformActiveAccountState } from './vaultTypes';

const makeState = (
  status: ActiveAccountStatus,
  accountId: string | null = null,
  reasonCode: string | null = null,
  detail: string | null = null,
): PlatformActiveAccountState => ({
  platformId: 'claude_manager',
  selectedAccountId: 'target-1',
  localConfig: {
    status,
    accountId,
    displayHint: null,
    conflictAccountIds: status === 'conflict' ? ['target-1', 'other-2'] : [],
    reasonCode,
    detail,
    checkedAt: 1700000000,
  },
  runtimeClient: {
    status: 'not_checked',
    accountId: null,
    displayHint: null,
    conflictAccountIds: [],
    reasonCode: 'RUNTIME_PROCESS_NOT_PROBED',
    detail: null,
    checkedAt: null,
  },
});

test('evaluateFlagshipSwitchConfirmation enforces 5-state policy and forbids fingerprint sync unless confirmed', () => {
  const matched = evaluateFlagshipSwitchConfirmation(makeState('confirmed', 'target-1'), 'target-1');
  assert.equal(matched.confirmed, true);
  assert.equal(matched.allowFingerprintSync, true);
  assert.match(matched.message, /本机配置已匹配/);

  const conflict = evaluateFlagshipSwitchConfirmation(makeState('conflict'), 'target-1');
  assert.equal(conflict.confirmed, false);
  assert.equal(conflict.allowFingerprintSync, false);
  assert.match(conflict.message, /请核对当前账号/);

  const readError = evaluateFlagshipSwitchConfirmation(makeState('read_error'), 'target-1');
  assert.equal(readError.confirmed, false);
  assert.equal(readError.allowFingerprintSync, false);
  assert.match(readError.message, /暂时无法确认/);

  const superseded = evaluateFlagshipSwitchConfirmation(
    makeState('not_checked', null, REQUEST_SUPERSEDED_REASON_CODE),
    'target-1',
  );
  assert.equal(superseded.confirmed, false);
  assert.equal(superseded.allowFingerprintSync, false);
  assert.match(superseded.message, /等待最新核验/);

  for (const state of [
    makeState('confirmed', 'other-2'),
    makeState('signed_out'),
    makeState('unmanaged'),
    makeState('unsupported'),
    makeState('not_checked'),
    null,
  ]) {
    const decision = evaluateFlagshipSwitchConfirmation(state, 'target-1');
    assert.equal(decision.confirmed, false);
    assert.equal(decision.allowFingerprintSync, false);
    assert.match(decision.message, /切换结果未确认/);
  }
});

test('resolveSwitchUiFeedback never shows success banner alongside unconfirmed or conflict warning', () => {
  const unconfirmed = resolveSwitchUiFeedback({
    result: {
      accountStatus: 'unconfirmed',
      deviceOutcome: 'skipped',
      localConfigStatus: 'not_checked',
      restartRequired: true,
      message: '请核对当前账号：Claude Code 与 Claude Desktop 登录不一致',
      isWarning: true,
      errorCode: 'ACCOUNT_IDENTITY_CONFLICT',
    },
    platformId: 'claude_manager',
    platformLabel: 'Claude',
    accountLabel: 'alice@example.test',
    maskedAccountLabel: 'al***e@e*.test',
    supportsRestart: true,
  });
  assert.equal(unconfirmed.banner, null, 'success banner must be suppressed when unconfirmed');
  assert.equal(unconfirmed.notice?.error, true);
  assert.match(unconfirmed.notice?.text ?? '', /请核对当前账号/);

  const confirmed = resolveSwitchUiFeedback({
    result: {
      accountStatus: 'confirmed',
      deviceOutcome: 'written',
      localConfigStatus: 'matched',
      restartRequired: true,
      message: '已切换账号，并写入本机设备编号。',
      isWarning: false,
    },
    platformId: 'claude_manager',
    platformLabel: 'Claude',
    accountLabel: 'alice@example.test',
    maskedAccountLabel: 'al***e@e*.test',
    supportsRestart: true,
  });
  assert.ok(confirmed.banner, 'confirmed switch should display restart banner');
  assert.equal(confirmed.notice, null);
});

test('重新核对无法确认或发现账号已更换时，撤下旧成功提示，保留其他操作反馈', () => {
  const notice = { text: '已切换', confirmedClient: { key: 'claude_desktop' as const, id: 'desk' } };
  const observed = (status: ActiveAccountStatus, accountId: string | null) => ({
    platformId: 'claude_desktop', localConfig: { status, accountId },
  }) as PlatformActiveAccountState;
  assert.equal(visibleSwitchNotice(notice, { claude_desktop: observed('confirmed', 'desk') }), notice);
  assert.equal(visibleSwitchNotice(notice, { claude_desktop: observed('unsupported', 'desk') }), null);
  assert.equal(visibleSwitchNotice(notice, { claude_desktop: observed('confirmed', 'other') }), null);
  assert.equal(visibleSwitchNotice(notice, {}), null);
  const error = { text: '更新失败', error: true };
  assert.equal(visibleSwitchNotice(error, {}), error);
});
