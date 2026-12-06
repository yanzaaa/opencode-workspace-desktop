const test = require('node:test');
const assert = require('node:assert/strict');
const {mkdtemp, mkdir, readFile, rm, writeFile} = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {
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
} = require('../credential-vault.cjs');

function fakeSafeStorage() {
  return {
    isEncryptionAvailable: () => true,
    encryptString: value => Buffer.from(`encrypted:${value}`, 'utf8'),
    decryptString: value => value.toString('utf8').replace(/^encrypted:/, '')
  };
}

test('protects provider auth at rest and restores it for OpenCode', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'opencode-vault-'));
  const authPath = path.join(root, 'data', 'opencode', 'auth.json');
  const vaultPath = path.join(root, 'credentials', 'opencode-auth.dpapi');
  const safeStorage = fakeSafeStorage();
  try {
    await mkdir(path.dirname(authPath), {recursive: true});
    await writeFile(authPath, '{"provider":"credential"}', 'utf8');

    await protectAuthFile(authPath, vaultPath, safeStorage);
    assert.equal(await readFile(vaultPath, 'utf8'), 'encrypted:{"provider":"credential"}');
    await assert.rejects(readFile(authPath), {code: 'ENOENT'});

    await prepareAuthFile(authPath, vaultPath, safeStorage);
    assert.equal(await readFile(authPath, 'utf8'), '{"provider":"credential"}');
  } finally {
    await rm(root, {recursive: true, force: true});
  }
});

test('fails closed when Windows credential encryption is unavailable', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'opencode-vault-'));
  try {
    await assert.rejects(
      prepareAuthFile(path.join(root, 'auth.json'), path.join(root, 'vault'), {
        isEncryptionAvailable: () => false
      }),
      /credential encryption is unavailable/
    );
  } finally {
    await rm(root, {recursive: true, force: true});
  }
});

test('stores provider API keys without replacing credentials for other providers', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'opencode-vault-'));
  const authPath = path.join(root, 'data', 'opencode', 'auth.json');
  try {
    await mkdir(path.dirname(authPath), {recursive: true});
    await writeFile(authPath, JSON.stringify({
      openai: {type: 'oauth', access: 'existing-token'},
      anthropic: {type: 'api', key: 'older-key'}
    }));

    await saveProviderApiKey(authPath, 'anthropic', 'replacement-key');

    assert.deepEqual(JSON.parse(await readFile(authPath, 'utf8')), {
      openai: {type: 'oauth', access: 'existing-token'},
      anthropic: {type: 'api', key: 'replacement-key'}
    });
    await assert.rejects(saveProviderApiKey(authPath, '../invalid', 'key'), /valid provider/);
    await assert.rejects(saveProviderApiKey(authPath, 'openai', '  '), /Enter an API key/);
  } finally {
    await rm(root, {recursive: true, force: true});
  }
});

test('lists configured provider IDs without exposing their credentials', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'opencode-vault-'));
  const authPath = path.join(root, 'auth.json');
  try {
    await writeFile(authPath, JSON.stringify({
      anthropic: {type: 'api', key: 'secret-value'},
      openai: {type: 'oauth', access: 'oauth-secret'}
    }));

    assert.deepEqual(await listProviderCredentialIDs(authPath), ['anthropic', 'openai']);
    assert.deepEqual(await listProviderCredentialIDs(path.join(root, 'missing.json')), []);
    await writeFile(authPath, 'not json');
    await assert.rejects(listProviderCredentialIDs(authPath), /not valid JSON/);
  } finally {
    await rm(root, {recursive: true, force: true});
  }
});

test('reads an API provider key for secure runtime environment injection', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'opencode-vault-'));
  const authPath = path.join(root, 'auth.json');
  try {
    await writeFile(authPath, JSON.stringify({
      'amazon-bedrock': {type: 'api', key: 'bedrock-bearer-token'},
      openai: {type: 'oauth', access: 'oauth-secret'}
    }));

    assert.equal(await getProviderApiKey(authPath, 'amazon-bedrock'), 'bedrock-bearer-token');
    assert.equal(await getProviderApiKey(authPath, 'openai'), null);
    assert.equal(await getProviderApiKey(path.join(root, 'missing.json'), 'amazon-bedrock'), null);
  } finally {
    await rm(root, {recursive: true, force: true});
  }
});

