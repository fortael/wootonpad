const test = require('node:test');
const assert = require('node:assert/strict');
const { createGitRefresh, parseNumstat } = require('../git-refresh');

function setup({ visible = null, projects = { s: ['/p'] }, refreshGit } = {}) {
  const git = [];
  const rows = [];
  const r = createGitRefresh({
    projectsOf: id => projects[id] || [],
    refreshGit: refreshGit || (async (p) => { git.push(p); }),
    refreshRow: id => rows.push(id),
    visibleSession: () => visible,
  });
  return { r, git, rows };
}

test('git is read when a turn ends and when a session stops to ask', async () => {
  const { r, git, rows } = setup();
  await r.onStatus('s', { state: 'running' });
  assert.deepEqual(git, []);
  await r.onStatus('s', { state: 'requires_action' });
  await r.onStatus('s', { state: 'running' });
  await r.onStatus('s', { state: 'idle' });
  await r.onStatus('s', { state: 'idle' });
  assert.deepEqual(git, ['/p', '/p']);
  assert.deepEqual(rows, ['s', 's']);
});

test('opening an idle session is not a reason to read', async () => {
  const { r, git } = setup();
  await r.onStatus('s', { state: 'idle' });
  assert.deepEqual(git, []);
});

test('a group session reads every project it spans', async () => {
  const { r, git } = setup({ projects: { g: ['/a', '/b'] } });
  await r.onStatus('g', { state: 'running' });
  await r.onStatus('g', { state: 'idle' });
  assert.deepEqual(git, ['/a', '/b']);
});

test('the tick reads only for the session on screen, and only while it works', async () => {
  const { r, git } = setup({ visible: 's', projects: { s: ['/p'], other: ['/q'] } });
  await r.tick();
  await r.onStatus('other', { state: 'running' });
  await r.tick();
  assert.deepEqual(git, []);
  await r.onStatus('s', { state: 'running' });
  await r.tick();
  assert.deepEqual(git, ['/p']);
});

test('asked again mid-read, it reads once more after, not twice at once', async () => {
  let release;
  let reads = 0;
  const { r } = setup({
    visible: 's',
    refreshGit: () => { reads++; return new Promise((res) => { release = res; }); },
  });
  r.onStatus('s', { state: 'running' });
  const first = r.tick();
  r.tick();
  r.tick();
  assert.equal(reads, 1);
  release();
  await new Promise(res => setImmediate(res));
  assert.equal(reads, 2);
  release();
  await first;
  assert.equal(reads, 2);
});

test('numstat: totals, biggest change first, binaries counted as files', () => {
  const out = parseNumstat('1\t2\ta.js\n-\t-\tlogo.png\n30\t4\tsrc/b.js');
  assert.deepEqual(out.changedFiles.map(f => f.file), ['src/b.js', 'a.js', 'logo.png']);
  assert.deepEqual([out.totalAdded, out.totalDeleted], [31, 6]);
  assert.deepEqual(parseNumstat('').changedFiles, []);
});
