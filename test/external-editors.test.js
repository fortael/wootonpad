const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, execFile } = require('child_process');
const e = require('../external-editors');
const { createEditorLauncher } = require('../editor-launcher');

const posixOnly = { skip: process.platform === 'win32' && 'macOS and Linux only: Windows offers no external editor' };

const fakeFs = (dirs, files = []) => ({
  readdirSync: (d) => { if (!dirs[d]) throw new Error('ENOENT'); return dirs[d]; },
  existsSync: f => files.includes(f),
});

test('macOS: finds apps in both folders, skips one without its launcher', () => {
  const found = e.findEditors({
    platform: 'darwin', home: '/Users/u',
    fs: fakeFs(
      { '/Applications': ['Zed.app', 'Visual Studio Code.app', 'Airmail.app'], '/Users/u/Applications': ['GoLand.app'] },
      ['/Applications/Zed.app/Contents/MacOS/cli', '/Users/u/Applications/GoLand.app/Contents/MacOS/goland'],
    ),
  });
  assert.deepEqual(found.map(x => x.id), ['goland', 'zed']);
});

test('Linux looks on PATH; Windows offers nothing', () => {
  const env = { home: '/h', envPath: '/a:/b', fs: fakeFs({}, ['/b/code']) };
  assert.deepEqual(e.findEditors({ platform: 'linux', ...env }).map(x => x.bin), ['/b/code']);
  assert.deepEqual(e.findEditors({ platform: 'win32', ...env }), []);
});

test('first changed line', () => {
  assert.equal(e.firstChangedLine('a\nb\nc', 'a\nX\nc'), 2);
  assert.equal(e.firstChangedLine('', 'new'), 1);
  assert.equal(e.firstChangedLine('a\nb\nc', 'a'), 1);
});

test('a file stays inside its project', posixOnly, () => {
  assert.equal(e.fileInside('/p', 'src/a.js'), '/p/src/a.js');
  for (const bad of ['../x', '/etc/passwd', 'a/../../x', '', 'a\0b']) assert.equal(e.fileInside('/p', bad), null);
});

test('the IDE script never holds a path as text', () => {
  const name = '/p/"; "rm -rf".execute(); "${1}.js';
  const script = e.jetbrainsScript({ root: '/p', file: name, report: '/r' });
  assert.ok(!script.includes('rm -rf'));
  assert.ok(script.includes(Buffer.from(name).toString('base64')));
});

test('commands per editor', () => {
  const of = (kind, target) => e.openCommands({ kind, bin: 'ed', app: '/A.app' }, '/p', target);
  const file = { file: '/p/a', oldCopy: '/old/a', line: 4 };
  assert.deepEqual(of('zed', file), [['ed', ['--diff', '/old/a', '/p/a:4', '/p']]]);
  assert.deepEqual(of('zed'), [['ed', ['/p']]]);
  assert.deepEqual(of('vscode', file), [['ed', ['/p']], ['ed', ['-r', '--diff', '/old/a', '/p/a']]]);
  assert.deepEqual(of('vscode'), [['ed', ['/p']]]);
  assert.deepEqual(of('folder', file), [['open', ['-a', '/A.app', '/p/a']]]);
});

test('VS Code windows that already hold the project', posixOnly, () => {
  const io = {
    realpath: p => p.replace('/link', '/code'),
    readText: () => JSON.stringify({ folders: [{ path: '../code/app' }, { path: '/z' }] }),
  };
  const state = {
    folders: [{ folderUri: 'file:///code' }, { folderUri: 'file:///code/app2' }, { folderUri: 'vscode-remote://x/code/app' }],
    workspaces: [{ configURIPath: 'file:///ws/a.code-workspace' }],
  };
  const of = (s, root = '/code/app') => e.vscodeWindowsFor(s, root, io).map(w => w.open);
  assert.deepEqual(of(state), ['/ws/a.code-workspace', '/code']);
  state.folders.push({ folderUri: 'file:///link/app' });
  assert.deepEqual(of(state), ['/link/app', '/ws/a.code-workspace', '/code']);
  assert.deepEqual(of(state, '/elsewhere'), []);
  assert.deepEqual(of(undefined), []);
});

test('the pick is per project, and the last one is the default', () => {
  const installed = [{ id: 'zed' }, { id: 'goland' }];
  let saved = e.rememberEditor(null, '/go', 'goland');
  assert.equal(e.chosenEditor(saved, '/other', installed), 'goland');
  saved = e.rememberEditor(saved, '/other', 'none');
  assert.equal(e.chosenEditor(saved, '/go', installed), 'goland');
  assert.equal(e.chosenEditor(saved, '/other', installed), 'none');
  assert.equal(e.chosenEditor(saved, '/go', [{ id: 'zed' }]), 'none');
  assert.equal(e.chosenEditor(undefined, '/go', installed), 'none');
});

test('launcher: changed, new, deleted and outside files', async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wooton-editor-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: root });
  git('init', '-q');
  fs.writeFileSync(path.join(root, 'a.txt'), 'one\ntwo\n');
  fs.writeFileSync(path.join(root, 'gone.txt'), 'bye\n');
  git('add', '.'); git('commit', '-qm', 'i');
  fs.writeFileSync(path.join(root, 'a.txt'), 'one\nTWO\n');
  fs.writeFileSync(path.join(root, 'new.txt'), 'hi\n');
  fs.rmSync(path.join(root, 'gone.txt'));

  let ran = [];
  const launcher = createEditorLauncher({
    fs, os, platform: 'linux', tmpDir: os.tmpdir(),
    execFile: (file, args, opts, cb) => {
      if (file === 'git') return execFile(file, args, opts, cb);
      ran.push(args);
      return cb(null, '');
    },
  });
  const vscode = { kind: 'vscode', bin: 'code', label: 'VS Code' };
  const diffOf = async (file) => {
    ran = [];
    assert.deepEqual(await launcher.open(vscode, root, file), { ok: true });
    return ran[1].slice(2).map(f => fs.readFileSync(f, 'utf8'));
  };
  assert.deepEqual(await diffOf('a.txt'), ['one\ntwo\n', 'one\nTWO\n']);
  assert.deepEqual(await diffOf('new.txt'), ['', 'hi\n']);
  assert.deepEqual(await diffOf('gone.txt'), ['bye\n', '']);

  ran = [];
  await launcher.open({ kind: 'zed', bin: 'zed', label: 'Zed' }, root, 'a.txt');
  const [flag, old, changed, project] = ran[0];
  assert.deepEqual([ran.length, project, flag, changed], [1, root, '--diff', `${path.join(root, 'a.txt')}:2`]);
  assert.equal(fs.readFileSync(old, 'utf8'), 'one\ntwo\n');

  ran = [];
  assert.equal((await launcher.open(vscode, root, '../x')).ok, false);
  assert.deepEqual(ran, []);
  // The copies live in the git folder and are no change of their own.
  assert.ok(!git('status', '--short').toString().includes('wooton-diff'));
});
