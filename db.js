const Database = require('better-sqlite3');
const path = require('path');
const os = require('os');

const DATA_DIR = path.join(os.homedir(), '.wootonpad');
const fs = require('fs');
// Migrate from old .switchboard dir if .wootonpad doesn't exist yet
const OLD_DATA_DIR = path.join(os.homedir(), '.switchboard');
if (!fs.existsSync(DATA_DIR)) {
  if (fs.existsSync(OLD_DATA_DIR)) {
    try { fs.cpSync(OLD_DATA_DIR, DATA_DIR, { recursive: true }); } catch { fs.mkdirSync(DATA_DIR, { recursive: true }); }
  } else {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

// Directory renamed, file not: the name inside is nobody's business but
// SQLite's, and renaming it would mean a third migration for no gain.
const DB_PATH = path.join(DATA_DIR, 'wootonpad.db');

// The file was called switchboard.db when the app was, and renaming the
// directory around it left that name sitting there. Moved on first open, with
// the journal files beside it — SQLite recreates those, but leaving a -wal
// from another database next to this one is asking for trouble.
(() => {
  const old = path.join(DATA_DIR, 'switchboard.db');
  if (fs.existsSync(DB_PATH) || !fs.existsSync(old)) return;
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      if (fs.existsSync(old + suffix)) fs.renameSync(old + suffix, DB_PATH + suffix);
    } catch (err) {
      console.error('[db] could not rename', old + suffix, err.message);
    }
  }
})();

// Migrate from old locations if needed
const OLD_LOCATIONS = [
  path.join(os.homedir(), '.claude', 'browser', 'switchboard.db'),   // a much older home
  path.join(os.homedir(), '.claude', 'browser', 'session-browser.db'),
  path.join(os.homedir(), '.claude', 'session-browser.db'),
];
if (!fs.existsSync(DB_PATH)) {
  for (const oldPath of OLD_LOCATIONS) {
    if (fs.existsSync(oldPath)) {
      fs.renameSync(oldPath, DB_PATH);
      try { fs.renameSync(oldPath + '-wal', DB_PATH + '-wal'); } catch {}
      try { fs.renameSync(oldPath + '-shm', DB_PATH + '-shm'); } catch {}
      break;
    }
  }
}
const db = new Database(DB_PATH);

db.pragma('journal_mode = WAL');
db.pragma('busy_timeout = 5000');

db.exec(`
  CREATE TABLE IF NOT EXISTS session_meta (
    sessionId TEXT PRIMARY KEY,
    name TEXT,
    starred INTEGER DEFAULT 0,
    archived INTEGER DEFAULT 0
  )
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS session_cache (
    sessionId TEXT PRIMARY KEY,
    folder TEXT NOT NULL,
    projectPath TEXT,
    summary TEXT,
    firstPrompt TEXT,
    created TEXT,
    modified TEXT,
    messageCount INTEGER DEFAULT 0,
    slug TEXT,
    aiTitle TEXT,
    customTitle TEXT,
    contextTokens INTEGER DEFAULT 0,
    contextLimit INTEGER DEFAULT 0,
    changedFiles INTEGER DEFAULT 0,
    linesAdded INTEGER DEFAULT 0,
    linesRemoved INTEGER DEFAULT 0,
    assistantCount INTEGER DEFAULT 0
  )
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS cache_meta (
    folder TEXT PRIMARY KEY,
    projectPath TEXT,
    indexMtimeMs REAL
  )
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT
  )
`);

// Index for fast folder lookups
db.exec('CREATE INDEX IF NOT EXISTS idx_session_cache_folder ON session_cache(folder)');
db.exec('CREATE INDEX IF NOT EXISTS idx_session_cache_slug ON session_cache(slug)');

