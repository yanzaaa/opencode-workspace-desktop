const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const {normalizeAccountConfig, signUp, signIn, listAccountModels, createAccountProxy} = require('../orbit-account.cjs');

test('requires a trusted service URL and a publishable key', () => {
  const config = {
    supabaseUrl: 'https://project.supabase.co', gatewayUrl: 'https://service.example/v1',
    publishableKey: 'sb_publishable_synthetic', password: 'discarded'
  };
  assert.equal(normalizeAccountConfig(config).password, undefined);
  assert.throws(() => normalizeAccountConfig({...config, supabaseUrl: 'https://attacker.example'}), /Supabase project/);
  assert.throws(() => normalizeAccountConfig({...config, gatewayUrl: 'http://remote.example/v1'}), /HTTPS/);
  assert.throws(() => normalizeAccountConfig({...config, publishableKey: 'sb_secret_do-not-use'}), /publishable/);
});

test('disconnect prevents an in-flight refresh from restoring a removed session', async () => {
  const config = normalizeAccountConfig({
    supabaseUrl: 'http://127.0.0.1:1234', gatewayUrl: 'http://127.0.0.1:1234/v1',
    publishableKey: 'sb_publishable_synthetic'
  });
  let release, started;
  const waiting = new Promise(resolve => { release = resolve; });
  const begun = new Promise(resolve => { started = resolve; });
  let saved = false;
  const proxy = await createAccountProxy(config, {
    accessToken: 'expired.token', refreshToken: 'old', expiresAt: 0
  }, async () => { saved = true; }, async () => {
    started();
    await waiting;
    return new Response(JSON.stringify({access_token: 'fresh.token', refresh_token: 'new', expires_in: 3600}));
  });
  const request = fetch(`${proxy.url}/models`).catch(() => null);
  await begun;
  const stopped = proxy.stop();
  release();
  await stopped;
  await request;
  assert.equal(saved, false);
});

test('signs in, refreshes once for concurrent requests, and proxies without exposing tokens', async () => {
  let refreshes = 0;
  let signups = 0;
  let maliciousBilling = false;
  let invalidStatus = false;
  const api = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    if (req.url === '/auth/v1/signup') {
      signups++;
      assert.equal(req.headers.apikey, 'sb_publishable_synthetic');
      res.writeHead(200, {'content-type': 'application/json'}).end('{}');
    } else if (req.url === '/auth/v1/token?grant_type=password') {
      assert.equal(JSON.parse(Buffer.concat(chunks).toString()).password, 'synthetic-password');
      res.writeHead(200, {'content-type': 'application/json'})
        .end(JSON.stringify({access_token: 'initial.token', refresh_token: 'initial-refresh', expires_in: 30}));
    } else if (req.url === '/auth/v1/token?grant_type=refresh_token') {
      refreshes++;
      assert.equal(JSON.parse(Buffer.concat(chunks).toString()).refresh_token, 'initial-refresh');
      res.writeHead(200, {'content-type': 'application/json'})
        .end(JSON.stringify({access_token: 'refreshed.token', refresh_token: 'rotated-refresh', expires_in: 3600}));
    } else if (req.url === '/v1/models') {
      assert.match(req.headers.authorization, /^Bearer (initial|refreshed)\.token$/);
      res.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({data: [{id: 'ergo'}]}));
    } else if (req.url === '/v1/chat/completions') {
      assert.equal(req.headers.authorization, 'Bearer refreshed.token');
      res.writeHead(200, {'content-type': 'text/event-stream'}).end('data: mock\n\n');
    } else if (req.url === '/v1/billing/checkout') {
      assert.equal(req.headers.authorization, 'Bearer refreshed.token');
      res.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({
        url: maliciousBilling ? 'https://attacker.example/' : 'https://checkout.stripe.com/test'
      }));
    } else if (req.url === '/v1/account' || req.url === '/v1/billing/reconcile') {
      assert.equal(req.headers.authorization, 'Bearer refreshed.token');
      assert.equal(req.method, req.url.endsWith('/reconcile') ? 'POST' : 'GET');
      res.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({
        tier: invalidStatus ? 'unknown' : 'free', used: 2, limit: 5, day: '2026-01-01',
        token: 'must-not-escape'
      }));
    } else res.writeHead(404).end();
  });

  await new Promise(resolve => api.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${api.address().port}`;
  const config = normalizeAccountConfig({supabaseUrl: origin, gatewayUrl: `${origin}/v1`,
    publishableKey: 'sb_publishable_synthetic'});
  let proxy;
  try {
    await signUp(config, 'test@example.test', 'synthetic-password');
    assert.equal(signups, 1);
    const session = await signIn(config, 'test@example.test', 'synthetic-password');
    assert.deepEqual(await listAccountModels(config, session.accessToken), ['ergo']);
    let saved;
    proxy = await createAccountProxy(config, session, async next => { saved = next; });
    const [models, chat] = await Promise.all([
      fetch(`${proxy.url}/models`),
      fetch(`${proxy.url}/chat/completions`, {method: 'POST', body: '{}'})
    ]);
    assert.equal(models.status, 200);
    assert.equal(chat.status, 200);
    assert.equal(await chat.text(), 'data: mock\n\n');
    assert.equal(refreshes, 1);
    assert.equal(saved.refreshToken, 'rotated-refresh');
    assert.equal(await proxy.billingUrl('checkout'), 'https://checkout.stripe.com/test');
    maliciousBilling = true;
    await assert.rejects(proxy.billingUrl('checkout'), /untrusted URL/);
    await assert.rejects(proxy.billingUrl('invalid'), /Unsupported/);
    assert.deepEqual(await proxy.models(), ['ergo']);
    assert.deepEqual(await proxy.accountStatus(), {tier: 'free', used: 2, limit: 5, day: '2026-01-01'});
    assert.deepEqual(await proxy.accountStatus(true), {tier: 'free', used: 2, limit: 5, day: '2026-01-01'});
    invalidStatus = true;
    await assert.rejects(proxy.accountStatus(), /invalid account status/);
    assert.equal((await fetch(`${proxy.url}/models`, {headers: {origin: 'https://example.test'}})).status, 404);
  } finally {
    if (proxy) await proxy.stop();
    api.closeAllConnections();
    await new Promise(resolve => api.close(resolve));
  }
});
