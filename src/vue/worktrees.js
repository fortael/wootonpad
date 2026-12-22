// Working trees in the lists: every tree of one repository under its project.
//
// Which project is a tree of which comes from git, by way of the main process
// (worktrees.js there): `worktreeOf` is the main tree's path, `tree` says what
// it is called and what is checked out. Nothing here reads a path.

/** A tree's folder — its name, whatever it is being used for. */
export function treeName(project) {
  return project?.tree?.name
    || String(project?.projectPath || '').split(/[\\/]/).filter(Boolean).pop() || '';
}

/**
 * What a folder is in the lists: a project, or a group — which is a tree of its
 * own for its sessions, though it is listed with the others as one entry.
 */
export function placeAt(projects, path) {
  const own = projects.find(p => p.projectPath === path);
  if (own || !path) return own;
  const group = projects.flatMap(p => p.groups || []).find(g => g.dir === path);
  return group && { projectPath: group.dir, tree: group.tree };
}

/** The name with the label — what is worked on there — for a single line of text. */
export function treeTitle(project) {
  const alias = project?.tree?.alias;
  return alias ? `${treeName(project)} · ${alias}` : treeName(project);
}

/** The branch, when the name does not already say it. */
export function treeBranch(project) {
  const branch = project?.tree?.branch || '';
  return branch === treeName(project) ? '' : branch;
}

/**
 * The list without the trees, and each project's trees.
 *
 * A tree whose project is not on the list — taken off it — stands by itself.
 *
 * @param {Array<object>} projects
 * @returns {{ tops: Array<object>, linked: Map<string, Array<object>> }}
 */
export function splitTrees(projects) {
  const list = projects || [];
  const paths = new Set(list.map(p => p.projectPath));
  const tops = [];
  const linked = new Map();
  for (const p of list) {
    if (!p.worktreeOf || !paths.has(p.worktreeOf)) { tops.push(p); continue; }
    if (!linked.has(p.worktreeOf)) linked.set(p.worktreeOf, []);
    linked.get(p.worktreeOf).push(p);
  }
  // By folder, not by label: a tree keeps its place when its task changes.
  for (const trees of linked.values()) {
    trees.sort((a, b) => a.projectPath.localeCompare(b.projectPath, undefined, { numeric: true }));
  }
  return { tops, linked };
}
