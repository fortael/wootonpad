const test = require('node:test');
const assert = require('node:assert/strict');
const { statusId, statusesIn, mergeStatuses, stackRows, moveRow, headline, gitlabApiUrl, readGitlab } = require('../link-status');

const MR = 'https://gitlab.com/group/app/-/merge_requests/42';
const mcp = (tool, body, input = {}) => statusesIn({
  tool_name: `mcp__x__${tool}`, tool_input: input, tool_response: [{ type: 'text', text: typeof body === 'string' ? body : JSON.stringify(body) }],
});
const bash = (command, stdout) => statusesIn({ tool_name: 'Bash', tool_input: { command }, tool_response: { stdout, stderr: '' } });

test('a status is kept by task number or request address', () => {
  assert.equal(statusId('https://acme.atlassian.net/browse/DEV-1?x=1'), 'DEV-1');
  assert.equal(statusId(`${MR}/diffs`), MR);
  assert.equal(statusId('https://example.com'), '');
});

test('a Jira issue says its status, whichever server read it', () => {
  const status = { name: 'Code review', statusCategory: { key: 'indeterminate', name: 'In Progress' } };
  const want = [{ id: 'DEV-1', text: 'Code review', state: 'doing' }];
  assert.deepEqual(mcp('getJiraIssue', { key: 'DEV-1', fields: { summary: ' Retry  on 5xx', status } }).found, [{ ...want[0], title: 'Retry on 5xx' }]);
  assert.deepEqual(mcp('jira_get_issue', { key: 'DEV-1', status: { name: 'Code review', category: 'In Progress' } }).found, want);
  assert.deepEqual(statusesIn({ tool_name: 'mcp__x__getJiraIssue', tool_response: { content: [{ type: 'text', text: JSON.stringify({ key: 'DEV-1', fields: { status } }) }] } }).found, want);
  assert.deepEqual(mcp('getIssue', '# DEV-1\n**Status:** In Progress\n', { issueKey: 'DEV-1' }).found, [{ id: 'DEV-1', text: 'In Progress', state: '' }]);
});

test('a search brings the status of everything in it', () => {
  const issue = (key, name, kind) => ({ key, fields: { status: { name, statusCategory: { key: kind } } } });
  assert.deepEqual(mcp('searchJiraIssuesUsingJql', { issues: { nodes: [issue('AB-1', 'Backlog', 'new'), issue('AB-2', 'Shipped', 'done')] } }).found
    .map(s => [s.id, s.state]).sort(), [['AB-1', 'todo'], ['AB-2', 'done']]);
});

test('a task that was moved is not shown where it was', () => {
  const moved = mcp('transitionJiraIssue', { success: true }, { issueIdOrKey: 'DEV-1', transition: { id: '31' } });
  assert.deepEqual(moved, { found: [], stale: ['DEV-1'] });
  assert.deepEqual(mergeStatuses({ 'DEV-1': { text: 'To Do' }, 'DEV-2': { text: 'x' } }, moved, 1), { 'DEV-2': { text: 'x' } });
  assert.deepEqual(mcp('getTransitionsForJiraIssue', { transitions: [] }, { issueIdOrKey: 'DEV-1' }).stale, []);
});

