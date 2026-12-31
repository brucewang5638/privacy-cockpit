import assert from 'node:assert/strict';
import test from 'node:test';
import { loadHookModule } from '../../tests/helpers/reactHookHarness';
import { getMfaOtpToken, parseMfaCredentialInput } from '../utils/mfaVault';

const ALICE_SECRET = 'JBSWY3DPEHPK3PXP';

test('mfaVault parses raw Base32 and generates deterministic 6-digit TOTP codes', (t) => {
  const parsed = parseMfaCredentialInput(ALICE_SECRET);
  assert.equal(parsed?.secret, ALICE_SECRET);
  assert.equal(parseMfaCredentialInput('***'), null);

  t.mock.method(Date, 'now', () => 29_000);
  const codeAt29 = getMfaOtpToken(ALICE_SECRET);
  assert.match(codeAt29, /^\d{6}$/);

  t.mock.method(Date, 'now', () => 30_000);
  const codeAt30 = getMfaOtpToken(ALICE_SECRET);
  assert.match(codeAt30, /^\d{6}$/);
});

test('mfaRecoveryService reads snapshots, updates saved/history records, and notifies subscribers', async () => {
  const calls: Array<{ command: string; args?: unknown }> = [];
  let rev = 1;
  const h = loadHookModule(
    new URL('./mfaRecoveryService.ts', import.meta.url),
    {
      '@tauri-apps/api/core': {
        isTauri: () => true,
        invoke: async (command: string, args?: any) => {
          calls.push({ command, args });
          if (command === 'read_mfa_vault') {
            return {
              progress: { revision: rev, offset: 0, complete: true, sourceId: null },
              records: args.list === 'saved'
                ? [{ id: 's1', accountName: 'Example:alice', secret: ALICE_SECRET, time: 1000 }]
                : [],
              removed: [],
            };
          }
          if (command === 'change_mfa_vault') {
            rev += 1;
            return { revision: rev, offset: 0, complete: true, sourceId: null };
          }
          return null;
        },
      },
    },
  );

  let notifications = 0;
  const unsub = h.exports.subscribeMfaVault(() => { notifications += 1; });
  try {
    const saved = await h.exports.readSavedMfaRecordsForBackup();
    assert.equal(saved?.length, 1);
    assert.equal(saved?.[0].accountName, 'Example:alice');
    assert.equal(h.exports.loadSavedMfaRecords().length, 1);

    await h.exports.rememberMfaQuery({ secret: ALICE_SECRET, accountName: 'alice@example.test' });
    assert.equal(h.exports.loadMfaHistoryRecords().length, 1);

    // Invalid credential must not invoke backend write
    const callsBefore = calls.length;
    await h.exports.rememberMfaQuery({ secret: '***' });
    assert.equal(calls.length, callsBefore);

    await h.exports.clearMfaHistoryRecords();
    assert.equal(h.exports.loadMfaHistoryRecords().length, 0);
    assert.ok(notifications >= 3);
  } finally {
    unsub();
    h.unmount();
  }
});

test('mfaRecoveryService enters checkpoint-required on recovery error and omits incomplete backup reads', async () => {
  const h = loadHookModule(
    new URL('./mfaRecoveryService.ts', import.meta.url),
    {
      '@tauri-apps/api/core': {
        isTauri: () => true,
        invoke: async (command: string, args?: any) => {
          if (command === 'read_mfa_vault') {
            if (args.list === 'saved') {
              throw new Error('mfa_recovery_checkpoint_required');
            }
            return {
              progress: { revision: 1, offset: 0, complete: false, sourceId: 'legacy:1' },
              records: [],
              removed: [],
            };
          }
          return null;
        },
      },
    },
  );

  const statuses: string[] = [];
  const unsub = h.exports.subscribeMfaRecovery((s: string) => statuses.push(s));
  try {
    assert.equal(await h.exports.readMfaHistoryRecordsForBackup(), undefined);
    await assert.rejects(() => h.exports.readSavedMfaRecordsForBackup(), /checkpoint_required/);
    assert.ok(statuses.includes('checkpoint-required'));
  } finally {
    unsub();
    h.unmount();
  }
});
