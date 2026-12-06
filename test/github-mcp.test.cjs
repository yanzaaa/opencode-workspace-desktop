const test = require('node:test');
const assert = require('node:assert/strict');
const {mkdtemp, readFile, rm, writeFile} = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {parse} = require('jsonc-parser');
const {GITHUB_MCP, LEGACY_GITHUB_MCP, COMPUTER_MCP, normalizeGitHubToken, updateGitHubMcp, updateComputerMcp} = require('../github-mcp.cjs');

test('validates GitHub tokens without accepting header control characters', () => {
  assert.equal(normalizeGitHubToken('  synthetic-token  '), 'synthetic-token');
  assert.throws(() => normalizeGitHubToken(''), /GitHub personal/);
  assert.throws(() => normalizeGitHubToken('bad\r\ntoken'), /GitHub personal/);
  assert.throws(() => normalizeGitHubToken('bad\u0100token'), /GitHub personal/);
});

test('computer control configuration preserves other MCP servers and rejects external changes', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'orbit-computer-config-test-'));
  const file = path.join(root, 'opencode.json');
  try {
    await writeFile(file, '{\n  // preserve\n  "mcp": {"other": {"type": "remote", "url": "https://example.test"}},\n}\n');
    await updateComputerMcp(file, true);
    let text = await readFile(file, 'utf8');
    assert.match(text, /preserve/);
    assert.deepEqual(parse(text).mcp['orbit-computer'], COMPUTER_MCP);
    assert.equal(parse(text).mcp.other.url, 'https://example.test');
    await updateComputerMcp(file, false);
    text = await readFile(file, 'utf8');
    assert.equal(parse(text).mcp['orbit-computer'], undefined);
    assert.equal(parse(text).mcp.other.url, 'https://example.test');
    await writeFile(file, '{"mcp":{"orbit-computer":{"type":"local","command":["custom"]}}}');
    await assert.rejects(updateComputerMcp(file, false), /modified outside Orbit/);
  } finally { await rm(root, {recursive: true, force: true}); }
});

test('adds and removes only the read-only GitHub MCP entry without putting a token in config', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'orbit-github-test-'));
  const file = path.join(root, 'opencode.json');
  try {
    await writeFile(file, '{\n  // preserve\n  "mcp": {"other": {"type": "remote", "url": "https://example.test"}},\n}\n');
    await updateGitHubMcp(file, true);
    const text = await readFile(file, 'utf8');
    const config = parse(text);
    assert.match(text, /preserve/);
    assert.deepEqual(config.mcp['orbit-github-readonly'], GITHUB_MCP);
    assert.equal(config.mcp.other.url, 'https://example.test');
    assert.equal(text.includes('synthetic-token'), false);
    await updateGitHubMcp(file, false);
    const after = parse(await readFile(file, 'utf8'));
    assert.equal(after.mcp['orbit-github-readonly'], undefined);
    assert.equal(after.mcp.other.url, 'https://example.test');
    await writeFile(file, JSON.stringify({mcp: {'orbit-github-readonly': LEGACY_GITHUB_MCP}}));
    await updateGitHubMcp(file, true);
    assert.deepEqual(parse(await readFile(file, 'utf8')).mcp['orbit-github-readonly'], GITHUB_MCP);
    await writeFile(file, '{"mcp":{"orbit-github-readonly":{"type":"local","command":["custom"]}}}');
    await assert.rejects(updateGitHubMcp(file, false), /modified outside Orbit/);
    await assert.rejects(updateGitHubMcp(file, true), /modified outside Orbit/);
    await writeFile(file, '{"mcp":{"servers":{}}}');
    await assert.rejects(updateGitHubMcp(file, true), /newer MCP format/);
  } finally { await rm(root, {recursive: true, force: true}); }
});

test('Playwright MCP configuration is recognized across install paths and rejects edits', async () => {
  const {playwrightMcp, isOrbitPlaywrightMcp, updatePlaywrightMcp} = require('../github-mcp.cjs');
  const root = await mkdtemp(path.join(os.tmpdir(), 'orbit-playwright-config-test-'));
  const file = path.join(root, 'opencode.json');
  const options = version => ({
    nodePath: path.join(root, `v${version}`, 'Orbit.exe'),
    cliPath: path.join(root, `v${version}`, 'node_modules', '@playwright', 'mcp', 'cli.js'),
    browser: 'chrome', profileDir: path.join(root, 'profile'), outputDir: path.join(root, 'output')
  });
  try {
    assert.throws(() => playwrightMcp({...options(1), browser: 'firefox'}), /Chrome or Edge/);
    assert.throws(() => playwrightMcp({...options(1), profileDir: 'relative'}), /absolute/);
    await writeFile(file, '{"mcp": {"other": {"type": "remote", "url": "https://example.test"}}}\n');
    await updatePlaywrightMcp(file, true, options(1));
    let config = parse(await readFile(file, 'utf8'));
    assert.deepEqual(config.mcp['orbit-playwright'], playwrightMcp(options(1)));
    assert.deepEqual(config.mcp['orbit-playwright'].environment, {ELECTRON_RUN_AS_NODE: '1'});
    await updatePlaywrightMcp(file, true, options(2));
    config = parse(await readFile(file, 'utf8'));
    assert.equal(config.mcp['orbit-playwright'].command[0], options(2).nodePath);
    assert.ok(config.mcp.other);
    const edited = {...config.mcp['orbit-playwright'], command: ['npx', '@playwright/mcp']};
    assert.equal(isOrbitPlaywrightMcp(edited), false);
    await writeFile(file, JSON.stringify({mcp: {'orbit-playwright': edited}}));
    await assert.rejects(updatePlaywrightMcp(file, false), /modified outside Orbit/);
    await writeFile(file, JSON.stringify({mcp: {'orbit-playwright': playwrightMcp(options(1))}}));
    await updatePlaywrightMcp(file, false);
    assert.equal(parse(await readFile(file, 'utf8')).mcp['orbit-playwright'], undefined);
  } finally {
    await rm(root, {recursive: true, force: true});
  }
});