// --- Migrations ---
// Each migration runs once, in order. Add new migrations to the end.
let searchFtsRecreated = false;
const migrations = [
  // v1: (superseded by v2)
  () => {},
  // v2: Clear session cache to re-index with corrected worktree paths
  (db) => {
    try { db.exec('DELETE FROM session_cache'); } catch {}
    try { db.exec('DELETE FROM cache_meta'); } catch {}
    try { db.exec('DELETE FROM search_map'); } catch {}
    try { db.exec('DROP TABLE IF EXISTS search_fts'); } catch {}
    searchFtsRecreated = true;
  },
  // v3: Add aiTitle column for AI-generated session titles. Clear cache so a
  // re-index repopulates the column. Also clear session_meta.name entries that
  // were clobbered by AI titles in v0.0.29 (when ai-title was written into the
  // user-name column). We cannot tell with certainty which names came from an
  // AI title vs a manual rename, but the safe heuristic is: drop names whose
  // value matches the JSONL aiTitle on next index. That post-index cleanup is
  // not done here — instead we accept that any pre-fix AI-title pollution
  // remains until the user renames manually, and only future indexes are clean.
  (db) => {
    try { db.exec('ALTER TABLE session_cache ADD COLUMN aiTitle TEXT'); } catch {}
    try { db.exec('DELETE FROM session_cache'); } catch {}
    try { db.exec('DELETE FROM cache_meta'); } catch {}
  },
  // v4: Add accountId to session_cache for multi-account support. Clear cache
  // so all sessions get re-indexed and tagged with accountId = 'default'.
  (db) => {
    try { db.exec("ALTER TABLE session_cache ADD COLUMN accountId TEXT NOT NULL DEFAULT 'default'"); } catch {}
    try { db.exec('DELETE FROM session_cache'); } catch {}
    try { db.exec('DELETE FROM cache_meta'); } catch {}
    try { db.exec('DELETE FROM search_map'); } catch {}
    try { db.exec('DROP TABLE IF EXISTS search_fts'); } catch {}
    searchFtsRecreated = true;
  },
  // v5: Add project_git_cache for stale-while-revalidate git/docker info per project.
  (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS project_git_cache (
        projectPath TEXT PRIMARY KEY,
        branch TEXT,
        unpushedCount INTEGER NOT NULL DEFAULT 0,
        changedCount INTEGER NOT NULL DEFAULT 0,
        totalAdded INTEGER NOT NULL DEFAULT 0,
        totalDeleted INTEGER NOT NULL DEFAULT 0,
        containers TEXT NOT NULL DEFAULT '[]',
        unpushedCommits TEXT NOT NULL DEFAULT '[]',
        changedFiles TEXT NOT NULL DEFAULT '[]',
        commits TEXT NOT NULL DEFAULT '[]',
        updatedAt REAL
      )
    `);
  },
  // v6: Add upstream, remoteUrl, tags columns to project_git_cache.
  (db) => {
    db.exec(`
      ALTER TABLE project_git_cache ADD COLUMN upstream TEXT;
      ALTER TABLE project_git_cache ADD COLUMN remoteUrl TEXT;
      ALTER TABLE project_git_cache ADD COLUMN tags TEXT NOT NULL DEFAULT '[]';
    `);
  },
  // v7: Add project_avatars for storing GitLab avatar image blobs.
  (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS project_avatars (
        projectPath TEXT PRIMARY KEY,
        avatarData BLOB,
        mimeType TEXT,
        fetchedAt INTEGER
      )
    `);
  },
  // v8: Add contextTokens — how full the model's context window was on the
  // session's last assistant turn. Clearing the cache forces one re-index so
  // the column is populated everywhere at once; left to the incremental
  // refresh the rings would instead appear session by session over days.
  (db) => {
    try { db.exec('ALTER TABLE session_cache ADD COLUMN contextTokens INTEGER DEFAULT 0'); } catch {}
    try { db.exec('ALTER TABLE session_cache ADD COLUMN contextLimit INTEGER DEFAULT 0'); } catch {}
    try { db.exec('DELETE FROM session_cache'); } catch {}
    try { db.exec('DELETE FROM cache_meta'); } catch {}
  },
  // v9: Add changedFiles — how many distinct files the session edited, counted
  // from its own transcript. Git cannot answer this per session, and a session
  // may be working in a worktree of its own. Clear the cache so one re-index
  // fills the column everywhere.
  (db) => {
    try { db.exec('ALTER TABLE session_cache ADD COLUMN changedFiles INTEGER DEFAULT 0'); } catch {}
    try { db.exec('DELETE FROM session_cache'); } catch {}
    try { db.exec('DELETE FROM cache_meta'); } catch {}
  },
  // v10: Add linesAdded/linesRemoved, counted from each edit's own result. See
  // read-session-file.js for why cost-state's totals are not used.
  (db) => {
    try { db.exec('ALTER TABLE session_cache ADD COLUMN linesAdded INTEGER DEFAULT 0'); } catch {}
    try { db.exec('ALTER TABLE session_cache ADD COLUMN linesRemoved INTEGER DEFAULT 0'); } catch {}
    try { db.exec('DELETE FROM session_cache'); } catch {}
    try { db.exec('DELETE FROM cache_meta'); } catch {}
  },
  // v11: project_meta — what we know about a project rather than about its git.
  //
  // `hasCompose` is the expensive question answered cheaply: `docker compose
  // ps` costs a process launch and up to eight seconds of timeout, and for a
  // project with no compose file the answer is always "nothing". Recording it
  // once turns that poll from thirty projects into the handful that can
  // actually have containers. NULL means "not looked yet" — deliberately not 0,
  // so an unanswered project is polled once rather than written off.
  //
  // `archived` lives here rather than in session_meta because it is a property
  // of the project: an archived project is folded away in the list and is not
  // polled at all until it is opened.
  (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS project_meta (
        projectPath TEXT PRIMARY KEY,
        hasCompose INTEGER,
        composeCheckedAt INTEGER,
        archived INTEGER NOT NULL DEFAULT 0
      )
    `);
  },
  // v12: Remember the `custom-title` the transcript last carried.
  //
  // `/rename` in the CLI writes one of those records, and it has to reach
  // session_meta.name — it is the user naming the session, by the other door.
  // But the record stays in the file forever, so "the transcript has a
  // customTitle" is not the same question as "the user just renamed it": read
  // that way, every folder rescan re-applied an old title and wiped out a name
  // typed in this app minutes ago.
  //
  // Storing what we last saw turns it into the right question — has it changed
  // since we looked — and a rename from either door then survives the other.
  // No cache clear: the column starts NULL, which reads as "not looked yet",
  // and the first index of each session fills it in.
  (db) => {
    try { db.exec('ALTER TABLE session_cache ADD COLUMN customTitle TEXT'); } catch {}
  },
  // Messages from Claude per session, for the unread counter. Re-indexed so
  // every existing session has the number rather than a zero.
  (db) => {
    try { db.exec('ALTER TABLE session_cache ADD COLUMN assistantCount INTEGER DEFAULT 0'); } catch {}
    try { db.exec('DELETE FROM session_cache'); } catch {}
    try { db.exec('DELETE FROM cache_meta'); } catch {}
  },
  // Usage stats (usage-ledger.js, usage-stats.js).
  //
  // usage_messages: one row per API response, keyed by its message id within
  // the account — the CLI writes a response as several lines, and a fork copies
  // its parent's, so the id is what makes it count once. Separate from
  // session_cache on purpose: this outlives the transcript it was read from,
  // and the session cache is cleared by any migration that wants a re-index.
  //
  // usage_files: how far each transcript has been read.
  //
  // limit_observations: readings of the plan's meters, which nothing else
  // keeps — the API only ever answers with the current value.
  (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS usage_messages (
        accountId TEXT NOT NULL,
        messageId TEXT NOT NULL,
        sessionId TEXT,
        folder TEXT,
        projectPath TEXT,
        ts INTEGER NOT NULL,
        model TEXT,
        inputTokens INTEGER NOT NULL DEFAULT 0,
        outputTokens INTEGER NOT NULL DEFAULT 0,
        cacheWriteTokens INTEGER NOT NULL DEFAULT 0,
        cacheWrite1hTokens INTEGER NOT NULL DEFAULT 0,
        cacheReadTokens INTEGER NOT NULL DEFAULT 0,
        sidechain INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (accountId, messageId)
      );
      CREATE INDEX IF NOT EXISTS idx_usage_messages_ts ON usage_messages(accountId, ts);
      CREATE TABLE IF NOT EXISTS usage_files (
        path TEXT PRIMARY KEY,
        accountId TEXT NOT NULL,
        ino INTEGER NOT NULL DEFAULT 0,
        bytes INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS limit_observations (
        accountId TEXT NOT NULL,
        kind TEXT NOT NULL,
        ts INTEGER NOT NULL,
        utilization REAL NOT NULL,
        resetsAt INTEGER,
        source TEXT,
        PRIMARY KEY (accountId, kind, ts)
      );
    `);
  },
  // Who started a session, when it was not the user: 'buddy' for one Buddy
  // started through its start_session tool. NULL for everything else — the
  // sessions that predate this column were the user's own or cannot be told.
  (db) => {
    try { db.exec('ALTER TABLE session_meta ADD COLUMN startedBy TEXT'); } catch {}
  },
  // How many of Claude's messages were on screen the last time a session was
  // looked at — the unread counter's baseline (src/vue/unread.js). It lived in
  // the window's localStorage, which a dev build and the packaged app do not
  // share: whichever one you did not use saw days of work as unread.
  (db) => {
    try { db.exec('ALTER TABLE session_meta ADD COLUMN unreadSeen INTEGER'); } catch {}
  },
];

