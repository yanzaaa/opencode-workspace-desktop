const test = require('node:test');
const assert = require('node:assert/strict');
const {mkdir, mkdtemp, readFile, rm, writeFile} = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {ensureBedrockErgoProvider} = require('../bedrock-runtime-provider.cjs');

test('adds the Global Ergo inference profile without replacing existing providers', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'orbit-bedrock-provider-'));
  const configPath = path.join(root, 'config', 'opencode.json');
  try {
    await mkdir(path.dirname(configPath), {recursive: true});
    await writeFile(configPath, JSON.stringify({
      provider: {
        'orbit-open-llm': {
          options: {baseURL: 'https://llm.example.com/v1'},
          models: {auto: {name: 'OPENLLM'}}
        }
      },
      mcp: {servers: {existing: {type: 'local', command: ['existing']}}}
    }));

    await ensureBedrockErgoProvider(configPath);

    const config = JSON.parse(await readFile(configPath, 'utf8'));
    const provider = config.provider['bedrock-runtime'];
    assert.equal(provider.name, 'Amazon Bedrock');
    assert.equal(provider.npm, '@ai-sdk/openai-compatible');
    assert.equal(
      provider.options.baseURL,
      'https://bedrock-runtime.us-east-1.amazonaws.com/openai/v1'
    );
    assert.equal(provider.options.apiKey, '{env:AWS_BEARER_TOKEN_BEDROCK}');
    assert.deepEqual(provider.models['global.amazon.ergo-1.0'], {
      name: 'Ergo 1.0 (Global)',
      limit: {context: 1048568, output: 8192},
      options: {reasoningEffort: 'medium'}
    });
    assert.equal(config.provider['orbit-open-llm'].models.auto.name, 'OPENLLM');
    assert.deepEqual(config.mcp.servers.existing.command, ['existing']);
  } finally {
    await rm(root, {recursive: true, force: true});
  }
});

test('uses the selected region and refreshes the managed Ergo model idempotently', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'orbit-bedrock-provider-'));
  const configPath = path.join(root, 'opencode.json');
  try {
    await ensureBedrockErgoProvider(configPath, 'us-west-2');
    await ensureBedrockErgoProvider(configPath, 'us-east-2');
    const config = JSON.parse(await readFile(configPath, 'utf8'));
    assert.equal(
      config.provider['bedrock-runtime'].options.baseURL,
      'https://bedrock-runtime.us-east-2.amazonaws.com/openai/v1'
    );
    assert.deepEqual(Object.keys(config.provider['bedrock-runtime'].models), ['global.amazon.ergo-1.0']);
  } finally {
    await rm(root, {recursive: true, force: true});
  }
});

test('rejects malformed provider config and regions', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'orbit-bedrock-provider-'));
  const configPath = path.join(root, 'opencode.json');
  try {
    await assert.rejects(ensureBedrockErgoProvider(configPath, 'bad/region'), /region is invalid/);
    await writeFile(configPath, JSON.stringify({provider: {'bedrock-runtime': []}}));
    await assert.rejects(ensureBedrockErgoProvider(configPath), /provider settings have an invalid format/);
    assert.deepEqual(JSON.parse(await readFile(configPath, 'utf8')), {
      provider: {'bedrock-runtime': []}
    });
  } finally {
    await rm(root, {recursive: true, force: true});
  }
});
