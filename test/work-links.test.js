const test = require('node:test');
const assert = require('node:assert/strict');
const { splitTasks, taskKeys, requestKeys, requestUrl, refUrl, taskUrl, describeLink, cleanLink, expandLink, workOf, workRows, linksToMove, openedRequests, requestIsIn } = require('../work-links');

const MR = 'https://gitlab.com/group/sub/app/-/merge_requests/42';

test('task numbers are found in labels and branch names, and nothing else is', () => {
  assert.deepEqual(taskKeys('DEV-123 Change button color'), ['DEV-123']);
  assert.deepEqual(taskKeys('feature/DEV-123_retry and C4S-7, DEV-123'), ['DEV-123', 'C4S-7']);
  assert.deepEqual(taskKeys('UTF-8 and SHA-256, v-1, hunter-3, DEV-0, ADEV-12x'), []);
  assert.deepEqual(splitTasks('fix DEV-1 now'), [{ text: 'fix ' }, { text: 'DEV-1', key: 'DEV-1' }, { text: ' now' }]);
});

test('a task opens from a site, a board, a site under a path, or a template', () => {
  const cloud = 'https://acme.atlassian.net/browse/DEV-1';
  for (const base of ['https://acme.atlassian.net', 'acme.atlassian.net/', 'https://acme.atlassian.net/jira',
    'https://acme.atlassian.net/jira/software/c/projects/DEV/boards/3?x=1', 'https://acme.atlassian.net/browse/DEV-9']) {
    assert.equal(taskUrl('DEV-1', base), cloud, base);
  }
  assert.equal(taskUrl('DEV-1', 'https://acme.com/jira/secure/RapidBoard.jspa?rapidView=3'), 'https://acme.com/jira/browse/DEV-1');
  assert.equal(taskUrl('DEV-1', 'https://jira.acme.com'), 'https://jira.acme.com/browse/DEV-1');
  assert.equal(taskUrl('DEV-1', 'https://yt.acme.com/issue/{key}'), 'https://yt.acme.com/issue/DEV-1');
  assert.equal(taskUrl('DEV-1', ''), '');
  assert.equal(taskUrl('DEV-1', 'javascript://x'), '');
});

test('links say what they are', () => {
  assert.deepEqual(describeLink(MR), { url: MR, kind: 'request', label: '!42', project: 'group/sub/app' });
  assert.equal(describeLink('https://github.com/o/r/pull/7').label, '#7');
  assert.equal(describeLink('https://acme.atlassian.net/browse/DEV-1').kind, 'task');
  assert.equal(describeLink('https://www.figma.com/x').label, 'figma.com');
  assert.equal(cleanLink(` ${MR}/diffs?tab=1#note_5 `), MR);
});

test('tasks come from the label, else the branch, and from the saved links', () => {
  const links = ['https://acme.atlassian.net/browse/DEV-3', MR];
  const task = tree => workOf(tree, 'https://j.co').tasks;
  assert.deepEqual(task({ alias: 'DEV-1 x', branch: 'DEV-2', links }), [{ key: 'DEV-1', url: 'https://j.co/browse/DEV-1' }, { key: 'DEV-3', url: links[0] }]);
  assert.equal(task({ alias: 'x', branch: 'feature/DEV-2-y', links })[0].key, 'DEV-2');
  assert.deepEqual(task({ alias: '', branch: 'main', links }), [{ key: 'DEV-3', url: links[0] }]);
  assert.deepEqual(workOf(null, ''), { tasks: [], links: [] });
});

test('a number typed by hand becomes a link when it is known where it leads', () => {
  const remotes = ['git@gitlab.com:group/sub/app.git'];
  assert.equal(expandLink('DEV-7', { base: 'j.co' }).url, 'https://j.co/browse/DEV-7');
  assert.ok(expandLink('DEV-7').error);
  assert.equal(expandLink('!42', { remotes }).url, MR);
  assert.equal(expandLink('!42', { remotes: ['ssh://git@gitlab.com:2222/group/sub/app.git'] }).url, MR);
  assert.equal(expandLink('#7', { remotes: ['https://github.com/o/r.git'] }).url, 'https://github.com/o/r/pull/7');
  assert.ok(expandLink('!42', { remotes: ['git@work:group/app.git'] }).error);
  assert.equal(expandLink('!42', { gitlab: 'https://gitlab.com', remotes: ['git@work:group/sub/app.git'] }).url, MR);
  assert.equal(expandLink('group/sub/app!42', { gitlab: 'gitlab.com' }).url, MR);
  assert.ok(expandLink('group/sub/app!42').error);
  assert.equal(expandLink(`${MR}/diffs`).url, MR);
  for (const bad of ['', 'hello', 'javascript:alert(1)', 'https://a b']) assert.ok(expandLink(bad).error, bad);
});