test('reads only a saved Bedrock API key for the runtime bearer token', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'opencode-vault-'));
  const authPath = path.join(root, 'auth.json');
  try {
    assert.equal(await readBedrockBearerToken(authPath), undefined);
    await writeFile(authPath, JSON.stringify({
      'amazon-bedrock': {type: 'api', key: 'dummy-token'},
      openai: {type: 'api', key: 'different-token'}
    }));
    assert.equal(await readBedrockBearerToken(authPath), 'dummy-token');
    await writeFile(authPath, JSON.stringify({'amazon-bedrock': {type: 'oauth', access: 'dummy'}}));
    assert.equal(await readBedrockBearerToken(authPath), undefined);
    await writeFile(authPath, '{invalid');
    await assert.rejects(readBedrockBearerToken(authPath), /not valid JSON/);
  } finally {
    await rm(root, {recursive: true, force: true});
  }
});

test('removes only the Bedrock API key while preserving other credentials', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'opencode-vault-'));
  const authPath = path.join(root, 'auth.json');
  try {
    await removeProviderApiKey(authPath, 'amazon-bedrock');
    await writeFile(authPath, JSON.stringify({
      'amazon-bedrock': {type: 'api', key: 'dummy-token'},
      openai: {type: 'oauth', access: 'other-token'}
    }));
    await removeProviderApiKey(authPath, 'amazon-bedrock');
    assert.deepEqual(JSON.parse(await readFile(authPath, 'utf8')), {
      openai: {type: 'oauth', access: 'other-token'}
    });
    await writeFile(authPath, JSON.stringify({'amazon-bedrock': {type: 'oauth', access: 'other-token'}}));
    await removeProviderApiKey(authPath, 'amazon-bedrock');
    assert.deepEqual(JSON.parse(await readFile(authPath, 'utf8')), {
      'amazon-bedrock': {type: 'oauth', access: 'other-token'}
    });
    await writeFile(authPath, '{invalid');
    await assert.rejects(removeProviderApiKey(authPath, 'amazon-bedrock'), /could not be read/);
  } finally {
    await rm(root, {recursive: true, force: true});
  }
});

test('encrypts Bedrock settings and supports clearing them', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'opencode-vault-'));
  const vaultPath = path.join(root, 'credentials', 'bedrock.dpapi');
  const safeStorage = fakeSafeStorage();
  const settings = {accessKeyId: 'example-id', secretAccessKey: 'example-secret', region: 'us-west-2'};
  try {
    await writeEncryptedJson(vaultPath, settings, safeStorage);
    assert.equal((await readFile(vaultPath, 'utf8')).startsWith('encrypted:'), true);
    assert.deepEqual(await readEncryptedJson(vaultPath, safeStorage), settings);
    await clearEncryptedJson(vaultPath);
    assert.equal(await readEncryptedJson(vaultPath, safeStorage), null);
  } finally {
    await rm(root, {recursive: true, force: true});
  }
});

test('validates Bedrock credential pairs and supports either keys or a profile', () => {
  assert.deepEqual(normalizeBedrockCredentials({
    accessKeyId: 'example-id',
    secretAccessKey: 'example-secret',
    sessionToken: 'example-session',
    region: 'us-west-2'
  }), {
    AWS_REGION: 'us-west-2',
    AWS_DEFAULT_REGION: 'us-west-2',
    AWS_ACCESS_KEY_ID: 'example-id',
    AWS_SECRET_ACCESS_KEY: 'example-secret',
    AWS_SESSION_TOKEN: 'example-session'
  });
  assert.deepEqual(normalizeBedrockCredentials({
    profile: 'work',
    region: 'us-east-1'
  }), {
    AWS_REGION: 'us-east-1',
    AWS_DEFAULT_REGION: 'us-east-1',
    AWS_PROFILE: 'work'
  });
  assert.deepEqual(normalizeBedrockCredentials({region: 'us-west-2'}), {
    AWS_REGION: 'us-west-2',
    AWS_DEFAULT_REGION: 'us-west-2'
  });
  assert.throws(() => normalizeBedrockCredentials({
    accessKeyId: 'example-id',
    secretAccessKey: ''
  }), /both the AWS access key ID and secret access key/);
  assert.throws(() => normalizeBedrockCredentials({
    profile: 'work',
    accessKeyId: 'example-id',
    secretAccessKey: 'example-secret'
  }), /either a named AWS profile or access keys/);
});
