const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const FILE = pathToFileURL(path.join(__dirname, '..', 'src', 'vue', 'drafts.js')).href;
let seq = 0;
/** A fresh copy of the module, as after a restart, over the same storage. */
const fresh = () => import(`${FILE}?copy=${++seq}`);

function fakeStorage() {
  const data = new Map();
  globalThis.localStorage = { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v) };
}

test('a draft is kept per session and survives a restart', async () => {
  fakeStorage();
  const a = await fresh();
  a.setDraftText('one', 'half a tho');
  a.setDraftText('two', 'other');
  a.setDraftText('two', '');
  a.flushDrafts();
  const b = await fresh();
  assert.equal(b.draftText('one'), 'half a tho');
  assert.equal(b.draftText('two'), '', 'a sent or cleared draft is gone');
});

test('the oldest drafts give way, and attachments stay in memory', async () => {
  fakeStorage();
  const d = await fresh();
  for (let i = 0; i < 105; i++) d.setDraftText(`s${i}`, 'x');
  assert.equal(d.draftText('s0'), '');
  assert.equal(d.draftText('s104'), 'x');
  d.setDraftFiles('s1', [{ id: 1 }]);
  assert.equal(d.draftFiles('s1').length, 1);
  d.setDraftFiles('s1', []);
  assert.deepEqual(d.draftFiles('s1'), []);
  d.flushDrafts();
});

test('typing with nothing focused goes to the composer; shortcuts and fields do not', async () => {
  const { isStrayTyping } = await fresh();
  const body = {};
  assert.ok(isStrayTyping({ key: 'с' }, body, body));
  assert.ok(!isStrayTyping({ key: 'с' }, { tagName: 'INPUT' }, body));
  assert.ok(!isStrayTyping({ key: 'c', metaKey: true }, body, body));
  assert.ok(!isStrayTyping({ key: 'Escape' }, body, body));
  assert.ok(!isStrayTyping({ key: ' ' }, body, body));
});
