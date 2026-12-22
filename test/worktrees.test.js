const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { createWorktrees, groupTrees, ALIAS_FILE, GLYPH_FILE } = require('../worktrees');
const { TREE_ICONS, TREE_COLORS } = require('../tree-icons');

/** Files called `name` anywhere under `dir` (`find` is another tool on Windows). */
const filesNamed = (dir, name) => fs.readdirSync(dir, { recursive: true }).filter(f => path.basename(f) === name);

/** A repository with two linked trees: one beside it, one somewhere else. */
function repo(t) {
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'wooton-trees-')));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const main = path.join(home, 'app');
  fs.mkdirSync(main);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: main, stdio: 'pipe' }).toString();
  git('init', '-q', '-b', 'main');
  git('commit', '-q', '--allow-empty', '-m', 'i');
  const beside = path.join(home, 'app2');
  const far = path.join(home, 'elsewhere', 'deep', 'x');
  git('worktree', 'add', '-q', '-b', 'feature/one', beside);
  git('worktree', 'add', '-q', '--detach', far);
  return { home, main, beside, far, git, trees: createWorktrees({ fs }) };
}

test('trees are found wherever they are, from any of them', (t) => {
  const { main, beside, far, trees } = repo(t);
  const seen = trees.treesOf(main).map(x => [x.path, x.branch, x.linked]);
  assert.deepEqual(seen[0], [main, 'main', false]);
  assert.deepEqual(seen.slice(1).sort(), [[beside, 'feature/one', true], [far, '', true]].sort());
  assert.deepEqual(trees.treesOf(far).map(x => x.path), seen.map(x => x[0]));
  assert.equal(trees.treeAt(beside).main, main);
  assert.equal(trees.treeAt(path.dirname(beside)), null);
});

test('a submodule and a plain folder are nobody\'s tree', (t) => {
  const { home, main, trees } = repo(t);
  const sub = path.join(home, 'sub');
  fs.mkdirSync(sub);
  fs.writeFileSync(path.join(sub, '.git'), 'gitdir: ../app/.git\n');
  assert.deepEqual(trees.treesOf(sub), []);
  assert.deepEqual(trees.treesOf(home), []);
  assert.ok(trees.treeAt(main));
});

test('an icon and a color are kept beside the alias, and only known ones', (t) => {
  const { main, beside, git, trees } = repo(t);
  const glyph = p => { const { icon, color, alias } = trees.treeAt(p); return { icon, color, alias }; };
  trees.setAlias(beside, 'Retry');
  assert.equal(trees.setGlyph(beside, { icon: 'tree-pine', color: 'green' }).tree.icon, 'tree-pine');
  assert.deepEqual(glyph(beside), { icon: 'tree-pine', color: 'green', alias: 'Retry' });
  assert.deepEqual(glyph(main), { icon: '', color: '', alias: '' });
  trees.setGlyph(beside, { icon: '../x', color: 'blue' });
  assert.deepEqual(glyph(beside), { icon: '', color: 'blue', alias: 'Retry' });
  const projects = new Map([[main, { sessions: [] }]]);
  groupTrees(projects, { worktrees: trees, hidden: new Set(), parents: {}, remember() {}, entry: p => ({ projectPath: p, sessions: [] }) });
  assert.equal(projects.get(beside).tree.color, 'blue');
  trees.setGlyph(beside, {});
  assert.deepEqual(filesNamed(path.join(main, '.git'), GLYPH_FILE), []);
  assert.equal(git('status', '--porcelain'), '');
});

test('every icon and color on offer can be drawn', () => {
  const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const drawn = read('src/vue/lucide-icons.js');
  const css = read('public/css/tree-glyph.css');
  assert.equal(new Set(TREE_ICONS).size, 42);
  for (const name of TREE_ICONS) assert.ok(drawn.includes(`"${name}": "<`), name);
  for (const name of TREE_COLORS) assert.ok(css.includes(`.sb-icon.sbx-glyph--${name},`), name);
});

