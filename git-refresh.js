// git-refresh.js — when a project's git numbers are read again.
//
// They used to be read only while the changes panel was open, so the badge
// beside a session, the project list and the sidebar kept yesterday's count
// until someone opened it. The moments worth a read are the session's own:
//
//   - a turn ended, or stopped to ask something: the edits have landed;
//   - every TICK_MS while the session on screen is working, to watch them land.
//
// This is the timing only. What a read runs and where the answer goes is
// main.js's, injected, so the rules can be tested without a repository.

const TICK_MS = 10 * 1000;

/**
 * @param {object} deps
 * @param {(sessionId: string) => string[]} deps.projectsOf  one path, or a group's
 * @param {(projectPath: string) => Promise<void>} deps.refreshGit
 * @param {(sessionId: string) => void} deps.refreshRow      re-read the transcript behind the row
 * @param {() => string|null} deps.visibleSession
 */
function createGitRefresh(deps) {
  /** sessionId → the state it was last in. */
  const states = new Map();
  /** projectPath → whether it was asked for again while being read. */
  const running = new Map();

  async function refresh(projectPath) {
    if (running.has(projectPath)) { running.set(projectPath, true); return; }
    running.set(projectPath, false);
    try {
      await deps.refreshGit(projectPath);
    } catch { /* not a repository, or git took too long: the old numbers stay */ }
    const again = running.get(projectPath);
    running.delete(projectPath);
    if (again) await refresh(projectPath);
  }

  function refreshSession(sessionId) {
    deps.refreshRow(sessionId);
    return Promise.all(deps.projectsOf(sessionId).map(refresh));
  }

  /** One state change of one session, from session-status.js. */
  function onStatus(sessionId, snapshot) {
    const state = snapshot?.state;
    const before = states.get(sessionId);
    if (!state || state === before) return undefined;
    if (state === 'exited') states.delete(sessionId);
    else states.set(sessionId, state);
    const stopped = before === 'running' || state === 'requires_action';
    return stopped ? refreshSession(sessionId) : undefined;
  }

  function tick() {
    const id = deps.visibleSession();
    return id && states.get(id) === 'running' ? refreshSession(id) : undefined;
  }

  return { onStatus, tick };
}

/** `git diff --numstat HEAD` as the changes panel and the caches hold it. */
function parseNumstat(text) {
  const changedFiles = [];
  let totalAdded = 0;
  let totalDeleted = 0;
  for (const line of String(text || '').split('\n')) {
    if (!line) continue;
    const [added, deleted, file] = line.split('\t');
    const a = parseInt(added, 10) || 0;   // '-' for a binary file
    const d = parseInt(deleted, 10) || 0;
    totalAdded += a;
    totalDeleted += d;
    changedFiles.push({ file, added: a, deleted: d });
  }
  changedFiles.sort((x, y) => (y.added + y.deleted) - (x.added + x.deleted));
  return { changedFiles, totalAdded, totalDeleted };
}

module.exports = { createGitRefresh, parseNumstat, TICK_MS };
