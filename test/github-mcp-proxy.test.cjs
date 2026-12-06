const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const {createGitHubMcpProxy} = require('../github-mcp-proxy.cjs');

test('proxies MCP requests without exposing the token to the client', async () => {
  const upstream = http.createServer((req, res) => {
    assert.equal(req.url, '/mcp/readonly');
    assert.equal(req.headers.authorization, 'Bearer synthetic-token');
    assert.equal(req.headers['mcp-session-id'], 'session');
    assert.equal(req.headers['x-untrusted'], undefined);
    req.resume();
    req.on('end', () => {
      res.writeHead(200, {'content-type': 'text/event-stream', 'mcp-session-id': 'session'});
      res.end('data: mock\n\n');
    });
  });
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  const proxy = await createGitHubMcpProxy('synthetic-token',
    new URL(`http://127.0.0.1:${upstream.address().port}/mcp/readonly`));
  try {
    const response = await fetch(proxy.url, {
      method: 'POST',
      headers: {'mcp-session-id': 'session', 'x-untrusted': 'ignored', authorization: 'Bearer attacker'},
      body: '{}'
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('mcp-session-id'), 'session');
    assert.equal(await response.text(), 'data: mock\n\n');
    assert.equal((await fetch(proxy.url, {headers: {origin: 'https://example.test'}})).status, 404);
    assert.equal((await fetch(`http://127.0.0.1:${proxy.server.address().port}/wrong`)).status, 404);
    assert.equal((await fetch(proxy.url, {method: 'PUT'})).status, 404);
  } finally {
    proxy.server.closeAllConnections();
    await new Promise(resolve => proxy.server.close(resolve));
    upstream.closeAllConnections();
    await new Promise(resolve => upstream.close(resolve));
  }
});
