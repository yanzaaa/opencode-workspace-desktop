const {randomUUID} = require('node:crypto');
const {mkdir, readFile, rename, rm, writeFile} = require('node:fs/promises');
const path = require('node:path');

const PROVIDER_ID = 'bedrock-runtime';
const PROVIDER_PACKAGE = '@ai-sdk/openai-compatible';
const MODEL_ID = 'global.amazon.ergo-1.0';
const API_KEY_REFERENCE = '{env:AWS_BEARER_TOKEN_BEDROCK}';

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

async function ensureBedrockErgoProvider(configPath, region = 'us-east-1') {
  if (typeof region !== 'string' || !/^[A-Za-z0-9-]{2,64}$/.test(region)) {
    throw new Error('The Amazon Bedrock region is invalid.');
  }

  let config;
  try {
    config = JSON.parse(await readFile(configPath, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') {
      config = {};
    } else if (error instanceof SyntaxError) {
      throw new Error('The OpenCode settings file is not valid JSON. Fix it before connecting Bedrock.');
    } else {
      throw error;
    }
  }
  if (!isRecord(config)) throw new Error('The OpenCode settings file must contain a JSON object.');

  const providers = config.provider === undefined ? {} : config.provider;
  if (!isRecord(providers)) throw new Error('The OpenCode provider settings have an invalid format.');
  const current = providers[PROVIDER_ID] === undefined ? {} : providers[PROVIDER_ID];
  if (!isRecord(current)) throw new Error('The saved Bedrock runtime provider settings have an invalid format.');
  const options = current.options === undefined ? {} : current.options;
  const models = current.models === undefined ? {} : current.models;
  if (!isRecord(options) || !isRecord(models)) {
    throw new Error('The saved Bedrock runtime options or models have an invalid format.');
  }
  const currentModel = models[MODEL_ID] === undefined ? {} : models[MODEL_ID];
  if (!isRecord(currentModel)) throw new Error('The saved Ergo model settings have an invalid format.');
  const currentLimit = currentModel.limit === undefined ? {} : currentModel.limit;
  const currentModelOptions = currentModel.options === undefined ? {} : currentModel.options;
  if (!isRecord(currentLimit) || !isRecord(currentModelOptions)) {
    throw new Error('The saved Ergo model limits or options have an invalid format.');
  }

  config.provider = {
    ...providers,
    [PROVIDER_ID]: {
      ...current,
      name: 'Amazon Bedrock',
      npm: PROVIDER_PACKAGE,
      options: {
        ...options,
        baseURL: `https://bedrock-runtime.${region}.amazonaws.com/openai/v1`,
        apiKey: API_KEY_REFERENCE
      },
      models: {
        ...models,
        [MODEL_ID]: {
          ...currentModel,
          name: 'Ergo 1.0 (Global)',
          limit: {...currentLimit, context: 1048568, output: 8192},
          options: {...currentModelOptions, reasoningEffort: 'medium'}
        }
      }
    }
  };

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

module.exports = {ensureBedrockErgoProvider};
