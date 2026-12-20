const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseMcpName, isServiceTool, describeMcpCall, mcpActivity, describeToolNames, readableResult,
} = require('../src/vue/mcp-tools.js');
const { LUCIDE } = require('../src/vue/lucide-icons.js');

const said = (name, input) => {
  const c = describeMcpCall(name, input);
  return [c.label, c.verb, c.detail, c.kind];
};

test('a known service is recognised however its server was named', () => {
  for (const server of ['slack', 'claude_ai_Slack', 'plugin_engineering_slack']) {
    assert.equal(describeMcpCall(`mcp__${server}__slack_send_message`).label, 'Slack');
  }
  assert.equal(isServiceTool('mcp__goland__search_text'), true);
  assert.equal(isServiceTool('mcp__wooton__list_todos'), false, 'Buddy has a card of its own');
  for (const name of ['mcp__gandalf__get_run', 'Bash', '', null]) assert.equal(isServiceTool(name), false, String(name));
  // "idea" inside another word is not an IDE.
  assert.equal(isServiceTool('mcp__ideas_board__list'), false);
});

test('the call is said in words: who, what, on what, how serious', () => {
  assert.deepEqual(said('mcp__slack__slack_send_message', { channel_id: 'C012', message: 'Deploy is **done**\nsee logs' }),
    ['Slack', 'Sent a message', 'C012 · “Deploy is **done** see logs”', 'write']);
  assert.deepEqual(said('mcp__claude_ai_Gmail__search_threads', { query: 'from:anna invoice' }),
    ['Gmail', 'Searched mail', '“from:anna invoice”', 'read']);
  assert.deepEqual(said('mcp__Google_Calendar__create_event', { summary: 'Sync', start: { dateTime: '2026-12-21T15:00:00+02:00' } }),
    ['Google Calendar', 'Created event', '“Sync” · 2026-12-21 15:00', 'write']);
  assert.deepEqual(said('mcp__atlassian__getJiraIssue', { issueIdOrKey: 'PAY-42' }), ['Jira', 'Read issue', 'PAY-42', 'read']);
  assert.deepEqual(said('mcp__atlassian__getConfluencePage', { pageId: '991' }), ['Confluence', 'Read page', '991', 'read']);
  assert.deepEqual(said('mcp__goland__get_file_problems', { filePath: 'src/a.go' }),
    ['GoLand', 'Checked file for problems', 'src/a.go', 'read']);
  assert.equal(said('mcp__gmail__delete_draft', {})[3], 'danger');
});

test('a tool nobody spelled out is still made readable', () => {
  assert.deepEqual(said('mcp__atlassian__getTransitionsForJiraIssue', { issueIdOrKey: 'A-1' }),
    ['Jira', 'Read transitions for issue', 'A-1', 'read']);
  assert.deepEqual(said('mcp__plugin_team_deploys__start_rollout', { name: 'api' }).slice(0, 3),
    ['Deploys', 'Start rollout', '“api”']);
  assert.equal(describeMcpCall('mcp__e8d4afee-34c4-48cc-9267-cd51a1ba3e99__search').label, 'Connector');
  assert.equal(describeMcpCall('Bash'), null);
  assert.deepEqual(parseMcpName('mcp__a__b__c'), { server: 'a', tool: 'b__c' });
});

test('hostile or odd input does not break a card', () => {
  for (const input of [null, 'text', [], { query: 7 }, { to: ['a@b.c', 'd@e.f'] }, { start: null }]) {
    assert.ok(describeMcpCall('mcp__gmail__send_message', input).verb);
  }
  assert.equal(describeMcpCall('mcp__slack__constructor', {}).verb, 'Constructor');
});

test('every glyph a card asks for is bundled', () => {
  for (const server of ['slack', 'gmail', 'google_calendar', 'google_drive', 'google_sheets', 'google_docs', 'jira',
    'goland', 'github', 'gitlab', 'linear', 'notion', 'figma', 'sentry', 'asana', 'other']) {
    for (const tool of ['list', 'confluence_page']) {
      const { icon } = describeMcpCall(`mcp__${server}__${tool}`);
      assert.ok(LUCIDE[icon], `${server}: ${icon}`);
    }
  }
});

test('a tool search names who it loads from, not the raw names', () => {
  assert.equal(describeToolNames('mcp__wooton__list_todos,mcp__wooton__list_projects'), 'Buddy: list todos, list projects');
  assert.equal(describeToolNames('mcp__slack__slack_send_message, WebFetch'), 'Slack: send message · WebFetch');
});

test('the working line and the answer read like words', () => {
  assert.equal(mcpActivity('mcp__slack__slack_read_channel'), 'Slack: read channel');
  assert.equal(mcpActivity('mcp__wooton__list_todos'), 'Buddy: list todos');
  assert.equal(mcpActivity('Bash'), null);
  assert.equal(readableResult('{"a":[1]}'), '{\n  "a": [\n    1\n  ]\n}');
  assert.equal(readableResult('{not json'), '{not json');
});
