// Reviewing a project's uncommitted changes in the user's own editor.
//
// What each family can be asked to do from outside differs, and the difference
// is the whole module:
//
//   jetbrains  `ideScript` runs a Groovy script inside the IDE that is already
//              open, so the IDE shows its own Commit window and its own git
//              diff, in the window of the right project.
//   vscode     Has a two-file diff on its command line, and no way to open the
//              Source Control view. The committed half is a copy kept in the
//              repository's .git folder: anywhere else, VS Code asks whether
//              the file's folder is to be trusted.
//   zed        Has a two-file diff on its command line as well. The project
//              goes in the same command: it picks the window the diff lands in,
//              which would otherwise go by the folder the launcher runs from.
//   folder     An app we know nothing more about than that it opens things.

const path = require('path');
const { fileURLToPath } = require('url');

// `apps`: what the bundle is called in an Applications folder, without .app.
// `data`: VS Code's and its forks' settings folder.
// `bin`: the launcher, inside the bundle on macOS and on PATH on Linux.
const EDITORS = [
  { id: 'phpstorm', label: 'PhpStorm', kind: 'jetbrains', apps: /^PhpStorm\b/i, bin: 'phpstorm' },
  { id: 'goland', label: 'GoLand', kind: 'jetbrains', apps: /^GoLand\b/i, bin: 'goland' },
  { id: 'webstorm', label: 'WebStorm', kind: 'jetbrains', apps: /^WebStorm\b/i, bin: 'webstorm' },
  { id: 'rustrover', label: 'RustRover', kind: 'jetbrains', apps: /^RustRover\b/i, bin: 'rustrover' },
  { id: 'idea', label: 'IntelliJ IDEA', kind: 'jetbrains', apps: /^IntelliJ IDEA\b/i, bin: 'idea' },
  { id: 'pycharm', label: 'PyCharm', kind: 'jetbrains', apps: /^PyCharm\b/i, bin: 'pycharm' },
  { id: 'air', label: 'JetBrains Air', kind: 'folder', apps: /^(JetBrains )?Air$/i, bin: 'air' },
  { id: 'zed', label: 'Zed', kind: 'zed', apps: /^Zed\b/i, bin: 'zed', inApp: 'Contents/MacOS/cli' },
  { id: 'vscode', label: 'VS Code', kind: 'vscode', apps: /^Visual Studio Code\b/i, bin: 'code', inApp: 'Contents/Resources/app/bin/code', data: 'Code' },
  { id: 'cursor', label: 'Cursor', kind: 'vscode', apps: /^Cursor$/i, bin: 'cursor', inApp: 'Contents/Resources/app/bin/cursor', data: 'Cursor' },
];

/**
 * The editors on this machine, in the order above.
 *
 * Windows gets none: the launchers there are .cmd files and installers put
 * them in different places, and a picker that fails is worse than no picker.
 *
 * @returns {Array<{id, label, kind, app: string|null, bin: string}>}
 */
function findEditors({ platform, home, envPath = '', fs }) {
  // Both platforms searched here are POSIX, whatever this process runs on.
  const { join } = path.posix;
  const found = [];
  if (platform === 'darwin') {
    const bundles = [];
    for (const dir of ['/Applications', join(home, 'Applications')]) {
      let names = [];
      try { names = fs.readdirSync(dir); } catch { continue; }
      for (const name of names.filter(n => n.endsWith('.app')).sort()) bundles.push({ dir, name });
    }
    for (const editor of EDITORS) {
      for (const { dir, name } of bundles) {
        if (!editor.apps.test(name.slice(0, -4))) continue;
        const app = join(dir, name);
        const bin = join(app, editor.inApp || `Contents/MacOS/${editor.bin}`);
        // Only the launcher of an app opened with `open -a` may be missing.
        if (editor.kind !== 'folder' && !fs.existsSync(bin)) continue;
        found.push({ id: editor.id, label: editor.label, kind: editor.kind, data: editor.data, app, bin });
        break;
      }
    }
  } else if (platform === 'linux') {
    const dirs = envPath.split(':').filter(Boolean);
    for (const editor of EDITORS) {
      const dir = dirs.find(d => fs.existsSync(join(d, editor.bin)));
      if (dir) found.push({ id: editor.id, label: editor.label, kind: editor.kind, data: editor.data, app: null, bin: join(dir, editor.bin) });
    }
  }
  return found;
}

