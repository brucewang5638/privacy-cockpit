import assert from 'node:assert/strict';
import test from 'node:test';
import { applyDurableUiSnapshot } from './durableUiSettings';
import {
  isPrivacyModeEnabledByDefault,
  maskAccountLabel,
  maskEmailsInText,
} from './privacy';
import {
  emitMascotBusy,
  emitMascotFeedback,
  getMascotBusyText,
  subscribeMascot,
  type MascotEvent,
} from '../components/mascot/mascotStore';
import { resolveSwitchUiFeedback } from '../services/vault/switchUiFeedback';

test('maskAccountLabel masks emails and generic handles idempotently by default', () => {
  const maskedEmail = maskAccountLabel('brucewang5638@gmail.com');
  assert.ok(!maskedEmail.includes('brucewang5638'));
  assert.ok(!maskedEmail.includes('gmail'));
  assert.equal(maskAccountLabel(maskedEmail), maskedEmail, 'double masking must be idempotent');

  const shortThree = maskAccountLabel('abc@xy.com');
  assert.equal(maskAccountLabel(shortThree), shortThree, '3-char local part must be idempotent');

  const shortTwo = maskAccountLabel('ab@xy.io');
  assert.equal(maskAccountLabel(shortTwo), shortTwo, '2-char local part must be idempotent');

  const handle = maskAccountLabel('octocat_dev');
  assert.ok(!handle.includes('octocat_dev'));
  assert.equal(maskAccountLabel(handle), handle);
});

test('isPrivacyModeEnabledByDefault remains true after durableUiSettings hydration when unset', () => {
  applyDurableUiSnapshot({ values: {}, revisions: {} }, true);
  assert.equal(isPrivacyModeEnabledByDefault(), true);
});

test('mascot prompts and switch feedback always mask full email addresses by default', () => {
  const events: MascotEvent[] = [];
  const unsub = subscribeMascot((ev) => events.push(ev));
  try {
    emitMascotBusy('正在切换到「alice.developer@company.org」…');
    assert.ok(!getMascotBusyText()?.includes('alice.developer@company.org'));
    assert.match(getMascotBusyText() ?? '', /\*/);

    emitMascotFeedback('success', '「alice.developer@company.org」额度已更新');
    assert.equal(events.length, 2);
    for (const ev of events) {
      if ('text' in ev && ev.text) {
        assert.ok(!ev.text.includes('alice.developer@company.org'));
      }
    }
  } finally {
    unsub();
  }

  const fb = resolveSwitchUiFeedback({
    result: {
      accountStatus: 'confirmed',
      deviceOutcome: 'disabled',
      localConfigStatus: 'not_checked',
      restartRequired: false,
      message: '',
      isWarning: false,
    },
    platformId: 'codex',
    platformLabel: 'Codex',
    accountLabel: 'alice.developer@company.org',
    supportsRestart: true,
  });
  assert.ok(fb.banner);
  assert.ok(!fb.banner.accountLabel.includes('alice.developer@company.org'));
  assert.equal(
    maskEmailsInText('冲突账号 bob.smith@corp.io 请核对'),
    `冲突账号 ${maskAccountLabel('bob.smith@corp.io')} 请核对`,
  );
});
