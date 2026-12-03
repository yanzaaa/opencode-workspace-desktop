const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {getOpenCodeBinary, getOpenCodeEnvironment} = require('../opencode-runtime.cjs');

test('resolves the bundled runtime in packaged and development builds', () => {
  assert.equal(getOpenCodeBinary({
    isPackaged: true,
    resourcesPath: 'C:\\app\\resources',
    appPath: 'C:\\source'
  }), path.join('C:\\app\\resources', 'opencode', 'opencode.exe'));
  assert.equal(getOpenCodeBinary({
    isPackaged: false,
    resourcesPath: 'C:\\app\\resources',
    appPath: 'C:\\source'
  }), path.join('C:\\source', 'node_modules', 'opencode-windows-x64-baseline', 'bin', 'opencode.exe'));
});

test('isolates OpenCode configuration and does not inherit ambient provider secrets', () => {
  const environment = getOpenCodeEnvironment('C:\\Users\\test\\AppData\\OpenCode', 'session-password', {
    PATH: 'C:\\Windows\\System32',
    USERPROFILE: 'C:\\Users\\test',
    ANTHROPIC_API_KEY: 'must-not-leak',
    AWS_SECRET_ACCESS_KEY: 'must-not-leak'
  });

  assert.equal(environment.OPENCODE_SERVER_PASSWORD, 'session-password');
  assert.equal(environment.OPENCODE_CONFIG_DIR, path.join('C:\\Users\\test\\AppData\\OpenCode', 'config', 'opencode'));
  assert.equal(environment.XDG_DATA_HOME, path.join('C:\\Users\\test\\AppData\\OpenCode', 'data'));
  assert.equal(environment.PATH, 'C:\\Windows\\System32');
  assert.equal('ANTHROPIC_API_KEY' in environment, false);
  assert.equal('AWS_SECRET_ACCESS_KEY' in environment, false);
});
