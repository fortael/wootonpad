const test = require('node:test');
const assert = require('node:assert/strict');
const { groupForks } = require('../src/vue/session-forks.js');

const at = min => new Date(Date.UTC(2026, 0, 1, 0, min)).toISOString();
const chat = (sessionId, slug, created, modified) => ({ sessionId, slug, created: at(created), modified: at(modified) });
const ids = items => items.map(i => [i.session.sessionId, i.forks.map(f => f.sessionId)]);

test('sessions without a shared slug stay rows of their own', () => {
  const list = [chat('a', null, 0, 1), chat('b', null, 0, 2), chat('c', 'x', 0, 3)];
  assert.deepEqual(ids(groupForks(list)), [['a', []], ['b', []], ['c', []]]);
});

test('with nothing running, the one last worked in stands for the conversation', () => {
  const list = [chat('a', 'x', 0, 1), chat('b', 'x', 5, 9), chat('c', 'x', 6, 7)];
  assert.deepEqual(ids(groupForks(list)), [['b', ['c', 'a']]]);
});

test('a running one leads over a later stopped one', () => {
  const list = [chat('a', 'x', 0, 1), chat('b', 'x', 5, 9)];
  assert.deepEqual(ids(groupForks(list, new Set(['a']))), [['a', ['b']]]);
});

test('two running ones do not trade places as they reply', () => {
  const live = new Set(['a', 'b']);
  assert.deepEqual(ids(groupForks([chat('a', 'x', 0, 1), chat('b', 'x', 5, 9)], live)), [['a', ['b']]]);
  assert.deepEqual(ids(groupForks([chat('a', 'x', 0, 20), chat('b', 'x', 5, 9)], live)), [['a', ['b']]]);
});
