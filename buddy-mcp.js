// buddy-mcp.js — Buddy's tools, served to agents outside the app.
//
// Inside WootonPad the tools live in this process and reach Buddy without a
// socket (wooton-mcp.js). This puts the same ones behind a local HTTP address,
// so any agent that speaks MCP — a plain `claude` in a terminal, another
// editor — can find a session, read what it did or start a group one.
//
// Off until switched on, under the search on Buddy's tab. It can start agents and read
// every transcript, so reaching it takes more than being on this machine:
//
//   - it listens on 127.0.0.1 only, never on the network;
//   - every request carries a bearer token, which the copied connection holds;
//   - a request with a browser's `Origin`, or a `Host` that is not ours, is
//     refused — that is a web page trying its luck through DNS rebinding.
//
// The port and the token are kept, because a connection pasted into another
// tool's config has to go on working tomorrow. A port someone else took is
// therefore an error to show rather than a reason to move quietly.
//
// Stateless: a server and a transport per request, as the MCP SDK wants it
// when there is nothing to remember between calls. The tool rules (auto / ask
// / off) are read then too, so a change in Settings applies at once.

const http = require('http');
const crypto = require('crypto');

const DEFAULT_PORT = 47615;
const MCP_PATH = '/mcp';
const SERVER_NAME = 'wooton';
const MAX_BODY_BYTES = 1024 * 1024;
const HOST = '127.0.0.1';

let deps = {
  log: null,
  /** () => ({ enabled, port, token }|null) */
  load: () => null,
  save: () => {},
  /** () => Promise<McpServer> — a fresh one, with the rules of this moment. */
  createServer: null,
  onChange: () => {},
};

let server = null;
let state = 'off';
let error = '';
/** Who called last, for the line in the app: { name, at }. */
let lastUse = null;

function configure(next) {
  deps = { ...deps, ...next };
}

function config() {
  return { enabled: false, port: DEFAULT_PORT, token: '', ...(deps.load() || {}) };
}

function setState(next, why = '') {
  state = next;
  error = why;
  deps.onChange(status());
}

/** Compared in constant time; lengths differ only for a token that is not ours. */
function tokenMatches(header, token) {
  const given = Buffer.from(String(header || ''));
  const wanted = Buffer.from(`Bearer ${token}`);
  return !!token && given.length === wanted.length && crypto.timingSafeEqual(given, wanted);
}

/** Why a request is turned away, as an HTTP status, or 0 to let it in. */
function refusal(req, { port, token }) {
  if (req.headers.origin) return 403;
  if (![`${HOST}:${port}`, `localhost:${port}`].includes(req.headers.host)) return 403;
  if (!tokenMatches(req.headers.authorization, token)) return 401;
  if ((req.url || '').split('?')[0] !== MCP_PATH) return 404;
  // No stream to open and no session to delete: nothing is kept between calls.
  if (req.method !== 'POST') return 405;
  return 0;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) { reject(new Error('too large')); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (err) { reject(err); }
    });
    req.on('error', reject);
  });
}

function noteUse(body) {
  const messages = Array.isArray(body) ? body : [body];
  const hello = messages.find(m => m?.method === 'initialize');
  const name = hello?.params?.clientInfo?.name || lastUse?.name || '';
  lastUse = { name, at: Date.now() };
  deps.onChange(status());
}

async function handle(req, res, settings) {
  const fail = (code, message) => {
    res.writeHead(code, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message }, id: null }));
  };
  const code = refusal(req, settings);
  if (code) { fail(code, http.STATUS_CODES[code]); return; }

  let body;
  try { body = await readBody(req); } catch { fail(400, 'Bad request'); return; }
  noteUse(body);

  const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  let mcp;
  res.on('close', () => { transport.close(); mcp?.close(); });
  try {
    mcp = await deps.createServer();
    await mcp.connect(transport);
    await transport.handleRequest(req, res, body);
  } catch (err) {
    deps.log?.warn(`[buddy-mcp] request failed: ${err.message}`);
    if (!res.headersSent) fail(500, 'Internal error');
  }
}

function listen(settings) {
  return new Promise((resolve, reject) => {
    const next = http.createServer((req, res) => { handle(req, res, settings); });
    next.once('error', reject);
    next.listen(settings.port, HOST, () => {
      next.removeListener('error', reject);
      resolve(next);
    });
  });
}

async function start() {
  if (server || state === 'starting') return status();
  const settings = config();
  setState('starting');
  try {
    const next = await listen(settings);
    // Switched off while the port was being opened.
    if (state !== 'starting') { next.close(); return status(); }
    server = next;
    deps.log?.info(`[buddy-mcp] listening on ${HOST}:${settings.port}`);
    setState('on');
  } catch (err) {
    deps.log?.warn(`[buddy-mcp] could not listen on ${settings.port}: ${err.message}`);
    setState('error', err.code === 'EADDRINUSE'
      ? `Port ${settings.port} is taken, perhaps by another copy of the app.`
      : err.message);
  }
  return status();
}

function stop() {
  server?.close();
  server?.closeAllConnections();
  server = null;
  setState('off');
}

/** The switch. The first time on makes the token the connection carries. */
async function setEnabled(enabled) {
  const settings = config();
  deps.save({ ...settings, enabled, token: settings.token || crypto.randomBytes(24).toString('hex') });
  if (enabled) return start();
  stop();
  return status();
}

/** A free port in place of a taken one. Connections made before need copying again. */
async function changePort() {
  stop();
  const probe = http.createServer();
  const port = await new Promise((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, HOST, () => { const p = probe.address().port; probe.close(() => resolve(p)); });
  });
  deps.save({ ...config(), port });
  return setEnabled(true);
}

/** At launch: back on if it was left on. */
function restore() {
  if (config().enabled) start();
}

/** For a shell: adds the server to Claude Code for every project. */
function claudeCommand(url, token) {
  return `claude mcp add --transport http --scope user ${SERVER_NAME} ${url} --header "Authorization: Bearer ${token}"`;
}

/** The same two steps for the app to run itself — see `account-buddy-mcp`. */
function addArgv() {
  const { port, token } = config();
  return ['mcp', 'add', '--transport', 'http', '--scope', 'user', SERVER_NAME, `http://${HOST}:${port}${MCP_PATH}`,
    '--header', `Authorization: Bearer ${token}`];
}

const removeArgv = () => ['mcp', 'remove', '--scope', 'user', SERVER_NAME];

/** For every other client's config file. */
function clientJson(url, token) {
  return JSON.stringify({
    mcpServers: { [SERVER_NAME]: { type: 'http', url, headers: { Authorization: `Bearer ${token}` } } },
  }, null, 2);
}

/**
 * @returns {{ state: 'off'|'starting'|'on'|'error', error: string, address: string,
 *   command: string, json: string, lastUse: { name: string, at: number }|null }}
 */
function status() {
  const { port, token } = config();
  const url = `http://${HOST}:${port}${MCP_PATH}`;
  return {
    state,
    error,
    address: `${HOST}:${port}`,
    command: token ? claudeCommand(url, token) : '',
    json: token ? clientJson(url, token) : '',
    lastUse,
  };
}

module.exports = { configure, setEnabled, changePort, restore, stop, status, addArgv, removeArgv, DEFAULT_PORT };
