const test = require('node:test');
const assert = require('node:assert/strict');
const { askAboutWork, jiraApiUrl } = require('../link-refresh');
const { describeLink } = require('../work-links');

const PR = 'https://github.com/acme/shop/pull/7';
const MR = 'https://gitlab.com/acme/shop/-/merge_requests/42';
const OWN = 'https://git.acme.example/team/shop/-/merge_requests/3';

const fail = (code, stderr = '') => Object.assign(new Error('failed'), { code, stderr });
const answer = (status, body) => async () => ({ ok: status < 400, status, json: async () => body });

async function ask({ links = [], tasks = [], remotes = [], base = '', gitlab = '', tokens = {}, run, fetch, ...more }) {
  const ran = [];
  const fetched = [];
  const res = await askAboutWork({ remotes }, { tasks, links: links.map(describeLink) }, {
    places: { base, gitlab }, tokens, ...more,
    run: async (argv) => { ran.push(argv); return run(argv); },
    fetch: async (url, init) => { fetched.push([url, init]); return fetch(url, init); },
  });
  return { ...res, ran, fetched };
}

test('a pull request is asked about through gh', async () => {
  const res = await ask({ links: [PR], run: () => JSON.stringify({ state: 'OPEN', isDraft: true, title: 'Pay', url: PR, headRefName: 'fix/pay', baseRefName: 'main' }) });
  assert.deepEqual(res.found, [{ id: PR, text: 'Draft', state: 'draft', title: 'Pay', from: 'fix/pay', into: 'main' }]);
  assert.deepEqual(res.ran[0].slice(0, 4), ['gh', 'pr', 'view', PR]);
  assert.deepEqual(res.problems, []);
});

test('without gh, or a sign-in to it, it is said how to mend it', async () => {
  for (const [err, words] of [[fail('ENOENT'), /Install GitHub CLI/], [fail(127, 'sh: gh: command not found'), /Install/], [fail(4, 'please run:  gh auth login'), /gh auth login/]]) {
    const { problems } = await ask({ links: [PR], run: () => { throw err; } });
    assert.match(problems[0].text, words);
    assert.equal(problems[0].missing, true);
  }
  const { problems } = await ask({ links: [PR], run: () => { throw fail(1, 'GraphQL: Could not resolve'); } });
  assert.deepEqual([problems[0].text, problems[0].missing], ['GitHub: GraphQL: Could not resolve', false]);
});

test('a CLI is only asked about its own site or a remote\'s', async () => {
  const run = () => JSON.stringify({ state: 'OPEN' });
  const strange = await ask({ links: ['https://evil.example/a/b/pull/1', 'https://github.com@evil.example/a/b/pull/1', 'https://evil.example/a/b/-/merge_requests/1'], tokens: { gitlab: 't' }, run });
  assert.deepEqual([strange.ran, strange.fetched, strange.found], [[], [], []]);
  const own = await ask({ links: ['https://ghe.acme.example/a/b/pull/1'], remotes: ['git@ghe.acme.example:a/b.git'], run });
  assert.equal(own.found[0].state, 'open');
});

test('a merge request goes to glab, and to the token when glab cannot', async () => {
  const body = { state: 'merged', title: 'Pay', source_branch: 'fix/pay', target_branch: 'develop' };
  const cli = await ask({ links: [MR], tokens: { gitlab: 't' }, run: () => JSON.stringify(body) });
  assert.deepEqual(cli.ran[0], ['glab', 'api', '--hostname', 'gitlab.com', 'projects/acme%2Fshop/merge_requests/42']);
  assert.deepEqual([cli.found[0].id, cli.found[0].state, cli.fetched.length], [MR, 'merged', 0]);
  assert.deepEqual([cli.found[0].title, cli.found[0].from, cli.found[0].into], ['Pay', 'fix/pay', 'develop']);
  const none = () => { throw fail('ENOENT'); };
  const token = await ask({ links: [OWN], gitlab: 'https://git.acme.example', tokens: { gitlab: 't' }, run: none, fetch: answer(200, body) });
  assert.deepEqual([token.found[0].state, token.fetched.length, token.problems], ['merged', 1, []]);
  const neither = await ask({ links: [MR], run: none });
  assert.deepEqual([neither.problems[0].setting, neither.problems[0].missing], ['gitlabToken', true]);
  const refused = await ask({ links: [MR], tokens: { gitlab: 't' }, run: none, fetch: answer(401) });
  assert.deepEqual([refused.problems[0].setting, refused.problems[0].missing], ['gitlabToken', false]);
});

test('a task is asked about in the Jira from Settings, with the token only sent there', async () => {
  const base = 'https://acme.atlassian.net/jira/software/projects/DEV/boards/1';
  const issue = { key: 'DEV-2', fields: { summary: 'Page', status: { name: 'Review', statusCategory: { key: 'indeterminate' } }, parent: { key: 'DEV-1', fields: { summary: 'Epic', status: { name: 'Open' } } } } };
  const tasks = [{ key: 'DEV-2', url: 'https://acme.atlassian.net/browse/DEV-2' }];
  const res = await ask({ base, tasks, tokens: { jira: 't', jiraEmail: 'me@x.example' }, fetch: answer(200, issue) });
  assert.deepEqual(res.found, [{ id: 'DEV-2', text: 'Review', state: 'doing', title: 'Page', parent: 'DEV-1' }, { id: 'DEV-1', text: 'Open', state: '', title: 'Epic' }]);
  assert.equal(res.fetched[0][0], 'https://acme.atlassian.net/rest/api/2/issue/DEV-2?fields=summary,status,parent');
  assert.match(res.fetched[0][1].headers.Authorization, /^Basic /);
  assert.equal(res.fetched[0][1].redirect, 'error');
  const server = await ask({ base: 'https://x.example/jira', tasks: [{ key: 'DEV-2', url: '' }], tokens: { jira: 't' }, fetch: answer(200, { fields: { ...issue.fields, parent: undefined } }) });
  assert.equal(server.fetched[0][1].headers.Authorization, 'Bearer t');
  assert.equal(server.found[0].parent, '', 'in no parent any more');
  assert.equal(jiraApiUrl({ key: 'DEV-2', url: 'https://acme.atlassian.net.evil.example/browse/DEV-2' }, base), '');
  assert.equal(jiraApiUrl({ key: 'DEV-2' }, 'https://t.example/i/{key}'), '');
});

test('what Jira lacks names the field to fill in', async () => {
  const tasks = [{ key: 'DEV-2', url: '' }];
  const field = async more => (await ask({ tasks, ...more })).problems.map(p => [p.setting, p.missing])[0];
  const base = 'https://acme.atlassian.net';
  assert.deepEqual(await field({}), ['taskBaseUrl', true]);
  assert.deepEqual(await field({ base }), ['jiraToken', true]);
  assert.deepEqual(await field({ base, tokens: { jira: 't' } }), ['jiraEmail', true]);
  assert.deepEqual(await field({ base, tokens: { jira: 't', jiraEmail: 'a@x.example' }, fetch: answer(401) }), ['jiraToken', false]);
});

test('what is known is not asked, and one asked for two trees is asked once', async () => {
  const run = () => JSON.stringify({ state: 'OPEN' });
  assert.equal((await ask({ links: [PR], skip: id => id === PR, run })).ran.length, 0);
  const asked = new Map();
  await ask({ links: [PR], asked, run });
  const again = await ask({ links: [PR], asked, run });
  assert.deepEqual([again.ran.length, again.found.length], [0, 1]);
});
