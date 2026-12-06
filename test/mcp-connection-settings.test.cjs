const test = require('node:test');
const assert = require('node:assert/strict');
const {mkdir, mkdtemp, readFile, rm, writeFile} = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {
  GITHUB_MCP_TOKEN_ENV,
  GOOGLE_MCP_CLIENT_ID_ENV,
  GOOGLE_MCP_CLIENT_SECRET_ENV,
  GOOGLE_MCP_REDIRECT_URI,
  normalizeGitHubMcpSettings,
  normalizeGoogleWorkspaceMcpSettings,
  saveGitHubMcpConfig,
  saveGoogleWorkspaceMcpConfig
} = require('../mcp-connection-settings.cjs');
const {getOpenCodeEnvironment} = require('../opencode-runtime.cjs');

test('validates required GitHub and Google Workspace credentials', () => {
  assert.deepEqual(normalizeGitHubMcpSettings({token: '  github-token  '}), {
    token: 'github-token'
  });
  assert.deepEqual(normalizeGoogleWorkspaceMcpSettings({
    clientId: ' client-id ',
    clientSecret: ' client-secret '
  }), {
    clientId: 'client-id',
    clientSecret: 'client-secret'
  });
  assert.throws(() => normalizeGitHubMcpSettings({token: ' '}), /GitHub token/);
  assert.throws(() => normalizeGoogleWorkspaceMcpSettings({
    clientId: 'client-id',
    clientSecret: ''
  }), /Google OAuth client secret/);
});

test('adds GitHub, Gmail, and Drive MCP config without exposing credentials or replacing other servers', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'orbit-mcp-settings-'));
  const configPath = path.join(root, 'config', 'opencode.json');
  await mkdir(path.dirname(configPath), {recursive: true});
  await writeFile(configPath, JSON.stringify({
    mcp: {windows: {type: 'local', command: ['windows-mcp']}},
    provider: {anthropic: {name: 'Anthropic'}}
  }));

  try {
    await saveGitHubMcpConfig(configPath);
    await saveGoogleWorkspaceMcpConfig(configPath);
    const configText = await readFile(configPath, 'utf8');
    const config = JSON.parse(configText);

    assert.deepEqual(config.mcp.windows, {type: 'local', command: ['windows-mcp']});
    assert.equal(config.mcp.github.url, 'https://api.githubcopilot.com/mcp/');
    assert.equal(config.mcp.github.headers.Authorization,
      `Bearer {env:${GITHUB_MCP_TOKEN_ENV}}`);
    assert.equal(config.mcp.github.oauth, false);
    assert.equal(config.mcp.gmail.url, 'https://gmailmcp.googleapis.com/mcp/v1');
    assert.equal(config.mcp.drive.url, 'https://drivemcp.googleapis.com/mcp/v1');
    assert.equal(config.mcp.gmail.oauth.clientId, `{env:${GOOGLE_MCP_CLIENT_ID_ENV}}`);
    assert.equal(config.mcp.gmail.oauth.clientSecret, `{env:${GOOGLE_MCP_CLIENT_SECRET_ENV}}`);
    assert.equal(config.mcp.gmail.oauth.redirectUri, GOOGLE_MCP_REDIRECT_URI);
    assert.equal(config.mcp.drive.oauth.redirectUri, GOOGLE_MCP_REDIRECT_URI);
    assert.equal(config.provider.anthropic.name, 'Anthropic');
    assert.equal(configText.includes('github-token'), false);
    assert.equal(configText.includes('client-secret'), false);
  } finally {
    await rm(root, {recursive: true, force: true});
  }
});

test('rejects malformed OpenCode config without overwriting it', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'orbit-mcp-settings-'));
  const configPath = path.join(root, 'opencode.json');
  await writeFile(configPath, '{invalid');
  try {
    await assert.rejects(saveGitHubMcpConfig(configPath), /not valid JSON/);
    assert.equal(await readFile(configPath, 'utf8'), '{invalid');
  } finally {
    await rm(root, {recursive: true, force: true});
  }
});

test('injects only explicitly saved MCP secrets into the OpenCode environment', () => {
  const environment = getOpenCodeEnvironment(
    'C:\\Users\\test\\AppData\\OpenCode',
    'session-password',
    {PATH: 'C:\\Windows\\System32', GOOGLE_MCP_CLIENT_SECRET: 'ambient-secret'},
    {},
    {
      githubToken: 'saved-github-token',
      googleClientId: 'saved-google-client-id',
      googleClientSecret: 'saved-google-client-secret'
    }
  );
  assert.equal(environment[GITHUB_MCP_TOKEN_ENV], 'saved-github-token');
  assert.equal(environment[GOOGLE_MCP_CLIENT_ID_ENV], 'saved-google-client-id');
  assert.equal(environment[GOOGLE_MCP_CLIENT_SECRET_ENV], 'saved-google-client-secret');
  assert.equal(environment.GOOGLE_MCP_CLIENT_SECRET, undefined);
  assert.equal(environment.ANTHROPIC_API_KEY, undefined);
});
