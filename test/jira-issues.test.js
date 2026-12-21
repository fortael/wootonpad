const test = require('node:test');
const assert = require('node:assert/strict');
const { issuesIn } = require('../src/vue/jira-issues.js');

const answer = fields => JSON.stringify({ data: { id: '1', key: 'DEV-642', fields } });

test('an issue is read with its people, status and a link to the call\'s site', () => {
  const [issue, ...rest] = issuesIn(answer({
    summary: '[BE]  States page',
    status: { name: 'Review', statusCategory: { name: 'In Progress' } },
    assignee: { displayName: 'Anna' }, reporter: { displayName: 'Automation' },
    parent: { key: 'DEV-631', fields: { summary: 'Epic' } },
    description: '## Why\n\n**Bold** and [a link](https://x.example)\n- one\n```js\ncode()\n```',
  }), { cloudId: 'acme.atlassian.net' });
  assert.deepEqual(rest, [], 'the parent is not an answer of its own');
  assert.deepEqual(issue, {
    key: 'DEV-642', url: 'https://acme.atlassian.net/browse/DEV-642', summary: '[BE] States page',
    status: { text: 'Review', state: 'doing' }, assignee: 'Anna', reporter: 'Automation',
    text: 'Why\nBold and a link\n• one\ncode()',
  });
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