test('titles come along, a parent\'s too, and outlive a status', () => {
  const { found } = mcp('getJiraIssue', { data: { key: 'DEV-2', fields: {
    summary: 'Page', status: { name: 'Review' }, parent: { key: 'DEV-1', fields: { summary: 'Epic' } } } } });
  assert.deepEqual(found, [{ id: 'DEV-2', text: 'Review', state: '', title: 'Page', parent: 'DEV-1' }, { id: 'DEV-1', title: 'Epic' }]);
  const kept = mergeStatuses({ 'DEV-1': { text: 'To Do', state: 'todo', at: 1 } }, { found }, 5);
  assert.deepEqual(kept['DEV-1'], { text: 'To Do', state: 'todo', title: 'Epic', at: 1 }, 'the status is as old as it was');
  assert.equal(kept['DEV-2'].at, 5);
  assert.deepEqual(mergeStatuses(kept, { found: [], stale: ['DEV-2'] }, 6)['DEV-2'], { title: 'Page', parent: 'DEV-1', at: 5 });
  const orphaned = mcp('getJiraIssue', { key: 'DEV-2', fields: { summary: 'Page', parent: null } });
  assert.equal(mergeStatuses(kept, orphaned, 6)['DEV-2'].parent, '', 'taken out of its parent');
  assert.equal(mergeStatuses(kept, mcp('getJiraIssue', { key: 'DEV-2', fields: { summary: 'P' } }), 6)['DEV-2'].parent, 'DEV-1', 'not said, so as it was');
  assert.equal(bash('glab mr view 42', `title:\tRetry on 5xx\nstate:\topen\nurl:\t${MR}\n`).found[0].title, 'Retry on 5xx');
  assert.equal(mcp('get_merge_request', { web_url: MR, state: 'opened', title: 'Retry' }).found[0].title, 'Retry');
});

test('a task is stacked under its parent, when the parent is there too', () => {
  const rows = ['A-3', 'A-1', '!7', 'A-2', 'A-9'].map(label => ({ kind: label[0] === '!' ? 'request' : 'task', label }));
  const say = parents => stackRows(rows, k => parents[k]).map(s => s.map(({ row, depth }) => `${'-'.repeat(depth)}${row.label}`));
  assert.deepEqual(say({ 'A-3': 'A-2', 'A-2': 'A-1', 'A-9': 'B-1' }), [['A-1', '-A-2', '--A-3'], ['!7'], ['A-9']]);
  assert.deepEqual(say({}), [['A-3'], ['A-1'], ['!7'], ['A-2'], ['A-9']]);
  assert.equal(say({ 'A-1': 'A-2', 'A-2': 'A-1' }).flat().length, 5, 'a loop loses nothing');
});

test('requests are read out of JSON and out of what the CLIs print', () => {
  const state = r => r.found.map(s => [s.id, s.state]);
  assert.deepEqual(state(mcp('get_merge_request', { web_url: MR, state: 'opened', draft: true })), [[MR, 'draft']]);
  assert.deepEqual(state(bash('glab mr view 42', `title:\tRetry\nstate:\tmerged\nurl:\t${MR}\n--\nbody`)), [[MR, 'merged']]);
  assert.deepEqual(state(bash('gh pr view 7 --json url,state', '{"state":"OPEN","isDraft":false,"url":"https://github.com/o/r/pull/7"}')), [['https://github.com/o/r/pull/7', 'open']]);
  assert.deepEqual(state(mcp('get_pull_request', { html_url: 'https://github.com/o/r/pull/7', state: 'closed', merged_at: '2026-01-01' })), [['https://github.com/o/r/pull/7', 'merged']]);
});

test('other tools and other answers say nothing', () => {
  const issue = JSON.stringify({ key: 'DEV-1', fields: { status: { name: 'Done' } } });
  assert.deepEqual(bash('cat fixture.json', issue).found, []);
  assert.deepEqual(statusesIn({ tool_name: 'Read', tool_response: issue }).found, []);
  assert.deepEqual(mcp('x', { key: 'DEV-1' }).found, []);
  assert.deepEqual(mcp('x', '{ not json').found, []);
  assert.deepEqual(statusesIn(), { found: [], stale: [] });
});

test('nothing learnt changes nothing, and only the newest are kept', () => {
  const kept = { A: { at: 1 } };
  assert.equal(mergeStatuses(kept, { found: [] }, 2), kept);
  const many = Array.from({ length: 600 }, (_, i) => ({ id: `T-${i + 1}`, text: 'x', state: '' }));
  const next = mergeStatuses({ 'OLD-1': { at: 1 } }, { found: many }, 2);
  assert.equal(Object.keys(next).length, 500);
  assert.equal(next['OLD-1'], undefined);
});

