// A repository's working trees, as git keeps them — wherever they are on disk.
//
// `git worktree add` can put a tree anywhere, so a path says nothing about what
// it belongs to. Git knows: the main tree's `.git/worktrees/<id>/` has a folder
// per linked tree, naming where it is, and a linked tree's `.git` is a file
// pointing back there. Read directly rather than by running git: the lists ask
// about every project on every refresh.
//
// Git has a description for a branch and none for a tree, so an alias — what is
// being worked on in this tree now — is a file of ours in the tree's own folder
// inside `.git`. It never shows up as a change, every tool on the machine can
// read it, and `git worktree remove` takes it away with the tree.

const path = require('path');
const { LINK_KEY } = require('./work-links');
const { parseGlyph } = require('./tree-icons');

const ALIAS_FILE = 'wooton-alias';
/** Its icon and color, kept the same way — tree-icons.js. */
const GLYPH_FILE = 'wooton-icon';
const ALIAS_MAX = 120;
/** How long an answer is good for; one refresh asks about a tree many times. */
const TTL_MS = 2000;

// Trees the Claude CLI makes, for one that is gone and git no longer lists.
const CLI_TREE = /^(.+?)[\\/]\.claude[\\/]worktrees[\\/][^\\/]+[\\/]?$/;

// A path keeps the form it came in: POSIX for a WSL project, whatever the host.
const lib = p => (p.startsWith('/') ? path.posix : path);
const resolveFrom = (base, p) => (lib(p).isAbsolute(p) ? lib(p).normalize(p) : lib(base).join(base, p));
const baseName = p => p.split(/[\\/]/).filter(Boolean).pop() || p;

/**
 * What the lists need out of a repository's config: the links saved for each
 * branch (work-links.js) and where its remotes are. Only lines of that shape
 * are read; writing is git's job.
 */
function parseConfig(text) {
  const links = new Map();
  const remotes = [];
  let branch = null;
  let remote = false;
  for (const line of String(text || '').split(/\r?\n/)) {
    const section = line.match(/^\s*\[\s*([\w.-]+)(?:\s+"((?:[^"\\]|\\.)*)")?\s*\]/);
    if (section) {
      const name = (section[2] || '').replace(/\\(.)/g, '$1');
      branch = section[1].toLowerCase() === 'branch' ? name : null;
      remote = section[1].toLowerCase() === 'remote';
      continue;
    }
    const entry = line.match(/^\s*([\w-]+)\s*=\s*(.*?)\s*$/);
    if (!entry) continue;
    const key = entry[1].toLowerCase();
    // Git quotes a value with a # or a ; in it.
    const value = entry[2].replace(/^"(.*)"$/, '$1').replace(/\\(.)/g, '$1');
    if (branch && key === LINK_KEY) links.set(branch, [...(links.get(branch) || []), value]);
    if (remote && key === 'url') remotes.push(value);
  }
  return { links, remotes };
}

/**
 * @param {{ fs: object, hostPath?: (p: string) => string, now?: () => number }} deps
 */