test('an alias is kept in git, invisible to status, and leaves with the tree', (t) => {
  const { main, beside, git, trees } = repo(t);
  const inside = path.join(beside, 'src');
  fs.mkdirSync(inside);
  assert.equal(trees.setAlias(inside, ' PROJ-1\n Retry ').tree.path, beside);
  assert.equal(trees.treeAt(beside).alias, 'PROJ-1 Retry');
  assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: beside }).toString(), '');
  trees.setAlias(main, 'Hotfix');
  assert.equal(trees.treeAt(main).alias, 'Hotfix');
  assert.equal(trees.setAlias(main, '').tree.alias, '');
  assert.equal(trees.treeAt(main).alias, '');
  git('worktree', 'remove', beside);
  trees.forget();
  assert.equal(trees.treesOf(main).length, 2);
  assert.deepEqual(filesNamed(path.join(main, '.git'), ALIAS_FILE), []);
  assert.equal(trees.setAlias(os.tmpdir(), 'x').ok, false);
});

test('projects are marked as trees, and missing ones are added', (t) => {
  const { main, beside, far, trees } = repo(t);
  const entry = projectPath => ({ projectPath, sessions: [] });
  const run = (paths, { hidden = [], parents = {} } = {}) => {
    const projects = new Map(paths.map(p => [p, { projectPath: p, sessions: [{}] }]));
    const kept = {};
    groupTrees(projects, { worktrees: trees, hidden: new Set(hidden), parents, remember: (a, b) => { kept[a] = b; }, entry });
    return { projects, kept };
  };
  const { projects, kept } = run([beside]);
  assert.deepEqual([...projects.keys()].sort(), [main, beside, far].sort());
  assert.equal(projects.get(main).worktreeOf, undefined);
  assert.equal(projects.get(beside).worktreeOf, main);
  assert.deepEqual(kept, { [beside]: main, [far]: main });

  // Hidden ones are not brought back, the project itself included.
  assert.deepEqual([...run([main], { hidden: [far] }).projects.keys()], [main, beside]);
  assert.deepEqual([...run([beside], { hidden: [main] }).projects.keys()], [beside]);

  // Unless asked for: the Projects tab lists them, marked.
  const all = new Map([[main, entry(main)]]);
  groupTrees(all, { worktrees: trees, hidden: new Set([far]), showHidden: true, parents: {}, remember() {}, entry });
  assert.deepEqual([...all.values()].map(p => !!p.hidden), [false, ...trees.treesOf(main).slice(1).map(x => x.path === far)]);
});

test('a removed tree keeps its sessions under its project', (t) => {
  const { main, trees } = repo(t);
  const gone = '/gone/tree';
  const projects = new Map([
    [gone, { projectPath: gone, sessions: [{}] }],
    ['/gone/empty', { projectPath: '/gone/empty', sessions: [] }],
    [`${main}/.claude/worktrees/w`, { projectPath: `${main}/.claude/worktrees/w`, sessions: [{}] }],
  ]);
  groupTrees(projects, {
    worktrees: trees, hidden: new Set(), parents: { [gone]: main, '/gone/empty': main }, remember() {}, entry: p => ({ projectPath: p, sessions: [] }),
  });
  assert.equal(projects.get(gone).worktreeOf, main);
  assert.equal(projects.get(gone).tree.gone, true);
  assert.equal(projects.has('/gone/empty'), false);
  assert.equal(projects.get(`${main}/.claude/worktrees/w`).worktreeOf, main);
});

test('links saved with a branch are read from git, in every tree, and follow the branch', (t) => {
  const { main, beside, git, trees } = repo(t);
  const url = 'https://gitlab.com/g/a/-/merge_requests/1#note;x';
  git('config', '--add', 'branch.feature/one.wooton-link', url);
  git('config', '--add', 'branch.feature/one.wooton-link', 'https://j.co/browse/DEV-1');
  git('remote', 'add', 'origin', 'git@gitlab.com:g/a.git');
  trees.forget();
  assert.deepEqual(trees.treeAt(beside).links, [url, 'https://j.co/browse/DEV-1']);
  assert.deepEqual(trees.treeAt(beside).remotes, ['git@gitlab.com:g/a.git']);
  assert.deepEqual(trees.treeAt(main).links, []);
  // A quote has to be escaped in the config section name; Windows cannot hold
  // one in the ref's file name, so there the rename alone is what is checked.
  git('branch', '-m', 'feature/one', process.platform === 'win32' ? 'odd-name' : 'odd"name');
  trees.forget();
  assert.equal(trees.treeAt(beside).links.length, 2);
});
