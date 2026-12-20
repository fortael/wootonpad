const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');

const buddyMcp = require('../buddy-mcp');
const wootonMcp = require('../wooton-mcp');
const { toolPolicy } = require('../tool-policy');

const freePort = () => new Promise((resolve) => {
  const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

let saved;
let asked;
async function serve({ mcpTools, allow = true } = {}) {
  saved = { enabled: false, port: await freePort(), token: '' };
  asked = [];
  wootonMcp.configure({
    listProjects: () => [{ projectPath: '/work/api', name: 'api', sessionCount: 2 }],
    deleteSession: () => ({ ok: true }),
  });
  buddyMcp.configure({
    load: () => saved,
    save: (next) => { saved = next; },
    createServer: async () => wootonMcp.externalMcpServer(
      toolPolicy(wootonMcp.TOOL_NAMES, mcpTools),
      async (name) => { asked.push(name); return allow; },
    ),
    onChange: () => {},
  });
  return buddyMcp.setEnabled(true);
}

/** One JSON-RPC call, by raw HTTP: fetch will not let a test set Host or Origin. */
function rpc(method, params, headers = {}) {
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method, params });
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port: saved.port, path: '/mcp', method: 'POST',
      headers: {
        'content-type': 'application/json', accept: 'application/json, text/event-stream',
        authorization: `Bearer ${saved.token}`, ...headers,
      },
    }, (res) => {
      let text = '';
      res.on('data', c => { text += c; });
      res.on('end', () => resolve({ code: res.statusCode, body: JSON.parse(text) }));
    });
    req.on('error', reject);
    req.end(body);
  });
}
const call = (name, args = {}) => rpc('tools/call', { name, arguments: args });

test.afterEach(() => buddyMcp.stop());

test('a client with the token lists the tools and runs one', async () => {
  const status = await serve();
  assert.equal(status.state, 'on');
  assert.equal(status.address, `127.0.0.1:${saved.port}`);
  assert.ok(status.command.includes(saved.token) && status.command.startsWith('claude mcp add'));
  assert.equal(JSON.parse(status.json).mcpServers.wooton.url, `http://127.0.0.1:${saved.port}/mcp`);

  const hello = await rpc('initialize', {
    protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-code', version: '1' },
  });
  assert.equal(hello.body.result.serverInfo.name, 'wooton');
  assert.equal(buddyMcp.status().lastUse.name, 'claude-code');

  const { body } = await rpc('tools/list', {});
  assert.deepEqual(body.result.tools.map(t => t.name).sort(), [...wootonMcp.TOOL_NAMES].sort());
  assert.match((await call('list_projects')).body.result.content[0].text, /@project:\/work\/api/);
});

test('no token, a web page and a foreign host are all turned away', async () => {
  await serve();
  assert.equal((await rpc('tools/list', {}, { authorization: '' })).code, 401);
  assert.equal((await rpc('tools/list', {}, { authorization: 'Bearer nope' })).code, 401);
  assert.equal((await rpc('tools/list', {}, { origin: 'https://evil.example' })).code, 403);
  assert.equal((await rpc('tools/list', {}, { host: `evil.example:${saved.port}` })).code, 403);
});

test("Buddy's rules hold: off is not offered, ask asks and a no is final", async () => {
  await serve({ mcpTools: { list_projects: 'off' }, allow: false });
  const { body } = await rpc('tools/list', {});
  assert.ok(!body.result.tools.some(t => t.name === 'list_projects'));
  const gone = await call('delete_session', { sessionId: 'x' });
  assert.deepEqual(asked, ['delete_session']);
  assert.equal(gone.body.result.isError, true);
  assert.match(gone.body.result.content[0].text, /declined/);
});

test('a taken port is said, and another can be chosen', async () => {
  await serve();
  buddyMcp.stop();
  const { port, token } = saved;
  const squatter = http.createServer();
  await new Promise(r => squatter.listen(port, '127.0.0.1', r));
  const busy = await buddyMcp.setEnabled(true);
  assert.equal(busy.state, 'error');
  assert.match(busy.error, /taken/);
  const moved = await buddyMcp.changePort();
  assert.equal(moved.state, 'on');
  assert.notEqual(saved.port, port);
  assert.equal(saved.token, token, 'the token stays');
  squatter.close();
});
