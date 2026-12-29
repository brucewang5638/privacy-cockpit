import test from 'node:test';
import assert from 'node:assert/strict';

import { ALL_PLATFORM_IDS } from '../types/platform';
import {
  VERIFIED_AGENT_IDS,
  getAgentVerification,
  isAgentVerified,
} from './platformVerification';

test('only the 3 primary platforms (plus paired antigravity_ide) are marked verified', () => {
  const expectedVerified = ['claude_manager', 'codex', 'antigravity', 'antigravity_ide'] as const;
  assert.equal(VERIFIED_AGENT_IDS.size, expectedVerified.length);

  for (const id of expectedVerified) {
    assert.equal(isAgentVerified(id), true, `${id} should be verified`);
    const info = getAgentVerification(id);
    assert.equal(info.status, 'verified');
    assert.equal(info.isVerified, true);
    assert.equal(info.compactLabel, '已验证');
    assert.equal(info.pillLabel, '已验证');
  }
});

test('all other platforms in ALL_PLATFORM_IDS are explicitly marked unverified / community verification needed', () => {
  const verifiedSet = new Set<string>(['claude_manager', 'codex', 'antigravity', 'antigravity_ide']);
  const unverified = ALL_PLATFORM_IDS.filter((id) => !verifiedSet.has(id));
  assert.ok(unverified.length > 0, 'expected non-primary platforms to exist');

  for (const id of unverified) {
    assert.equal(isAgentVerified(id), false, `${id} should be unverified`);
    const info = getAgentVerification(id);
    assert.equal(info.status, 'community_unverified');
    assert.equal(info.isVerified, false);
    assert.equal(info.compactLabel, '待社区验证');
    assert.equal(info.pillLabel, '待社区验证');
    assert.equal(info.bannerTitle, '待社区验证');
  }
});

test('unknown platform ids fail closed to community_unverified', () => {
  assert.equal(isAgentVerified('unknown_future_agent'), false);
  const info = getAgentVerification('unknown_future_agent');
  assert.equal(info.status, 'community_unverified');
  assert.equal(info.compactLabel, '待社区验证');
});
