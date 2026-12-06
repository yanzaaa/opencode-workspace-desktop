const {randomUUID} = require('node:crypto');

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
  const text = textFromContent(raw.text) || textFromContent(raw.content ?? raw.message ?? raw.message?.content);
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

module.exports = {parseConversationExport};