/** 1-based line of `newText` where it first stops matching `oldText`. */
function firstChangedLine(oldText, newText) {
  const a = String(oldText || '').split('\n');
  const b = String(newText || '').split('\n');
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return Math.min(i + 1, Math.max(b.length, 1));
}

/**
 * A path from the changes list, as an absolute one — or null when it would
 * leave the project.
 */
function fileInside(root, file) {
  const rel = String(file || '');
  if (!rel || rel.includes('\0') || path.isAbsolute(rel)) return null;
  const full = path.resolve(root, rel);
  return full.startsWith(path.resolve(root) + path.sep) ? full : null;
}

const groovyString = value =>
  `new String("${Buffer.from(String(value), 'utf8').toString('base64')}".decodeBase64(), "UTF-8")`;

/**
 * The script a JetBrains IDE runs: find the project (the open one that holds
 * the folder, else open it), re-read what git says, then show the diff of
 * `file` — with the rest of the changes behind its next/previous arrows — or
 * the Commit window when there is no file.
 *
 * Paths go in as base64, so nothing in a file name is ever read as code.
 * `report` gets "ok" once the script is under way, or what stopped it; a
 * missing report means the IDE never ran it.
 */
function jetbrainsScript({ root, file = '', report }) {
  return `
import com.intellij.ide.impl.ProjectUtil
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.fileEditor.OpenFileDescriptor
import com.intellij.openapi.project.ProjectManager
import com.intellij.openapi.vcs.ProjectLevelVcsManager
import com.intellij.openapi.vcs.changes.ChangeListManager
import com.intellij.openapi.vcs.changes.VcsDirtyScopeManager
import com.intellij.openapi.vcs.changes.actions.diff.ShowDiffAction
import com.intellij.openapi.vcs.changes.ui.ChangesViewContentManager
import com.intellij.openapi.vfs.LocalFileSystem
import com.intellij.openapi.vfs.VfsUtil
import com.intellij.openapi.wm.WindowManager

def root = ${groovyString(root)}
def file = ${groovyString(file)}
def report = new File(${groovyString(report)})

def real = { String p -> try { new File(p).canonicalPath } catch (ignored) { p } }
def later = { Closure c -> ApplicationManager.application.invokeLater(c as Runnable) }

def showCommit = { project ->
  // Local changes are a window of their own or a tab of Version Control,
  // depending on how the IDE is set up. It knows which.
  def changes = ChangesViewContentManager.LOCAL_CHANGES
  def window = ChangesViewContentManager.getToolWindowFor(project, changes)
  window?.activate({ ChangesViewContentManager.getInstance(project).selectContent(changes, true) } as Runnable)
}

def show = { project ->
  WindowManager.instance.getFrame(project)?.toFront()
  if (!file) { showCommit(project); return }
  def changes = ChangeListManager.getInstance(project).allChanges as List
  def target = real(file)
  def pathOf = { c -> (c.afterRevision ?: c.beforeRevision)?.file?.path }
  changes = changes.sort { pathOf(it) }
  def index = changes.findIndexOf { c ->
    [c.afterRevision, c.beforeRevision].any { it != null && real(it.file.path) == target }
  }
  if (index >= 0) { ShowDiffAction.showDiffForChange(project, changes, index); return }
  def virtual = LocalFileSystem.instance.refreshAndFindFileByPath(file)
  if (virtual != null) new OpenFileDescriptor(project, virtual).navigate(true)
  else showCommit(project)
}

try {
  def here = real(root)
  def project = ProjectManager.instance.openProjects
    .findAll { it.basePath != null && !it.disposed }
    .findAll { def base = real(it.basePath); here == base || here.startsWith(base + File.separator) }
    .max { real(it.basePath).length() }
  report.text = "ok"
  later {
    if (project == null) project = ProjectUtil.openOrImport(root, null, true)
    if (project == null) return
    ProjectLevelVcsManager.getInstance(project).runAfterInitialization {
      // What the agent just wrote may not have reached the IDE yet.
      later {
        def folder = LocalFileSystem.instance.refreshAndFindFileByPath(root)
        if (folder != null) VfsUtil.markDirtyAndRefresh(false, true, true, folder)
        VcsDirtyScopeManager.getInstance(project).markEverythingDirty()
        ChangeListManager.getInstance(project).invokeAfterUpdate(false) { later { show(project) } }
      }
    }
  }
} catch (Throwable e) {
  report.text = e.toString()
}
`;
}

