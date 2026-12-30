import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMascotGreeting,
  getMascotContextActions,
  getMascotPageTip,
} from './mascotContext';

test('greetings follow ambient period and current page', () => {
  assert.match(buildMascotGreeting('晨光', 'dashboard'), /早上好/);
  assert.match(buildMascotGreeting('午后', 'privacy-shield'), /下午好/);
  assert.match(buildMascotGreeting('静夜', 'data-manager'), /晚上好/);
  assert.match(buildMascotGreeting('黄昏', 'overview'), /傍晚好/);
});

test('context actions return actionable shortcuts per page', () => {
  assert.deepEqual(
    getMascotContextActions('dashboard').map((a) => a.id),
    ['check_text', 'rescan', 'open_accounts'],
  );
  assert.deepEqual(
    getMascotContextActions('privacy-shield').map((a) => a.id),
    ['check_text', 'open_leak_help'],
  );
  assert.deepEqual(
    getMascotContextActions('overview').map((a) => a.id),
    ['add_account', 'open_privacy'],
  );
});

test('page tips avoid recently spoken lines', () => {
  const first = getMascotPageTip('privacy-shield', []);
  const second = getMascotPageTip('privacy-shield', [first]);
  assert.ok(first.length > 0);
  assert.notEqual(second, first);
});