function createWorktrees({ fs, hostPath = p => p, now = Date.now }) {
  const cache = new Map();
  const cached = (key, make) => {
    const hit = cache.get(key);
    if (hit && now() - hit.at < TTL_MS) return hit.value;
    const value = make();
    cache.set(key, { at: now(), value });
    return value;
  };

  const read = (p) => { try { return fs.readFileSync(hostPath(p), 'utf8').trim(); } catch { return null; } };
  const exists = (p) => { try { return fs.existsSync(hostPath(p)); } catch { return false; } };
  const isDir = (p) => { try { return fs.statSync(hostPath(p)).isDirectory(); } catch { return false; } };

  /** The folders git keeps for the tree at `root`: its own, and the shared one. */
  function gitDirs(root) {
    const dotGit = lib(root).join(root, '.git');
    if (isDir(dotGit)) return { own: dotGit, common: dotGit };
    const pointer = read(dotGit)?.match(/^gitdir:\s*(.+)$/m);
    if (!pointer) return null;
    const own = resolveFrom(root, pointer[1]);
    const common = read(lib(own).join(own, 'commondir'));
    // A submodule has the same kind of file, and no shared folder: it is a
    // repository of its own.
    return common ? { own, common: resolveFrom(own, common) } : null;
  }

  function describe(root, own, main, config) {
    const head = read(lib(own).join(own, 'HEAD')) || '';
    const branch = head.match(/^ref: refs\/heads\/(.+)$/)?.[1] || '';
    return {
      path: root,
      main,
      linked: root !== main,
      name: baseName(root),
      branch,
      alias: read(lib(own).join(own, ALIAS_FILE)) || '',
      ...parseGlyph(read(lib(own).join(own, GLYPH_FILE))),
      links: config.links.get(branch) || [],
      remotes: config.remotes,
    };
  }

  /** Every tree of the repository `root` is in, the main one first. */
  function treesOf(root) {
    const dirs = gitDirs(root);
    // A bare repository has no main tree to hang the others on.
    if (!dirs || baseName(dirs.common) !== '.git') return [];
    return cached(dirs.common, () => {
      const { common } = dirs;
      const main = lib(common).dirname(common);
      const config = parseConfig(read(lib(common).join(common, 'config')));
      const out = [describe(main, common, main, config)];
      let ids = [];
      try { ids = fs.readdirSync(hostPath(lib(common).join(common, 'worktrees'))); } catch { /* only the one */ }
      for (const id of ids) {
        const own = lib(common).join(common, 'worktrees', id);
        const pointer = read(lib(own).join(own, 'gitdir'));
        if (!pointer) continue;
        const tree = lib(common).dirname(resolveFrom(own, pointer));
        if (exists(tree)) out.push(describe(tree, own, main, config));
      }
      return out;
    });
  }

  /** The tree at exactly this folder, or null. */
  const treeAt = root => treesOf(root).find(t => t.path === root) || null;

  /** The tree a folder inside it belongs to, or null. */
  function treeAround(folder) {
    let at = folder;
    for (;;) {
      const tree = treeAt(at);
      if (tree) return tree;
      const up = lib(at).dirname(at);
      if (up === at) return null;
      at = up;
    }
  }

  /** Keep a line of ours with the tree `folder` is in; an empty one takes the file away. */
  function keep(folder, name, text, change) {
    const tree = treeAround(folder);
    if (!tree) return { ok: false, error: `Not in a git working tree: ${folder}` };
    const { own } = gitDirs(tree.path);
    const file = hostPath(lib(own).join(own, name));
    try {
      if (text) fs.writeFileSync(file, text + '\n');
      else fs.rmSync(file, { force: true });
    } catch (err) {
      return { ok: false, error: err.message };
    }
    cache.clear();
    return { ok: true, tree: { ...tree, ...change } };
  }

  /** Name the tree `folder` is in; an empty alias takes the name off. */
  function setAlias(folder, alias) {
    const text = String(alias || '').replace(/\s+/g, ' ').trim().slice(0, ALIAS_MAX);
    return keep(folder, ALIAS_FILE, text, { alias: text });
  }

  /** Give the tree `folder` is in an icon and a color; neither has to be there. */
  function setGlyph(folder, { icon, color } = {}) {
    const glyph = parseGlyph(`${icon || ''} ${color || ''}`);
    return keep(folder, GLYPH_FILE, [glyph.icon, glyph.color].filter(Boolean).join(' '), glyph);
  }

  return { treesOf, treeAt, treeAround, setAlias, setGlyph, forget: () => cache.clear() };
}

/**
 * Mark the projects that are trees of one repository, and add the trees and
 * main projects that are missing: opening a project shows all of its trees,
 * those nothing has been done in yet included.
 *
 * Each gets `tree: { name, alias, icon, color, branch, links, gone }`, and a linked one
 * `worktreeOf`, the main tree's path.
 *
 * @param {Map<string, object>} projects  by path; added to and trimmed in place
 * @param {{ worktrees: object, hidden: Set<string>, showHidden?: boolean, parents: object,
 *   remember: (tree: string, main: string) => void, entry: (p: string) => object }} ctx
 *   `showHidden` lists hidden trees too, marked `hidden`.
 *   `parents` is what `remember` was told before: a tree that has been removed
 *   still has sessions, and git no longer says whose it was
 */
function groupTrees(projects, { worktrees, hidden, showHidden = false, parents, remember, entry }) {
  const mains = new Set();
  const label = t => ({ name: t.name, alias: t.alias, icon: t.icon, color: t.color, branch: t.branch, links: t.links, gone: false });
  for (const [root, project] of [...projects]) {
    if (project.isGroupContainer) continue;
    const tree = worktrees.treeAt(root);
    if (tree) {
      mains.add(tree.main);
      project.tree = label(tree);
      if (tree.linked) project.worktreeOf = tree.main;
      continue;
    }
    const main = parents[root] || root.match(CLI_TREE)?.[1];
    if (!main) continue;
    // Removed, and nothing was ever said in it.
    if (!project.sessions.length) { projects.delete(root); continue; }
    project.tree = { name: baseName(root), alias: '', branch: '', links: [], gone: true };
    project.worktreeOf = main;
  }
  for (const main of mains) {
    const trees = worktrees.treesOf(main);
    if (trees.length < 2) continue;
    for (const tree of trees) if (tree.linked && parents[tree.path] !== main) remember(tree.path, main);
    // A project taken off the list does not come back for its trees' sake.
    if (hidden.has(main)) continue;
    for (const tree of trees) {
      const off = hidden.has(tree.path);
      if (projects.has(tree.path) || (off && !showHidden)) continue;
      projects.set(tree.path, {
        ...entry(tree.path), tree: label(tree), ...(tree.linked ? { worktreeOf: main } : {}), ...(off ? { hidden: true } : {}),
      });
    }
  }
}

module.exports = { createWorktrees, groupTrees, ALIAS_FILE, GLYPH_FILE };
