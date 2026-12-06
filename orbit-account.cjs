const http = require('node:http');
const {randomBytes} = require('node:crypto');
const {Readable} = require('node:stream');

function serviceUrl(value, name) {
  let url;
  try { url = new URL(value); } catch { throw new Error(`Enter a valid ${name} URL.`); }
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (url.username || url.password || url.search || url.hash ||
      !(url.protocol === 'https:' || (url.protocol === 'http:' && loopback))) {
    throw new Error(`${name} must use HTTPS or local HTTP without credentials or query parameters.`);
  }
  return url;
}

function normalizeAccountConfig(input) {
  if (!input || typeof input.supabaseUrl !== 'string' || typeof input.gatewayUrl !== 'string' ||
      typeof input.publishableKey !== 'string') throw new Error('Enter the account service settings.');
  const supabase = serviceUrl(input.supabaseUrl.trim(), 'Supabase');
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(supabase.hostname);
  if (supabase.pathname !== '/' ||
      (!local && !/^[a-z0-9-]+\.supabase\.co$/.test(supabase.hostname))) {
    throw new Error('Use your Supabase project origin, not a custom or third-party URL.');
  }
  const gateway = serviceUrl(input.gatewayUrl.trim(), 'Orbit gateway');
  if (gateway.pathname.replace(/\/$/, '') !== '/v1') {
    throw new Error('The Orbit gateway URL must end in /v1.');
  }
  const publishableKey = input.publishableKey.trim();
  if (!/^sb_publishable_[A-Za-z0-9_-]+$/.test(publishableKey) || publishableKey.length > 512) {
    throw new Error('Enter a Supabase publishable key, not a secret key.');
  }
  return {supabaseUrl: supabase.origin, gatewayUrl: `${gateway.origin}/v1`, publishableKey};
}

async function authRequest(config, route, body, fetchImpl = fetch) {
  const response = await fetchImpl(`${config.supabaseUrl}/auth/v1/${route}`, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000),
    headers: {'content-type': 'application/json', apikey: config.publishableKey},
    body: JSON.stringify(body)
  });
  if (!response.ok) throw new Error(`Account service request failed (HTTP ${response.status}).`);
  const data = await response.json();
  if (!data || typeof data !== 'object') throw new Error('Account service returned an invalid response.');
  return data;
}

function validateCredentials(email, password) {
  if (typeof email !== 'string' || !email.trim() || email.length > 320 ||
      typeof password !== 'string' || !password || password.length > 1024) {
    throw new Error('Enter your email and password.');
  }
  return {email: email.trim(), password};
}

function sessionFromResponse(data) {
  if (typeof data.access_token !== 'string' || !/^[A-Za-z0-9._-]{1,16384}$/.test(data.access_token) ||
      typeof data.refresh_token !== 'string' || !data.refresh_token || data.refresh_token.length > 16384 ||
      !Number.isSafeInteger(data.expires_in) || data.expires_in < 1 || data.expires_in > 86400) {
    throw new Error('Account service returned an invalid session.');
  }
  return {accessToken: data.access_token, refreshToken: data.refresh_token,
    expiresAt: Date.now() + data.expires_in * 1000};
}

async function signUp(config, email, password, fetchImpl = fetch) {
  await authRequest(config, 'signup', validateCredentials(email, password), fetchImpl);
}

async function signIn(config, email, password, fetchImpl = fetch) {
  return sessionFromResponse(await authRequest(config, 'token?grant_type=password',
    validateCredentials(email, password), fetchImpl));
}

async function listAccountModels(config, accessToken, fetchImpl = fetch) {
  const response = await fetchImpl(`${config.gatewayUrl}/models`, {
    redirect: 'error', signal: AbortSignal.timeout(30000),
    headers: {authorization: `Bearer ${accessToken}`}
  });
  if (!response.ok) throw new Error(`Orbit gateway connection failed (HTTP ${response.status}).`);
  const data = await response.json();
  if (!Array.isArray(data?.data) || !data.data.length || data.data.length > 100) {
    throw new Error('The Orbit gateway returned no available models.');
  }
  const models = data.data.map(entry => entry?.id);
  if (models.some(id => typeof id !== 'string' || !id || id.length > 200 ||
      /[\x00-\x1f]/.test(id) || ['__proto__', 'constructor', 'prototype'].includes(id)) ||
      new Set(models).size !== models.length) throw new Error('The Orbit gateway returned invalid model IDs.');
  return models;
}

