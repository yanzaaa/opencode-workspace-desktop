const path = require('node:path');
const {
  GITHUB_MCP_TOKEN_ENV,
  GOOGLE_MCP_CLIENT_ID_ENV,
  GOOGLE_MCP_CLIENT_SECRET_ENV
} = require('./mcp-connection-settings.cjs');

const OPENCODE_PERMISSION_POLICY = JSON.stringify({
  bash: 'ask', edit: 'ask', webfetch: 'ask', external_directory: 'ask'
});

function getOpenCodeBinary({isPackaged, resourcesPath, appPath}) {
  return isPackaged
    ? path.join(resourcesPath, 'opencode', 'opencode.exe')
    : path.join(appPath, 'node_modules', 'opencode-windows-x64-baseline', 'bin', 'opencode.exe');
}

function getOpenCodeEnvironment(
  userData,
  password,
  baseEnvironment = process.env,
  providerCredentials = {},
  mcpCredentials = {}
) {
  const inherited = {};
  for (const name of [
    'PATH',
    'SYSTEMROOT',
    'WINDIR',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
    'TEMP',
    'TMP',
    'COMSPEC',
    'PATHEXT'
  ]) {
    if (baseEnvironment[name] !== undefined) inherited[name] = baseEnvironment[name];
  }

  const configHome = path.join(userData, 'config');
  const environment = {
    ...inherited,
    OPENCODE_SERVER_PASSWORD: password,
    OPENCODE_DISABLE_AUTOUPDATE: 'true',
    // Overrides opencode.json so text the model reads cannot run commands or change files unasked.
    OPENCODE_PERMISSION: OPENCODE_PERMISSION_POLICY,
    OPENCODE_CONFIG_DIR: path.join(configHome, 'opencode'),
    XDG_CONFIG_HOME: configHome,
    XDG_DATA_HOME: path.join(userData, 'data'),
    XDG_STATE_HOME: path.join(userData, 'state'),
    XDG_CACHE_HOME: path.join(userData, 'cache')
  };
  for (const name of [
    'AWS_ACCESS_KEY_ID',
    'AWS_SECRET_ACCESS_KEY',
    'AWS_SESSION_TOKEN',
    'AWS_BEARER_TOKEN_BEDROCK',
    'AWS_REGION',
    'AWS_DEFAULT_REGION',
    'AWS_PROFILE',
    'ORBIT_GITHUB_MCP_URL',
    'ORBIT_ACCOUNT_PROXY_URL',
    'ORBIT_COMPUTER_MCP_URL'
  ]) {
    if (typeof providerCredentials[name] === 'string' && providerCredentials[name]) {
      environment[name] = providerCredentials[name];
    }
  }
  for (const [name, value] of [
    [GITHUB_MCP_TOKEN_ENV, mcpCredentials.githubToken],
    [GOOGLE_MCP_CLIENT_ID_ENV, mcpCredentials.googleClientId],
    [GOOGLE_MCP_CLIENT_SECRET_ENV, mcpCredentials.googleClientSecret]
  ]) {
    if (typeof value === 'string' && value) environment[name] = value;
  }
  return environment;
}

module.exports = {getOpenCodeBinary, getOpenCodeEnvironment, OPENCODE_PERMISSION_POLICY};
