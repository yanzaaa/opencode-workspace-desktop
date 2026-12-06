const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const {normalizeAccountConfig, signUp, signIn, listAccountModels, createAccountProxy,
  loadManagedService, withManagedService, listPlans} = require('../orbit-account.cjs');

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
  const checkoutBodies = [];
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
      checkoutBodies.push(Buffer.concat(chunks).toString());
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
    assert.equal(await proxy.billingUrl('checkout', 'pro'), 'https://checkout.stripe.com/test');
    assert.deepEqual(checkoutBodies, ['', '{"plan":"pro"}']);
    await assert.rejects(proxy.billingUrl('checkout', '../admin'), /Unsupported plan/);
    await assert.rejects(proxy.billingUrl('portal', 'pro'), /Unsupported plan/);
    maliciousBilling = true;
    await assert.rejects(proxy.billingUrl('checkout'), /untrusted URL/);
    await assert.rejects(proxy.billingUrl('invalid'), /Unsupported/);
    assert.deepEqual(await proxy.models(), ['ergo']);
    assert.deepEqual(await proxy.accountStatus(), {tier: 'free', used: 2, limit: 5, day: '2026-01-01', credits: 0, plan: null, subscribed: false});
    assert.deepEqual(await proxy.accountStatus(true), {tier: 'free', used: 2, limit: 5, day: '2026-01-01', credits: 0, plan: null, subscribed: false});
    invalidStatus = true;
    await assert.rejects(proxy.accountStatus(), /invalid account status/);
    assert.equal((await fetch(`${proxy.url}/models`, {headers: {origin: 'https://example.test'}})).status, 404);
  } finally {
    if (proxy) await proxy.stop();
    api.closeAllConnections();
    await new Promise(resolve => api.close(resolve));
  }
});

test('lists the public plan catalog and drops malformed plans', async () => {
  const config = {gatewayUrl: 'https://service.example/v1'};
  const reply = (status, body) => async url => {
    assert.equal(url, 'https://service.example/v1/plans');
    return new Response(JSON.stringify(body), {status});
  };
  assert.deepEqual(await listPlans(config, reply(404, {})), {billing: false, free: null, plans: []});
  const catalog = await listPlans(config, reply(200, {billing: true, live: false, free: {dailyLimit: 25}, plans: [
    {id: 'pro', name: 'Pro', mode: 'subscription', amount: 1500, currency: 'usd', interval: 'month', dailyLimit: 300},
    {id: 'pack', name: 'Pack', mode: 'payment', amount: 2500, currency: 'usd', credits: 5000, secret: 'x'},
    {id: 'Bad Id', name: 'Bad', mode: 'payment', amount: 1, currency: 'usd', credits: 1},
    {id: 'neg', name: 'Neg', mode: 'payment', amount: -1, currency: 'usd', credits: 1}
  ]}));
  assert.equal(catalog.billing, true);
  assert.equal(catalog.live, false);
  assert.deepEqual(catalog.free, {dailyLimit: 25});
  assert.deepEqual(catalog.plans.map(plan => plan.id), ['pro', 'pack']);
  assert.equal(catalog.plans[1].credits, 5000);
  assert.equal('secret' in catalog.plans[1], false);
  await assert.rejects(listPlans(config, reply(500, {error: {message: 'Plans down'}})), /Plans down/);
});

test('bundled managed service settings replace user-entered service fields', async () => {
  const missing = Object.assign(new Error('missing'), {code: 'ENOENT'});
  assert.equal(await loadManagedService('x', async () => { throw missing; }), null);
  await assert.rejects(loadManagedService('x', async () => '{'), /not valid JSON/);
  await assert.rejects(loadManagedService('x', async () => JSON.stringify({
    supabaseUrl: 'https://project.supabase.co', gatewayUrl: 'https://service.example/v1',
    publishableKey: 'sb_secret_bad'
  })), /publishable key/);
  const service = await loadManagedService('x', async () => '\uFEFF' + JSON.stringify({
    supabaseUrl: 'https://project.supabase.co/', gatewayUrl: 'https://service.example/v1/',
    publishableKey: 'sb_publishable_synthetic'
  }));
  assert.deepEqual(service, {
    supabaseUrl: 'https://project.supabase.co', gatewayUrl: 'https://service.example/v1',
    publishableKey: 'sb_publishable_synthetic'
  });

  const merged = withManagedService({email: 'a@example.test', password: 'p', supabaseUrl: 'https://attacker.example'}, service);
  assert.equal(merged.supabaseUrl, 'https://project.supabase.co');
  assert.equal(merged.email, 'a@example.test');
  assert.equal(withManagedService({email: 'a'}, null).email, 'a');
});

test('managed installer settings reject template values and fields that must not be bundled', async () => {
  const example = require('../orbit-service.example.json');
  const valid = {
    supabaseUrl: 'https://project.supabase.co', gatewayUrl: 'https://service.example/v1',
    publishableKey: 'sb_publishable_synthetic'
  };
  for (const [key, value] of Object.entries(example)) {
    await assert.rejects(loadManagedService('x', async () => JSON.stringify({...valid, [key]: value})), /example values/);
  }
  await assert.rejects(loadManagedService('x', async () => JSON.stringify({
    ...valid, providerSecret: 'synthetic-secret'
  })), error => /Keep provider secrets on the gateway/.test(error.message) && !error.message.includes('synthetic-secret'));
});

test('reports a required CAPTCHA and sends the verification token with sign-in', async () => {
  const config = normalizeAccountConfig({
    supabaseUrl: 'https://project.supabase.co', gatewayUrl: 'https://service.example/v1',
    publishableKey: 'sb_publishable_synthetic'
  });
  const bodies = [];
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    bodies.push(body);
    if (!body.gotrue_meta_security) {
      return new Response(JSON.stringify({code: 400, error_code: 'captcha_failed'}), {status: 400});
    }
    return new Response(JSON.stringify({access_token: 'a.b.c', refresh_token: 'r', expires_in: 3600}));
  };
  await assert.rejects(signIn(config, 'a@b.io', 'pw', fetchImpl), error => error.code === 'CAPTCHA_REQUIRED');
  const session = await signIn(config, 'a@b.io', 'pw', fetchImpl, 'turnstile.token-1');
  assert.equal(session.accessToken, 'a.b.c');
  assert.deepEqual(bodies[1].gotrue_meta_security, {captcha_token: 'turnstile.token-1'});
  await assert.rejects(signUp(config, 'a@b.io', 'pw', fetchImpl, 'bad token<'), /invalid token/);
  const service = {supabaseUrl: 'https://project.supabase.co', gatewayUrl: 'https://service.example/v1',
    publishableKey: 'sb_publishable_synthetic'};
  assert.equal((await loadManagedService('x', async () => JSON.stringify({...service,
    verifyUrl: 'https://orbit.example/verify'}))).verifyUrl, 'https://orbit.example/verify');
  await assert.rejects(loadManagedService('x', async () => JSON.stringify({...service,
    verifyUrl: 'http://orbit.example/verify'})), /HTTPS page URL/);
});