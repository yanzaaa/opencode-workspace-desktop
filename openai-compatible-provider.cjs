const {randomUUID} = require('node:crypto');
const {isIP} = require('node:net');
const {mkdir, readFile, rename, rm, writeFile} = require('node:fs/promises');
const path = require('node:path');
const {saveProviderApiKey} = require('./credential-vault.cjs');

const PROVIDER_ID = 'orbit-open-llm';
const PROVIDER_PACKAGE = '@ai-sdk/openai-compatible';
const MAX_DISCOVERED_MODELS = 1000;

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeOpenAICompatibleSettings(input) {
  if (!isRecord(input)) throw new Error('Enter the Open LLM API settings.');

  const rawBaseURL = typeof input.baseURL === 'string' ? input.baseURL.trim() : '';
  if (!rawBaseURL || rawBaseURL.length > 2048) {
    throw new Error('Enter an API base URL no longer than 2,048 characters.');
  }

  let baseURL;
  try {
    const url = new URL(rawBaseURL);
    const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    const loopback = hostname === 'localhost' || hostname.endsWith('.localhost') ||
      (isIP(hostname) === 4 && hostname.startsWith('127.')) ||
      (isIP(hostname) === 6 && hostname === '::1');
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password ||
        url.search || url.hash || (url.protocol === 'http:' && !loopback)) {
      throw new Error();
    }
    baseURL = url.toString().replace(/\/+$/, '');
  } catch {
    throw new Error('Enter a valid HTTPS API base URL. HTTP is allowed only for a localhost service.');
  }

  const modelID = typeof input.modelID === 'string' ? input.modelID.trim() : '';
  if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/.test(modelID) ||
      ['__proto__', 'constructor', 'prototype'].includes(modelID)) {
    throw new Error('Enter a valid model ID using letters, numbers, dots, underscores, colons, slashes, or hyphens.');
  }

  const modelName = typeof input.modelName === 'string' && input.modelName.trim()
    ? input.modelName.trim()
    : modelID;
  if (modelName.length > 200) throw new Error('The model display name must be no longer than 200 characters.');

  const apiKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
  if (!apiKey || apiKey.length > 16384) {
    throw new Error('Enter an API key no longer than 16,384 characters.');
  }

  return {apiKey, baseURL, modelID, modelName};
}

async function readConfig(configPath) {
  try {
    const config = JSON.parse(await readFile(configPath, 'utf8'));
    if (!isRecord(config)) throw new Error('The OpenCode settings file must contain a JSON object.');
    return config;
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    if (error instanceof SyntaxError) {
      throw new Error('The OpenCode settings file is not valid JSON. Fix it before adding this provider.');
    }
    throw error;
  }
}

