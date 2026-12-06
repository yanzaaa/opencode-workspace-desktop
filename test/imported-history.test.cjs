const test = require('node:test');
const assert = require('node:assert/strict');
const {mkdtemp, readFile, readdir, rm, writeFile} = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {importConversations, listImportedHistory} = require('../imported-history.cjs');
const {parseConversationExport} = require('../conversation-import.cjs');

test('reimports Claude history without duplicating legacy chats and preserves empty entries', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'orbit-history-test-'));
  try {
    const id = '12345678-1234-1234-1234-123456789abc';
    const legacy = {id, title: 'Earlier', createdAt: '2024-01-01T00:00:00Z',
      importedAt: '2024-02-01T00:00:00Z', messages: [{id: 'm1', type: 'user', text: 'Hello'}]};
    await writeFile(path.join(directory, `${id}.json`), JSON.stringify(legacy));
    const conversations = parseConversationExport(JSON.stringify([
      {uuid: 'old', name: 'Earlier', created_at: legacy.createdAt, updated_at: '2025-02-01T00:00:00Z',
        chat_messages: [{uuid: 'm1', sender: 'human', text: 'Hello'}]},
      {uuid: 'empty', name: 'Unavailable', created_at: '2025-01-01T00:00:00Z',
        updated_at: '2025-03-01T00:00:00Z', chat_messages: [{sender: 'human', text: ''}]}
    ]));
    await importConversations(directory, conversations, 'conversations.zip');
    const summaries = await importConversations(directory, conversations, 'conversations.zip');
    assert.equal(summaries.length, 2);
    assert.deepEqual(summaries.map(item => item.title), ['Unavailable', 'Earlier']);
    assert.equal(summaries[0].messageCount, 0);
    assert.equal(summaries[0].originalMessageCount, 1);
    assert.equal(summaries[1].id, id);
    assert.equal(summaries[1].updatedAt, Date.parse('2025-02-01T00:00:00Z'));
    assert.equal((await readdir(directory)).length, 2);
    assert.equal(JSON.parse(await readFile(path.join(directory, `${id}.json`), 'utf8')).messages[0].text, 'Hello');
  } finally { await rm(directory, {recursive: true, force: true}); }
});

test('refuses to replace changed imported messages', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'orbit-history-test-'));
  try {
    const original = {title: 'Chat', sourceId: 'claude:1', messages: [{id: 'm', type: 'user', text: 'original'}]};
    await importConversations(directory, [original], 'a.zip');
    await assert.rejects(importConversations(directory, [{
      ...original, messages: [{id: 'm', type: 'user', text: 'changed'}]
    }], 'a.zip'), /saved messages were not replaced/);
    const [summary] = await listImportedHistory(directory);
    const saved = JSON.parse(await readFile(path.join(directory, `${summary.id}.json`), 'utf8'));
    assert.equal(saved.messages[0].text, 'original');
  } finally { await rm(directory, {recursive: true, force: true}); }
});

test('matches an older Claude import by source ID even when its title changes', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'orbit-history-test-'));
  try {
    const id = '12345678-1234-1234-1234-123456789abc';
    const legacy = {id, sourceID: 'chat-1', title: 'Old title', createdAt: '2024-01-01',
      messages: [{id: 'm1', type: 'user', text: 'Hello'}]};
    await writeFile(path.join(directory, `${id}.json`), JSON.stringify(legacy));
    const incoming = [{title: 'New title', sourceId: 'claude:chat-1',
      messages: [...legacy.messages, {id: 'm2', type: 'assistant', text: 'Hi'}]}];
    const summaries = await importConversations(directory, incoming, 'new.json');
    assert.equal(summaries.length, 1);
    assert.equal(summaries[0].id, id);
    assert.equal(summaries[0].messageCount, 2);
  } finally { await rm(directory, {recursive: true, force: true}); }
});

test('sorts existing imports by message date when export update dates are unavailable', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'orbit-history-test-'));
  try {
    await importConversations(directory, [
      {title: 'Older', createdAt: '2024-01-01', messages: [{id: 'a', time: 1704067200}]},
      {title: 'Newer', createdAt: '2023-01-01', messages: [{id: 'b', time: '2025-01-01T00:00:00Z'}]},
      {title: 'Unknown', messages: []}
    ], 'test.json');
    assert.deepEqual((await listImportedHistory(directory)).map(item => item.title), ['Newer', 'Older', 'Unknown']);
  } finally { await rm(directory, {recursive: true, force: true}); }
});

test('preserves generic import deduplication and orders by message activity', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'orbit-history-test-'));
  try {
    const conversations = [
      {title: 'Latest message', sourceID: 'generic-1', updatedAt: '2024-01-01',
        messages: [{id: 'm1', type: 'user', text: 'Hello', time: '2025-02-01'}]},
      {title: 'Older message', sourceID: 'generic-2', updatedAt: '2025-03-01',
        messages: [{id: 'm2', type: 'user', text: 'Earlier', time: '2025-01-01'}]}
    ];
    await importConversations(directory, conversations, 'test.json');
    const summaries = await importConversations(directory, conversations, 'test.json');
    assert.deepEqual(summaries.map(item => item.title), ['Latest message', 'Older message']);
    assert.equal((await readdir(directory)).length, 2);
  } finally { await rm(directory, {recursive: true, force: true}); }
});
