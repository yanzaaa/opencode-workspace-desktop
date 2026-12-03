const test = require('node:test');
const assert = require('node:assert/strict');
const {createOpenCodeApi} = require('../opencode-api.cjs');

function makeApi(handler) {
  const calls = [];
  const api = createOpenCodeApi({
    getOrigin: () => 'http://127.0.0.1:4176',
    getPassword: () => 'test-password',
    projectPath: 'C:\\Projects\\demo',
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

test('lists only chat models from active providers', async () => {
  const {api, calls} = makeApi(url => url.pathname === '/api/model'
    ? jsonResponse({data: [
      {id: 'fast', providerID: 'active', name: 'Fast', type: 'chat'},
      {id: 'image', providerID: 'active', name: 'Image', type: 'image'},
      {id: 'disabled', providerID: 'active', name: 'Disabled', type: 'chat', enabled: false},
      {id: 'other', providerID: 'inactive', name: 'Other', type: 'chat'}
    ]})
    : jsonResponse({data: [{id: 'active', name: 'Active provider'}]}));

  assert.deepEqual(await api.listModels(), [{
    id: 'fast',
    providerID: 'active',
    name: 'Fast',
    providerName: 'Active provider',
    variants: {}
  }]);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].options.headers.Authorization,
    `Basic ${Buffer.from('opencode:test-password').toString('base64')}`);
});

test('does not expose the unconfigured model catalog when no provider is connected', async () => {
  const {api} = makeApi(url => url.pathname === '/api/model'
    ? jsonResponse({data: [
      {id: 'catalog-model', providerID: 'unconfigured', type: 'chat'}
    ]})
    : jsonResponse({data: []}));

  assert.deepEqual(await api.listModels(), []);
});

test('lists all catalog providers but marks only configured providers as connected', async () => {
  const {api} = makeApi(url => url.pathname === '/api/provider'
    ? jsonResponse({
      all: [
        {id: 'openai', name: 'OpenAI'},
        {id: 'amazon-bedrock', name: 'Amazon Bedrock'}
      ],
      connected: ['amazon-bedrock']
    })
    : jsonResponse({data: []}));

  assert.deepEqual(await api.listProviders(), {
    providers: [
      {id: 'openai', name: 'OpenAI'},
      {id: 'amazon-bedrock', name: 'Amazon Bedrock'}
    ],
    connectedProviderIDs: ['amazon-bedrock']
  });
});

test('creates a project-scoped session and sends inline supported files', async () => {
  const {api, calls} = makeApi((url, options) => {
    if (url.pathname === '/api/session' && options.method === 'POST') {
      return jsonResponse({data: {id: 'ses_test'}});
    }
    if (url.pathname === '/api/session/ses_test/prompt') return jsonResponse({data: {id: 'inbox_test'}});
    return jsonResponse({data: []});
  });

  await api.createSession({id: 'model-a', providerID: 'provider-a'});
  await api.sendPrompt('ses_test', {
    text: 'Read this file',
    files: [{name: 'notes.txt', uri: 'data:text/plain;base64,SGVsbG8='}]
  });

  const creation = calls.find(call => call.url.pathname === '/api/session');
  assert.equal(JSON.parse(creation.options.body).location.directory, 'C:\\Projects\\demo');
  assert.equal(JSON.parse(creation.options.body).model.id, 'model-a');
  const prompt = calls.find(call => call.url.pathname.endsWith('/prompt'));
  assert.deepEqual(JSON.parse(prompt.options.body).files[0], {
    uri: 'data:text/plain;base64,SGVsbG8=',
    name: 'notes.txt',
    source: {type: 'inline'}
  });
});

test('sends supported audio and video attachments and rejects unknown media types', async () => {
  const {api, calls} = makeApi((url, options) => url.pathname.endsWith('/prompt')
    ? jsonResponse({data: {id: 'inbox_test'}})
    : jsonResponse({data: []}));

  await api.sendPrompt('ses_test', {
    text: 'Transcribe this clip',
    files: [
      {name: 'voice.webm', uri: 'data:audio/webm;base64,AAAA'},
      {name: 'clip.mp4', uri: 'data:video/mp4;base64,AAAA'}
    ]
  });
  const prompt = calls.find(call => call.url.pathname.endsWith('/prompt'));
  assert.deepEqual(JSON.parse(prompt.options.body).files.map(file => file.source), [
    {type: 'inline'},
    {type: 'inline'}
  ]);
});

test('rejects unknown media types and persistent permission approval', async () => {
  const {api} = makeApi(() => jsonResponse({data: {}}));
  await assert.rejects(api.sendPrompt('ses_test', {
    text: '',
    files: [{name: 'voice.bin', uri: 'data:audio/x-private;base64,AAAA'}]
  }), /not a supported file type/);
  await assert.rejects(
    api.replyPermission('ses_test', 'permission_test', 'always'),
    /Unsupported permission response/
  );
});
