const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createDesktopArchive, desktopSessionsDir } = require('../desktop-archive');

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wooton-desktop-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const org = path.join(dir, 'acc', 'org');
  fs.mkdirSync(org, { recursive: true });
  const state = { seen: null, calls: [] };
  let clock = 1;
  const write = (name, body) => {
    const file = path.join(org, name);
    fs.writeFileSync(file, typeof body === 'string' ? body : JSON.stringify(body));
    fs.utimesSync(file, ++clock, clock);
  };
  const archive = createDesktopArchive({
    fs, dir, load: () => state.seen, save: (s) => { state.seen = s; },
    setArchived: (id, on) => state.calls.push([id, on]),
  });
  const sync = () => { state.calls = []; archive.sync(); return state.calls; };
  return { write, sync };
}

test('the first look takes over what is archived and leaves the rest alone', (t) => {
  const { write, sync } = setup(t);
  write('local_1.json', { cliSessionId: 'a', isArchived: true, priorCliSessionIds: ['a0'] });
  write('local_2.json', { cliSessionId: 'b', isArchived: false });
  write('scheduled-tasks.json', { cliSessionId: 'c', isArchived: true });
  assert.deepEqual(sync(), [['a', true], ['a0', true]]);
  assert.deepEqual(sync(), [], 'brought back here, it stays back');
});

test('later changes are followed both ways, and a half-written file is not one', (t) => {
  const { write, sync } = setup(t);
  write('local_1.json', { cliSessionId: 'a', isArchived: true });
  sync();
  write('local_1.json', '{"cliSessionId":"a","isArch');
  assert.deepEqual(sync(), []);
  write('local_1.json', { cliSessionId: 'a', isArchived: false });
  assert.deepEqual(sync(), [['a', false]]);
  write('local_1.json', { cliSessionId: 'a', isArchived: true });
  assert.deepEqual(sync(), [['a', true]]);
});

test('a conversation open in two places is put away when both are', (t) => {
  const { write, sync } = setup(t);
  write('local_1.json', { cliSessionId: 'a', isArchived: true });
  write('local_2.json', { cliSessionId: 'a', isArchived: false });
  assert.deepEqual(sync(), []);
  write('local_2.json', { cliSessionId: 'a', isArchived: true });
  assert.deepEqual(sync(), [['a', true]]);
});

test('the desktop app keeps its data where the system keeps such things', () => {
  assert.equal(desktopSessionsDir({ platform: 'darwin', home: '/u' }), path.join('/u', 'Library', 'Application Support', 'Claude', 'claude-code-sessions'));
  assert.equal(desktopSessionsDir({ platform: 'linux', home: '/u' }), path.join('/u', '.config', 'Claude', 'claude-code-sessions'));
});
