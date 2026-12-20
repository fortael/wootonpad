const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { createProjectInstructions } = require('../project-instructions');

function setup(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wooton-instructions-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const git = (cwd, argv) => execFileSync('git', argv, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  return { root, git, files: createProjectInstructions({ fs, hostPath: p => p, join: path.join, git }) };
}

test('both files are offered, the one in .claude included', (t) => {
  const { root, files } = setup(t);
  assert.deepEqual(files.list(root).map(f => [f.scope, f.name, f.exists, f.lines]), [['project', 'CLAUDE.md', false, 0], ['mine', 'CLAUDE.local.md', false, 0]]);
  fs.mkdirSync(path.join(root, '.claude'));
  fs.writeFileSync(path.join(root, '.claude/CLAUDE.md'), '# App\n\nUse tabs.\n');
  const [shared] = files.list(root);
  assert.deepEqual([shared.name, shared.exists, shared.lines, shared.preview], ['.claude/CLAUDE.md', true, 3, 'Use tabs.']);
  files.save(root, 'project', 'Use spaces.\n');
  assert.equal(fs.readFileSync(path.join(root, '.claude/CLAUDE.md'), 'utf8'), 'Use spaces.\n');
  assert.throws(() => files.locate(root, '../../etc/passwd'));
});

test('the private one never shows up in git, in any tree of the repository', (t) => {
  const { root, git, files } = setup(t);
  const main = path.join(root, 'app');
  fs.mkdirSync(main);
  git(main, ['init', '-q']);
  git(main, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'i']);
  const tree = path.join(root, 'tree');
  git(main, ['worktree', 'add', '-q', tree]);
  files.save(tree, 'mine', 'Answer in Russian.\n');
  files.save(tree, 'mine', 'Answer in Russian, please.\n');
  files.save(main, 'mine', 'x\n');
  assert.equal(git(tree, ['status', '--porcelain']), '');
  assert.equal(git(main, ['status', '--porcelain']), '');
  assert.equal(fs.readFileSync(path.join(main, '.git/info/exclude'), 'utf8').match(/CLAUDE\.local\.md/g).length, 1);
  assert.equal(files.locate(tree, 'mine').content, 'Answer in Russian, please.\n');
  // Not a repository: nothing to keep it out of.
  files.save(root, 'mine', 'y');
  assert.equal(files.locate(root, 'mine').content, 'y');
});
