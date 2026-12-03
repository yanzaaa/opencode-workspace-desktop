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

module.exports = {prepareAuthFile, protectAuthFile};
