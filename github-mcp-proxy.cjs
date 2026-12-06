const http = require('node:http');
const https = require('node:https');
const {randomBytes} = require('node:crypto');
const {Transform} = require('node:stream');

const MAX_REQUEST_BYTES = 8 * 1024 * 1024;
const REQUEST_HEADERS = ['accept', 'content-type', 'mcp-session-id', 'mcp-protocol-version', 'last-event-id'];
const RESPONSE_HEADERS = ['content-type', 'mcp-session-id', 'mcp-protocol-version', 'cache-control', 'retry-after'];

async function createGitHubMcpProxy(token, target = new URL('https://api.githubcopilot.com/mcp/readonly')) {
  const secretPath = `/${randomBytes(32).toString('hex')}`;
  const transport = target.protocol === 'https:' ? https : http;
  const server = http.createServer((req, res) => {
    if (req.url !== secretPath || !['GET', 'POST', 'DELETE'].includes(req.method) ||
        req.headers.origin || req.headers.host !== `127.0.0.1:${server.address().port}`) {
      res.writeHead(404).end();
      return;
    }
    const headers = {authorization: `Bearer ${token}`};
    for (const name of REQUEST_HEADERS) if (req.headers[name]) headers[name] = req.headers[name];
    const upstream = transport.request(target, {method: req.method, headers}, response => {
      const responseHeaders = {};
      for (const name of RESPONSE_HEADERS) if (response.headers[name]) responseHeaders[name] = response.headers[name];
      res.writeHead(response.statusCode, responseHeaders);
      response.on('error', () => res.destroy());
      response.pipe(res);
    });
    upstream.on('error', () => {
      if (res.headersSent) res.destroy();
      else res.writeHead(502).end('GitHub MCP request failed.');
    });
    res.on('close', () => {
      if (!res.writableEnded) upstream.destroy();
    });
    let bytes = 0;
    const limiter = new Transform({
      transform(chunk, encoding, callback) {
        bytes += chunk.length;
        if (bytes > MAX_REQUEST_BYTES) callback(new Error('Request too large.'));
        else callback(null, chunk);
      }
    });
    limiter.on('error', () => {
      upstream.destroy();
      if (!res.headersSent) res.writeHead(413).end('Request too large.');
      else res.destroy();
    });
    req.on('error', () => upstream.destroy());
    req.pipe(limiter).pipe(upstream);
  });
  server.headersTimeout = 15000;
  server.requestTimeout = 30000;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return {server, url: `http://127.0.0.1:${server.address().port}${secretPath}`};
}

module.exports = {createGitHubMcpProxy};