const currentDbVersion = (() => {
  try {
    const row = db.prepare("SELECT value FROM settings WHERE key = 'db_version'").get();
    return row ? JSON.parse(row.value) : 0;
  } catch { return 0; }
})();

for (let i = currentDbVersion; i < migrations.length; i++) {
  migrations[i](db);
}
if (migrations.length > currentDbVersion) {
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('db_version', ?)").run(JSON.stringify(migrations.length));
}

// --- FTS5 full-text search ---
db.exec(`
  CREATE VIRTUAL TABLE IF NOT EXISTS search_fts USING fts5(
    title, body, tokenize='trigram case_sensitive 0'
  )
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS search_map (
    rowid INTEGER PRIMARY KEY,
    id TEXT NOT NULL,
    type TEXT NOT NULL,
    folder TEXT
  )
`);

db.exec('CREATE INDEX IF NOT EXISTS idx_search_map_type_id ON search_map(type, id)');

const stmts = {
  get: db.prepare('SELECT * FROM session_meta WHERE sessionId = ?'),
  getAll: db.prepare('SELECT * FROM session_meta'),
  upsertName: db.prepare(`
    INSERT INTO session_meta (sessionId, name) VALUES (?, ?)
    ON CONFLICT(sessionId) DO UPDATE SET name = excluded.name
  `),
  upsertStar: db.prepare(`
    INSERT INTO session_meta (sessionId, starred) VALUES (?, 1)
    ON CONFLICT(sessionId) DO UPDATE SET starred = CASE WHEN starred = 1 THEN 0 ELSE 1 END
  `),
  upsertArchived: db.prepare(`
    INSERT INTO session_meta (sessionId, archived) VALUES (?, ?)
    ON CONFLICT(sessionId) DO UPDATE SET archived = excluded.archived
  `),
  upsertStartedBy: db.prepare(`
    INSERT INTO session_meta (sessionId, startedBy) VALUES (?, ?)
    ON CONFLICT(sessionId) DO UPDATE SET startedBy = excluded.startedBy
  `),
  // Only ever up: two windows (or a dev build beside the packaged app) each
  // write what they saw, and the furthest anyone read is what was read.
  upsertUnreadSeen: db.prepare(`
    INSERT INTO session_meta (sessionId, unreadSeen) VALUES (?, ?)
    ON CONFLICT(sessionId) DO UPDATE SET
      unreadSeen = MAX(COALESCE(session_meta.unreadSeen, 0), excluded.unreadSeen)
  `),
  getUnreadSeen: db.prepare('SELECT sessionId, unreadSeen FROM session_meta WHERE unreadSeen IS NOT NULL'),
  metaDeleteSession: db.prepare('DELETE FROM session_meta WHERE sessionId = ?'),
  // Session cache statements
  cacheCountByAccount: db.prepare("SELECT COUNT(*) as cnt FROM session_cache WHERE accountId = ?"),
  cacheGetByAccount: db.prepare('SELECT * FROM session_cache WHERE accountId = ?'),
  cacheUpsert: db.prepare(`
    INSERT INTO session_cache (sessionId, folder, projectPath, summary, firstPrompt, created, modified, messageCount, slug, aiTitle, customTitle, accountId, contextTokens, contextLimit, changedFiles, linesAdded, linesRemoved, assistantCount)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(sessionId) DO UPDATE SET
      folder = excluded.folder, projectPath = excluded.projectPath,
      summary = excluded.summary, firstPrompt = excluded.firstPrompt,
      created = excluded.created, modified = excluded.modified,
      messageCount = excluded.messageCount, slug = excluded.slug,
      aiTitle = COALESCE(session_cache.aiTitle, excluded.aiTitle),
      customTitle = excluded.customTitle, accountId = excluded.accountId,
      contextTokens = excluded.contextTokens,
      -- Zero means "the transcript did not say", which must not erase a window
      -- the live session reported — see setCachedContextLimit.
      contextLimit = CASE WHEN excluded.contextLimit > 0
        THEN excluded.contextLimit ELSE session_cache.contextLimit END,
      changedFiles = excluded.changedFiles,
      linesAdded = excluded.linesAdded, linesRemoved = excluded.linesRemoved,
      assistantCount = excluded.assistantCount
  `),
  cacheSetContextLimit: db.prepare('UPDATE session_cache SET contextLimit = ? WHERE sessionId = ?'),
  cacheGetByFolder: db.prepare('SELECT sessionId, modified, customTitle FROM session_cache WHERE folder = ? AND accountId = ?'),
  cacheGetFolder: db.prepare('SELECT folder FROM session_cache WHERE sessionId = ?'),
  cacheGetSession: db.prepare('SELECT * FROM session_cache WHERE sessionId = ?'),
  cacheDeleteSession: db.prepare('DELETE FROM session_cache WHERE sessionId = ?'),
  cacheDeleteFolderAccount: db.prepare('DELETE FROM session_cache WHERE folder = ? AND accountId = ?'),
  // Cache meta statements
  metaGet: db.prepare('SELECT * FROM cache_meta WHERE folder = ?'),
  metaGetAll: db.prepare('SELECT * FROM cache_meta'),
  metaUpsert: db.prepare(`
    INSERT INTO cache_meta (folder, projectPath, indexMtimeMs)
    VALUES (?, ?, ?)
    ON CONFLICT(folder) DO UPDATE SET
      projectPath = excluded.projectPath, indexMtimeMs = excluded.indexMtimeMs
  `),
  // Two accounts can both have sessions in one project, under one folder name.
  metaDelete: db.prepare('DELETE FROM cache_meta WHERE folder = ? AND NOT EXISTS (SELECT 1 FROM session_cache WHERE session_cache.folder = cache_meta.folder)'),
  // FTS search statements
  searchDeleteBySession: db.prepare('DELETE FROM search_fts WHERE rowid IN (SELECT rowid FROM search_map WHERE type = \'session\' AND id = ?)'),
  searchMapDeleteBySession: db.prepare('DELETE FROM search_map WHERE type = \'session\' AND id = ?'),
  searchDeleteByFolder: db.prepare('DELETE FROM search_fts WHERE rowid IN (SELECT rowid FROM search_map WHERE type = \'session\' AND folder = ?)'),
  searchMapDeleteByFolder: db.prepare('DELETE FROM search_map WHERE type = \'session\' AND folder = ?'),
  searchDeleteByType: db.prepare('DELETE FROM search_fts WHERE rowid IN (SELECT rowid FROM search_map WHERE type = ?)'),
  searchMapDeleteByType: db.prepare('DELETE FROM search_map WHERE type = ?'),
  searchInsertFts: db.prepare('INSERT OR REPLACE INTO search_fts(rowid, title, body) VALUES (?, ?, ?)'),
  searchInsertMap: db.prepare('INSERT OR REPLACE INTO search_map(id, type, folder) VALUES (?, ?, ?)'),
  searchMapLookup: db.prepare('SELECT rowid FROM search_map WHERE id = ? AND type = ?'),
  searchUpdateTitle: db.prepare('UPDATE search_fts SET title = ? WHERE rowid = (SELECT rowid FROM search_map WHERE id = ? AND type = ?)'),
  searchDeleteByRowid: db.prepare('DELETE FROM search_fts WHERE rowid = ?'),
  searchMapDeleteByRowid: db.prepare('DELETE FROM search_map WHERE rowid = ?'),
  // Settings statements
  settingsGet: db.prepare('SELECT value FROM settings WHERE key = ?'),
  settingsUpsert: db.prepare(`
    INSERT INTO settings (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `),
  settingsDelete: db.prepare('DELETE FROM settings WHERE key = ?'),
  searchQuery: db.prepare(`
    SELECT search_map.id, snippet(search_fts, 1, '<mark>', '</mark>', '...', 40) as snippet
    FROM search_fts
    JOIN search_map ON search_fts.rowid = search_map.rowid
    WHERE search_map.type = ? AND search_fts MATCH ?
    ORDER BY rank
    LIMIT ?
  `),
};

