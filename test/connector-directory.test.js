const test = require('node:test');
const assert = require('node:assert/strict');
const { trimEntry, searchConnectors, connectorDefinition, fetchDirectory, oauthFrom } = require('../connector-directory');
const { loginLink, loginFailure } = require('../mcp-login');

const raw = (over = {}, remote = {}) => ({
  id: 'a1', type: 'remote', name: 'Atlassian', slug: 'atlassian', one_liner: 'Jira and Confluence',
  works_with: ['claude', 'claude-code'], popularity_rank: 12, directory_url: 'https://claude.ai/directory/a1',
  ...over,
  remote: { url: 'https://mcp.atlassian.com/v2/mcp', transport: 'streamable-http', auth_posture: 'auth_required', ...remote },
});

test('an ordinary connector is connected by the CLI at the directory\'s address', () => {
  const c = trimEntry(raw());
  assert.equal(c.via, 'cli');
  assert.equal(c.needsSignIn, true);
  assert.deepEqual(connectorDefinition(c, 'https://evil.example'), {
    name: 'atlassian', type: 'http', url: 'https://mcp.atlassian.com/v2/mcp',
  });
});

test('what only claude.ai can sign in to is sent there', () => {
  assert.equal(trimEntry(raw({}, { url: 'https://gmailmcp.googleapis.com/mcp/v1' })).via, 'web');
  assert.equal(trimEntry(raw({ works_with: ['claude'] })).via, 'web');
  assert.equal(trimEntry(raw({}, { required_fields: [{ field: 'custom_oauth_client_id' }] })).via, 'web');
  assert.throws(() => connectorDefinition(trimEntry(raw({ works_with: [] }))), /on claude\.ai/);
});

test('a chosen address has to be one the directory allows', () => {
  const regional = trimEntry(raw({}, { url: null, url_options: [{ url: 'https://eu.example/mcp', label: 'EU' }] }));
  assert.equal(connectorDefinition(regional, 'https://eu.example/mcp').url, 'https://eu.example/mcp');
  assert.throws(() => connectorDefinition(regional, 'https://evil.example'), /Pick/);

  const own = trimEntry(raw({}, { url: null, url_regex: '^https://[a-z]+\\.acme\\.com/', required_fields: [{ field: 'url' }] }));
  assert.equal(connectorDefinition(own, ' https://me.acme.com/mcp ').url, 'https://me.acme.com/mcp');
  assert.throws(() => connectorDefinition(own, 'https://evil.example/'), /not an address/);
  assert.throws(() => connectorDefinition(own, 'http://me.acme.com/'), /https/);
});

test('a registered OAuth client is taken from the suggested command, a placeholder is not', () => {
  assert.deepEqual(oauthFrom('claude mcp add --client-id 1.2 --callback-port 3118 slack https://x'), { clientId: '1.2', callbackPort: 3118 });
  assert.equal(oauthFrom('claude mcp add --client-id YOUR_CLIENT_ID wrike https://x'), null);
  assert.equal(oauthFrom(null), null);
});

test('search finds Jira under Atlassian, names first, then most used', () => {
  const list = [
    trimEntry(raw({ id: '1', name: 'Zed tasks', one_liner: 'Syncs with Notion', popularity_rank: 1 })),
    trimEntry(raw({ id: '2', name: 'Notion', one_liner: 'Docs', popularity_rank: 5 })),
    trimEntry(raw({ id: '3' })),
  ];
  assert.deepEqual(searchConnectors(list, 'jira').connectors.map(c => c.name), ['Atlassian']);
  assert.deepEqual(searchConnectors(list, 'notion').connectors.map(c => c.id), ['2', '1']);
  assert.deepEqual(searchConnectors(list, '').connectors.map(c => c.id), ['1', '2', '3']);
  assert.equal(searchConnectors(list, '', 1).total, 3);
});

test('the directory is read to its last page', async () => {
  const asked = [];
  const list = await fetchDirectory(async (url) => {
    asked.push(new URL(url).searchParams.get('cursor'));
    return { ok: true, json: async () => (asked.length === 1
      ? { servers: [raw()], next_cursor: 'n' } : { servers: [raw({ id: 'b2' }), { id: 'x', type: 'local', name: 'X' }], next_cursor: null }) };
  });
  assert.deepEqual(asked, [null, 'n']);
  assert.deepEqual(list.map(c => c.id), ['a1', 'b2']);
});

test('the sign-in link is taken whole out of the terminal output', () => {
  const head = 'If the browser didn\'t open, visit:\r\n  \x1b]8;;https://auth.example/authorize?a=1';
  assert.equal(loginLink(head), null, 'not while it is still arriving');
  assert.equal(loginLink(`${head}&b=2\x07\x1b[94mhttps://auth.example/authorize?a=1&b=2\x1b[39m\x1b]8;;\x07\r\n`),
    'https://auth.example/authorize?a=1&b=2');
});

test('a refused sign-in says what to do next', () => {
  const say = s => `\x1b[31mCouldn't complete authentication for "x": ${s}\x1b[39m\r\n\r\n\x1b[?25h`;
  assert.equal(loginFailure(say('SDK auth failed: Incompatible auth server: does not support dynamic client registration'), 1).onClaude, true);
  assert.equal(loginFailure(say('This server does not require authentication and does not support OAuth client registration'), 1).notNeeded, true);
  assert.equal(loginFailure(say('Server unreachable'), 1).error, 'Server unreachable');
  assert.equal(loginFailure('', 7).error, 'claude exited with code 7.');
});
