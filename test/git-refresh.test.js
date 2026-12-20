const test = require('node:test');
const assert = require('node:assert/strict');
const { createGitRefresh, parseNumstat, withOldNames, NUMSTAT_ARGV } = require('../git-refresh');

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
  const out = parseNumstat('1\t2\ta.js\0-\t-\tlogo.png\0' + '30\t4\tsrc/b.js\0');
  assert.deepEqual(out.changedFiles.map(f => f.file), ['src/b.js', 'a.js', 'logo.png']);
  assert.deepEqual([out.totalAdded, out.totalDeleted], [31, 6]);
  assert.deepEqual(parseNumstat('').changedFiles, []);
});

test('a renamed file is listed under its new name, opens against the old one and is committed whole', async (t) => {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const { execFile, execFileSync } = require('child_process');
  const { commitPathsArgv } = require('../git-staging');
  const { createEditorLauncher } = require('../editor-launcher');
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wooton-rename-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: root, encoding: 'utf8' });
  const body = Array.from({ length: 20 }, (_, i) => `line ${i}`).join('\n') + '\n';
  git('init', '-q');
  fs.mkdirSync(path.join(root, 'pkg'));
  fs.writeFileSync(path.join(root, 'pkg/run.go'), body);
  fs.writeFileSync(path.join(root, 'other.go'), 'x\n');
  git('add', '.');
  git('commit', '-qm', 'i');
  git('mv', 'pkg/run.go', 'pkg/запуск.go');
  fs.appendFileSync(path.join(root, 'pkg/запуск.go'), 'more\n');
  fs.writeFileSync(path.join(root, 'other.go'), 'y\n');

  const { changedFiles } = parseNumstat(git(...NUMSTAT_ARGV));
  assert.deepEqual(changedFiles.find(f => f.from), { file: 'pkg/запуск.go', from: 'pkg/run.go', added: 1, deleted: 0 });

  const launched = [];
  const launcher = createEditorLauncher({
    fs, os, platform: 'linux', tmpDir: os.tmpdir(), log: { warn() {} },
    execFile: (file, args, options, done) => (file === 'git' ? execFile(file, args, options, done) : (launched.push(args), done(null, ''))),
  });
  await launcher.open({ id: 'vscode', kind: 'vscode', label: 'VS Code', bin: 'code', data: 'none' }, root, 'pkg/запуск.go');
  const copy = launched.flat().find(a => a.includes('wooton-diff'));
  assert.equal(fs.readFileSync(copy, 'utf8'), body);

  git(...commitPathsArgv('rename', withOldNames(['pkg/запуск.go'], changedFiles)));
  assert.equal(git('status', '--porcelain'), ' M other.go\n');
});