async function createAccountProxy(config, initialSession, saveSession, fetchImpl = fetch) {
  let session = initialSession;
  let refreshing;
  let stopping = false;
  async function accessToken() {
    if (stopping) throw new Error('Account connection is stopping.');
    if (session.expiresAt > Date.now() + 60000) return session.accessToken;
    if (!refreshing) {
      refreshing = (async () => {
        const next = sessionFromResponse(await authRequest(config, 'token?grant_type=refresh_token',
          {refresh_token: session.refreshToken}, fetchImpl));
        if (stopping) throw new Error('Account connection is stopping.');
        await saveSession(next);
        session = next;
      })().finally(() => { refreshing = null; });
    }
    await refreshing;
    return session.accessToken;
  }
  const secretPath = `/${randomBytes(32).toString('hex')}`;
  const server = http.createServer(async (req, res) => {
    const suffix = req.url?.slice(secretPath.length);
    if (!req.url?.startsWith(`${secretPath}/`) || req.headers.origin ||
        req.headers.host !== `127.0.0.1:${server.address().port}` ||
        !((req.method === 'GET' && suffix === '/v1/models') ||
          (req.method === 'POST' && suffix === '/v1/chat/completions'))) {
      res.writeHead(404).end();
      return;
    }
    const controller = new AbortController();
    res.on('close', () => { if (!res.writableEnded) controller.abort(); });
    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 256 * 1024) { res.writeHead(413).end('Request too large.'); return; }
        chunks.push(chunk);
      }
      const token = await accessToken();
      if (stopping) throw new Error('Account connection is stopping.');
      const response = await fetchImpl(`${config.gatewayUrl}${suffix.slice(3)}`, {
        method: req.method, redirect: 'error', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(120000)]),
        headers: {authorization: `Bearer ${token}`, 'content-type': 'application/json'},
        ...(req.method === 'POST' ? {body: Buffer.concat(chunks)} : {})
      });
      res.writeHead(response.status, {'content-type': response.headers.get('content-type') || 'application/json',
        'cache-control': 'no-store'});
      if (response.body) {
        const stream = Readable.fromWeb(response.body);
        stream.on('error', () => res.destroy());
        stream.pipe(res);
      } else res.end();
    } catch {
      if (res.headersSent) res.destroy();
      else res.writeHead(502).end('Orbit account connection failed. Sign in again if the session has expired.');
    }
  });
  server.headersTimeout = 15000;
  server.requestTimeout = 30000;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  async function stop() {
    stopping = true;
    const closed = new Promise(resolve => server.close(resolve));
    server.closeAllConnections();
    await closed;
    if (refreshing) {
      try { await refreshing; } catch { /* The local session is being closed. */ }
    }
  }
  async function billingUrl(action) {
    if (!['checkout', 'portal'].includes(action)) throw new Error('Unsupported billing action.');
    const token = await accessToken();
    if (stopping) throw new Error('Account connection is stopping.');
    const response = await fetchImpl(`${config.gatewayUrl}/billing/${action}`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000),
      headers: {authorization: `Bearer ${token}`}
    });
    if (stopping) throw new Error('Account connection is stopping.');
    if (!response.ok) throw new Error(`Billing request failed (HTTP ${response.status}).`);
    const data = await response.json();
    let url;
    try { url = new URL(data?.url); } catch { throw new Error('The billing service returned an invalid URL.'); }
    const expected = action === 'checkout' ? 'https://checkout.stripe.com' : 'https://billing.stripe.com';
    if (url.origin !== expected || url.username || url.password) {
      throw new Error('The billing service returned an untrusted URL.');
    }
    return url.href;
  }
  async function models() {
    const token = await accessToken();
    if (stopping) throw new Error('Account connection is stopping.');
    const result = await listAccountModels(config, token, fetchImpl);
    if (stopping) throw new Error('Account connection is stopping.');
    return result;
  }
  async function accountStatus(syncBilling = false) {
    const token = await accessToken();
    if (stopping) throw new Error('Account connection is stopping.');
    const response = await fetchImpl(`${config.gatewayUrl}${syncBilling ? '/billing/reconcile' : '/account'}`, {
      method: syncBilling ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(30000),
      headers: {authorization: `Bearer ${token}`}
    });
    if (stopping) throw new Error('Account connection is stopping.');
    if (!response.ok) throw new Error(`Account status request failed (HTTP ${response.status}).`);
    const data = await response.json();
    if (!['free', 'paid'].includes(data?.tier) || !Number.isSafeInteger(data.used) || data.used < 0 ||
        !Number.isSafeInteger(data.limit) || data.limit < 1 ||
        typeof data.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(data.day)) {
      throw new Error('The Orbit gateway returned an invalid account status.');
    }
    return {tier: data.tier, used: data.used, limit: data.limit, day: data.day};
  }
  return {stop, models, billingUrl, accountStatus, url: `http://127.0.0.1:${server.address().port}${secretPath}/v1`};
}

module.exports = {normalizeAccountConfig, signUp, signIn, listAccountModels, createAccountProxy};
