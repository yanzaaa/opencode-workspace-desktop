const test = require('node:test');
const assert = require('node:assert/strict');
const {isAllowedNavigation, isExpectedServerAuth} = require('../server-security.cjs');

test('allows only the active loopback or selected private OpenCode origin', () => {
  assert.equal(isAllowedNavigation('http://127.0.0.1:4176/', 'http://127.0.0.1:4176'), true);
  assert.equal(isAllowedNavigation('http://localhost:4176/', 'http://127.0.0.1:4176'), false);
  assert.equal(isAllowedNavigation('http://127.0.0.1:4177/', 'http://127.0.0.1:4176'), false);
  assert.equal(isAllowedNavigation('http://192.168.1.5:4176/', 'http://192.168.1.5:4176'), true);
  assert.equal(isAllowedNavigation('http://192.168.1.6:4176/', 'http://192.168.1.5:4176'), false);
  assert.equal(isAllowedNavigation('http://100.80.135.122:4176/', 'http://100.80.135.122:4176'), true);
  assert.equal(isAllowedNavigation('http://8.8.8.8:4176/', 'http://8.8.8.8:4176'), false);
});

test('rejects non-loopback, non-HTTP, and malformed URLs', () => {
  assert.equal(isAllowedNavigation('https://127.0.0.1:4176/', 'https://127.0.0.1:4176'), false);
  assert.equal(isAllowedNavigation('http://example.com/', 'http://127.0.0.1:4176'), false);
  assert.equal(isAllowedNavigation('not a url', 'http://127.0.0.1:4176'), false);
});

test('supplies credentials only to the active local OpenCode server', () => {
  const origin = 'http://127.0.0.1:4176';
  const local = {url: `${origin}/api/info`};
  assert.equal(isExpectedServerAuth(local, {isProxy: false, host: '127.0.0.1', port: '4176'}, origin), true);
  assert.equal(isExpectedServerAuth(local, {isProxy: true, host: '127.0.0.1', port: '4176'}, origin), false);
  assert.equal(isExpectedServerAuth(
    {url: 'http://127.0.0.1:4177/api/info'},
    {isProxy: false, host: '127.0.0.1', port: '4177'},
    origin
  ), false);
});
