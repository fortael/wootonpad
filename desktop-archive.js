// Sessions archived in the official Claude desktop app, archived here too.
//
// Claude Code itself has no archive: its transcripts say nothing about it. The
// desktop app keeps the flag in a file of its own per session, naming the CLI
// session it belongs to:
//
//   <Claude data>/claude-code-sessions/<account>/<org>/local_<id>.json
//     { cliSessionId, priorCliSessionIds?, isArchived, … }
//
// Those files are only read. The app holds its sessions in memory and writes
// them back whole, so a flag set from outside would be lost, or lose something
// of its own — archiving here stays here.
//
// What is followed is the change, not the state: a session brought back here
// stays back until it is archived there again.

const path = require('path');

function desktopSessionsDir({ platform, home, env = {} }) {
  const data = platform === 'darwin' ? path.join(home, 'Library', 'Application Support')
    : platform === 'win32' ? (env.APPDATA || path.join(home, 'AppData', 'Roaming'))
      : (env.XDG_CONFIG_HOME || path.join(home, '.config'));
  return path.join(data, 'Claude', 'claude-code-sessions');
}

/**
 * @param {{ fs: object, dir: string,
 *   load: () => Record<string, boolean>|null, save: (seen: Record<string, boolean>) => void,
 *   setArchived: (sessionId: string, archived: boolean) => void,
 *   onChange?: () => void, log?: object }} deps
 *   `load`/`save` keep what each session was when last looked at
 */
function createDesktopArchive({ fs, dir, load, save, setArchived, onChange = () => {}, log = console }) {
  const files = new Map();   // path → { mtimeMs, record }
  let watcher = null;
  let timer = null;

  const list = (folder) => { try { return fs.readdirSync(folder, { withFileTypes: true }); } catch { return []; } };

  function recordOf(file) {
    let mtimeMs;
    try { mtimeMs = fs.statSync(file).mtimeMs; } catch { files.delete(file); return null; }
    const known = files.get(file);
    if (known?.mtimeMs === mtimeMs) return known.record;
    try {
      const d = JSON.parse(fs.readFileSync(file, 'utf8'));
      const record = typeof d.cliSessionId === 'string' && typeof d.isArchived === 'boolean'
        ? { ids: [d.cliSessionId, ...(Array.isArray(d.priorCliSessionIds) ? d.priorCliSessionIds : [])], archived: d.isArchived }
        : null;
      files.set(file, { mtimeMs, record });
      return record;
    } catch {
      // Caught half-written: as it was, until the write is over.
      return known?.record || null;
    }
  }

  /** Take over what has changed there since the last look. */
  function sync() {
    const now = {};
    for (const account of list(dir).filter(e => e.isDirectory())) {
      for (const org of list(path.join(dir, account.name)).filter(e => e.isDirectory())) {
        const folder = path.join(dir, account.name, org.name);
        for (const { name } of list(folder)) {
          if (!/^local_.+\.json$/.test(name)) continue;
          const record = recordOf(path.join(folder, name));
          // Two copies of one conversation: put away only when both are.
          for (const id of record?.ids || []) now[id] = record.archived && now[id] !== false;
        }
      }
    }
    const seen = load() || {};
    const changed = Object.entries(now).filter(([id, archived]) => archived !== (seen[id] ?? false));
    if (!changed.length) return 0;
    for (const [id, archived] of changed) setArchived(id, archived);
    save({ ...seen, ...now });
    onChange();
    return changed.length;
  }

  function trySync() {
    try { sync(); } catch (err) { log.warn(`[desktop-archive] ${err.message}`); }
  }

  /** @returns {boolean} false when the desktop app has never been used here */
  function start() {
    if (!fs.existsSync(dir)) return false;
    trySync();
    try {
      watcher = fs.watch(dir, { recursive: true }, () => {
        // Not pushed back by the next write: a session at work there writes often.
        timer ??= setTimeout(() => { timer = null; trySync(); }, 1000);
      });
      watcher.on('error', err => log.warn(`[desktop-archive] watcher: ${err.message}`));
    } catch (err) {
      log.warn(`[desktop-archive] not watching: ${err.message}`);
    }
    return true;
  }

  function stop() {
    watcher?.close();
    clearTimeout(timer);
  }

  return { sync, start, stop };
}

module.exports = { createDesktopArchive, desktopSessionsDir };
