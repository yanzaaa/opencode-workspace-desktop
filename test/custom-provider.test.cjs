const test = require('node:test');
const assert = require('node:assert/strict');
const {mkdtemp, readFile, rm, writeFile} = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {parse} = require('jsonc-parser');
const {customProviderKey, normalizeCustomProvider, saveCustomProvider, updateOrbitAccountProvider} = require('../custom-provider.cjs');

test('validates endpoint and model identifiers before configuring a custom provider', () => {
  assert.deepEqual(normalizeCustomProvider({url: 'https://example.test/v1/', models: 'first, second, first'}), {
    url: 'https://example.test/v1', models: ['first', 'second']
  });
  assert.throws(() => normalizeCustomProvider({url: 'http://example.test', models: 'a'}), /HTTPS/);
  assert.throws(() => normalizeCustomProvider({url: 'https://user:pass@example.test', models: 'a'}), /HTTPS/);
  assert.throws(() => normalizeCustomProvider({url: 'https://example.test', models: '__proto__'}), /valid model/);
});

test('allows an empty API key only for a local OpenLLM server', () => {
  assert.equal(customProviderKey({url: 'http://localhost:3000/v1', models: 'model', key: ''}), 'local');
  assert.equal(customProviderKey({url: 'http://127.0.0.1:3000/v1', models: 'model', key: 'secret'}), 'secret');
  assert.throws(() => customProviderKey({url: 'https://example.test/v1', models: 'model', key: ''}), /remote endpoint/);
});

test('preserves existing JSONC while adding a provider without embedding credentials', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'orbit-provider-'));
  const filename = path.join(root, 'opencode.json');
  try {
    await writeFile(filename, '{\n  // preserve this\n  "model": "existing/model",\n}\n');
    await saveCustomProvider(filename, {url: 'https://example.test/v1', models: 'model-a', key: 'dummy-secret'});
    const text = await readFile(filename, 'utf8');
    const config = parse(text);
    assert.match(text, /preserve this/);
    assert.equal(config.model, 'existing/model');
    assert.equal(config.provider['orbit-open-llm'].options.baseURL, 'https://example.test/v1');
    assert.equal(text.includes('dummy-secret'), false);
    await writeFile(filename, '{"providers": {}}');
    await assert.rejects(saveCustomProvider(filename, {url: 'https://example.test', models: 'a'}), /newer provider format/);
    await writeFile(filename, '{invalid');
    await assert.rejects(saveCustomProvider(filename, {url: 'https://example.test', models: 'a'}), /invalid/);
  } finally { await rm(root, {recursive: true, force: true}); }
});

test('configures and removes an account provider without overwriting other providers', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'orbit-account-provider-test-'));
  const filename = path.join(root, 'opencode.json');
  try {
    await writeFile(filename, '{\n  // keep\n  "provider": {"other": {"name": "Other"}}\n}\n');
    await updateOrbitAccountProvider(filename, ['free', 'ergo']);
    const text = await readFile(filename, 'utf8');
    const config = parse(text);
    assert.match(text, /keep/);
    assert.equal(config.provider['orbit-account'].options.baseURL, '{env:ORBIT_ACCOUNT_PROXY_URL}');
    assert.deepEqual(Object.keys(config.provider['orbit-account'].models), ['free', 'ergo']);
    assert.equal(config.provider.other.name, 'Other');
    await updateOrbitAccountProvider(filename, null);
    assert.equal(parse(await readFile(filename, 'utf8')).provider['orbit-account'], undefined);
    await writeFile(filename, '{"provider":{"orbit-account":{"name":"custom"}}}');
    await assert.rejects(updateOrbitAccountProvider(filename, ['free']), /modified outside/);
    await assert.rejects(updateOrbitAccountProvider(filename, null), /modified outside/);
  } finally { await rm(root, {recursive: true, force: true}); }
});
