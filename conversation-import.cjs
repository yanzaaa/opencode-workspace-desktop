const {randomUUID} = require('node:crypto');

const MAX_CONVERSATION_EXPORT_BYTES = 100 * 1024 * 1024;

function assertConversationExportSize(byteLength) {
  if (!Number.isSafeInteger(byteLength) || byteLength < 0 || byteLength > MAX_CONVERSATION_EXPORT_BYTES) {
    throw new Error('Choose a JSON export no larger than 100 MB.');
  }
}

function textFromContent(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map(part => {
      if (typeof part === 'string') return part;
      if (part?.type && !['text', 'input_text', 'output_text'].includes(part.type)) return '';
      if (typeof part?.text === 'string') return part.text;
      if (typeof part?.content === 'string') return part.content;
      return '';
    }).filter(Boolean).join('\n');
  }
  if (content && typeof content === 'object') {
    if (typeof content.text === 'string') return content.text;
    if (Array.isArray(content.parts)) return textFromContent(content.parts);
  }
  return '';
}

function attachmentNote(...messages) {
  const seen = new Set();
  let count = 0;
  for (const message of messages) {
    for (const field of ['attachments', 'files']) {
      const items = message?.[field];
      if (!Array.isArray(items) || seen.has(items)) continue;
      seen.add(items);
      count += items.length;
    }
  }
  return count
    ? `[${count} attachment${count === 1 ? '' : 's'} omitted from this text-only Claude import.]`
    : '';
}

function sanitizeImportedText(value) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[ \t]*<task-notification\b[^>]*>[\s\S]*?<\/task-notification>[ \t]*/gi, ' ')
    .replace(/[ \t]*&lt;task-notification\b[\s\S]*?&lt;\/task-notification&gt;[ \t]*/gi, ' ')
    .replace(/[ \t]*\r?\n[ \t]*/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function sanitizeImportedMessages(messages) {
  if (!Array.isArray(messages)) return [];
  return messages
    .map(message => {
      if (!message || typeof message !== 'object') return null;
      const text = sanitizeImportedText(message.text);
      return text ? {...message, text} : null;
    })
    .filter(Boolean);
}

function timestampMilliseconds(value) {
  if (value && typeof value === 'object') {
    value = value.created ?? value.updated ?? value.timestamp;
  }
  if (typeof value === 'number' ||
      typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value.trim())) {
    const numeric = Number(value);
    if (Number.isFinite(numeric)) return numeric < 1e12 ? numeric * 1000 : numeric;
  }
  const parsed = Date.parse(value || '');
  return Number.isFinite(parsed) ? parsed : NaN;
}