function getMeta(sessionId) {
  return stmts.get.get(sessionId) || null;
}

function getAllMeta() {
  const rows = stmts.getAll.all();
  const map = new Map();
  for (const row of rows) map.set(row.sessionId, row);
  return map;
}

function setName(sessionId, name) {
  stmts.upsertName.run(sessionId, name);
}

function toggleStar(sessionId) {
  stmts.upsertStar.run(sessionId);
  const row = stmts.get.get(sessionId);
  return row.starred;
}

function setArchived(sessionId, archived) {
  stmts.upsertArchived.run(sessionId, archived ? 1 : 0);
}

function setStartedBy(sessionId, startedBy) {
  stmts.upsertStartedBy.run(sessionId, startedBy || null);
}

// A fork or a plan-accept is the same conversation under a new id; whoever
// started the old one started this one too.
function inheritStartedBy(oldId, newId) {
  const startedBy = getMeta(oldId)?.startedBy;
  if (startedBy) setStartedBy(newId, startedBy);
}

/** Every session's unread baseline, as { sessionId: count }. */
function getUnreadSeen() {
  const out = {};
  for (const row of stmts.getUnreadSeen.all()) out[row.sessionId] = row.unreadSeen;
  return out;
}

const setUnreadSeenBatch = db.transaction((entries) => {
  for (const [sessionId, seen] of entries) {
    const n = Number(seen);
    if (sessionId && Number.isFinite(n) && n >= 0) stmts.upsertUnreadSeen.run(sessionId, Math.trunc(n));
  }
});

