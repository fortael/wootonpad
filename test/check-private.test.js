const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { findPrivate, checkRepository } = require('../scripts/check-private');

// Put together here, so that this file passes the check itself.
const mail = (name, host) => [name, host].join('@');
const home = name => ['', 'Users', name, 'app'].join('/');
const found = (text, known, file = 'test/a.test.js') => findPrivate(file, text, known).map(p => p.found);

test('what looks real is found, with its line', () => {
  assert.deepEqual(findPrivate('a.js', `ok\n${home('jsmith')}`).map(p => [p.line, p.what]), [[2, 'a home folder']]);
  assert.deepEqual(found(['C:', 'Users', 'jsmith'].join('\\\\')).length, 1);
  assert.deepEqual(found(mail('jane', 'corp.io')), [mail('jane', 'corp.io')]);
  assert.equal(found(`https://${'corp'}.atlassian${'.net'}/browse/X-1`).length, 1);
  assert.equal(found(`glpat${'-'}${'a'.repeat(20)}`).length, 1);
  assert.equal(found(`DEV${'-'}642`).length, 1);
  assert.equal(found(`DEV${'-'}642`, {}, 'main.js').length, 0, 'only tests are full of made-up tasks');
});

test('made-up values pass', () => {
  for (const text of [home('demo'), '/home/u/x', mail('ann', 'x.example'), mail('git', 'gitlab.com'), 'a@2x.png',
    'https://acme.atlassian.net/browse/DEV-1', 'https://acme.slack.com', 'DEV-123', 'SHA-256']) {
    assert.deepEqual(found(text), [], text);
  }
  assert.deepEqual(found(`${home('jsmith')} // private-ok`), []);
});

test('what only this computer knows: its own words and its sessions', () => {
  const id = '3f7a1b20-4c5d-4e6f-8a9b-0c1d2e3f4a5b';
  assert.deepEqual(found(`At Initech, ${id}`, { words: ['initech'], sessions: new Set([id]) }), [id, 'initech']);
});

test('transcripts, databases and local settings are not committed at all', () => {
  for (const file of ['test/a.jsonl', 'x.db', 'main.log', '.env', 'CLAUDE.local.md', '.claude/settings.local.json']) {
    assert.equal(findPrivate(file, '').length, 1, file);
  }
});

test('nothing in this repository looks like personal data', { skip: !fs.existsSync(path.join(__dirname, '..', '.git')) }, () => {
  assert.deepEqual(checkRepository(), []);
});
