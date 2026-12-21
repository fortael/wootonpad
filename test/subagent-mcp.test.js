const test = require('node:test');
const assert = require('node:assert/strict');
const { subagentMcpContext, serversNote, STARTUP_MS } = require('../subagent-mcp');

/** A clock that only moves when slept on, and servers that come up at a time. */
function world(upAt, startAt = 0) {
  let time = startAt;
  return {
    get time() { return time; },
    now: () => time,
    sleep: async (ms) => { time += ms; },
    status: async () => [{ name: 'gmail', status: 'connected' }, { name: 'jira', status: time >= upAt ? 'connected' : 'pending' }],
  };
}
const ask = (w, more) => subagentMcpContext({ agentType: 'general-purpose', startedAt: 0, now: w.now, sleep: w.sleep, status: w.status, ...more });

test('a sub-agent waits for a server that is still connecting', async () => {
  const w = world(12000);
  assert.match(await ask(w), /Connected: gmail, jira\./);
  assert.equal(w.time, 12000);
});

test('it starts anyway once the session has had its time, and is told', async () => {
  const w = world(Infinity);
  assert.match(await ask(w), /Still connecting: jira\./);
  assert.equal(w.time, STARTUP_MS);
});

test('a server reconnecting later holds nothing up', async () => {
  const w = world(Infinity, STARTUP_MS + 1);
  await ask(w);
  assert.equal(w.time, STARTUP_MS + 1);
});

test('agents without MCP and stopped sessions do not wait', async () => {
  const w = world(Infinity);
  assert.equal(await ask(w, { agentType: 'web-fetch' }), '');
  await ask(w, { stopped: () => true });
  assert.equal(w.time, 0);
});

test('a failed server and one that needs a sign-in are named', () => {
  const note = serversNote([{ name: 'gitlab', status: 'failed' }, { name: 'slack', status: 'needs-auth' }, { name: 'x', status: 'disabled' }]);
  assert.match(note, /Failed to connect: gitlab\./);
  assert.match(note, /sign in: slack\./);
  assert.doesNotMatch(note, /Connected:|\bx\b/);
  assert.equal(serversNote([]), '');
});