/** Record baselines; each only moves up — see upsertUnreadSeen. */
function setUnreadSeen(map) {
  if (map && typeof map === 'object') setUnreadSeenBatch(Object.entries(map));
}

// The star/archive/name row. Only for a session being deleted outright — an
// orphaned row here would resurrect its old name if the id were ever reused.
function deleteSessionMeta(sessionId) {
  stmts.metaDeleteSession.run(sessionId);
}

// --- Session cache functions ---

function isCachePopulated(accountId = 'default') {
  return stmts.cacheCountByAccount.get(accountId).cnt > 0;
}

/**
 * How big this session's context window is, as the running CLI reported it.
 *
 * The transcript only says so indirectly — a `cost-state` record naming a
 * model with a `[1m]` suffix — and recent CLI builds write no cost-state at
 * all, so the sidebar's ring was measuring a 1M window against the 200k
 * guess and reading 88% where the session's own footer said 18%. A live SDK
 * session answers the question outright; this is where that answer is kept.
 */
function setCachedContextLimit(sessionId, limit) {
  const n = Number(limit) || 0;
  if (!sessionId || n <= 0) return;
  stmts.cacheSetContextLimit.run(n, sessionId);
}

function getAllCached(accountId = 'default') {
  return stmts.cacheGetByAccount.all(accountId);
}

const upsertCachedSessionsBatch = db.transaction((sessions, accountId) => {
  for (const s of sessions) {
    stmts.cacheUpsert.run(
      s.sessionId, s.folder, s.projectPath, s.summary,
      s.firstPrompt, s.created, s.modified, s.messageCount || 0,
      s.slug || null, s.aiTitle || null, s.customTitle || null,
      accountId, s.contextTokens || 0, s.contextLimit || 0, s.changedFiles || 0,
      s.linesAdded || 0, s.linesRemoved || 0, s.assistantCount || 0
    );
  }
});

function upsertCachedSessions(sessions, accountId = 'default') {
  upsertCachedSessionsBatch(sessions, accountId);
}

function getCachedByFolder(folder, accountId = 'default') {
  return stmts.cacheGetByFolder.all(folder, accountId);
}

function getCachedFolder(sessionId) {
  const row = stmts.cacheGetFolder.get(sessionId);
  return row ? row.folder : null;
}

function getCachedSession(sessionId) {
  return stmts.cacheGetSession.get(sessionId) || null;
}

function deleteCachedSession(sessionId) {
  stmts.cacheDeleteSession.run(sessionId);
}

