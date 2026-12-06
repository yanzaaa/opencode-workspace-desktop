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
  if (!response.ok) {
    let detail = null;
    try { detail = await response.json(); } catch { /* not JSON */ }
    if (detail?.error_code === 'captcha_failed') {
      const error = new Error('Orbit needs a quick human check before signing in.');
      error.code = 'CAPTCHA_REQUIRED';
      throw error;
    }
    throw new Error(`Account service request failed (HTTP ${response.status}).`);
  }
  const data = await response.json();
  if (!data || typeof data !== 'object') throw new Error('Account service returned an invalid response.');
  return data;
}

function withCaptcha(body, captchaToken) {
  if (captchaToken === undefined) return body;
  if (typeof captchaToken !== 'string' || !/^[A-Za-z0-9._:-]{1,4096}$/.test(captchaToken)) {
    throw new Error('The verification check returned an invalid token.');
  }
  return {...body, gotrue_meta_security: {captcha_token: captchaToken}};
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

async function signUp(config, email, password, fetchImpl = fetch, captchaToken) {
  await authRequest(config, 'signup', withCaptcha(validateCredentials(email, password), captchaToken), fetchImpl);
}

async function signIn(config, email, password, fetchImpl = fetch, captchaToken) {
  return sessionFromResponse(await authRequest(config, 'token?grant_type=password',
    withCaptcha(validateCredentials(email, password), captchaToken), fetchImpl));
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
  async function billingUrl(action, plan) {
    if (!['checkout', 'portal'].includes(action)) throw new Error('Unsupported billing action.');
    if (plan !== undefined && (action !== 'checkout' || !PLAN_ID.test(plan))) throw new Error('Unsupported plan.');
    const token = await accessToken();
    if (stopping) throw new Error('Account connection is stopping.');
    const response = await fetchImpl(`${config.gatewayUrl}/billing/${action}`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000),
      headers: {authorization: `Bearer ${token}`, ...(plan ? {'content-type': 'application/json'} : {})},
      ...(plan ? {body: JSON.stringify({plan})} : {})
    });
    if (stopping) throw new Error('Account connection is stopping.');
    if (!response.ok) throw new Error(await gatewayError(response, 'Billing request failed'));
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
    const credits = Number.isSafeInteger(data.credits) && data.credits >= 0 ? data.credits : 0;
    const plan = data.plan && typeof data.plan === 'object' && PLAN_ID.test(data.plan.id) &&
      typeof data.plan.name === 'string' ? {id: data.plan.id, name: data.plan.name.slice(0, 40)} : null;
    return {tier: data.tier, used: data.used, limit: data.limit, day: data.day, credits, plan,
      subscribed: data.subscribed === true};
  }
  async function plans() {
    return listPlans(config, fetchImpl);
  }
  return {stop, models, billingUrl, accountStatus, plans, url: `http://127.0.0.1:${server.address().port}${secretPath}/v1`};
}

const PLAN_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;

async function gatewayError(response, fallback) {
  try {
    const message = (await response.json())?.error?.message;
    if (typeof message === 'string' && message.length < 300) return message;
  } catch { /* Fall back to the status code. */ }
  return `${fallback} (HTTP ${response.status}).`;
}

// Public plan catalog: the free allowance plus the operator's Stripe plans with live prices.
async function listPlans(config, fetchImpl = fetch) {
  const response = await fetchImpl(`${config.gatewayUrl}/plans`, {
    redirect: 'error', signal: AbortSignal.timeout(20000)
  });
  if (response.status === 404) return {billing: false, free: null, plans: []};
  if (!response.ok) throw new Error(await gatewayError(response, 'Plans are unavailable'));
  const data = await response.json();
  const text = (value, max) => typeof value === 'string' ? value.slice(0, max) : '';
  const count = value => Number.isSafeInteger(value) && value > 0 ? value : null;
  const plans = Array.isArray(data?.plans) ? data.plans.slice(0, 12).flatMap(plan => {
    if (!plan || !PLAN_ID.test(plan.id) || !['subscription', 'payment'].includes(plan.mode) ||
        !Number.isSafeInteger(plan.amount) || plan.amount < 0 || !/^[a-z]{3}$/.test(plan.currency)) return [];
    return [{id: plan.id, name: text(plan.name, 40) || plan.id, description: text(plan.description, 200),
      mode: plan.mode, amount: plan.amount, currency: plan.currency,
      interval: ['day', 'week', 'month', 'year'].includes(plan.interval) ? plan.interval : null,
      intervalCount: count(plan.intervalCount) || 1,
      dailyLimit: count(plan.dailyLimit), credits: count(plan.credits)}];
  }) : [];
  return {billing: data?.billing === true, live: data?.live === true,
    free: count(data?.free?.dailyLimit) ? {dailyLimit: data.free.dailyLimit} : null, plans};
}

// Operator-provided public service settings bundled with the app so users only enter email and password.
async function loadManagedService(filePath, readFileImpl = require('node:fs/promises').readFile) {
  let text;
  try { text = await readFileImpl(filePath, 'utf8'); }
  catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  let parsed;
  try { parsed = JSON.parse(text.replace(/^\uFEFF/, '')); }
  catch { throw new Error('The bundled Orbit service settings are not valid JSON.'); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Orbit service settings must be a JSON object.');
  }
  if (Object.keys(parsed).some(key => !['supabaseUrl', 'publishableKey', 'gatewayUrl', 'verifyUrl'].includes(key))) {
    throw new Error('Only supabaseUrl, publishableKey, gatewayUrl, and verifyUrl belong in orbit-service.json. Keep provider secrets on the gateway.');
  }
  const config = normalizeAccountConfig(parsed);
  if (parsed.verifyUrl !== undefined) {
    let url;
    try { url = new URL(String(parsed.verifyUrl)); } catch { url = null; }
    if (!url || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
      throw new Error('verifyUrl in orbit-service.json must be an HTTPS page URL.');
    }
    config.verifyUrl = url.href;
  }
  if (config.publishableKey === 'sb_publishable_REPLACE_ME' ||
      config.supabaseUrl === 'https://your-project.supabase.co' ||
      config.gatewayUrl === 'https://your-gateway.onrender.com/v1') {
    throw new Error('Replace all example values in orbit-service.json before building.');
  }
  return config;
}

function withManagedService(input, service) {
  if (!input || typeof input !== 'object') throw new Error('Enter your email and password.');
  return service ? {...input, ...service} : input;
}

module.exports = {
  normalizeAccountConfig, signUp, signIn, listAccountModels, createAccountProxy,
  loadManagedService, withManagedService, listPlans
};
