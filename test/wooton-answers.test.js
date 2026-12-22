const test = require('node:test');
const assert = require('node:assert/strict');
const mcp = require('../wooton-mcp.js');
const todoDue = require('../todo-due.js');
const { wootonAnswer, emptyAnswer } = require('../src/vue/wooton-answers.js');
const { wootonList, saysOnlyDone } = require('../src/vue/wooton-tools.js');

// Every answer here is written by the real server, on made-up workspaces: a
// line reworded there and not read here would put the card back to plain text.

const UUID = '3f7a1b20-4c5d-4e6f-8a9b-0c1d2e3f4a5b';
const SHOP = '/p/shop';
const today = todoDue.localToday();

async function said(tool, input, deps) {
  mcp.configure(deps);
  const res = await mcp.runTool(tool, input);
  assert.equal(res.isError, false, res.text || res.error);
  return res.text;
}
const ask = async (tool, input, deps) => wootonAnswer(tool, await said(tool, input, deps), input);

test('the links of a worktree', async () => {
  const url = 'https://github.com/acme/shop/pull/1';
  const deps = work => ({ linkStatuses: () => ({ 'DEV-1': { text: 'In review', state: 'doing', at: Date.now() } }), workContext: () => ({ ok: true, tree: { path: SHOP, branch: 'birch', alias: 'Trees · all' }, work }) });
  const some = await ask('work_context', { path: SHOP }, deps({ tasks: [], links: [{ kind: 'request', label: '#1', url }] }));
  assert.equal(some.about, SHOP);
  assert.equal(some.detail, 'branch birch · “Trees · all”');
  assert.deepEqual(some.rows.map(r => [r.kind, r.title, r.url, r.notes]), [['request', '#1', url, ['acme/shop']]]);
  assert.equal(some.more, 'No task');
  const none = await ask('work_context', { path: SHOP }, deps({ tasks: [], links: [] }));
  assert.deepEqual([none.rows, none.more], [[], 'No task, no merge requests']);
  const all = await ask('work_context', { path: SHOP }, deps({
    tasks: [{ key: 'DEV-1', url: 'https://x.example/browse/DEV-1' }, { key: 'DEV-2' }],
    links: [{ kind: 'link', label: 'x.example', url: 'https://x.example/a/b' }],
  }));
  assert.deepEqual(all.rows.map(r => [r.kind, r.title]), [['task', 'DEV-1'], ['task', 'DEV-2'], ['link', 'x.example']]);
});

test('saved links of every worktree, a tree and its links under it', async () => {
  const url = 'https://github.com/acme/shop/pull/1';
  const deps = {
    linkStatuses: () => ({ [url]: { text: 'Merged', state: 'merged', title: 'Pay — twice', at: Date.now() } }),
    linkedTrees: () => [
      { tree: { path: SHOP, branch: 'birch', alias: 'Trees · all' }, work: { tasks: [{ key: 'DEV-1', url: '' }], links: [{ kind: 'request', label: '#1', url }] } },
      { tree: { path: '/p/api', branch: 'main', alias: '' }, work: { tasks: [{ key: 'DEV-2', url: 'https://x.example/browse/DEV-2' }], links: [] } },
    ],
    refreshTreeLinks: async () => ({ ok: true, problems: [{ text: 'Add a Jira API token' }] }),
  };
  const all = await ask('list_links', { refresh: true }, deps);
  assert.deepEqual(all.rows.map(r => [r.kind, r.title, !!r.indent]), [
    ['project', 'shop', false], ['task', 'DEV-1', true], ['request', '#1', true], ['project', 'api', false], ['task', 'DEV-2', true],
  ]);
  assert.equal(all.more, 'Add a Jira API token');
  assert.match(await said('list_links', {}, deps), /pull\/1 — Merged, seen just now · "Pay — twice"/);
  assert.deepEqual((await ask('list_links', { kind: 'requests' }, deps)).rows.map(r => r.title), ['shop', '#1']);
  assert.deepEqual((await ask('list_links', { unfinished: true }, deps)).rows.map(r => r.title), ['shop', 'DEV-1', 'api', 'DEV-2']);
  assert.deepEqual((await ask('list_links', { search: 'twice' }, deps)).rows.map(r => r.title), ['shop', '#1']);
  assert.match(emptyAnswer('list_links', await said('list_links', { search: 'zzz' }, deps)), /^No saved/);
});

test('statuses asked for now, and what could not be asked', async () => {
  const asked = [];
  const some = await ask('refresh_links', { sessionId: UUID }, {
    sessionPlace: id => (id === UUID ? SHOP : null), linkStatuses: () => ({}),
    refreshLinks: async (folder) => { asked.push(folder); return { ok: true, problems: [{ text: 'Install gh' }] }; },
    workContext: () => ({ ok: true, tree: { path: SHOP, branch: 'b', alias: '' }, work: { tasks: [{ key: 'DEV-1' }], links: [] } }),
  });
  assert.deepEqual([asked, some.rows.map(r => r.title), some.more], [[SHOP], ['DEV-1'], 'No merge requests · Install gh']);
});