function deleteCachedFolder(folder, accountId = 'default') {
  stmts.cacheDeleteFolderAccount.run(folder, accountId);
  stmts.metaDelete.run(folder);
}

function getFolderMeta(folder) {
  return stmts.metaGet.get(folder) || null;
}

function getAllFolderMeta() {
  const rows = stmts.metaGetAll.all();
  const map = new Map();
  for (const row of rows) map.set(row.folder, row);
  return map;
}

function setFolderMeta(folder, projectPath, indexMtimeMs) {
  stmts.metaUpsert.run(folder, projectPath, indexMtimeMs);
}

// --- FTS search functions ---

const upsertSearchEntriesBatch = db.transaction((entries) => {
  for (const e of entries) {
    // Delete any existing FTS row for this (id, type) pair before inserting.
    // search_map uses INSERT OR REPLACE which deletes the old row and creates
    // a new one with a new rowid, but the orphaned FTS5 row keyed to the old
    // rowid would never be cleaned up — causing duplicate search results and
    // unbounded FTS table growth.
    const existing = stmts.searchMapLookup.get(e.id, e.type);
    if (existing) {
      stmts.searchDeleteByRowid.run(existing.rowid);
      stmts.searchMapDeleteByRowid.run(existing.rowid);
    }
    const result = stmts.searchInsertMap.run(e.id, e.type, e.folder || null);
    stmts.searchInsertFts.run(result.lastInsertRowid, e.title || '', e.body || '');
  }
});

function deleteSearchSession(sessionId) {
  stmts.searchDeleteBySession.run(sessionId);
  stmts.searchMapDeleteBySession.run(sessionId);
}

function deleteSearchFolder(folder) {
  stmts.searchDeleteByFolder.run(folder);
  stmts.searchMapDeleteByFolder.run(folder);
}

function deleteSearchType(type) {
  stmts.searchDeleteByType.run(type);
  stmts.searchMapDeleteByType.run(type);
}

function upsertSearchEntries(entries) {
  upsertSearchEntriesBatch(entries);
}

function updateSearchTitle(id, type, title) {
  try {
    stmts.searchUpdateTitle.run(title, id, type);
  } catch {}
}

