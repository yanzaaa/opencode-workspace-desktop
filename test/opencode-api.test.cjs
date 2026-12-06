const test = require('node:test');
const assert = require('node:assert/strict');
const {createOpenCodeApi} = require('../opencode-api.cjs');

function makeApi(handler, extra = {}) {
  const calls = [];
  const api = createOpenCodeApi({
    getOrigin: () => 'http://127.0.0.1:4176',
    getPassword: () => 'test-password',
    projectPath: 'C:\\Projects\\demo',
    ...extra,
    fetchImpl: async (url, options) => {
      calls.push({url: new URL(url), options});
      return handler(new URL(url), options);
    }
  });
  return {api, calls};
}

function jsonResponse(body, status = 200) {
  return new Response(status === 204 ? null : JSON.stringify(body), {status});
}

test('lists text models only for connected providers from the real provider catalog shape', async () => {
  const {api, calls} = makeApi(() => jsonResponse({
    all: [
      {id: 'active', name: 'Active', models: {
        fast: {id: 'fast', name: 'Fast', capabilities: {output: {text: true}}},
        image: {id: 'image', capabilities: {output: {text: false}}},
        old: {id: 'old', status: 'deprecated'}
      }},
      {id: 'inactive', models: {other: {id: 'other'}}}
    ],
    connected: ['active']
  }));
  assert.deepEqual(await api.listModels(), [{
    id: 'fast', providerID: 'active', name: 'Fast', providerName: 'Active', variants: {}
  }]);
  assert.equal(calls[0].url.searchParams.get('directory'), 'C:\\Projects\\demo');
  assert.equal(calls[0].options.headers.Authorization,
    `Basic ${Buffer.from('opencode:test-password').toString('base64')}`);
});

test('lists catalog providers separately from configured providers', async () => {
  const {api} = makeApi(() => jsonResponse({
    all: [{id: 'openai', name: 'OpenAI'}, {id: 'amazon-bedrock', name: 'Amazon Bedrock'}],
    connected: ['amazon-bedrock']
  }));
  assert.deepEqual(await api.listProviders(), {
    providers: [{id: 'openai', name: 'OpenAI'}, {id: 'amazon-bedrock', name: 'Amazon Bedrock'}],
    connectedProviderIDs: ['amazon-bedrock']
  });
});

test('includes configured additional models while hiding unconnected models', async () => {
  const {api} = makeApi(() => jsonResponse({
    all: [{id: 'other', models: {hidden: {id: 'hidden'}}}],
    connected: []
  }), {
    getConnectedProviderIDs: async () => ['orbit-open-llm'],
    getAdditionalModels: async () => [{
      id: 'auto', providerID: 'orbit-open-llm', providerName: 'Open LLM', name: 'Automatic'
    }]
  });
  assert.deepEqual(await api.listModels(), [{
    id: 'auto', providerID: 'orbit-open-llm', providerName: 'Open LLM',
    name: 'Automatic', variants: {}
  }]);
});

test('sends the selected model and inline attachments and waits for the response', async () => {
  const {api, calls} = makeApi((url, options) => {
    if (url.pathname === '/session') return jsonResponse({id: 'ses_test'});
    if (url.pathname === '/session/ses_test/message' && options.method === 'POST') return jsonResponse({info: {}});
    return jsonResponse([]);
  });
  const model = {id: 'model-a', providerID: 'provider-a'};
  await api.createSession(model);
  await api.sendPrompt('ses_test', {text: 'Read this file', files: [
    {name: 'notes.txt', uri: 'data:text/plain;base64,SGVsbG8='}
  ]});
  await api.waitForSession('ses_test');
  const prompt = calls.find(call => call.url.pathname === '/session/ses_test/message');
  assert.deepEqual(JSON.parse(prompt.options.body), {
    model: {providerID: 'provider-a', modelID: 'model-a'},
    parts: [
      {type: 'text', text: 'Read this file'},
      {type: 'file', url: 'data:text/plain;base64,SGVsbG8=', filename: 'notes.txt', mime: 'text/plain'}
    ]
  });
});

test('surfaces prompt errors after admission and rejects unexpected HTML', async () => {
  const {api} = makeApi(() => jsonResponse({message: 'Provider failed'}, 400));
  await api.sendPrompt('ses_test', {text: 'Hello', model: {id: 'm', providerID: 'p'}});
  await assert.rejects(api.waitForSession('ses_test'), /Provider failed/);
  const invalid = makeApi(() => new Response('<html>fallback</html>', {status: 200}));
  await assert.rejects(invalid.api.listProviders(), /unexpected response/);
});

test('maps persisted messages and provider errors for display', async () => {
  const {api} = makeApi(() => jsonResponse([
    {info: {role: 'assistant', error: {data: {message: 'Access denied'}}}, parts: [{type: 'text', text: 'Hello'}]}
  ]));
  const messages = await api.getMessages('ses_test');
  assert.equal(messages[0].type, 'assistant');
  assert.equal(messages[0].error.message, 'Access denied');
  assert.equal(messages[0].parts[0].text, 'Hello');
});

test('only permits responding to a pending request in the selected session', async () => {
  const {api, calls} = makeApi((url, options) => options.method === 'POST'
    ? jsonResponse(true)
    : jsonResponse([
      {id: 'per_1', sessionID: 'ses_one', permission: 'bash', patterns: ['echo test']},
      {id: 'per_2', sessionID: 'ses_two', permission: 'edit', patterns: ['file']}
    ]));
  assert.deepEqual((await api.listPermissions('ses_one')).map(item => item.resources), [['echo test']]);
  await assert.rejects(api.replyPermission('ses_one', 'per_2', 'once'), /no longer pending/);
  await api.replyPermission('ses_one', 'per_1', 'once');
  assert.equal(calls.at(-1).url.pathname, '/permission/per_1/reply');
});

test('rejects unknown media and persistent permission approval', async () => {
  const {api} = makeApi(() => jsonResponse({}));
  await assert.rejects(api.sendPrompt('ses_test', {
    text: '', files: [{name: 'voice.bin', uri: 'data:audio/x-private;base64,AAAA'}]
  }), /not a supported file type/);
  await assert.rejects(api.replyPermission('ses_test', 'permission_test', 'always'), /Unsupported permission response/);
});