test('a request is noticed when it is opened, not when it is read about', () => {
  const bash = (command, stdout, stderr = '') => openedRequests({ tool_name: 'Bash', tool_input: { command }, tool_response: { stdout, stderr } });
  assert.deepEqual(bash('cd app && glab mr create --fill', `!42 Retry\n ${MR}\n`), [MR]);
  assert.deepEqual(bash('gh pr create', 'https://github.com/o/r/pull/7\n'), ['https://github.com/o/r/pull/7']);
  assert.deepEqual(bash('git -C app push -u origin x', '', `remote: View merge request for x:\nremote:   ${MR}\n`), [MR]);
  assert.deepEqual(bash('git push', '', 'remote: https://gitlab.com/g/a/-/merge_requests/new?x=1'), []);
  assert.deepEqual(bash('glab mr view 42', MR), []);
  assert.deepEqual(openedRequests({ tool_name: 'mcp__gitlab__create_merge_request', tool_input: {}, tool_response: [{ type: 'text', text: JSON.stringify({ web_url: MR }) }] }), [MR]);
  assert.deepEqual(openedRequests({}), []);
});

test('a request belongs to the repository its address names', () => {
  assert.ok(requestIsIn(MR, ['git@gitlab-work:group/sub/app.git']));
  assert.ok(requestIsIn(MR, ['https://gitlab.com/Group/Sub/App']));
  assert.ok(!requestIsIn(MR, ['git@gitlab.com:group/sub/other-app.git', 'git@gitlab.com:x/myapp.git']));
  assert.ok(!requestIsIn('https://x.com', ['https://x.com']));
});

test('merge request numbers are found the way GitLab writes them', () => {
  assert.deepEqual(requestKeys('!27 balance, workspace/game-backend!28 and a/b/c!3'), ['!27', 'workspace/game-backend!28', 'a/b/c!3']);
  assert.deepEqual(requestKeys('wow! 27, a!2, x!!3, !0, !12a, http://h/x!4, DEV-1'), []);
  assert.deepEqual(taskKeys('DEV-1 !27'), ['DEV-1']);
  assert.deepEqual(splitTasks('fix !27 now'), [{ text: 'fix ' }, { text: '!27', key: '!27', request: true }, { text: ' now' }]);
});

test('a merge request opens on the GitLab site, in its own project or the named one', () => {
  const remotes = ['git@gitlab-work:workspace/game-backend.git'];
  const gitlab = 'https://gitlab.acme.com/';
  assert.equal(requestUrl('!27', { gitlab, remotes }), 'https://gitlab.acme.com/workspace/game-backend/-/merge_requests/27');
  assert.equal(requestUrl('workspace/game-client!28', { gitlab, remotes }), 'https://gitlab.acme.com/workspace/game-client/-/merge_requests/28');
  // A page of the project, pasted for the site, is as good.
  assert.equal(requestUrl('!27', { gitlab: 'https://gitlab.acme.com/workspace/game-backend/-/merge_requests?x=1', remotes }), 'https://gitlab.acme.com/workspace/game-backend/-/merge_requests/27');
  assert.equal(requestUrl('!27', { remotes: ['git@gitlab.com:g/a.git'] }), 'https://gitlab.com/g/a/-/merge_requests/27');
  assert.equal(requestUrl('!27', { remotes }), '');
  assert.equal(requestUrl('!27', { gitlab }), '');
  assert.equal(requestUrl('!27', { gitlab: 'javascript://x', remotes }), '');
  assert.equal(refUrl('DEV-1', { base: 'j.co' }), 'https://j.co/browse/DEV-1');
  assert.equal(refUrl('g/a!2', { gitlab }), 'https://gitlab.acme.com/g/a/-/merge_requests/2');
});

test('a request the label names is a link of the tree, unless it is saved already', () => {
  const tree = { alias: 'Balance !27, g/c!3', branch: 'main', remotes: ['git@gitlab.com:g/a.git'], links: ['https://gitlab.com/g/c/-/merge_requests/3'] };
  const { links } = workOf(tree, { gitlab: '' });
  assert.deepEqual(links.map(l => [l.label, !!l.named]), [['!3', false], ['!27', true]]);
  assert.equal(links[1].url, 'https://gitlab.com/g/a/-/merge_requests/27');
  assert.equal(workOf(tree, 'https://j.co').links.length, 2);
});

test('rows: named tasks, saved tasks, then the rest', () => {
  const pr = 'https://github.com/o/r/pull/7';
  const tree = { alias: 'DEV-1 Retry', branch: 'x', links: [pr, 'https://j.co/browse/DEV-2'] };
  assert.deepEqual(workRows(tree, { base: 'j.co' }).map(r => [r.kind, r.label, r.saved]), [['task', 'DEV-1', false], ['task', 'DEV-2', true], ['request', '#7', true]]);
});

test('links are put in order by taking out as few as will do', () => {
  assert.deepEqual(linksToMove(['a', 'b', 'c'], ['a', 'c', 'b']), ['b']);
  assert.deepEqual(linksToMove(['a', 'b', 'c'], ['c', 'a', 'b']), ['a', 'b']);
  assert.deepEqual(linksToMove(['a', 'b'], ['a', 'b']), []);
  assert.deepEqual(linksToMove(['a', 'b'], ['x', 'b', 'a', 'a']), ['a'], 'only what is saved');
});
