const yauzl = require('yauzl');
const {stat} = require('node:fs/promises');
const {TextDecoder} = require('node:util');

const MAX_FILE = 1024 * 1024;
const MAX_TOTAL = 5 * 1024 * 1024;

async function readTextArchive(filename, {maxArchive, maxFile, maxTotal, maxFiles, matches, label}) {
  const size = (await stat(filename)).size;
  if (size > maxArchive) throw new Error(`${label} ZIP must be ${maxArchive / 1024 / 1024} MB or smaller.`);
  return new Promise((resolve, reject) => {
    yauzl.open(filename, {lazyEntries: true, decodeStrings: true, strictFileNames: true}, (error, zip) => {
      if (error) return reject(new Error(`Could not open the ${label.toLowerCase()} ZIP archive.`));
      const files = [];
      const names = new Set();
      let total = 0;
      let count = 0;
      let settled = false;
      const fail = err => {
        if (settled) return;
        settled = true;
        zip.close();
        reject(err);
      };
      zip.on('error', () => fail(new Error(`${label} archive is invalid or damaged.`)));
      zip.on('entry', entry => {
        count++;
        const name = entry.fileName;
        const unsafe = !name || name.length > 500 || /[\\\x00-\x1f]/.test(name) ||
          name.startsWith('/') || /^[A-Za-z]:/.test(name) ||
          name.split('/').some(part => part === '..' || part === '.');
        const mode = entry.externalFileAttributes >>> 16;
        if (count > 500 || unsafe || (mode & 0xf000) === 0xa000 || (entry.generalPurposeBitFlag & 1)) {
          return fail(new Error(`${label} archive contains unsafe or unsupported entries.`));
        }
        if (name.endsWith('/') || !matches(name)) return zip.readEntry();
        if (names.has(name) || files.length >= maxFiles) {
          return fail(new Error(`${label} archive contains duplicate or too many supported files.`));
        }
        if (entry.uncompressedSize > maxFile || total + entry.uncompressedSize > maxTotal) {
          return fail(new Error(`${label} archive exceeds the ${maxTotal / 1024 / 1024} MB uncompressed limit.`));
        }
        names.add(name);
        total += entry.uncompressedSize;
        zip.openReadStream(entry, (err, stream) => {
          if (err) return fail(new Error(`A ${label.toLowerCase()} document could not be read.`));
          const chunks = [];
          let length = 0;
          stream.on('error', () => fail(new Error(`A ${label.toLowerCase()} document could not be read.`)));
          stream.on('data', chunk => {
            length += chunk.length;
            if (length > maxFile || length > entry.uncompressedSize) {
              stream.destroy();
              return fail(new Error(`A ${label.toLowerCase()} document exceeds its size limit.`));
            }
            chunks.push(chunk);
          });
          stream.on('end', () => {
            if (settled) return;
            try {
              const text = new TextDecoder('utf-8', {fatal: true}).decode(Buffer.concat(chunks));
              files.push({name, text});
              zip.readEntry();
            } catch {
              fail(new Error(`${label} documents must be valid UTF-8 text.`));
            }
          });
        });
      });
      zip.on('end', () => {
        if (settled) return;
        settled = true;
        if (!files.length) return reject(new Error(`${label} archive contains no supported documents.`));
        resolve(files);
      });
      zip.readEntry();
    });
  });
}

function readMemoryArchive(filename) {
  return readTextArchive(filename, {
    maxArchive: 20 * 1024 * 1024, maxFile: MAX_FILE, maxTotal: MAX_TOTAL,
    maxFiles: 200, matches: name => /\.md$/i.test(name), label: 'Memory'
  });
}

async function readConversationArchive(filename) {
  const files = await readTextArchive(filename, {
    maxArchive: 100 * 1024 * 1024, maxFile: 128 * 1024 * 1024, maxTotal: 128 * 1024 * 1024,
    maxFiles: 1, matches: name => /(?:^|\/)conversations\.json$/i.test(name), label: 'Conversation'
  });
  return files[0].text;
}

module.exports = {readMemoryArchive, readConversationArchive};
