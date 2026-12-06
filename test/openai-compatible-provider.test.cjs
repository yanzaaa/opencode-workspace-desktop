const test = require('node:test');
const assert = require('node:assert/strict');
const {mkdir, mkdtemp, readFile, rm, writeFile} = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {
  normalizeOpenAICompatibleSettings,
  refreshOpenAICompatibleProviderCatalog,
  saveOpenAICompatibleProvider
} = require('../openai-compatible-provider.cjs');

test('saves an OpenAI-compatible provider while preserving existing config and credentials', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'orbit-open-llm-'));
  const configPath = path.join(root, 'config', 'opencode.json');
  const authPath = path.join(root, 'data', 'auth.json');
  await mkdir(path.dirname(configPath), {recursive: true});
  await mkdir(path.dirname(authPath), {recursive: true});
  await writeFile(configPath, JSON.stringify({
    mcp: {windows: {type: 'local', command: ['windows-mcp']}},
    provider: {anthropic: {name: 'Anthropic'}}
  }));
  await writeFile(authPath, JSON.stringify({openai: {type: 'oauth', access: 'existing-auth'}}));

  try {
    const result = await saveOpenAICompatibleProvider(configPath, authPath, {
      baseURL: 'https://llm.example.com/v1/',
      modelID: 'qwen3-coder',
      modelName: 'Qwen 3 Coder',
      apiKey: 'secret-key'
    });
    const config = JSON.parse(await readFile(configPath, 'utf8'));
    const auth = JSON.parse(await readFile(authPath, 'utf8'));

    assert.deepEqual(result, {
      providerID: 'orbit-open-llm',
      modelReference: 'orbit-open-llm/qwen3-coder'
    });
    assert.deepEqual(config.mcp, {windows: {type: 'local', command: ['windows-mcp']}});
    assert.equal(config.provider.anthropic.name, 'Anthropic');
    assert.deepEqual(config.provider['orbit-open-llm'], {
      name: 'Open LLM API',
      npm: '@ai-sdk/openai-compatible',
      options: {baseURL: 'https://llm.example.com/v1'},
      models: {'qwen3-coder': {name: 'Qwen 3 Coder'}}
    });
    assert.deepEqual(auth, {
      openai: {type: 'oauth', access: 'existing-auth'},
      'orbit-open-llm': {type: 'api', key: 'secret-key'}
    });
    assert.equal(JSON.stringify(config).includes('secret-key'), false);
  } finally {
    await rm(root, {recursive: true, force: true});
  }
});

test('accepts localhost HTTP only and rejects unsafe endpoint or model values', () => {
  assert.equal(normalizeOpenAICompatibleSettings({
    baseURL: 'http://127.0.0.1:8080/v1',
    modelID: 'local/model',
    apiKey: 'key'
  }).baseURL, 'http://127.0.0.1:8080/v1');

  for (const baseURL of [
    'http://llm.example.com/v1',
    'https://user:password@llm.example.com/v1',
    'https://llm.example.com/v1?token=secret'
  ]) {
    assert.throws(() => normalizeOpenAICompatibleSettings({
      baseURL,
      modelID: 'model',
      apiKey: 'key'
    }), /valid HTTPS API base URL/);
  }
  assert.throws(() => normalizeOpenAICompatibleSettings({
    baseURL: 'https://llm.example.com/v1',
    modelID: '__proto__',
    apiKey: 'key'
  }), /valid model ID/);
});

test('does not overwrite malformed OpenCode config', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'orbit-open-llm-'));
  const configPath = path.join(root, 'opencode.json');
  const authPath = path.join(root, 'auth.json');
  await writeFile(configPath, '{invalid');
  try {
    await assert.rejects(saveOpenAICompatibleProvider(configPath, authPath, {
      baseURL: 'https://llm.example.com/v1',
      modelID: 'model',
      apiKey: 'key'
    }), /not valid JSON/);
    assert.equal(await readFile(configPath, 'utf8'), '{invalid');
    await assert.rejects(readFile(authPath), {code: 'ENOENT'});
  } finally {
    await rm(root, {recursive: true, force: true});
  }
});

test('discovers and merges Open LLM models without storing the API key in config', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'orbit-open-llm-catalog-'));
  const configPath = path.join(root, 'config', 'opencode.json');
  const authPath = path.join(root, 'data', 'auth.json');
  await mkdir(path.dirname(configPath), {recursive: true});
  await mkdir(path.dirname(authPath), {recursive: true});
  await writeFile(configPath, JSON.stringify({
    provider: {
      'orbit-open-llm': {
        name: 'Open LLM API',
        options: {baseURL: 'https://llm.example.com/v1'},
        models: {auto: {name: 'Automatic'}}
      }
    }
  }));
  await writeFile(authPath, JSON.stringify({
    'orbit-open-llm': {type: 'api', key: 'secret-key'}
  }));

  try {
    let requestURL;
    let authorization;
    const result = await refreshOpenAICompatibleProviderCatalog(
      configPath,
      authPath,
      async (url, options) => {
        requestURL = url;
        authorization = options.headers.Authorization;
        return new Response(JSON.stringify({data: [
          {id: 'auto', name: 'Router'},
          {id: 'vendor/model-a', name: 'Model A'},
          {id: '__proto__', name: 'Unsafe'}
        ]}));
      }
    );
    const config = JSON.parse(await readFile(configPath, 'utf8'));

    assert.equal(requestURL, 'https://llm.example.com/v1/models');
    assert.equal(authorization, 'Bearer secret-key');
    assert.deepEqual(result, {modelCount: 2, warning: ''});
    assert.equal(config.provider['orbit-open-llm'].models.auto.name, 'Automatic');
    assert.equal(config.provider['orbit-open-llm'].models['vendor/model-a'].name, 'Model A');
    assert.equal(JSON.stringify(config).includes('secret-key'), false);
  } finally {
    await rm(root, {recursive: true, force: true});
  }
});

test('reports model discovery failures while retaining the configured model', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'orbit-open-llm-catalog-'));
  const configPath = path.join(root, 'opencode.json');
  const authPath = path.join(root, 'auth.json');
  await writeFile(configPath, JSON.stringify({
    provider: {
      'orbit-open-llm': {
        options: {baseURL: 'https://llm.example.com/v1'},
        models: {auto: {name: 'Automatic'}}
      }
    }
  }));
  await writeFile(authPath, JSON.stringify({
    'orbit-open-llm': {type: 'api', key: 'secret-key'}
  }));

  try {
    const result = await refreshOpenAICompatibleProviderCatalog(
      configPath,
      authPath,
      async () => new Response('unavailable', {status: 503})
    );
    const config = JSON.parse(await readFile(configPath, 'utf8'));
    assert.equal(result.warning.includes('HTTP 503'), true);
    assert.deepEqual(config.provider['orbit-open-llm'].models, {auto: {name: 'Automatic'}});
  } finally {
    await rm(root, {recursive: true, force: true});
  }
});