async function writeConfigAtomically(configPath, config) {
  await mkdir(path.dirname(configPath), {recursive: true});
  const temporaryPath = `${configPath}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporaryPath, JSON.stringify(config, null, 2), {encoding: 'utf8', mode: 0o600, flag: 'wx'});
    await rename(temporaryPath, configPath);
  } catch (error) {
    await rm(temporaryPath, {force: true});
    throw error;
  }
}

async function saveOpenAICompatibleProvider(configPath, authPath, input) {
  const settings = normalizeOpenAICompatibleSettings(input);
  const config = await readConfig(configPath);
  const providers = config.provider === undefined ? {} : config.provider;
  if (!isRecord(providers)) throw new Error('The OpenCode provider settings have an invalid format.');

  const current = providers[PROVIDER_ID] === undefined ? {} : providers[PROVIDER_ID];
  if (!isRecord(current)) throw new Error('The saved Open LLM API provider settings have an invalid format.');
  const options = current.options === undefined ? {} : current.options;
  const models = current.models === undefined ? {} : current.models;
  if (!isRecord(options) || !isRecord(models)) {
    throw new Error('The saved Open LLM API options or models have an invalid format.');
  }

  const existingModel = models[settings.modelID] === undefined ? {} : models[settings.modelID];
  if (!isRecord(existingModel)) throw new Error('The saved Open LLM API model settings have an invalid format.');

  config.provider = {
    ...providers,
    [PROVIDER_ID]: {
      ...current,
      name: 'Open LLM API',
      npm: PROVIDER_PACKAGE,
      options: {...options, baseURL: settings.baseURL},
      models: {
        ...models,
        [settings.modelID]: {...existingModel, name: settings.modelName}
      }
    }
  };

  await writeConfigAtomically(configPath, config);
  await saveProviderApiKey(authPath, PROVIDER_ID, settings.apiKey);
  return {
    providerID: PROVIDER_ID,
    modelReference: `${PROVIDER_ID}/${settings.modelID}`
  };
}

async function refreshOpenAICompatibleProviderCatalog(configPath, authPath, fetchImpl = fetch) {
  const config = await readConfig(configPath);
  const providers = config.provider === undefined ? {} : config.provider;
  if (!isRecord(providers)) throw new Error('The OpenCode provider settings have an invalid format.');
  const provider = providers[PROVIDER_ID];
  if (provider === undefined) return {modelCount: 0, warning: ''};
  if (!isRecord(provider) || !isRecord(provider.options) ||
      typeof provider.options.baseURL !== 'string') {
    throw new Error('The saved Open LLM API settings have an invalid format.');
  }

  let credentials;
  try {
    credentials = JSON.parse(await readFile(authPath, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') {
      return {modelCount: 0, warning: 'Open LLM API key is unavailable; its model list was not refreshed.'};
    }
    if (error instanceof SyntaxError) {
      throw new Error('The saved provider credential file is not valid JSON.');
    }
    throw error;
  }
  if (!isRecord(credentials)) {
    throw new Error('The saved provider credential file has an invalid format.');
  }
  const apiKey = credentials[PROVIDER_ID]?.key;
  if (typeof apiKey !== 'string' || !apiKey) {
    return {modelCount: 0, warning: 'Open LLM API key is unavailable; its model list was not refreshed.'};
  }

  let response;
  try {
    response = await fetchImpl(
      `${provider.options.baseURL.replace(/\/+$/, '')}/models`,
      {
        headers: {Authorization: `Bearer ${apiKey}`, Accept: 'application/json'},
        signal: AbortSignal.timeout(5000)
      }
    );
  } catch {
    return {
      modelCount: 0,
      warning: 'Open LLM model list could not be reached; the configured model remains available.'
    };
  }
  if (!response.ok) {
    return {
      modelCount: 0,
      warning: `Open LLM model list request failed (HTTP ${response.status}); the configured model remains available.`
    };
  }

  let payload;
  try {
    payload = await response.json();
  } catch {
    return {
      modelCount: 0,
      warning: 'Open LLM returned an invalid model list; the configured model remains available.'
    };
  }
  const rows = Array.isArray(payload?.data) ? payload.data
    : Array.isArray(payload?.models) ? payload.models : [];
  const discovered = new Map();
  for (const row of rows.slice(0, MAX_DISCOVERED_MODELS)) {
    const id = typeof row?.id === 'string' ? row.id.trim() : '';
    if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/.test(id) ||
        ['__proto__', 'constructor', 'prototype'].includes(id) || discovered.has(id)) continue;
    const name = typeof row.name === 'string' && row.name.trim()
      ? row.name.trim().slice(0, 200)
      : id;
    discovered.set(id, name);
  }
  if (!discovered.size) {
    return {
      modelCount: 0,
      warning: 'Open LLM returned no usable models; the configured model remains available.'
    };
  }

  const currentModels = provider.models === undefined ? {} : provider.models;
  if (!isRecord(currentModels)) {
    throw new Error('The saved Open LLM API model settings have an invalid format.');
  }
  const models = {...currentModels};
  for (const [id, name] of discovered) {
    const existing = isRecord(models[id]) ? models[id] : {};
    models[id] = {...existing, name: existing.name || name};
  }
  if (JSON.stringify(models) !== JSON.stringify(currentModels)) {
    config.provider = {
      ...providers,
      [PROVIDER_ID]: {...provider, models}
    };
    await writeConfigAtomically(configPath, config);
  }
  return {modelCount: discovered.size, warning: ''};
}

module.exports = {
  normalizeOpenAICompatibleSettings,
  saveOpenAICompatibleProvider,
  refreshOpenAICompatibleProviderCatalog
};
