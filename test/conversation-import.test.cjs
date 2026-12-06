const test = require('node:test');
const assert = require('node:assert/strict');
const {
  MAX_CONVERSATION_EXPORT_BYTES,
  assertConversationExportSize,
  deduplicateImportedConversations,
  latestMessageAt,
  parseConversationExport,
  sanitizeImportedMessages,
  sortImportedHistory
} = require('../conversation-import.cjs');

test('imports Claude conversations while preserving user and assistant messages', () => {
  const conversations = parseConversationExport(JSON.stringify([{
    name: 'Research notes',
    created_at: '2026-05-01T10:00:00Z',
    chat_messages: [
      {uuid: 'm1', sender: 'human', text: 'Start here'},
      {uuid: 'm2', sender: 'assistant', text: 'A useful answer'},
      {uuid: 'm3', sender: 'tool', text: 'Ignore tool-only history'}
    ]
  }]));
  assert.equal(conversations[0].title, 'Research notes');
  assert.deepEqual(conversations[0].messages.map(message => [message.type, message.text]), [
    ['user', 'Start here'],
    ['assistant', 'A useful answer']
  ]);
});

test('removes internal task notifications from imported chat text', () => {
  const conversations = parseConversationExport(JSON.stringify([{
    title: 'Claude Code session',
    messages: [
      {
        role: 'assistant',
        content: 'A readable update.\n<task-notification><task-id>123</task-id><status>failed</status></task-notification>\nMore readable text.'
      },
      {
        role: 'user',
        content: '<task-notification><tool-use-id>abc</tool-use-id></task-notification>'
      },
      {
        role: 'assistant',
        content: 'Escaped text: &lt;task-notification&gt;private event&lt;/task-notification&gt; done.'
      }
    ]
  }]));

  assert.deepEqual(conversations[0].messages.map(message => message.text), [
    'A readable update.\n\nMore readable text.',
    'Escaped text: done.'
  ]);
  assert.equal(sanitizeImportedMessages([
    {type: 'assistant', text: '<task-notification><status>failed</status></task-notification>'}
  ]).length, 0);
});

test('orders imported chats by most recent message activity, newest first', () => {
  const history = [
    {
      id: 'old-start-active-recently',
      title: 'Older chat',
      createdAt: '2026-01-01T10:00:00Z',
      messages: [{time: '2026-12-02T10:00:00Z'}]
    },
    {
      id: 'newer-start-inactive',
      title: 'Newer chat',
      createdAt: '2026-11-30T10:00:00Z',
      messages: [{time: '2026-11-30T10:00:00Z'}]
    },
    {id: 'unknown', title: 'Unknown date'}
  ].map(conversation => ({
    ...conversation,
    lastMessageAt: latestMessageAt(conversation)
  }));

  assert.deepEqual(sortImportedHistory(history).map(conversation => conversation.id), [
    'old-start-active-recently',
    'newer-start-inactive',
    'unknown'
  ]);
});

test('keeps attachment-only messages as clear placeholders and avoids duplicate imports', () => {
  const withAttachment = parseConversationExport(JSON.stringify([{
    uuid: 'conversation-a',
    name: 'Project notes',
    created_at: '2026-05-01T10:00:00Z',
    chat_messages: [
      {uuid: 'message-a', sender: 'human', text: 'Review this file', attachments: [{name: 'source.zip'}]},
      {uuid: 'message-b', sender: 'assistant', text: 'I will review it.'},
      {uuid: 'message-c', sender: 'human', attachments: [{name: 'notes.txt'}]}
    ]
  }]))[0];
  const oldStored = {
    ...withAttachment,
    sourceID: null,
    messages: withAttachment.messages.slice(0, 2).map((message, index) => ({
      ...message,
      text: index === 0 ? 'Review this file' : message.text
    }))
  };

  assert.equal(withAttachment.sourceID, 'conversation-a');
  assert.equal(withAttachment.messages[2].text,
    '[1 attachment omitted from this text-only Claude import.]');
  assert.deepEqual(deduplicateImportedConversations([withAttachment], [oldStored]), []);
});

test('imports OpenAI-style message mappings in chronological order', () => {
  const conversations = parseConversationExport(JSON.stringify({conversations: [{
    title: 'Planning',
    mapping: {
      second: {message: {
        id: 'm2', create_time: 2, author: {role: 'assistant'}, content: {parts: ['Second']}
      }},
      first: {message: {
        id: 'm1', create_time: 1, author: {role: 'user'}, content: {parts: ['First']}
      }}
    }
  }]}));
  assert.deepEqual(conversations[0].messages.map(message => message.text), ['First', 'Second']);
});

test('imports Codex JSONL message events and ignores non-chat events', () => {
  const conversations = parseConversationExport([
    JSON.stringify({type: 'session_meta', payload: {id: 'thread-a'}}),
    JSON.stringify({type: 'event_msg', payload: {type: 'user_message', message: 'Keep going'}}),
    JSON.stringify({
      type: 'response_item',
      payload: {type: 'message', role: 'assistant', content: [{type: 'output_text', text: 'Done'}]}
    })
  ].join('\n'));
  assert.deepEqual(conversations[0].messages.map(message => [message.type, message.text]), [
    ['user', 'Keep going'],
    ['assistant', 'Done']
  ]);
});

test('rejects invalid or empty exports instead of importing a misleading blank chat', () => {
  assert.throws(() => parseConversationExport('not-json'), /valid Claude or Codex/);
  assert.throws(() => parseConversationExport('[]'), /No readable/);
});
test('imports every readable conversation and permits exports up to 100 MB', () => {
  const source = JSON.stringify(Array.from({length: 1001}, (_, index) => ({
    name: `Chat ${index + 1}`,
    messages: [{role: 'user', content: `Message ${index + 1}`}]
  })));
  assert.equal(parseConversationExport(source).length, 1001);
  assert.doesNotThrow(() => assertConversationExportSize(MAX_CONVERSATION_EXPORT_BYTES));
  assert.throws(
    () => assertConversationExportSize(MAX_CONVERSATION_EXPORT_BYTES + 1),
    /no larger than 100 MB/
  );
});
test('imports Claude text blocks without importing tool content', () => {
  const [conversation] = parseConversationExport(JSON.stringify([{
    chat_messages: [{
      sender: 'assistant',
      text: '',
      content: [{type: 'tool_use', text: 'private tool output'}, {type: 'text', text: 'Visible reply'}]
    }]
  }]));
  assert.equal(conversation.messages[0].text, 'Visible reply');
});

test('does not silently drop conversations after the first thousand', () => {
  const entry = {chat_messages: [{sender: 'human', text: 'Hi'}]};
  assert.equal(parseConversationExport(JSON.stringify(Array(1001).fill(entry))).length, 1001);
  assert.throws(() => parseConversationExport(JSON.stringify(Array(10001).fill(entry))), /10,000/);
});