test('a group goes by its name', async () => {
  const tree = { path: '/g/group-1', name: 'Checkout', branch: '', alias: 'Pay twice', group: true };
  const work = { tasks: [{ key: 'DEV-1' }], links: [] };
  const all = await ask('list_links', {}, { linkedTrees: () => [{ tree, work }], linkStatuses: () => ({}) });
  assert.deepEqual([all.rows[0].title, all.rows[0].notes], ['Checkout', ['Pay twice']]);
  const own = await ask('work_context', {}, {
    callerSession: async () => UUID, sessionPlace: () => tree.path, linkStatuses: () => ({}), workContext: () => ({ ok: true, tree, work }),
  });
  assert.deepEqual([own.about, own.detail], [tree.path, 'group Checkout · “Pay twice”']);
});

test('git: the branch in the header, a file a row', async () => {
  const status = files => ({ projectGitStatus: () => ({ branch: 'main', changedCount: files.length, unpushedCount: 0, files }) });
  const some = await ask('git_status', { projectPath: SHOP }, status([{ status: 'M', path: 'a b.js' }, { status: '??', path: 'new.js' }]));
  assert.equal(some.detail, 'branch main · 2 changed');
  assert.deepEqual(some.rows.map(r => [r.letter, r.title, r.tone]), [['M', 'a b.js', 'waiting'], ['N', 'new.js', 'done']]);
  assert.equal((await ask('git_status', { projectPath: SHOP }, status([]))).more, 'Nothing changed');
});

test('messages of a session', async () => {
  const read = messages => ({ readSessionMessages: () => messages });
  const some = await ask('read_session', { sessionId: UUID }, read([{ role: 'user', ts: Date.now() - 300e3, text: 'Do: this · that' }]));
  assert.deepEqual(some.rows.map(r => [r.title, r.snippet, r.cells.time]), [['You', 'Do: this · that', '5m ago']]);
  const none = await said('read_session', { sessionId: UUID }, read([]));
  assert.equal(wootonAnswer('read_session', none), null);
  assert.equal(emptyAnswer('read_session', none), 'No messages yet.');
});

test('limits, as numbers to draw', async () => {
  const some = await ask('account_limits', {}, { accountLimits: () => ({ fiveHour: { percent: 41.6, resetsAt: Date.now() + 7200e3 }, updatedAt: Date.now() - 60e3 }) });
  assert.deepEqual(some.rows.map(r => [r.title, r.percent, r.notes]), [['5 hours', 42, []], ['7 days', undefined, ['not reported']]]);
  assert.equal(some.rows[0].cells.time, 'resets in 2h');
  assert.equal(some.more, 'As of 1m ago');
  assert.ok(emptyAnswer('account_limits', await said('account_limits', {}, { accountLimits: () => null })));
});

const NOTES = [{
  filename: 'a.md', title: 'Release · May', projects: [SHOP], due: todoDue.addDays(today, 10), modified: Date.now(),
  todos: [
    { index: 0, text: 'tag it · twice', done: true, due: null },
    { index: 1, text: 'write notes', done: false, due: todoDue.addDays(today, -2) },
  ],
}, { filename: 'b c.md', title: 'Chores', projects: [], due: null, modified: null, todos: [{ index: 0, text: 'someday', done: false, due: null }] }];

test('TODO notes with their items, and what is due', async () => {
  const lists = await ask('list_todos', {}, { listTodos: () => NOTES });
  assert.deepEqual(lists.rows.map(r => [r.kind, r.title, !!r.done, !!r.late]), [
    ['note', 'Release · May', false, false], ['todo', 'tag it · twice', true, false], ['todo', 'write notes', false, true],
    ['note', 'Chores', false, false], ['todo', 'someday', false, false],
  ]);
  assert.deepEqual([lists.rows[0].cells, lists.rows[0].paths, lists.rows[2].cells], [{ progress: '1/2', due: 'in 10d' }, [SHOP], { due: '2d overdue' }]);

  const due = await ask('todo_agenda', {}, { listTodos: () => NOTES });
  assert.deepEqual(due.rows.map(r => r.title), ['Overdue', 'write notes', 'No date', 'someday']);
  assert.deepEqual([due.rows[1].late, due.rows[1].notes, due.rows[1].paths, due.detail], [true, ['Release · May'], [SHOP], '2 open · 1 overdue']);

  for (const tool of ['list_todos', 'todo_agenda']) assert.match(emptyAnswer(tool, await said(tool, {}, { listTodos: () => [] })), /^No/);
});

