const test = require('node:test');
const assert = require('node:assert/strict');
const { serviceAnswer } = require('../src/vue/service-answers.js');
const { discoverUrl, kibanaBase } = require('../src/vue/log-answers.js');
const { webUrl, timeOf, plainText } = require('../src/vue/answer-read.js');

const read = (service, answer, tool) => serviceAnswer(service, typeof answer === 'string' ? answer : JSON.stringify(answer), { tool });

test('GitLab is read as its REST API answers and as GraphQL does', () => {
  const rest = read('gitlab', {
    iid: 7, title: 'Draft: Cart', state: 'opened', draft: true, web_url: 'https://git.example.com/a/-/merge_requests/7',
    source_branch: 'fix', target_branch: 'main', author: { name: 'Ann' }, reviewers: [],
    head_pipeline: { status: 'failed', web_url: 'https://git.example.com/p/1' }, has_conflicts: true,
  });
  assert.equal(rest.title, 'Cart');
  assert.deepEqual(rest.pills, [['Draft'], ['Pipeline failed', 'failed', 'https://git.example.com/p/1'], ['Conflicts', 'failed']]);
  assert.deepEqual(rest.facts, [['Author', 'Ann'], ['Reviewers', 'nobody']]);
  // A request brings lists of its own; it is still one request.
  const graph = read('gitlab', {
    iid: '8', title: 'Cart', state: 'merged', webUrl: 'https://git.example.com/a/-/merge_requests/8', sourceBranch: 'fix', targetBranch: 'main',
    detailedMergeStatus: 'NOT_OPEN', pipelines: { nodes: [{ status: 'SUCCESS', path: '/p/2' }] },
  });
  assert.deepEqual(graph.pills, [['Merged', 'done'], ['Pipeline passed', 'done', 'https://git.example.com/p/2']]);
  const issue = read('gitlab', { iid: 3, title: 'Bug', state: 'closed', labels: ['shop'], web_url: 'https://git.example.com/a/-/issues/3' });
  assert.equal(issue.ref, '#3');
  assert.deepEqual(issue.pills, [['Closed', 'failed'], ['shop']]);
});

test('GitHub: checks, commits and a merged request in a list', () => {
  const [row] = read('github', [{ number: 5, title: 'Cart', state: 'closed', merged_at: '2030-01-01T00:00:00Z', head: { ref: 'a' }, user: { login: 'ann' } }]).rows;
  assert.deepEqual([row.ref, row.by, row.pills], ['#5', 'ann', [['Merged', 'done']]]);
  const checks = read('github', { total_count: 1, check_runs: [{ name: 'test', status: 'completed', conclusion: 'failure' }] });
  assert.deepEqual(checks.rows[0].pills, [['Failed', 'failed']]);
  const commits = read('github', [{ sha: 'a'.repeat(40), commit: { message: 'Fix cart\n\nMore', author: { name: 'Ann', date: '2030-01-01T00:00:00Z' } } }]);
  assert.deepEqual([commits.rows[0].ref, commits.rows[0].title], ['aaaaaaa', 'Fix cart']);
});

test('logs: levels, sources and times however a server writes them', () => {
  const loki = read('grafana', { data: [
    { timestamp: '1900000000000000000', line: 'level=error msg="no answer"', labels: { app: 'shop' } },
    { timestamp: '1900000001000000000', line: '{"level":"warn","msg":"slow"}', labels: { service_name: 'cart' } },
  ] }, 'query_loki_logs');
  assert.deepEqual(loki.logs.map(l => [l.at, l.level, l.source, l.line]), [
    [1900000000000, 'error', 'shop', 'level=error msg="no answer"'], [1900000001000, 'warn', 'cart', 'slow'],
  ]);
  assert.equal(loki.bars, undefined, 'two lines need no strip');
  const compact = read('grafana', { data: [], streams: [{ labels: { app: 'shop', level: 'info' }, lines: [{ timestamp: '1900000000000000000', line: 'hi' }] }] }, 'query_loki_logs');
  assert.equal(compact.logs[0].source, 'shop');
  const hits = read('elastic', { hits: { hits: [{ _source: { message: 'a', log: { level: 'ERROR' } } }, { _source: { message: 'b' } }] } });
  assert.deepEqual(hits.pills, [['1 error', 'failed']]);
});

test('metrics: one value, one curve, several series', () => {
  const at = 1900000000;
  const prom = data => read('grafana', { data }, 'query_prometheus');
  assert.deepEqual(prom([{ metric: {}, value: [at, '0.12345'] }]).facts, [['Value', '0.123']]);
  assert.deepEqual(prom([{ metric: {}, values: [[at, '1'], [at + 60, 'NaN'], [at + 120, '3']] }]).trend.values, [1, 3]);
  const many = prom([{ metric: { app: 'a' }, values: [[at, '1'], [at + 60, '2']] }, { metric: { app: 'b' }, values: [[at, '9'], [at + 60, '4']] }]);
  assert.deepEqual(many.table.rows, [['app=b', 4, 9], ['app=a', 2, 2]]);
});

