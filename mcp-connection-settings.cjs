const {randomUUID} = require('node:crypto');
const {mkdir, readFile, rename, rm, writeFile} = require('node:fs/promises');
const path = require('node:path');

const GITHUB_MCP_TOKEN_ENV = 'ORBIT_GITHUB_MCP_TOKEN';
const GOOGLE_MCP_CLIENT_ID_ENV = 'ORBIT_GOOGLE_MCP_CLIENT_ID';
const GOOGLE_MCP_CLIENT_SECRET_ENV = 'ORBIT_GOOGLE_MCP_CLIENT_SECRET';
const GOOGLE_MCP_REDIRECT_URI = 'http://127.0.0.1:19876/mcp/oauth/callback';

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function requiredSecret(value, label, maximumLength) {
  const secret = typeof value === 'string' ? value.trim() : '';
  if (!secret || secret.length > maximumLength) {
    throw new Error(`Enter a ${label} no longer than ${maximumLength.toLocaleString()} characters.`);
  }
  return secret;
}

function normalizeGitHubMcpSettings(input) {
  if (!isRecord(input)) throw new Error('Enter the GitHub MCP settings.');
  return {token: requiredSecret(input.token, 'GitHub token', 8192)};
}

function normalizeGoogleWorkspaceMcpSettings(input) {
  if (!isRecord(input)) throw new Error('Enter the Google Workspace OAuth settings.');
  return {
    clientId: requiredSecret(input.clientId, 'Google OAuth client ID', 2048),
    clientSecret: requiredSecret(input.clientSecret, 'Google OAuth client secret', 8192)
  };
}

async function readConfig(configPath) {
  try {
    const config = JSON.parse(await readFile(configPath, 'utf8'));
    if (!isRecord(config)) throw new Error('The OpenCode settings file must contain a JSON object.');
    return config;
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    if (error instanceof SyntaxError) {
      throw new Error('The OpenCode settings file is not valid JSON. Fix it before adding an MCP server.');
    }
    throw error;
  }
}

async function writeConfigAtomically(configPath, config) {
  await mkdir(path.dirname(configPath), {recursive: true});
  const temporaryPath = `${configPath}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporaryPath, JSON.stringify(config, null, 2), {
      encoding: 'utf8',
      mode: 0o600,
      flag: 'wx'
    });
    await rename(temporaryPath, configPath);
  } catch (error) {
    await rm(temporaryPath, {force: true});
    throw error;
  }
}

function withMcpServer(config, name, server) {
  const mcp = config.mcp === undefined ? {} : config.mcp;
  if (!isRecord(mcp)) throw new Error('The OpenCode MCP settings have an invalid format.');
  config.mcp = {...mcp, [name]: server};
  return config;
}

async function saveGitHubMcpConfig(configPath) {
  const config = await readConfig(configPath);
  withMcpServer(config, 'github', {
    type: 'remote',
    url: 'https://api.githubcopilot.com/mcp/',
    enabled: true,
    oauth: false,
    headers: {Authorization: `Bearer {env:${GITHUB_MCP_TOKEN_ENV}}`}
  });
  await writeConfigAtomically(configPath, config);
}

async function saveGoogleWorkspaceMcpConfig(configPath) {
  const config = await readConfig(configPath);
  const oauth = {
    clientId: `{env:${GOOGLE_MCP_CLIENT_ID_ENV}}`,
    clientSecret: `{env:${GOOGLE_MCP_CLIENT_SECRET_ENV}}`,
    callbackPort: 19876,
    redirectUri: GOOGLE_MCP_REDIRECT_URI
  };
  withMcpServer(config, 'gmail', {
    type: 'remote',
    url: 'https://gmailmcp.googleapis.com/mcp/v1',
    enabled: true,
    oauth
  });
  withMcpServer(config, 'drive', {
    type: 'remote',
    url: 'https://drivemcp.googleapis.com/mcp/v1',
    enabled: true,
    oauth
  });
  await writeConfigAtomically(configPath, config);
}

module.exports = {
  GITHUB_MCP_TOKEN_ENV,
  GOOGLE_MCP_CLIENT_ID_ENV,
  GOOGLE_MCP_CLIENT_SECRET_ENV,
  GOOGLE_MCP_REDIRECT_URI,
  normalizeGitHubMcpSettings,
  normalizeGoogleWorkspaceMcpSettings,
  saveGitHubMcpConfig,
  saveGoogleWorkspaceMcpConfig
};