test('a TODO made is a row; one changed only says so', async () => {
  const made = await ask('create_todo', { title: 'Renew', projects: [SHOP], due: 'tomorrow' }, { createTodo: () => ({ ok: true, filename: 'renew.md' }) });
  assert.deepEqual([made.rows[0].title, made.rows[0].cells, made.rows[0].paths], ['Renew', { due: 'tomorrow' }, []]);
  const deps = { toggleTodo: () => ({ ok: true }), archiveTodo: () => ({ ok: true }), setTodoDue: () => ({ ok: true }) };
  for (const [tool, input] of [
    ['toggle_todo', { filename: 'a.md', index: 0 }], ['archive_todo', { filename: 'a.md' }], ['archive_todo', { filename: 'a.md', archived: false }],
    ['set_todo_due', { filename: 'a.md', due: 'tomorrow' }], ['set_todo_due', { filename: 'a.md', index: 1, due: 'none' }],
  ]) assert.equal(saysOnlyDone(await said(tool, input, deps)), true, tool);
});

test('a folder and a file', async () => {
  const dir = await ask('list_project_files', { projectPath: '/p/my shop', dir: 'my docs' }, {
    listProjectFiles: () => ({ ok: true, dir: 'my docs', entries: [{ name: 'src', dir: true }, { name: 'a b.md', size: 2048 }] }),
  });
  assert.deepEqual([dir.about, dir.rows.map(r => [r.kind, r.title, r.cells.size])], ['/p/my shop', [['folder', 'src', undefined], ['file', 'a b.md', '2 KB']]]);
  const file = await ask('read_project_file', { projectPath: SHOP, path: 'README.md' }, {
    readProjectFile: () => ({ ok: true, path: 'README.md', lines: 3, content: '# Shop\n\ntext — 2 lines\n\nmore' }),
  });
  assert.deepEqual([file.about, file.detail, file.content], [SHOP, 'README.md · 3 lines', '# Shop\n\ntext — 2 lines\n\nmore']);
});

test('containers and what they take', async () => {
  const list = containers => ({ listContainers: () => ({ ok: true, totals: { running: 1, cpu: 3, memBytes: 1024 ** 3 }, containers }) });
  const some = await ask('list_containers', { all: true }, list([
    { name: 'web-1', service: 'web', image: 'node:22', status: 'Up 3 hours', state: 'running', cpu: 3, memBytes: 1024 ** 3, memPercent: 12, ports: '80/tcp', projectPath: SHOP },
    { name: 'old', image: 'redis:7', status: 'Exited (0) 2 days ago', state: 'exited' },
  ]));
  assert.deepEqual(some.rows.map(r => [r.title, r.notes, r.cells, r.snippet, r.done]), [
    ['web-1', ['web', 'node:22'], { cpu: 'CPU 3%', ram: 'RAM 1.0 GB', time: 'Up 3 hours' }, '80/tcp', false],
    ['old', ['redis:7'], { time: 'Exited (0) 2 days ago' }, '', true],
  ]);
  assert.equal((await ask('list_containers', {}, list([]))).more, 'No containers');
  const stop = await said('stop_containers', { projectPath: SHOP, mode: 'stop' }, { stopContainers: () => ({ ok: false, error: 'no Docker' }) });
  assert.equal(wootonAnswer('stop_containers', stop), null, 'why it did not is shown');
});

test('a new tree is a row', async () => {
  const made = await ask('create_worktree', { projectPath: SHOP, branch: 'fix/a', alias: 'A. b' }, {
    createWorktree: () => ({ ok: true, path: '/p/shop-a', branch: 'fix/a' }), setWorktreeAlias: () => ({ ok: true }),
  });
  assert.deepEqual([made.rows[0].path, made.rows[0].branch, made.rows[0].notes], ['/p/shop-a', 'fix/a', ['A. b']]);
});

// Whoever adds a tool is told here that it needs a look of its own.
test('no tool is left without one', () => {
  const lists = ['list_projects', 'list_sessions', 'search_sessions', 'read_sessions', 'peek_active_sessions', 'list_worktrees', 'unpushed_work', 'list_groups'];
  const read = ['work_context', 'link_work', 'refresh_links', 'list_links', 'git_status', 'read_session', 'account_limits', 'list_todos', 'todo_agenda', 'create_todo',
    'list_project_files', 'read_project_file', 'list_containers', 'stop_containers', 'create_worktree'];
  const started = ['create_session', 'create_group_session', 'move_session_to_group'];
  const oneLine = ['rename_session', 'remove_worktree', 'set_worktree_alias', 'send_to_session', 'stop_session', 'archive_session',
    'delete_session', 'set_group_projects', 'open_url', 'open_in_app', 'open_folder', 'open_terminal', 'toggle_todo', 'archive_todo', 'set_todo_due'];
  assert.deepEqual([...lists, ...read, ...started, ...oneLine].sort(), [...mcp.TOOL_NAMES].sort());
  assert.equal(wootonList('git_status', ''), null);
});