test('Discover: the query and the time it was asked for, or no link', () => {
  const base = kibanaBase('https://k.example.com/s/shop/api/agent_builder/mcp');
  assert.equal(base, 'https://k.example.com/s/shop');
  assert.equal(kibanaBase('https://k.example.com/other'), '');
  const asked = Date.parse('2030-01-01T12:00:00Z');
  const answer = (data, type = 'esql_results') => JSON.stringify({ results: [{ type, data }] });
  const url = discoverUrl(answer({ query: `FROM logs | WHERE m == "it's!"`, time_range: { from: 'now-1h', to: 'now' } }), { base, asked });
  assert.ok(url.startsWith(`${base}/app/discover#/?_g=`));
  const plain = decodeURIComponent(url);
  assert.ok(plain.includes("from:'2030-01-01T11:00:00.000Z',to:'2030-01-01T12:00:00.000Z'"));
  assert.ok(plain.includes(`esql:'FROM logs | WHERE m == "it!'s!!"'`), plain);
  assert.equal(discoverUrl(answer({ query: 'FROM logs', time_range: { from: 'now-1h', to: 'now' } }), { base }), '', 'when is not known');
  assert.equal(discoverUrl(answer({ query: 'FROM logs | WHERE a == ?name' }), { base, asked }), '', 'a parameter Discover does not know');
  assert.equal(discoverUrl(answer({ query: 'FROM logs' }), { base: '', asked }), '');
  assert.equal(discoverUrl(answer({ message: 'no' }, 'error'), { base, asked, input: { query: 'errors of the shop' } }), '', 'plain words are no query');
});

test('JetBrains: a clean file, a build, a search', () => {
  assert.deepEqual(read('jetbrains', { filePath: 'a.go', errors: [] }).pills, [['No problems', 'done']]);
  const build = read('jetbrains', { isSuccess: false, problems: [{ message: 'no such type', kind: 'ERROR', file: 'a.go', line: 3 }] });
  assert.deepEqual(build.pills, [['Build failed', 'failed'], ['1 error', 'failed']]);
  assert.equal(build.rows[0].note, 'a.go:3');
  assert.equal(read('jetbrains', { items: [{ filePath: 'a.go', startLine: 3, name: 'Total' }] }).rows[0].note, 'a.go:3');
  assert.deepEqual(read('jetbrains', { exitCode: 0, output: '3 passed in 0.1s' }).pills, [['3 passed', 'done']]);
});

test('a database: rows of a query, none of them, and never a list of tables', () => {
  assert.deepEqual(read('database', [{ a: 1, b: null }], 'execute_sql').table, { columns: ['a', 'b'], rows: [[1, '']] });
  assert.deepEqual(read('database', '[]', 'execute_sql').facts, [['Rows', '0']]);
  assert.equal(read('database', [{ name: 'orders', columns: [] }], 'list_tables'), null);
});

test('Notion leaves out ids nobody can read', () => {
  const page = read('notion', {
    title: 'Sale', url: 'https://www.notion.so/p',
    text: '<page><properties>\n{"Name":"Sale","Owner":"[\\"user://1\\"]","Status":"Done","date:Due:start":"2030-01-02","date:Due:is_datetime":0}\n</properties><content>\nHi\n</content></page>',
  });
  assert.equal(page.status, 'Done');
  assert.deepEqual(page.facts, [['Due', '2030-01-02']]);
  assert.equal(page.text, 'Hi');
});

test('what no reader knows is left as it came', () => {
  const services = ['gitlab', 'github', 'elastic', 'grafana', 'jetbrains', 'jira', 'drive', 'sheets', 'notion', 'linear', 'asana',
    'database', 'browser', 'vercel', 'sentry', 'pagerduty', 'datadog', 'context7'];
  const odd = ['', 'Done.', '{', '[]', '{}', 'null', '7', '[null]', '[[1]]', '{"results":null}', '{"items":[7]}', '{"data":{"a":1}}', '{"issues":[{}]}',
    '{"results":[{"type":"esql_results"}]}', '{"title":{"a":1}}', '{"issue":7}', '{"response":[null]}', '{"values":[1,2]}'];
  const warn = console.warn;
  console.warn = (...said) => { throw new Error(said.join(' ')); };
  try {
    for (const service of services) for (const text of odd) assert.equal(read(service, text, 'get'), null, `${service}: ${text}`);
  } finally { console.warn = warn; }
  assert.equal(read('constructor', '{}'), null);
});

test('addresses, times and texts', () => {
  for (const bad of ['javascript:alert(1)', 'file:///etc', 'https://a:b@x.example', '', null]) assert.equal(webUrl(bad), '');
  assert.deepEqual([1900000000, 1900000000000, '1900000000000000000', '', 5].map(timeOf), [1900000000000, 1900000000000, 1900000000000, undefined, undefined]);
  assert.equal(plainText('<p>One <b>two</b></p><ul><li>three</li></ul>'), 'One two\n• three');
  assert.equal(plainText('a < b and c > d'), 'a < b and c > d');
});
