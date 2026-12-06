const http = require('node:http');
const path = require('node:path');
const {readFile} = require('node:fs/promises');
const {timingSafeEqual} = require('node:crypto');

const MAX_BODY_BYTES = 29 * 1024 * 1024;
const ASSETS = new Map([
  ['/', ['chat.html', 'text/html; charset=utf-8']],
  ['/chat', ['chat.html', 'text/html; charset=utf-8']],
  ['/chat.html', ['chat.html', 'text/html; charset=utf-8']],
  ['/chat.css', ['chat.css', 'text/css; charset=utf-8']],
  ['/chat.js', ['chat.js', 'text/javascript; charset=utf-8']],
  ['/assets/app-icon.png', ['assets/app-icon.png', 'image/png']],
  ['/mobile-bridge.js', ['mobile-bridge.js', 'text/javascript; charset=utf-8']],
  ['/markdown.js', ['markdown.js', 'text/javascript; charset=utf-8']]
]);

function jsonResponse(response, status, value) {
  const body = JSON.stringify(value);
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store'
  });
  response.end(body);
}

function requestBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let length = 0;
    let tooLarge = false;
    request.on('data', chunk => {
      if (tooLarge) return;
      length += chunk.length;
      if (length > MAX_BODY_BYTES) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    request.once('error', reject);
    request.once('end', () => {
      if (tooLarge) {
        const error = new Error('Request body exceeds the 29 MB limit.');
        error.statusCode = 413;
        reject(error);
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        const error = new Error('Request body must be valid JSON.');
        error.statusCode = 400;
        reject(error);
      }
    });
  });
}

function authorized(request, password) {
  const match = request.headers.authorization?.match(/^Basic\s+([A-Za-z0-9+/=]+)$/i);
  if (!match) return false;
  const credentials = Buffer.from(match[1], 'base64');
  const expected = Buffer.from(`opencode:${password}`);
  return credentials.length === expected.length && timingSafeEqual(credentials, expected);
}

function createMobileChatServer({address, password, projectName, chatApi, historyApi, appDirectory}) {
  if (!address || !password || !chatApi || !historyApi || !appDirectory) {
    throw new Error('Mobile chat server configuration is incomplete.');
  }

  const server = http.createServer(async (request, response) => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('X-Frame-Options', 'DENY');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data: blob:; " +
      "media-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; " +
      "form-action 'none'; frame-ancestors 'none'"
    );

    const port = server.address()?.port;
    const expectedHost = `${address}:${port}`;
    if (request.headers.host !== expectedHost) {
      response.writeHead(403);
      response.end();
      return;
    }

    const origin = request.headers.origin;
    if (origin && origin !== `http://${expectedHost}`) {
      response.writeHead(403);
      response.end();
      return;
    }

    if (!authorized(request, password)) {
      response.writeHead(401, {
        'WWW-Authenticate': 'Basic realm="Orbit Mobile Chat", charset="UTF-8"',
        'Content-Length': '0',
        'Cache-Control': 'no-store'
      });
      response.end();
      return;
    }

    const url = new URL(request.url, `http://${expectedHost}`);
    const asset = ASSETS.get(url.pathname);
    if (request.method === 'GET' && asset) {
      try {
        const file = await readFile(path.join(appDirectory, asset[0]));
        response.writeHead(200, {
          'Content-Type': asset[1],
          'Content-Length': file.length
        });
        response.end(file);
      } catch {
        jsonResponse(response, 500, {message: 'The mobile chat files could not be loaded.'});
      }
      return;
    }

    try {
      let result;
      if (request.method === 'GET' && url.pathname === '/api/chat/project-name') {
        result = projectName;
      } else if (request.method === 'GET' && url.pathname === '/api/chat/models') {
        result = await chatApi.listModels();
      } else if (request.method === 'GET' && url.pathname === '/api/chat/sessions') {
        result = await chatApi.listSessions();
      } else if (request.method === 'GET' && url.pathname === '/api/chat/messages') {
        result = await chatApi.getMessages(url.searchParams.get('sessionId'));
      } else if (request.method === 'POST' && url.pathname === '/api/chat/sessions') {
        result = await chatApi.createSession((await requestBody(request)).model);
      } else if (request.method === 'POST' && url.pathname === '/api/chat/prompt') {
        const body = await requestBody(request);
        result = await chatApi.sendPrompt(body.sessionId, body.input);
      } else if (request.method === 'POST' && url.pathname === '/api/chat/wait') {
        result = await chatApi.waitForSession((await requestBody(request)).sessionId);
      } else if (request.method === 'GET' && url.pathname === '/api/chat/permissions') {
        result = await chatApi.listPermissions(url.searchParams.get('sessionId'));
      } else if (request.method === 'GET' && url.pathname === '/api/chat/imported-history') {
        result = await historyApi.list();
      } else if (request.method === 'POST' && url.pathname === '/api/chat/imported-history') {
        const body = await requestBody(request);
        result = await historyApi.import(body.source, body.sourceName);
      } else if (request.method === 'POST' && url.pathname === '/api/chat/permission-reply') {
        const body = await requestBody(request);
        result = await chatApi.replyPermission(body.sessionId, body.requestId, body.reply);
      } else if (request.method === 'POST' && url.pathname === '/api/chat/model') {
        const body = await requestBody(request);
        result = await chatApi.setModel(body.sessionId, body.model);
      } else if (request.method === 'POST' && url.pathname === '/api/chat/interrupt') {
        result = await chatApi.interrupt((await requestBody(request)).sessionId);
      } else if (request.method === 'GET' &&
          /^\/api\/chat\/imported-history\/[0-9a-f-]{36}$/i.test(url.pathname)) {
        result = await historyApi.get(url.pathname.split('/').pop());
      } else {
        jsonResponse(response, 404, {message: 'Mobile chat route not found.'});
        return;
      }
      jsonResponse(response, 200, result ?? null);
    } catch (error) {
      jsonResponse(response, error.statusCode || 500, {
        message: error.message || 'The mobile chat request failed.'
      });
    }
  });

  server.timeout = 0;
  return server;
}

module.exports = {createMobileChatServer};
