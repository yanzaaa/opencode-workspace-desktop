const test = require('node:test');
const assert = require('node:assert/strict');
const {mkdtemp, rm, writeFile} = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {crc32} = require('node:zlib');
const {readMemoryArchive, readConversationArchive} = require('../memory-import.cjs');
const {parseConversationExport} = require('../conversation-import.cjs');

function zipFile(entries) {
  const local = [];
  const central = [];
  let offset = 0;
  for (const [filename, value] of entries) {
    const name = Buffer.from(filename);
    const data = Buffer.from(value);
    const crc = crc32(data);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0); header.writeUInt16LE(20, 4);
    header.writeUInt32LE(crc, 14); header.writeUInt32LE(data.length, 18);
    header.writeUInt32LE(data.length, 22); header.writeUInt16LE(name.length, 26);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50, 0); record.writeUInt16LE(20, 4); record.writeUInt16LE(20, 6);
    record.writeUInt32LE(crc, 16); record.writeUInt32LE(data.length, 20);
    record.writeUInt32LE(data.length, 24); record.writeUInt16LE(name.length, 28);
    record.writeUInt32LE(offset, 42);
    local.push(header, name, data); central.push(record, name);
    offset += header.length + name.length + data.length;
  }
  const centralBytes = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(centralBytes.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, centralBytes, end]);
}

test('reads nested Markdown without extracting other files', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'orbit-memory-test-'));
  try {
    const file = path.join(root, 'memory.zip');
    await writeFile(file, zipFile([['notes/a.md', 'test memory'], ['ignored.txt', 'ignored']]));
    assert.deepEqual(await readMemoryArchive(file), [{name: 'notes/a.md', text: 'test memory'}]);
  } finally { await rm(root, {recursive: true, force: true}); }
});

test('rejects traversal, duplicates and oversized documents', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'orbit-memory-test-'));
  try {
    const file = path.join(root, 'memory.zip');
    for (const entries of [
      [['../outside.md', 'no']],
      [['same.md', 'a'], ['same.md', 'b']],
      [['large.md', 'a'.repeat(1024 * 1024 + 1)]]
    ]) {
      await writeFile(file, zipFile(entries));
      await assert.rejects(readMemoryArchive(file));
    }
  } finally { await rm(root, {recursive: true, force: true}); }
});

test('reads Claude conversation JSON from a ZIP without extracting other content', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'orbit-history-test-'));
  try {
    const file = path.join(root, 'conversations.zip');
    const contents = JSON.stringify([{name: 'Example', chat_messages: [{sender: 'human', text: 'Hello'}]}]);
    await writeFile(file, zipFile([['export/conversations.json', contents], ['other.txt', 'ignored']]));
    assert.equal(parseConversationExport(await readConversationArchive(file))[0].messages[0].text, 'Hello');
    await writeFile(file, zipFile([['one/conversations.json', contents], ['two/conversations.json', contents]]));
    await assert.rejects(readConversationArchive(file), /duplicate or too many/);
    await writeFile(file, zipFile([['../conversations.json', contents]]));
    await assert.rejects(readConversationArchive(file));
    await writeFile(file, zipFile([['memories.json', '[]']]));
    await assert.rejects(readConversationArchive(file), /no supported documents/);
  } finally { await rm(root, {recursive: true, force: true}); }
});
