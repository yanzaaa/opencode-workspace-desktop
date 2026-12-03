const test = require('node:test');
const assert = require('node:assert/strict');
const {parseConversationExport} = require('../conversation-import.cjs');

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
