const test = require('node:test');
const assert = require('node:assert/strict');
const {mkdtemp, mkdir, readFile, rm, writeFile} = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {prepareAuthFile, protectAuthFile} = require('../credential-vault.cjs');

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
