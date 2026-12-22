const test = require('node:test');
const assert = require('node:assert/strict');
const { SHOWCASE, callsOf } = require('../src/landing/mcp-showcase.js');
const { DRAFTS } = require('../src/landing/mcp-drafts.js');
const { describeMcpCall, isServiceTool } = require('../src/vue/mcp-tools.js');
const { isWootonTool } = require('../src/vue/wooton-tools.js');
const { issuesIn } = require('../src/vue/jira-issues.js');
const { lettersIn, slackMessagesIn } = require('../src/vue/message-lists.js');
const { serviceAnswer } = require('../src/vue/service-answers.js');
const { calendarIn } = require('../src/vue/calendar-events.js');

// The landing's tab shows the app's cards on made-up answers. An answer the app
// no longer reads would leave a bare "Show result" there and nobody would know.

const READERS = {
  jira: (text, input) => issuesIn(text, input),
  gmail: text => lettersIn(text),
  slack: (text, input) => slackMessagesIn(text, input),
  calendar: text => calendarIn(text).events,
};

test('every styled answer on the showcase is read by the app', () => {
  for (const [id, read] of Object.entries(READERS)) {
    const service = SHOWCASE.find(s => s.id === id);
    for (const { name, input, answer } of service.examples.flatMap(callsOf)) {
      assert.equal(describeMcpCall(name, input).service, id, name);
      const asked = Object.values(answer).find(Array.isArray) || answer.messages?.matches;
      const wanted = /list|search/i.test(name) ? asked.length : 1;
      assert.equal(read(JSON.stringify(answer), input).length, wanted, name);
    }
  }
});

test('every other service on the showcase gets a card its answer fills', () => {
  const own = new Set([...Object.keys(READERS), 'repeated', 'buddy', 'buddy-work', 'others']);
  for (const { name, answer, content } of SHOWCASE.filter(s => !own.has(s.id)).flatMap(s => s.examples)) {
    assert.ok(isServiceTool(name), name);
    if (content) { assert.equal(content[0].type, 'image'); continue; }
    const { service, tool } = describeMcpCall(name);
    const text = typeof answer === 'string' ? answer : JSON.stringify(answer);
    const card = serviceAnswer(service, text, { tool });
    assert.ok(card, `${name} is read`);
    assert.ok(card.title || card.rows || card.table || card.logs || card.trend || card.code, name);
  }
  assert.ok(DRAFTS.flatMap(s => s.examples).every(e => isServiceTool(e.name) && e.draw));
});

test('the other examples get the card or the row their text promises', () => {
  const names = id => SHOWCASE.find(s => s.id === id).examples.map(e => e.name);
  const buddy = SHOWCASE.find(s => s.id === 'buddy').examples.flatMap(callsOf);
  assert.ok(buddy.every(c => isWootonTool(c.name)));
  const others = names('others');
  assert.ok(others.slice(0, -1).every(isServiceTool));
  assert.equal(isServiceTool(others.at(-1)), false, 'the last one is a server nobody knows');
});
