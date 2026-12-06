const {readFile, mkdir, rename, rm, writeFile} = require('node:fs/promises');
const path = require('node:path');
const {parse, modify, applyEdits} = require('jsonc-parser');

const ID = 'orbit-github-readonly';
const LEGACY_GITHUB_MCP = {
  type: 'remote',
  url: 'https://api.githubcopilot.com/mcp/readonly',
  enabled: true,
  oauth: false,
  headers: {Authorization: 'Bearer {env:ORBIT_GITHUB_TOKEN}'}
};
const GITHUB_MCP = {
  type: 'remote',
  url: '{env:ORBIT_GITHUB_MCP_URL}',
  enabled: true,
  oauth: false
};
const COMPUTER_ID = 'orbit-computer';
const COMPUTER_MCP = {
  type: 'remote',
  url: '{env:ORBIT_COMPUTER_MCP_URL}',
  enabled: true,
  oauth: false
};

async function updateMcp(filename, enabled, id, desired, allowed, label) {
  let source;
  try { source = await readFile(filename, 'utf8'); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    if (!enabled) return;
    source = '{}\n';
  }
  const errors = [];
  const config = parse(source, errors, {allowTrailingComma: true});
  if (errors.length || !config || typeof config !== 'object' || Array.isArray(config) ||
      (config.mcp !== undefined && (!config.mcp || typeof config.mcp !== 'object' || Array.isArray(config.mcp)))) {
    throw new Error(`OpenCode configuration is invalid. Fix it before changing the ${label} connection.`);
  }
  if (config.mcp?.servers !== undefined) {
    throw new Error(`This configuration uses a newer MCP format. Configure ${label} in OpenCode instead.`);
  }
  const existing = config.mcp?.[id];
  if (existing !== undefined && !allowed.some(value => JSON.stringify(existing) === JSON.stringify(value))) {
    throw new Error(`The Orbit ${label} connection was modified outside Orbit; manage it in OpenCode instead.`);
  }
  if (!enabled && existing === undefined) return;
  const result = applyEdits(source, modify(source, ['mcp', id], enabled ? desired : undefined, {
    formattingOptions: {insertSpaces: true, tabSize: 2}
  }));
  await mkdir(path.dirname(filename), {recursive: true});
  const temporary = `${filename}.${process.pid}.tmp`;
  try {
    await writeFile(temporary, result, {encoding: 'utf8', mode: 0o600});
    await rename(temporary, filename);
  } catch (error) {
    await rm(temporary, {force: true});
    throw error;
  }
}

async function updateGitHubMcp(filename, enabled) {
  return updateMcp(filename, enabled, ID, GITHUB_MCP, [GITHUB_MCP, LEGACY_GITHUB_MCP], 'GitHub');
}

async function updateComputerMcp(filename, enabled) {
  return updateMcp(filename, enabled, COMPUTER_ID, COMPUTER_MCP, [COMPUTER_MCP], 'computer control');
}

function normalizeGitHubToken(token) {
  if (typeof token !== 'string' || !token.trim() || token.length > 16384 ||
      /[^\x21-\x7e]/.test(token.trim())) {
    throw new Error('Enter a valid GitHub personal access token.');
  }
  return token.trim();
}

module.exports = {GITHUB_MCP, LEGACY_GITHUB_MCP, COMPUTER_MCP, normalizeGitHubToken, updateGitHubMcp, updateComputerMcp};
