// The side effects of external-editors.js: the git copy, the processes, and
// the conversation with a JetBrains IDE.

const path = require('path');
const { firstChangedLine, fileInside, jetbrainsScript, openCommands, vscodeWindowsFor } = require('./external-editors');
const { parseNumstat, NUMSTAT_ARGV } = require('./git-refresh');

const COPIES = 'wooton-diff';        // inside the repository's git folder
const COMMAND_MS = 20000;
const IDE_START_MS = 90000;

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * @param {{fs, os, execFile, platform: string, tmpDir: string}} deps
 */
function createEditorLauncher({ fs, os, execFile, platform, tmpDir, log = console }) {
  const run = (file, args, options = {}) => new Promise((resolve, reject) => {
    execFile(file, args, { timeout: COMMAND_MS, ...options }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
  });

  const git = (root, args) => run('git', args, { cwd: root, encoding: 'buffer', maxBuffer: 32 * 1024 * 1024 });

  /** The committed version of `file`, empty for one git has never seen. */
  const committed = (root, file) => git(root, ['show', `HEAD:${file}`])
    .catch(async () => {
      // It may have been renamed since.
      const { changedFiles } = parseNumstat(await git(root, NUMSTAT_ARGV));
      return git(root, ['show', `HEAD:${changedFiles.find(f => f.file === file).from}`]);
    })
    .catch(() => Buffer.alloc(0));

  async function writeCopy(root, kind, file, content) {
    const gitDir = String(await git(root, ['rev-parse', '--absolute-git-dir'])).trim();
    const copy = fileInside(path.join(gitDir, COPIES, kind), file);
    fs.mkdirSync(path.dirname(copy), { recursive: true });
    fs.writeFileSync(copy, content);
    return copy;
  }

  // Where an IDE keeps the socket it takes commands on while it runs.
  function ideSocketDir(editor) {
    const info = JSON.parse(fs.readFileSync(path.join(editor.app, 'Contents/Resources/product-info.json'), 'utf8'));
    return path.join(os.homedir(), 'Library/Caches/JetBrains', info.dataDirectoryName);
  }

  function ideRunning(dir) {
    try {
      if (!fs.existsSync(path.join(dir, '.port'))) return false;
      // The socket file outlives a crash; the process does not.
      process.kill(Number(fs.readFileSync(path.join(dir, '.pid'), 'utf8')), 0);
      return true;
    } catch { return false; }
  }

  /** True when the IDE took the script. */
  async function runInIde(editor, root, file) {
    const dir = ideSocketDir(editor);
    if (ideRunning(dir)) {
      await run('open', ['-a', editor.app]);
    } else {
      // Given a script while closed, the IDE would start only to run it.
      await run('open', ['-a', editor.app, root]);
      const until = Date.now() + IDE_START_MS;
      while (!ideRunning(dir)) {
        if (Date.now() > until) return false;
        await wait(500);
      }
    }
    const work = fs.mkdtempSync(path.join(tmpDir, 'wooton-ide-'));
    const script = path.join(work, 'show-changes.groovy');
    const report = path.join(work, 'report');
    try {
      fs.writeFileSync(script, jetbrainsScript({ root, file: file || '', report }));
      await run(editor.bin, ['ideScript', script], { timeout: IDE_START_MS });
      const said = fs.existsSync(report) ? fs.readFileSync(report, 'utf8') : 'the IDE did not run it';
      if (said !== 'ok') log.warn(`[editor] ${editor.id}: ${said}`);
      return said === 'ok';
    } catch (err) {
      log.warn(`[editor] ${editor.id}: ${err.message}`);
      return false;
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
  }

  /** What to hand VS Code so that a window already holding `root` is used. */
  async function vscodeWindow(editor, root) {
    let windows = [];
    try {
      const data = path.join(os.homedir(), platform === 'darwin' ? 'Library/Application Support' : '.config', editor.data);
      const state = JSON.parse(fs.readFileSync(path.join(data, 'User/globalStorage/storage.json'), 'utf8'));
      windows = vscodeWindowsFor(state.backupWorkspaces, root, {
        realpath: p => fs.realpathSync(p), readText: p => fs.readFileSync(p, 'utf8'),
      });
    } catch { /* never run, or kept elsewhere */ }
    // The project's own folder is right whether or not its window is open.
    if (windows.every(w => w.open === w.folder && path.relative(w.folder, root) === '')) return windows[0]?.open || root;
    // The list keeps windows closed since VS Code started. This takes a second
    // or two, so it is asked only when there is another window to choose.
    const status = String(await run(editor.bin, ['--status']).catch(() => ''));
    const open = windows.find(w => status.includes(`Folder (${path.basename(w.folder)})`));
    return open ? open.open : root;
  }

  /**
   * Show a project's changes in `editor`: those of `file`, or all of them.
   * @returns {Promise<{ok: boolean, error?: string}>}
   */
  async function open(editor, root, file = null) {
    try {
      const full = file ? fileInside(root, file) : null;
      if (file && !full) return { ok: false, error: `Not in this project: ${file}` };

      if (editor.kind === 'jetbrains' && platform === 'darwin' && await runInIde(editor, root, full)) return { ok: true };

      const target = { file: full };
      if (editor.kind === 'vscode') target.window = await vscodeWindow(editor, root);
      if (full && editor.kind !== 'folder') {
        const old = await committed(root, file);
        target.oldCopy = await writeCopy(root, 'HEAD', file, old);
        if (fs.existsSync(full)) {
          target.line = firstChangedLine(old.toString('utf8'), fs.readFileSync(full, 'utf8'));
        } else {
          // Deleted: there is only the old half, next to an empty new one.
          target.file = editor.kind === 'zed' ? target.oldCopy : await writeCopy(root, 'deleted', file, '');
        }
      }
      for (const [bin, args] of openCommands(editor, root, target)) await run(bin, args);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: `${editor.label} did not open: ${err.message.trim().split('\n')[0]}` };
    }
  }

  return { open };
}

module.exports = { createEditorLauncher };