function searchByType(type, query, limit = 50, titleOnly = false) {
  try {
    // Wrap in double quotes for exact substring matching with trigram tokenizer.
    // This prevents FTS5 from splitting on punctuation (e.g. "spec.md" → "spec" + "md")
    const escaped = '"' + query.replace(/"/g, '""') + '"';
    // FTS5 column filter: prefix with "title:" to restrict match to title column
    const match = titleOnly ? 'title:' + escaped : escaped;
    return stmts.searchQuery.all(type, match, limit);
  } catch {
    return [];
  }
}

function isSearchIndexPopulated() {
  const row = db.prepare('SELECT COUNT(*) as cnt FROM search_map WHERE type = ?').get('session');
  return row.cnt > 0;
}

// --- Project git cache ---

// Lazy-initialized so the table is guaranteed to exist (migration runs first).
let _pgc = null;
function pgc() {
  if (_pgc) return _pgc;
  _pgc = {
    get: db.prepare('SELECT * FROM project_git_cache WHERE projectPath = ?'),
    getAll: db.prepare('SELECT projectPath, unpushedCount, changedCount FROM project_git_cache'),
    upsert: db.prepare(`
      INSERT INTO project_git_cache
        (projectPath, branch, upstream, remoteUrl, tags, unpushedCount, changedCount, totalAdded, totalDeleted, containers, unpushedCommits, changedFiles, commits, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(projectPath) DO UPDATE SET
        branch = excluded.branch,
        upstream = excluded.upstream,
        remoteUrl = excluded.remoteUrl,
        tags = excluded.tags,
        unpushedCount = excluded.unpushedCount,
        changedCount = excluded.changedCount,
        totalAdded = excluded.totalAdded,
        totalDeleted = excluded.totalDeleted,
        containers = excluded.containers,
        unpushedCommits = excluded.unpushedCommits,
        changedFiles = excluded.changedFiles,
        commits = excluded.commits,
        updatedAt = excluded.updatedAt
    `),
  };
  return _pgc;
}

function getProjectGitCache(projectPath) {
  const row = pgc().get.get(projectPath);
  if (!row) return null;
  return {
    ...row,
    tags: JSON.parse(row.tags || '[]'),
    containers: JSON.parse(row.containers || '[]'),
    unpushedCommits: JSON.parse(row.unpushedCommits || '[]'),
    changedFiles: JSON.parse(row.changedFiles || '[]'),
    commits: JSON.parse(row.commits || '[]'),
  };
}

function setProjectGitCache(projectPath, data) {
  pgc().upsert.run(
    projectPath,
    data.branch || null,
    data.upstream || null,
    data.remoteUrl || null,
    JSON.stringify(data.tags || []),
    data.unpushedCommits?.length || 0,
    data.changedFiles?.length || 0,
    data.totalAdded || 0,
    data.totalDeleted || 0,
    JSON.stringify(data.containers || []),
    JSON.stringify(data.unpushedCommits || []),
    JSON.stringify(data.changedFiles || []),
    JSON.stringify(data.commits || []),
    Date.now(),
  );
}

function getAllProjectGitCounts() {
  const rows = pgc().getAll.all();
  const map = new Map();
  for (const r of rows) map.set(r.projectPath, { unpushedCount: r.unpushedCount, changedCount: r.changedCount });
  return map;
}

// --- Project meta (compose flag, archived) ---
//
// Prepared lazily, like project_git_cache above: the table is created by a
// migration that runs after this module's top-level statements would.
let _pm = null;
function pm() {
  if (_pm) return _pm;
  _pm = {
    get: db.prepare('SELECT * FROM project_meta WHERE projectPath = ?'),
    getAll: db.prepare('SELECT * FROM project_meta'),
    upsertCompose: db.prepare(`
      INSERT INTO project_meta (projectPath, hasCompose, composeCheckedAt) VALUES (?, ?, ?)
      ON CONFLICT(projectPath) DO UPDATE SET
        hasCompose = excluded.hasCompose,
        composeCheckedAt = excluded.composeCheckedAt
    `),
    upsertArchived: db.prepare(`
      INSERT INTO project_meta (projectPath, archived) VALUES (?, ?)
      ON CONFLICT(projectPath) DO UPDATE SET archived = excluded.archived
    `),
    deleteRow: db.prepare('DELETE FROM project_meta WHERE projectPath = ?'),
  };
  return _pm;
}

/** `{ hasCompose, composeCheckedAt, archived }`, or null when never recorded. */
function getProjectMeta(projectPath) {
  const row = pm().get.get(projectPath);
  if (!row) return null;
  return {
    projectPath: row.projectPath,
    // NULL survives as null — "not looked yet" is not the same as "no compose".
    hasCompose: row.hasCompose === null || row.hasCompose === undefined ? null : !!row.hasCompose,
    composeCheckedAt: row.composeCheckedAt || null,
    archived: !!row.archived,
  };
}

/** Every row at once — the projects list needs all of them to draw one frame. */
function getAllProjectMeta() {
  const map = new Map();
  for (const row of pm().getAll.all()) {
    map.set(row.projectPath, {
      hasCompose: row.hasCompose === null || row.hasCompose === undefined ? null : !!row.hasCompose,
      composeCheckedAt: row.composeCheckedAt || null,
      archived: !!row.archived,
    });
  }
  return map;
}

function setProjectCompose(projectPath, hasCompose) {
  pm().upsertCompose.run(projectPath, hasCompose ? 1 : 0, Date.now());
}

function setProjectArchived(projectPath, archived) {
  pm().upsertArchived.run(projectPath, archived ? 1 : 0);
}

function deleteProjectMeta(projectPath) {
  try { pm().deleteRow.run(projectPath); } catch {}
}

// --- Project avatar ---

let _pa = null;
function pa() {
  if (_pa) return _pa;
  _pa = {
    get: db.prepare('SELECT avatarData, mimeType FROM project_avatars WHERE projectPath = ?'),
    upsert: db.prepare(`
      INSERT INTO project_avatars (projectPath, avatarData, mimeType, fetchedAt)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(projectPath) DO UPDATE SET
        avatarData = excluded.avatarData,
        mimeType = excluded.mimeType,
        fetchedAt = excluded.fetchedAt
    `),
    del: db.prepare('DELETE FROM project_avatars WHERE projectPath = ?'),
  };
  return _pa;
}

function getStoredAvatar(projectPath) {
  const row = pa().get.get(projectPath);
  if (!row || !row.avatarData) return null;
  return { avatarData: row.avatarData, mimeType: row.mimeType || 'image/png' };
}

function setStoredAvatar(projectPath, avatarData, mimeType) {
  if (!avatarData) {
    pa().del.run(projectPath);
  } else {
    pa().upsert.run(projectPath, avatarData, mimeType || 'image/png', Date.now());
  }
}

// --- Usage ledger ---

let _us = null;
function us() {
  if (_us) return _us;
  _us = {
    // A response seen twice keeps the larger counts: while a response streams,
    // an early line can carry a partial output count.
    upsertMessage: db.prepare(`
      INSERT INTO usage_messages (accountId, messageId, sessionId, folder, projectPath, ts, model,
        inputTokens, outputTokens, cacheWriteTokens, cacheWrite1hTokens, cacheReadTokens, sidechain)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(accountId, messageId) DO UPDATE SET
        inputTokens = MAX(inputTokens, excluded.inputTokens),
        outputTokens = MAX(outputTokens, excluded.outputTokens),
        cacheWriteTokens = MAX(cacheWriteTokens, excluded.cacheWriteTokens),
        cacheWrite1hTokens = MAX(cacheWrite1hTokens, excluded.cacheWrite1hTokens),
        cacheReadTokens = MAX(cacheReadTokens, excluded.cacheReadTokens)
    `),
    messagesBetween: db.prepare(`
      SELECT messageId, sessionId, folder, projectPath, ts, model,
        inputTokens AS input, outputTokens AS output, cacheWriteTokens AS cacheWrite,
        cacheWrite1hTokens AS cacheWrite1h, cacheReadTokens AS cacheRead, sidechain
      FROM usage_messages WHERE accountId = ? AND ts >= ? AND ts <= ? ORDER BY ts
    `),
    folderPaths: db.prepare('SELECT folder, projectPath FROM usage_messages WHERE accountId = ? GROUP BY folder'),
    filesForAccount: db.prepare('SELECT path, ino, bytes FROM usage_files WHERE accountId = ?'),
    upsertFile: db.prepare(`
      INSERT INTO usage_files (path, accountId, ino, bytes) VALUES (?, ?, ?, ?)
      ON CONFLICT(path) DO UPDATE SET accountId = excluded.accountId, ino = excluded.ino, bytes = excluded.bytes
    `),
    insertObservation: db.prepare(`
      INSERT OR REPLACE INTO limit_observations (accountId, kind, ts, utilization, resetsAt, source)
      VALUES (?, ?, ?, ?, ?, ?)
    `),
    lastObservation: db.prepare(`
      SELECT ts, utilization, resetsAt, source FROM limit_observations
      WHERE accountId = ? AND kind = ? ORDER BY ts DESC LIMIT 1
    `),
    observationsBetween: db.prepare(`
      SELECT ts, utilization, resetsAt FROM limit_observations
      WHERE accountId = ? AND kind = ? AND ts >= ? AND ts <= ? ORDER BY ts
    `),
    firstObservation: db.prepare('SELECT MIN(ts) AS ts FROM limit_observations WHERE accountId = ?'),
  };
  return _us;
}

const storeUsageScanTx = db.transaction((accountId, rows, files) => {
  const s = us();
  for (const r of rows) {
    s.upsertMessage.run(
      accountId, r.messageId, r.sessionId || null, r.folder || null, r.projectPath || null, r.ts,
      r.model || null, r.input || 0, r.output || 0, r.cacheWrite || 0, r.cacheWrite1h || 0,
      r.cacheRead || 0, r.sidechain ? 1 : 0
    );
  }
  for (const [p, st] of Object.entries(files || {})) s.upsertFile.run(p, accountId, st.ino || 0, st.bytes || 0);
});

/** One scan's rows and file offsets, in one transaction. */
function storeUsageScan(accountId, rows, files) {
  storeUsageScanTx(accountId, rows, files);
}

function getUsageMessages(accountId, from, to) {
  return us().messagesBetween.all(accountId, from, to);
}

/** `{ [path]: { ino, bytes } }` — where the next scan of this account starts. */
function getUsageFileStates(accountId) {
  const out = {};
  for (const r of us().filesForAccount.all(accountId)) out[r.path] = { ino: r.ino, bytes: r.bytes };
  return out;
}

/** `{ [folder]: projectPath }` already resolved for this account. */
function getUsageFolderPaths(accountId) {
  const out = {};
  for (const r of us().folderPaths.all(accountId)) if (r.folder && r.projectPath) out[r.folder] = r.projectPath;
  return out;
}

function addLimitObservation(accountId, kind, ts, utilization, resetsAt, source) {
  us().insertObservation.run(accountId, kind, ts, utilization, resetsAt ?? null, source || null);
}

function getLastLimitObservation(accountId, kind) {
  return us().lastObservation.get(accountId, kind) || null;
}

function getLimitObservations(accountId, kind, from, to) {
  return us().observationsBetween.all(accountId, kind, from, to);
}

function getFirstLimitObservationTs(accountId) {
  return us().firstObservation.get(accountId)?.ts || null;
}

// --- Settings functions ---

function getSetting(key) {
  const row = stmts.settingsGet.get(key);
  if (!row) return null;
  try { return JSON.parse(row.value); } catch { return row.value; }
}

function setSetting(key, value) {
  stmts.settingsUpsert.run(key, JSON.stringify(value));
}

function deleteSetting(key) {
  stmts.settingsDelete.run(key);
}

function closeDb() {
  try { db.close(); } catch {}
}

module.exports = {
  getMeta, getAllMeta, setName, toggleStar, setArchived, deleteSessionMeta,
  setStartedBy, inheritStartedBy, getUnreadSeen, setUnreadSeen,
  isCachePopulated, getAllCached, getCachedByFolder, getCachedFolder, getCachedSession, upsertCachedSessions,
  setCachedContextLimit,
  deleteCachedSession, deleteCachedFolder,
  getFolderMeta, getAllFolderMeta, setFolderMeta,
  getProjectGitCache, setProjectGitCache, getAllProjectGitCounts,
  getProjectMeta, getAllProjectMeta, setProjectCompose, setProjectArchived, deleteProjectMeta,
  upsertSearchEntries, updateSearchTitle, deleteSearchSession, deleteSearchFolder, deleteSearchType,
  searchByType, isSearchIndexPopulated, searchFtsRecreated,
  getSetting, setSetting, deleteSetting,
  getStoredAvatar, setStoredAvatar,
  storeUsageScan, getUsageMessages, getUsageFileStates, getUsageFolderPaths,
  addLimitObservation, getLastLimitObservation, getLimitObservations, getFirstLimitObservationTs,
  closeDb,
};
