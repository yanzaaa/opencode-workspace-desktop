const {randomUUID} = require('node:crypto');
const {mkdir, readFile, readdir, rename, unlink, writeFile} = require('node:fs/promises');
const path = require('node:path');
const {deduplicateImportedConversations} = require('./conversation-import.cjs');

function timestamp(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const time = Math.abs(value) < 1e11 ? value * 1000 : value;
    return Math.abs(time) <= 8.64e15 ? time : null;
  }
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function lastActivity(conversation) {
  const latest = conversation.messages.reduce((result, message) => {
    const time = timestamp(message.time);
    return time !== null && (result === null || time > result) ? time : result;
  }, null);
  if (latest !== null) return latest;
  const updated = timestamp(conversation.updatedAt);
  if (updated !== null) return updated;
  return timestamp(conversation.createdAt);
}

async function readHistory(directory) {
  await mkdir(directory, {recursive: true});
  const files = (await readdir(directory)).filter(file => file.endsWith('.json'));
  return Promise.all(files.map(async file => {
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.json$/i.test(file)) {
      throw new Error('A saved imported conversation has an invalid filename.');
    }
    const conversation = JSON.parse(await readFile(path.join(directory, file), 'utf8'));
    if (conversation.id !== file.slice(0, -5) || !Array.isArray(conversation.messages)) {
      throw new Error('A saved imported conversation is invalid.');
    }
    return conversation;
  }));
}

async function listImportedHistory(directory) {
  const conversations = await readHistory(directory);
  return conversations.map(conversation => ({
    id: conversation.id,
    title: conversation.title,
    createdAt: conversation.createdAt,
    updatedAt: lastActivity(conversation),
    importedAt: conversation.importedAt,
    sourceName: conversation.sourceName,
    originalMessageCount: conversation.originalMessageCount,
    messageCount: conversation.messages.length
  })).sort((left, right) => (right.updatedAt ?? -Infinity) - (left.updatedAt ?? -Infinity));
}

function legacyKey(conversation) {
  const firstId = conversation.messages[0]?.id;
  return firstId && conversation.createdAt
    ? JSON.stringify([conversation.title, conversation.createdAt, firstId]) : null;
}

async function importConversations(directory, conversations, sourceName) {
  const existing = await readHistory(directory);
  const importedAt = new Date().toISOString();
  for (const conversation of conversations) {
    if (!conversation.sourceId && !deduplicateImportedConversations([conversation], existing).length) continue;
    const key = legacyKey(conversation);
    const matches = conversation.sourceId ? existing.filter(saved =>
      saved.sourceId === conversation.sourceId ||
      (!saved.sourceId && (
        saved.sourceID && `claude:${saved.sourceID}` === conversation.sourceId ||
        key && legacyKey(saved) === key
      ))) : [];
    if (matches.length > 1) throw new Error('Multiple saved chats match this export. This chat was not changed; earlier imports may have completed.');
    const previous = matches[0];
    if (previous) {
      const incoming = new Map(conversation.messages.map(message => [message.id, message]));
      if (incoming.size !== conversation.messages.length ||
          new Set(previous.messages.map(message => message.id)).size !== previous.messages.length ||
          previous.messages.some(message => {
        const replacement = incoming.get(message.id);
        return !replacement || replacement.type !== message.type || replacement.text !== message.text;
      })) {
        throw new Error('An imported chat differs from the saved copy. Its saved messages were not replaced; earlier imports may have completed.');
      }
    }
    const id = previous?.id || randomUUID();
    const stored = {
      ...previous,
      ...conversation,
      id,
      sourceName: String(sourceName || 'conversations.json').slice(0, 200),
      importedAt: previous?.importedAt || importedAt
    };
    const destination = path.join(directory, `${id}.json`);
    if (previous) {
      const temporary = path.join(directory, `${id}.${randomUUID()}.tmp`);
      try {
        await writeFile(temporary, JSON.stringify(stored), {encoding: 'utf8', mode: 0o600, flag: 'wx'});
        await rename(temporary, destination);
      } finally {
        await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; });
      }
      existing[existing.indexOf(previous)] = stored;
    } else {
      await writeFile(destination, JSON.stringify(stored), {encoding: 'utf8', mode: 0o600, flag: 'wx'});
      existing.push(stored);
    }
  }
  return listImportedHistory(directory);
}

module.exports = {importConversations, listImportedHistory, lastActivity};
