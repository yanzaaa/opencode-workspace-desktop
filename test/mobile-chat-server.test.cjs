const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {createMobileChatServer} = require('../mobile-chat-server.cjs');

async function startServer(t) {
  const chatApi = {
    listModels: async () => [{id: 'model-a'}],
    listSessions: async () => [{id: 'session-a'}],
    getMessages: async sessionId => [{id: sessionId}],
    createSession: async model => ({id: 'session-new', model}),
    sendPrompt: async (sessionId, input) => ({sessionId, input}),
    waitForSession: async sessionId => ({sessionId}),
    listPermissions: async sessionId => [{sessionId}],
    replyPermission: async (sessionId, requestId, reply) => ({sessionId, requestId, reply}),
    setModel: async (sessionId, model) => ({sessionId, model}),
    interrupt: async sessionId => ({sessionId})
  };
  const server = createMobileChatServer({
    address: '127.0.0.1',
    password: 'run-password',
    projectName: 'Orbit Workspace',
    chatApi,
    historyApi: {
      list: async () => [{id: 'import-a', title: 'Imported chat'}],
      get: async id => ({id}),
      import: async (source, sourceName) => [{source, sourceName}]
    },
    appDirectory: path.join(__dirname, '..')
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const authorization = `Basic ${Buffer.from('opencode:run-password').toString('base64')}`;
  return {origin, authorization};
}

test('requires per-run authentication before serving mobile chat', async t => {
  const {origin, authorization} = await startServer(t);
  const blocked = await fetch(`${origin}/chat`);
  assert.equal(blocked.status, 401);
  assert.match(blocked.headers.get('www-authenticate'), /Basic realm="Orbit Mobile Chat"/);

  const page = await fetch(`${origin}/chat`, {headers: {Authorization: authorization}});
  assert.equal(page.status, 200);
  assert.match(await page.text(), /mobile-bridge\.js/);
  assert.equal(page.headers.get('x-frame-options'), 'DENY');
  assert.equal((await fetch(`${origin}/assets/app-icon.png`)).status, 401);
  const icon = await fetch(`${origin}/assets/app-icon.png`, {headers: {Authorization: authorization}});
  assert.equal(icon.status, 200);
  assert.equal(icon.headers.get('content-type'), 'image/png');
});

test('serves project data and rejects requests from another web origin', async t => {
  const {origin, authorization} = await startServer(t);
  const project = await fetch(`${origin}/api/chat/project-name`, {
    headers: {Authorization: authorization}
  });
  assert.equal(await project.json(), 'Orbit Workspace');

  const denied = await fetch(`${origin}/api/chat/models`, {
    headers: {
      Authorization: authorization,
      Origin: 'http://example.com'
    }
  });
  assert.equal(denied.status, 403);
});

test('forwards only defined chat actions through the authenticated API', async t => {
  const {origin, authorization} = await startServer(t);
  const models = await fetch(`${origin}/api/chat/models`, {
    headers: {Authorization: authorization}
  });
  assert.deepEqual(await models.json(), [{id: 'model-a'}]);

  const reply = await fetch(`${origin}/api/chat/permission-reply`, {
    method: 'POST',
    headers: {
      Authorization: authorization,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({sessionId: 'session-a', requestId: 'permission-a', reply: 'once'})
  });
  assert.deepEqual(await reply.json(), {
    sessionId: 'session-a',
    requestId: 'permission-a',
    reply: 'once'
  });

  const unknown = await fetch(`${origin}/api/chat/arbitrary`, {
    headers: {Authorization: authorization}
  });
  assert.equal(unknown.status, 404);
});

test('exposes imported history through the same authenticated mobile API', async t => {
  const {origin, authorization} = await startServer(t);
  const history = await fetch(`${origin}/api/chat/imported-history`, {
    headers: {Authorization: authorization}
  });
  assert.deepEqual(await history.json(), [{id: 'import-a', title: 'Imported chat'}]);

  const conversation = await fetch(`${origin}/api/chat/imported-history/12345678-1234-1234-1234-123456789abc`, {
    headers: {Authorization: authorization}
  });
  assert.equal((await conversation.json()).id, '12345678-1234-1234-1234-123456789abc');
});
