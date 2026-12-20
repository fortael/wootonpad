// What Claude is told about a project: the two CLAUDE.md files it reads there.
//
//   CLAUDE.md          in the repository, the same for everyone who works on it
//                      (some keep it in .claude/, which counts as the same one)
//   CLAUDE.local.md    beside it and only here: the CLI reads it, git must not
//
// Keeping the second out of git is done in `.git/info/exclude`: a line in
// .gitignore would itself be a change to the repository.

const FILES = { project: ['CLAUDE.md', '.claude/CLAUDE.md'], mine: ['CLAUDE.local.md'] };

/**
 * @param {{ fs: object, hostPath: (p: string) => string, join: (...p: string[]) => string,
 *   git: (projectPath: string, argv: string[]) => string }} deps
 */
function createProjectInstructions({ fs, hostPath, join, git }) {
  const read = (p) => { try { return fs.readFileSync(hostPath(p), 'utf8'); } catch { return null; } };

  /** The file of one scope: the one there is, or the one to be made. */
  function locate(projectPath, scope) {
    const names = FILES[scope];
    if (!names) throw new Error(`No such instructions: ${scope}`);
    const name = names.find(n => read(join(projectPath, n)) !== null) || names[0];
    const filePath = join(projectPath, name);
    const content = read(filePath);
    return { scope, name, filePath, exists: content !== null, content: content || '' };
  }

  const list = projectPath => Object.keys(FILES).map((scope) => {
    const { content, ...file } = locate(projectPath, scope);
    const lines = content.split('\n');
    return {
      ...file,
      lines: content ? lines.length - (content.endsWith('\n') ? 1 : 0) : 0,
      // The first thing it says that is not its own heading.
      preview: (lines.find(l => l.trim() && !/^(#|<!--|---)/.test(l.trim())) || '').trim().slice(0, 160),
    };
  });

  function keepOutOfGit(projectPath, name) {
    try { git(projectPath, ['check-ignore', '-q', name]); return; } catch { /* not ignored, or not a repository */ }
    let exclude;
    try { exclude = git(projectPath, ['rev-parse', '--path-format=absolute', '--git-path', 'info/exclude']).trim(); } catch { return; }
    const before = read(exclude) || '';
    fs.mkdirSync(hostPath(exclude.replace(/[\\/][^\\/]+$/, '')), { recursive: true });
    fs.writeFileSync(hostPath(exclude), `${before}${before && !before.endsWith('\n') ? '\n' : ''}${name}\n`);
  }

  function save(projectPath, scope, content) {
    const file = locate(projectPath, scope);
    if (scope === 'mine') keepOutOfGit(projectPath, file.name);
    fs.writeFileSync(hostPath(file.filePath), String(content));
    return file.filePath;
  }

  return { list, locate, save };
}

module.exports = { createProjectInstructions };
