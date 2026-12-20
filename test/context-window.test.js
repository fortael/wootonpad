const test = require('node:test');
const assert = require('node:assert/strict');
const { contextPercent, formatContextLabel, contextTokensFor } = require('../src/vue/context-window.js');
const { store } = require('../src/vue/store.js');

test.beforeEach(() => {
  store.contextUsage = new Map();
  store.projects = [];
});

test('a session that knows its own window is measured against it', () => {
  const session = { sessionId: 's1', contextTokens: 175_085, contextLimit: 1_000_000 };
  assert.equal(contextPercent(session.contextTokens, session), 18);
  assert.match(formatContextLabel(session.contextTokens, session), /175k of 1000k/);
});

test('a live session wins over the transcript — the same numbers its footer draws', () => {
  const session = { sessionId: 's1', contextTokens: 175_085, contextLimit: 0 };
  store.contextUsage.set('s1', { totalTokens: 180_000, maxTokens: 1_000_000 });
  assert.equal(contextTokensFor(session), 180_000);
  assert.equal(contextPercent(contextTokensFor(session), session), 18);
});

test('with nothing recorded it falls back to the standard window', () => {
  const session = { sessionId: 's2', contextTokens: 100_000 };
  assert.equal(contextPercent(session.contextTokens, session), 50);
  assert.equal(contextTokensFor(session), 100_000);
});

test('no usage yet draws no ring at all', () => {
  assert.equal(contextPercent(0, { sessionId: 's3' }), null);
  assert.equal(formatContextLabel(0, { sessionId: 's3' }), '');
});

test('with no window of its own, a row is measured against the largest one seen', () => {
  store.projects = [
    { sessions: [{ sessionId: 'a', contextTokens: 10_000 }] },
    { sessions: [{ sessionId: 'b', contextTokens: 300_000, contextLimit: 1_000_000 }] },
  ];
  const unknown = { sessionId: 'c', contextTokens: 175_085 };
  assert.equal(contextPercent(unknown.contextTokens, unknown), 18);
});
