const test = require('node:test');
const assert = require('node:assert/strict');
const { issuesIn } = require('../src/vue/jira-issues.js');

const answer = fields => JSON.stringify({ data: { id: '1', key: 'DEV-2', fields } });

test('an issue is read with its people, status and a link to the call\'s site', () => {
  const [issue, ...rest] = issuesIn(answer({
    summary: '[UI]  Example page',
    status: { name: 'Review', statusCategory: { name: 'In Progress' } },
    assignee: { displayName: 'Anna' }, reporter: { displayName: 'Automation' },
    parent: { key: 'DEV-1', fields: { summary: 'Epic' } },
    description: '## Why\n\n**Bold** and [a link](https://x.example)\n- one\n```js\ncode()\n```',
  }), { cloudId: 'acme.atlassian.net' });
  assert.deepEqual(rest, [], 'the parent is not an answer of its own');
  assert.deepEqual(issue, {
    key: 'DEV-2', url: 'https://acme.atlassian.net/browse/DEV-2', summary: '[UI] Example page',
    status: { text: 'Review', state: 'doing' }, assignee: 'Anna', reporter: 'Automation',
    text: 'Why\nBold and a link\n• one\ncode()',
    related: [{ key: 'DEV-1', url: 'https://acme.atlassian.net/browse/DEV-1', how: 'Parent', summary: 'Epic', status: null }],
  });
});

test('type, priority, due date, sprint, links, subtasks and the last comment are read', () => {
  const sprint = (name, state) => ({ id: 1, name, state, boardId: 2 });
  const done = { name: 'Done', statusCategory: { key: 'done' } };
  const [issue] = issuesIn(answer({
    summary: 'X',
    issuetype: { name: 'Bug' }, duedate: '2026-12-24',
    priority: { name: 'Hoch', iconUrl: 'https://acme.atlassian.net/images/icons/priorities/high.svg' },
    customfield_10020: [sprint('Shop 13', 'closed'), sprint('Shop 14', 'active')],
    customfield_10019: ['0|i0001:'],
    subtasks: [{ key: 'DEV-3', fields: { status: done } }, { key: 'DEV-4', fields: {} }],
    attachment: [{ id: '1' }],
    issuelinks: [
      { type: { inward: 'is blocked by', outward: 'blocks' }, inwardIssue: { key: 'DEV-5', fields: { summary: 'Five', status: done } } },
      { type: { inward: 'is blocked by', outward: 'blocks' }, outwardIssue: { key: 'DEV-6', fields: { summary: 'Six' } } },
      null,
    ],
    comment: { comments: [
      { author: { displayName: 'Ben' }, created: '2026-12-02T10:00:00.000+0000', body: '**Later**' },
      { author: { displayName: 'Ann' }, created: '2026-12-01T10:00:00.000+0000', body: 'Earlier' },
    ] },
  }));
  assert.equal(issue.type, 'Bug');
  assert.deepEqual(issue.priority, { text: 'Hoch', high: true });
  assert.equal(issue.due, '2026-12-24');
  assert.equal(issue.sprint, 'Shop 14');
  assert.deepEqual(issue.subtasks, { done: 1, all: 2 });
  assert.equal(issue.files, 1);
  assert.deepEqual(issue.related.map(r => [r.key, r.how, r.status?.state]), [['DEV-5', 'Is blocked by', 'done'], ['DEV-6', 'Blocks', undefined]]);
  assert.deepEqual(issue.comment, { by: 'Ben', at: Date.parse('2026-12-02T10:00:00Z'), text: 'Later' });
});

test('odd values in those fields are left out, not drawn', () => {
  const [issue] = issuesIn(answer({
    summary: 'X', priority: null, duedate: 'soon', issuetype: 7, subtasks: [], attachment: [], issuelinks: 'none',
    customfield_1: [{ name: 'Team', state: 'active' }], comment: { comments: [{ body: '' }, null], total: 0 },
  }));
  assert.deepEqual(Object.keys(issue).sort(), ['assignee', 'key', 'reporter', 'status', 'summary', 'text', 'url']);
});

test('what was not asked for is not made up, and nobody is not the same as unsaid', () => {
  const [issue] = issuesIn(answer({ summary: 'X', assignee: null }), {}, '');
  assert.equal(issue.status, null);
  assert.equal(issue.assignee, null);
  assert.equal(issue.reporter, undefined);
  assert.equal(issue.text, '');
  assert.equal(issue.url, '');
});

test('the link falls back to Settings, and an odd address in the answer is not used', () => {
  const url = (node, input, base) => issuesIn(JSON.stringify({ key: 'DEV-1', ...node }), input, base)[0].url;
  assert.equal(url({}, { cloudId: '1b2c-uuid' }, 'https://acme.atlassian.net'), 'https://acme.atlassian.net/browse/DEV-1');
  assert.equal(url({}, { cloudId: 'evil.example' }, ''), '');
  assert.equal(url({ url: 'https://evil.example/login' }), '');
  assert.equal(url({ webUrl: 'https://jira.acme.com/browse/DEV-1' }), 'https://jira.acme.com/browse/DEV-1');
});

test('a search is a list; a flat shape and a document tree are read too', () => {
  const list = issuesIn(JSON.stringify({ issues: [
    { key: 'DEV-1', fields: { summary: 'One' } },
    { key: 'DEV-2', summary: 'Two', status: 'Done', assignee: { display_name: 'Ben' },
      description: { type: 'doc', content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'First' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'Second' }] }] } },
  ] }));
  assert.deepEqual(list.map(i => i.key), ['DEV-1', 'DEV-2']);
  assert.equal(list[1].status.text, 'Done');
  assert.equal(list[1].assignee, 'Ben');
  assert.equal(list[1].text, 'First\nSecond');
});

test('an answer without issues, or not JSON, has none', () => {
  assert.deepEqual(issuesIn('Issue does not exist'), []);
  assert.deepEqual(issuesIn('{"sites":[{"key":"not one"}]}'), []);
});
