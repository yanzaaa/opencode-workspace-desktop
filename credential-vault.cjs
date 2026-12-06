const {access, mkdir, readFile, rename, rm, writeFile} = require('node:fs/promises');
const path = require('node:path');

async function exists(filename) {
  try {
    await access(filename);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

function requireEncryption(safeStorage) {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('Windows credential encryption is unavailable.');
  }
}

async function writeAtomically(filename, content) {
  await mkdir(path.dirname(filename), {recursive: true});
  const temporary = `${filename}.${process.pid}.tmp`;
  try {
    await writeFile(temporary, content, {mode: 0o600});
    await rename(temporary, filename);
  } catch (error) {
    await rm(temporary, {force: true});
    throw error;
  }
}

async function prepareAuthFile(authPath, vaultPath, safeStorage) {
  requireEncryption(safeStorage);
  if (await exists(authPath)) {
    const plaintext = await readFile(authPath, 'utf8');
    await writeAtomically(vaultPath, safeStorage.encryptString(plaintext));
    return;
  }

  if (await exists(vaultPath)) {
    const encrypted = await readFile(vaultPath);
    await writeAtomically(authPath, safeStorage.decryptString(encrypted));
  }
}

async function protectAuthFile(authPath, vaultPath, safeStorage) {
  requireEncryption(safeStorage);
  if (!(await exists(authPath))) return;
  const plaintext = await readFile(authPath, 'utf8');
  await writeAtomically(vaultPath, safeStorage.encryptString(plaintext));
  await rm(authPath);
}

async function listProviderCredentialIDs(authPath) {
  let credentials;
  try {
    credentials = JSON.parse(await readFile(authPath, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    if (error instanceof SyntaxError) {
      throw new Error('The saved provider credential file is not valid JSON.');
    }
    throw error;
  }
  if (!credentials || typeof credentials !== 'object' || Array.isArray(credentials)) {
    throw new Error('The saved provider credential file has an invalid format.');
  }
  return Object.keys(credentials);
}

async function getProviderApiKey(authPath, providerID) {
  let credentials;
  try {
    credentials = JSON.parse(await readFile(authPath, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    if (error instanceof SyntaxError) {
      throw new Error('The saved provider credential file is not valid JSON.');
    }
    throw error;
  }
  if (!credentials || typeof credentials !== 'object' || Array.isArray(credentials)) {
    throw new Error('The saved provider credential file has an invalid format.');
  }
  const credential = credentials[providerID];
  return credential?.type === 'api' && typeof credential.key === 'string'
    ? credential.key
    : null;
}

async function readBedrockBearerToken(authPath) {
  return await getProviderApiKey(authPath, 'amazon-bedrock') || undefined;
}

async function saveProviderApiKey(authPath, providerID, key) {
  if (typeof providerID !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(providerID) ||
      ['__proto__', 'constructor', 'prototype'].includes(providerID)) {
    throw new Error('Choose a valid provider.');
  }
  if (typeof key !== 'string' || !key.trim() || key.length > 16384) {
    throw new Error('Enter an API key no longer than 16,384 characters.');
  }

  let credentials = {};
  try {
    credentials = JSON.parse(await readFile(authPath, 'utf8'));
    if (!credentials || typeof credentials !== 'object' || Array.isArray(credentials)) {
      throw new Error('The saved provider credential file has an invalid format.');
    }
  } catch (error) {
    if (error.code !== 'ENOENT') {
      if (error instanceof SyntaxError) {
        throw new Error('The saved provider credential file is not valid JSON.');
      }
      throw error;
    }
  }

  credentials[providerID] = {type: 'api', key};
  await writeAtomically(authPath, JSON.stringify(credentials, null, 2));
}

async function removeProviderApiKey(authPath, providerID) {
  let credentials;
  try { credentials = JSON.parse(await readFile(authPath, 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT') return;
    throw new Error('The saved provider credential file could not be read.');
  }
  if (!credentials || typeof credentials !== 'object' || Array.isArray(credentials)) {
    throw new Error('The saved provider credential file has an invalid format.');
  }
  if (credentials[providerID]?.type === 'api') {
    delete credentials[providerID];
    await writeAtomically(authPath, JSON.stringify(credentials, null, 2));
  }
}

async function readEncryptedJson(filename, safeStorage) {
  requireEncryption(safeStorage);
  if (!(await exists(filename))) return null;
  try {
    return JSON.parse(safeStorage.decryptString(await readFile(filename)));
  } catch {
    throw new Error('The saved encrypted settings could not be read.');
  }
}

async function writeEncryptedJson(filename, value, safeStorage) {
  requireEncryption(safeStorage);
  await writeAtomically(filename, safeStorage.encryptString(JSON.stringify(value)));
}

async function clearEncryptedJson(filename) {
  await rm(filename, {force: true});
}

function normalizeBedrockCredentials(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Enter valid Amazon Bedrock settings.');
  }
  const fields = ['accessKeyId', 'secretAccessKey', 'sessionToken', 'region', 'profile'];
  for (const field of fields) {
    if (input[field] !== undefined && typeof input[field] !== 'string') {
      throw new Error('Amazon Bedrock settings must be text values.');
    }
  }

  const accessKeyId = input.accessKeyId?.trim() || '';
  const secretAccessKey = input.secretAccessKey || '';
  const sessionToken = input.sessionToken?.trim() || '';
  const profile = input.profile?.trim() || '';
  const region = input.region?.trim() || 'us-east-1';
  const hasAccessKey = Boolean(accessKeyId);
  const hasSecretKey = Boolean(secretAccessKey);

  if (hasAccessKey !== hasSecretKey) {
    throw new Error('Enter both the AWS access key ID and secret access key.');
  }
  if (profile && hasAccessKey) {
    throw new Error('Use either a named AWS profile or access keys, not both.');
  }
  if (sessionToken && !hasAccessKey) {
    throw new Error('An AWS session token requires access keys.');
  }
  if (accessKeyId.length > 2048 || secretAccessKey.length > 8192 ||
      sessionToken.length > 16384 || profile.length > 128 ||
      !/^[A-Za-z0-9-]{2,64}$/.test(region)) {
    throw new Error('One or more Amazon Bedrock settings are invalid or too long.');
  }

  const environment = {
    AWS_REGION: region,
    AWS_DEFAULT_REGION: region
  };
  if (hasAccessKey) {
    environment.AWS_ACCESS_KEY_ID = accessKeyId;
    environment.AWS_SECRET_ACCESS_KEY = secretAccessKey;
  }
  if (sessionToken) environment.AWS_SESSION_TOKEN = sessionToken;
  if (profile) environment.AWS_PROFILE = profile;
  return environment;
}

module.exports = {
  clearEncryptedJson,
  getProviderApiKey,
  listProviderCredentialIDs,
  normalizeBedrockCredentials,
  prepareAuthFile,
  protectAuthFile,
  readBedrockBearerToken,
  readEncryptedJson,
  removeProviderApiKey,
  saveProviderApiKey,
  writeEncryptedJson
};