/**
 * The VS Code windows that hold a project, best first: its own folder, then a
 * workspace file or a parent folder it is part of. Asked to open the project,
 * VS Code only recognises the first kind and opens a second window otherwise.
 *
 * @param {object} state storage.json's `backupWorkspaces`: every window opened,
 *   some of them closed since
 * @param {{realpath: (p: string) => string, readText: (p: string) => string}} io
 * @returns {Array<{open: string, folder: string}>} what to pass to the launcher,
 *   and the folder in that window the project is in
 */
function vscodeWindowsFor(state, root, { realpath, readText }) {
  const fromUri = (uri) => { try { return fileURLToPath(uri); } catch { return null; } };
  const real = (p) => { try { return realpath(p); } catch { return p; } };
  const here = real(root);
  const found = [];
  const consider = (folder, open) => {
    if (!folder) return;
    const base = real(folder);
    if (here === base || here.startsWith(base + path.sep)) found.push({ open, folder, own: here === base && open === folder });
  };
  for (const { folderUri } of state?.folders || []) {
    const folder = fromUri(folderUri);
    consider(folder, folder);
  }
  for (const { configURIPath } of state?.workspaces || []) {
    const file = fromUri(configURIPath);
    if (!file) continue;
    let folders = [];
    // One with comments in it does not parse, and is passed over.
    try { folders = JSON.parse(readText(file)).folders || []; } catch { continue; }
    for (const f of folders) consider(f.uri ? fromUri(f.uri) : f.path && path.resolve(path.dirname(file), f.path), file);
  }
  return found
    .sort((a, b) => b.own - a.own || b.folder.length - a.folder.length)
    .map(({ open, folder }) => ({ open, folder }));
}

/**
 * The commands that show `file` (or the project, without one), run in order.
 * For JetBrains this is the fallback, when jetbrainsScript() cannot be run: the
 * IDE's two-file diff, or the project with no window picked.
 *
 * @param {{file: string|null, oldCopy: string|null, line: number, window: string}} target
 *   `window`: what brings the project's window to the front, when not its folder
 * @returns {Array<[string, string[]]>}
 */
function openCommands(editor, root, { file = null, oldCopy = null, line = 1, window = root } = {}) {
  if (editor.kind === 'zed') {
    const at = `${file}:${line}`;
    // Options first: after a path, Zed takes everything for one more path.
    if (file && oldCopy) return [[editor.bin, ['--diff', oldCopy, at, root]]];
    return [[editor.bin, file ? [root, at] : [root]]];
  }
  if (editor.kind === 'vscode') {
    // The folder first: it brings that project's window to the front, or opens
    // it, and -r then means that window.
    const show = [[editor.bin, [window]]];
    if (file && oldCopy) show.push([editor.bin, ['-r', '--diff', oldCopy, file]]);
    else if (file) show.push([editor.bin, ['-r', '--goto', `${file}:${line}`]]);
    return show;
  }
  if (editor.kind === 'jetbrains') {
    const args = file && oldCopy ? ['diff', oldCopy, file] : [root];
    return editor.app ? [['open', ['-na', editor.app, '--args', ...args]]] : [[editor.bin, args]];
  }
  const target = file || root;
  return editor.app ? [['open', ['-a', editor.app, target]]] : [[editor.bin, [target]]];
}

/**
 * The editor for a project out of what is remembered: its own pick, else the
 * last one made anywhere. 'none' is a pick too — the app's own diff.
 */
function chosenEditor(saved, projectPath, installed) {
  const id = saved?.projects?.[projectPath] ?? saved?.last ?? 'none';
  return installed.some(e => e.id === id) ? id : 'none';
}

function rememberEditor(saved, projectPath, id) {
  return { last: id, projects: { ...(saved?.projects || {}), [projectPath]: id } };
}

module.exports = {
  EDITORS, findEditors, firstChangedLine, fileInside, jetbrainsScript,
  openCommands, vscodeWindowsFor, chosenEditor, rememberEditor,
};