test('the token is only for the GitLab in Settings', async () => {
  const api = 'https://git.acme.com/api/v4/projects/group%2Fapp/merge_requests/42';
  const own = 'https://git.acme.com/group/app/-/merge_requests/42';
  const where = { gitlab: 'git.acme.com' };
  assert.equal(gitlabApiUrl(own, where), api);
  assert.equal(gitlabApiUrl(MR, {}), 'https://gitlab.com/api/v4/projects/group%2Fapp/merge_requests/42');
  for (const url of [MR, 'https://git.acme.com.evil.io/group/app/-/merge_requests/42', 'http://git.acme.com/group/app/-/merge_requests/42', 'https://git.acme.com@evil.io/g/a/-/merge_requests/1']) {
    assert.equal(gitlabApiUrl(url, where), '', url);
  }
  const calls = [];
  const fetch = async (url, init) => { calls.push([url, init]); return { ok: true, status: 200, json: async () => ({ state: 'merged', web_url: 'other' }) }; };
  assert.deepEqual(await readGitlab(own, where, { token: 't', fetch }), { id: own, text: 'Merged', state: 'merged' });
  assert.equal(calls[0][0], api);
  assert.equal(calls[0][1].redirect, 'error');
  assert.equal(await readGitlab(MR, where, { token: 't', fetch }), null);
  assert.equal(calls.length, 1);
  await assert.rejects(readGitlab(own, where, { token: 't', fetch: async () => ({ ok: false, status: 401 }) }), /token/);
});

const saved = (...labels) => labels.map(label => ({ kind: label[0] === '!' ? 'request' : 'task', label, url: `https://x.example/${label}`, saved: true }));

test('a link goes up or down among its neighbours, its children with it', () => {
  const rows = saved('A-1', 'A-2', 'A-3', '!1', '!2');
  const stacks = stackRows(rows, k => ({ 'A-2': 'A-1' }[k]));
  const go = (label, step, from = stacks) => moveRow(from, `https://x.example/${label}`, step)?.map(u => u.split('/').pop()).join(' ') ?? null;
  assert.equal(go('A-3', -1), 'A-3 A-1 A-2 !1 !2');
  assert.equal(go('A-1', 1), 'A-3 A-1 A-2 !1 !2');
  assert.equal(go('!2', -1), 'A-1 A-2 A-3 !2 !1');
  assert.deepEqual([go('A-1', -1), go('A-2', 1), go('A-3', 1), go('!1', -1), go('!2', 1), go('no', 1)], [null, null, null, null, null, null]);
  const named = [{ ...rows[0], saved: false }, ...rows.slice(1)];
  assert.equal(go('A-3', -1, stackRows(named, () => '')), 'A-3 A-2 !1 !2');
  assert.equal(go('A-2', -1, stackRows(named, () => '')), null, 'one the label names stays first');
});

test('the deepest task and the first request speak for a tree', () => {
  const kept = { 'A-1': { text: 'To Do' }, 'A-2': { text: 'Doing', parent: 'A-1' }, 'A-3': { text: 'Done' } };
  const say = (labels, statuses) => headline(saved(...labels), statuses).map(m => [m.row.label, m.status?.text]);
  assert.deepEqual(say(['A-1', 'A-2', 'A-3', '!1', '!2'], kept), [['A-2', 'Doing'], ['!1', undefined]]);
  assert.deepEqual(say(['A-1', 'A-3'], kept), [['A-3', 'Done']]);
  assert.deepEqual(say([], kept), []);
});

test('a new title takes the old one\'s place, and branches are kept with it', () => {
  const kept = { [MR]: { text: 'Open', state: 'open', title: 'Old', at: 1 } };
  const learnt = mcp('get_merge_request', { web_url: MR, state: 'opened', title: 'New', source_branch: 'fix/a', target_branch: 'main' });
  assert.deepEqual(mergeStatuses(kept, learnt, 2)[MR], { text: 'Open', state: 'open', title: 'New', from: 'fix/a', into: 'main', at: 2 });
  assert.equal(mcp('x', { html_url: 'https://github.com/o/r/pull/7', state: 'open', head: { ref: 'b' }, base: { ref: 'main' } }).found[0].from, 'b');
});
