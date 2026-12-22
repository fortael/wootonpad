const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const cache = require('../session-cache');
const { encodeProjectPath } = require('../encode-project-path');

/** Two accounts with sessions in one shared project, and a group each. */
function world(t) {
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'wooton-cache-')));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const project = path.join(home, 'app');
  const write = (account, cwd, id) => {
    const dir = path.join(home, account, 'projects', encodeProjectPath(cwd));
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(cwd, { recursive: true });
    fs.writeFileSync(path.join(dir, `${id}.jsonl`), JSON.stringify({
      type: 'user', cwd, sessionId: id, timestamp: '2026-12-20T10:00:00Z', message: { role: 'user', content: `hello from ${id}` },
    }) + '\n');
  };
  const account = (id) => ({
    id, projectsDir: path.join(home, id, 'projects'), groupsRoot: path.join(home, id, 'groups'), hostPath: p => p,
  });
  for (const id of ['one', 'two']) {
    write(id, project, `${id}-app`);
    const dir = path.join(home, id, 'groups', 'group-1');
    write(id, dir, `${id}-group`);
    fs.writeFileSync(path.join(dir, 'wooton-group.json'), JSON.stringify({ name: `Group of ${id}`, projects: [project] }));
  }

  let accounts = [account('one'), account('two')];
  const rows = new Map();
  const folders = new Map();
  cache.init({
    getAccounts: () => accounts, activeSessions: new Map(), getMainWindow: () => null,
    log: { info() {}, warn(m) { throw new Error(m); } },
    db: {
      getCachedByFolder: (folder, id) => [...rows.values()].filter(r => r.folder === folder && r.accountId === id),
      upsertCachedSessions: (list, id) => list.forEach(s => rows.set(s.sessionId, { ...s, accountId: id })),
      deleteCachedSession: id => rows.delete(id),
      deleteCachedFolder: (folder, id) => { for (const [k, r] of rows) if (r.folder === folder && r.accountId === id) rows.delete(k); },
      getAllCached: id => [...rows.values()].filter(r => r.accountId === id),
      setFolderMeta: (folder, projectPath) => folders.set(folder, { projectPath }),
      getFolderMeta: folder => folders.get(folder), getAllFolderMeta: () => folders,
      getAllMeta: () => new Map(), getMeta: () => null, setName() {}, getSetting: () => null,
      deleteSearchSession() {}, upsertSearchEntries() {},
    },
  });
  return { home, project, rows, select: (id) => { accounts = [...accounts].sort((a, b) => (b.id === id) - (a.id === id)); } };
}

test('every account is listed at once, each session marked with its own', async (t) => {
  const { project, home, select } = world(t);
  await cache.catchUp('one');
  await cache.catchUp('two');
  const { all } = cache.buildProjectSets();
  const app = all.find(p => p.projectPath === project);
  assert.deepEqual(app.sessions.map(s => [s.sessionId, s.accountId]).sort(), [['one-app', 'one'], ['two-app', 'two']]);

  // Both have a group-1; each session keeps its own account's.
  const container = all.filter(p => p.isGroupContainer);
  assert.equal(container.length, 1);
  assert.equal(container[0].projectPath, path.join(home, 'one', 'groups'));
  assert.deepEqual(container[0].sessions.map(s => s.group.name).sort(), ['Group of one', 'Group of two']);

  select('two');
  const after = cache.buildProjectSets().all;
  assert.equal(after.find(p => p.isGroupContainer).projectPath, path.join(home, 'two', 'groups'));
  assert.equal(after.length, all.length);
});

test('a change in one account leaves the other alone', async (t) => {
  const { home, project, rows } = world(t);
  await cache.catchUp('one');
  await cache.catchUp('two');
  const folder = encodeProjectPath(project);
  fs.rmSync(path.join(home, 'one', 'projects', folder, 'one-app.jsonl'));
  cache.refreshFolder(folder, 'one');
  assert.deepEqual([...rows.keys()].sort(), ['one-group', 'two-app', 'two-group']);
});
