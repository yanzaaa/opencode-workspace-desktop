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
    AWS_SECRET_ACCESS_KEY: 'must-not-leak',
    AWS_BEARER_TOKEN_BEDROCK: 'must-not-leak',
    ORBIT_GITHUB_TOKEN: 'must-not-leak'
  });

  assert.equal(environment.OPENCODE_SERVER_PASSWORD, 'session-password');
  assert.equal(environment.OPENCODE_CONFIG_DIR, path.join('C:\\Users\\test\\AppData\\OpenCode', 'config', 'opencode'));
  assert.equal(environment.XDG_DATA_HOME, path.join('C:\\Users\\test\\AppData\\OpenCode', 'data'));
  assert.equal(environment.PATH, 'C:\\Windows\\System32');
  assert.equal('ANTHROPIC_API_KEY' in environment, false);
  assert.equal('AWS_BEARER_TOKEN_BEDROCK' in environment, false);
  assert.equal('AWS_SECRET_ACCESS_KEY' in environment, false);
  assert.equal('ORBIT_GITHUB_TOKEN' in environment, false);
});

test('requires approval for commands, edits, web fetches and outside folders', () => {
  const environment = getOpenCodeEnvironment('C:\\Users\\test\\AppData\\OpenCode', 'pw', {
    OPENCODE_PERMISSION: '{"bash":"allow"}'
  });
  assert.deepEqual(JSON.parse(environment.OPENCODE_PERMISSION), {
    bash: 'ask', edit: 'ask', webfetch: 'ask', external_directory: 'ask'
  });
});

test('passes only explicit Bedrock credentials to the OpenCode process', () => {
  const environment = getOpenCodeEnvironment(
    'C:\\Users\\test\\AppData\\OpenCode',
    'session-password',
    {
      PATH: 'C:\\Windows\\System32',
      AWS_ACCESS_KEY_ID: 'ambient-id',
      AWS_SECRET_ACCESS_KEY: 'ambient-secret',
      AWS_BEARER_TOKEN_BEDROCK: 'ambient-token',
      AWS_REGION: 'ambient-region'
    },
    {
      AWS_ACCESS_KEY_ID: 'configured-id',
      AWS_SECRET_ACCESS_KEY: 'configured-secret',
      AWS_SESSION_TOKEN: 'configured-session',
      AWS_BEARER_TOKEN_BEDROCK: 'configured-bearer',
      ORBIT_GITHUB_TOKEN: 'must-not-forward',
      ORBIT_GITHUB_MCP_URL: 'http://127.0.0.1:1234/local-capability',
      ORBIT_ACCOUNT_PROXY_URL: 'http://127.0.0.1:5678/local-account/v1',
      ORBIT_COMPUTER_MCP_URL: 'http://127.0.0.1:6789/local-computer',
      ORBIT_ACCOUNT_TOKEN: 'must-not-forward',
      AWS_REGION: 'us-west-2',
      AWS_PROFILE: ''
    }
  );

  assert.equal(environment.AWS_ACCESS_KEY_ID, 'configured-id');
  assert.equal(environment.AWS_SECRET_ACCESS_KEY, 'configured-secret');
  assert.equal(environment.AWS_SESSION_TOKEN, 'configured-session');
  assert.equal(environment.AWS_BEARER_TOKEN_BEDROCK, 'configured-bearer');
  assert.equal(environment.ORBIT_GITHUB_TOKEN, undefined);
  assert.equal(environment.ORBIT_GITHUB_MCP_URL, 'http://127.0.0.1:1234/local-capability');
  assert.equal(environment.ORBIT_ACCOUNT_PROXY_URL, 'http://127.0.0.1:5678/local-account/v1');
  assert.equal(environment.ORBIT_COMPUTER_MCP_URL, 'http://127.0.0.1:6789/local-computer');
  assert.equal(environment.ORBIT_ACCOUNT_TOKEN, undefined);
  assert.equal(environment.AWS_REGION, 'us-west-2');
  assert.equal(environment.AWS_DEFAULT_REGION, undefined);
  assert.equal(environment.AWS_PROFILE, undefined);
});
