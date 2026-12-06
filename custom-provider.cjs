const {readFile, mkdir, rename, rm, writeFile} = require('node:fs/promises');
const path = require('node:path');
const {parse, modify, applyEdits} = require('jsonc-parser');

function normalizeCustomProvider(input) {
  if (!input || typeof input.url !== 'string' || typeof input.models !== 'string') {
    throw new Error('Enter the provider endpoint and model IDs.');
  }
  let url;
  try { url = new URL(input.url.trim()); } catch { throw new Error('Enter a valid provider endpoint URL.'); }
  if (url.username || url.password || url.search || url.hash ||
      !(url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) {
    throw new Error('Use an HTTPS endpoint without credentials or query parameters, or a local HTTP endpoint.');
  }
  const models = [...new Set(input.models.split(/[\n,]/).map(value => value.trim()).filter(Boolean))];
  if (!models.length || models.length > 100 || models.some(id => id.length > 200 || /[\x00-\x1f]/.test(id) || ['__proto__', 'constructor', 'prototype'].includes(id))) {
    throw new Error('Enter 1–100 valid model IDs, separated by commas or new lines.');
  }
  return {url: url.toString().replace(/\/$/, ''), models};
}

function customProviderKey(input) {
  const {url} = normalizeCustomProvider(input);
  if (typeof input.key !== 'string' || input.key.length > 16384) {
    throw new Error('Enter a valid provider API key.');
  }
  const key = input.key.trim();
  if (key) return key;
  if (['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname)) return 'local';
  throw new Error('Enter the provider API key for this remote endpoint.');
}

async function saveCustomProvider(configPath, input) {
  const {url, models} = normalizeCustomProvider(input);
  let source;
  try { source = await readFile(configPath, 'utf8'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; source = '{}\n'; }
  const errors = [];
  const config = parse(source, errors, {allowTrailingComma: true});
  if (errors.length || !config || typeof config !== 'object' || Array.isArray(config)) {
    throw new Error('OpenCode configuration is invalid. Fix it in the configuration folder before adding a provider.');
  }
  if (config.providers !== undefined) {
    throw new Error('This OpenCode configuration uses the newer provider format. Add the custom provider through OpenCode settings instead.');
  }
  const value = {
    npm: '@ai-sdk/openai-compatible',
    name: 'Open LLM (custom)',
    options: {baseURL: url},
    models: Object.fromEntries(models.map(id => [id, {name: id}]))
  };
  const result = applyEdits(source, modify(source, ['provider', 'orbit-open-llm'], value, {
    formattingOptions: {insertSpaces: true, tabSize: 2}
  }));
  await mkdir(path.dirname(configPath), {recursive: true});
  const temporary = `${configPath}.${process.pid}.tmp`;
  try {
    await writeFile(temporary, result, {encoding: 'utf8', mode: 0o600});
    await rename(temporary, configPath);
  } catch (error) {
    await rm(temporary, {force: true});
    throw error;
  }
}

async function updateOrbitAccountProvider(configPath, models) {
  let source;
  try { source = await readFile(configPath, 'utf8'); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    if (!models) return;
    source = '{}\n';
  }
  const errors = [];
  const config = parse(source, errors, {allowTrailingComma: true});
  if (errors.length || !config || typeof config !== 'object' || Array.isArray(config) ||
      config.providers !== undefined ||
      (config.provider !== undefined && (!config.provider || typeof config.provider !== 'object' ||
        Array.isArray(config.provider)))) {
    throw new Error('OpenCode provider configuration is incompatible. Manage it in OpenCode instead.');
  }
  const existing = config.provider?.['orbit-account'];
  const isOwned = existing && existing.npm === '@ai-sdk/openai-compatible' &&
    existing.name === 'Orbit account' && existing.options?.baseURL === '{env:ORBIT_ACCOUNT_PROXY_URL}' &&
    Object.keys(existing).every(key => ['npm', 'name', 'options', 'models'].includes(key)) &&
    Object.keys(existing.options).length === 1;
  if (existing !== undefined && !isOwned) throw new Error('The Orbit account provider was modified outside Orbit.');
  if (!models && !existing) return;
  const value = models ? {
    npm: '@ai-sdk/openai-compatible', name: 'Orbit account',
    options: {baseURL: '{env:ORBIT_ACCOUNT_PROXY_URL}'},
    models: Object.fromEntries(models.map(id => [id, {name: id}]))
  } : undefined;
  const result = applyEdits(source, modify(source, ['provider', 'orbit-account'], value, {
    formattingOptions: {insertSpaces: true, tabSize: 2}
  }));
  await mkdir(path.dirname(configPath), {recursive: true});
  const temporary = `${configPath}.${process.pid}.tmp`;
  try {
    await writeFile(temporary, result, {encoding: 'utf8', mode: 0o600});
    await rename(temporary, configPath);
  } catch (error) {
    await rm(temporary, {force: true});
    throw error;
  }
}

module.exports = {customProviderKey, normalizeCustomProvider, saveCustomProvider, updateOrbitAccountProvider};