function latestMessageAt(conversation) {
  const latestMessageTime = (Array.isArray(conversation?.messages) ? conversation.messages : [])
    .reduce((latest, message) => {
      const time = timestampMilliseconds(message?.time);
      return Number.isFinite(time) ? Math.max(Number.isFinite(latest) ? latest : time, time) : latest;
    }, NaN);
  const time = Number.isFinite(latestMessageTime)
    ? latestMessageTime
    : timestampMilliseconds(conversation?.createdAt);
  const date = new Date(time);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function sortImportedHistory(conversations) {
  return [...conversations].sort((left, right) => {
    const leftTime = timestampMilliseconds(left.lastMessageAt || left.createdAt);
    const rightTime = timestampMilliseconds(right.lastMessageAt || right.createdAt);
    const leftHasTime = Number.isFinite(leftTime);
    const rightHasTime = Number.isFinite(rightTime);
    if (leftHasTime && rightHasTime && leftTime !== rightTime) return rightTime - leftTime;
    if (leftHasTime !== rightHasTime) return leftHasTime ? -1 : 1;
    return String(left.title || '').localeCompare(String(right.title || '')) ||
      String(left.id).localeCompare(String(right.id));
  });
}

function normalizeMessage(message) {
  const payload = message?.payload;
  const role = message?.sender || message?.role || message?.author?.role ||
    message?.message?.author?.role || payload?.role ||
    (payload?.type === 'user_message' ? 'user'
      : payload?.type === 'agent_message' ? 'assistant' : null);
  const type = role === 'human' || role === 'user' ? 'user'
    : role === 'assistant' ? 'assistant' : null;
  if (!type) return null;
  const raw = payload || message.message || message;
  const content = textFromContent(raw.text) || textFromContent(raw.content ?? raw.message ?? raw.message?.content);
  const note = attachmentNote(message, raw);
  const text = sanitizeImportedText(content && note ? `${content}\n${note}` : content || note);
  if (!text.trim()) return null;
  return {
    id: String(raw.uuid || raw.id || randomUUID()),
    type,
    text,
    time: raw.created_at || raw.create_time
  };
}

function messagesFromConversation(conversation) {
  if (Array.isArray(conversation.chat_messages)) return conversation.chat_messages;
  if (Array.isArray(conversation.messages)) return conversation.messages;
  if (conversation.mapping && typeof conversation.mapping === 'object') {
    return Object.values(conversation.mapping)
      .map(node => node?.message)
      .filter(Boolean)
      .sort((left, right) => Number(left.create_time || 0) - Number(right.create_time || 0));
  }
  return [];
}

function parseConversationExport(source) {
  let parsed;
  try {
    parsed = JSON.parse(source);
  } catch {
    try {
      const records = source.split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
      if (!records.length) throw new Error('empty jsonl');
      parsed = {conversations: [{title: 'Imported Codex session', messages: records}]};
    } catch {
      throw new Error('Choose a valid Claude or Codex JSON/JSONL export.');
    }
  }
  const conversations = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.conversations) ? parsed.conversations : null;
  if (!conversations) {
    throw new Error('This export does not contain a conversations list.');
  }
  if (conversations.length > 10000) throw new Error('This export exceeds the 10,000 conversation import limit.');
  const imported = conversations.map((conversation, index) => {
    if (!conversation || typeof conversation !== 'object') return null;
    const messages = messagesFromConversation(conversation)
      .map(normalizeMessage)
      .filter(Boolean);
    if (!messages.length && !Array.isArray(conversation.chat_messages)) return null;
    return {
      title: String(conversation.name || conversation.title || `Imported chat ${index + 1}`)
        .slice(0, 240),
      sourceID: String(conversation.uuid || conversation.id || '') || null,
      createdAt: conversation.created_at || conversation.create_time || null,
      updatedAt: conversation.updated_at || conversation.update_time || null,
      sourceId: Array.isArray(conversation.chat_messages) && typeof conversation.uuid === 'string'
        ? `claude:${conversation.uuid}` : null,
      originalMessageCount: messagesFromConversation(conversation).length,
      messages
    };
  }).filter(Boolean);
  if (!imported.length) {
    throw new Error('No readable user/assistant messages were found in this export.');
  }
  return imported;
}

function conversationFingerprint(conversation) {
  const messages = Array.isArray(conversation?.messages)
    ? conversation.messages.map(message => [
      message.type,
      String(message.text || '')
        .replace(/\n\[\d+ attachments? omitted from this text-only Claude import\.\]/g, '')
        .trim()
    ])
    : [];
  return JSON.stringify([
    String(conversation?.title || ''),
    String(conversation?.createdAt || ''),
    messages
  ]);
}

function sameConversationMetadata(left, right) {
  return String(left?.title || '') === String(right?.title || '') &&
    String(left?.createdAt || '') === String(right?.createdAt || '');
}

function isMessageSubsequence(existing, incoming) {
  let nextIndex = 0;
  for (const message of existing) {
    const text = String(message.text || '')
      .replace(/\n\[\d+ attachments? omitted from this text-only Claude import\.\]/g, '')
      .trim();
    let matched = false;
    while (nextIndex < incoming.length) {
      const candidate = incoming[nextIndex++];
      const candidateText = String(candidate.text || '')
        .replace(/\n\[\d+ attachments? omitted from this text-only Claude import\.\]/g, '')
        .trim();
      if (message.type === candidate.type &&
          ((message.id && message.id === candidate.id) || text === candidateText)) {
        matched = true;
        break;
      }
    }
    if (!matched) return false;
  }
  return existing.length > 0;
}

function deduplicateImportedConversations(incoming, existing) {
  const sourceIDs = new Set(existing
    .map(conversation => conversation.sourceID)
    .filter(id => typeof id === 'string' && id));
  const fingerprints = new Set(existing.map(conversationFingerprint));
  const knownConversations = [...existing];
  const unique = [];
  for (const conversation of incoming) {
    const fingerprint = conversationFingerprint(conversation);
    if ((conversation.sourceID && sourceIDs.has(conversation.sourceID)) ||
        fingerprints.has(fingerprint) ||
        knownConversations.some(known =>
          sameConversationMetadata(known, conversation) &&
          isMessageSubsequence(known.messages || [], conversation.messages || []))) continue;
    if (conversation.sourceID) sourceIDs.add(conversation.sourceID);
    fingerprints.add(fingerprint);
    knownConversations.push(conversation);
    unique.push(conversation);
  }
  return unique;
}

module.exports = {
  MAX_CONVERSATION_EXPORT_BYTES,
  assertConversationExportSize,
  parseConversationExport,
  deduplicateImportedConversations,
  sanitizeImportedMessages,
  latestMessageAt,
  sortImportedHistory
};
