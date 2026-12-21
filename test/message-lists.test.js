const test = require('node:test');
const assert = require('node:assert/strict');
const { lettersIn, slackMessagesIn } = require('../src/vue/message-lists.js');

const letter = (over = {}) => ({
  id: 'm1', threadId: 't1', date: '2026-12-21T17:00:20Z', sender: 'ann@x.example', subject: 'Hello',
  addressDisplayNames: [{ displayName: 'Ann Lee (@ann)', emailAddress: 'ann@x.example' }],
  toRecipients: ['bob@x.example', 'eve@x.example'], labelIds: ['UNREAD', 'INBOX'],
  snippet: 'You&#39;re &quot;in&quot; \u034f \u034f \u200c \u034f', viewUrl: 'https://mail.google.com/mail/#all/m1', ...over,
});

test('a mail search is a list of conversations, each as its last letter', () => {
  const [one, two] = lettersIn(JSON.stringify({ threads: [
    { id: 't1', messageCount: 3, viewUrl: 'https://mail.google.com/mail/#all/t1', messages: [letter()] },
    { id: 't2', messages: [
      letter({ subject: 'New', labelIds: [], date: '2026-12-21T18:00:00Z' }), letter({ subject: 'Old', labelIds: [] }),
    ] },
  ] }));
  assert.deepEqual(one, {
    from: 'Ann Lee', to: 'bob@x.example + 1', at: Date.parse('2026-12-21T17:00:20Z'), subject: 'Hello',
    text: 'You\'re "in"', url: 'https://mail.google.com/mail/#all/t1', unread: true, count: 3,
  });
  assert.deepEqual([two.subject, two.count, two.unread], ['New', 2, false]);
});

test('a conversation that was read is its letters, with their text rather than the preview', () => {
  const found = lettersIn(JSON.stringify({ id: 't1', messages: [letter({ plaintextBody: 'Hi,\r\n\r\n\r\nall  good' }), letter()] }));
  assert.equal(found.length, 2);
  assert.equal(found[0].text, 'Hi,\nall good');
});

test('a link that is not the service\'s own is not used', () => {
  for (const viewUrl of ['https://evil.example/', 'javascript:alert(1)', undefined]) {
    assert.equal(lettersIn(JSON.stringify(letter({ viewUrl })))[0].url, '');
  }
  const ts = '1797872420.000100';
  const url = permalink => slackMessagesIn(JSON.stringify({ messages: [{ user: 'ann', text: 'x', ts, permalink }] }))[0].url;
  assert.equal(url('https://notslack.com/archives/C1/p1'), '');
  assert.equal(url('https://acme.slack.com/archives/C1/p1'), 'https://acme.slack.com/archives/C1/p1');
});

test('Slack\'s own objects', () => {
  const [m] = slackMessagesIn(JSON.stringify({ messages: { matches: [
    { username: 'ann', channel: { name: 'dev' }, ts: '1797872420.000100', text: '*Done*, <@U1|bob>: <https://x.example|here> &amp; there' },
  ] } }));
  assert.deepEqual(m, { from: 'ann', where: '#dev', at: 1797872420000, text: 'Done, @bob: here & there', url: '' });
});

test('messages written out as text: a search, a channel, a thread', () => {
  const search = slackMessagesIn(JSON.stringify({ results: [
    '# Search Results for: deploy', '', '## Messages (2 results)', '### Result 1 of 2', 'Channel: #dev (ID: C0123456789)',
    'From: Ann Lee (ID: U0123)', 'Time: 2026-12-21 17:00:20 EET', 'Message_ts: 1797872420.000100',
    'Permalink: [link](https://acme.slack.com/archives/C1/p1)', 'Text:', 'Deploy is out', 'Note: watch it', 'Context before:', 'no', '---',
    '### Result 2 of 2', 'Channel: #ops (ID: C0123456780)', 'From: Bob (ID: U0124)', 'Text: ok',
  ].join('\n') }));
  assert.deepEqual(search[0], {
    from: 'Ann Lee', where: '#dev', at: 1797872420000, text: 'Deploy is out\nNote: watch it', url: 'https://acme.slack.com/archives/C1/p1',
  });
  assert.deepEqual([search.length, search[1].from, search[1].text], [2, 'Bob', 'ok']);

  const channel = slackMessagesIn(JSON.stringify({ messages: [
    '=== Channel Messages (C0123456789) ===', '=== Message from Ann Lee (U0123) at 2026-12-21 17:00:20 EET ===',
    'Message TS: 1797872420.000100', 'Morning', '', 'Reactions: wave (1)', '=== Message from Bob (U0124) at x ===', 'Hey',
  ].join('\n') }));
  assert.deepEqual(channel.map(m => [m.from, m.text]), [['Ann Lee', 'Morning'], ['Bob', 'Hey']]);

  const thread = slackMessagesIn([
    '=== THREAD PARENT MESSAGE ===', 'From: Ann Lee (U0123)', 'Lunch?', '=== THREAD REPLIES (1 total) ===',
    '--- Reply 1 of 1 ---', 'From: Bob (U0124)', 'Yes',
  ].join('\n'));
  assert.deepEqual(thread.map(m => m.text), ['Lunch?', 'Yes']);
});

test('a message just sent is shown with where it went', () => {
  const [m] = slackMessagesIn(JSON.stringify({ message_link: 'https://acme.slack.com/archives/C1/p1' }), { channel_id: '#dev', message: 'Out' });
  assert.deepEqual(m, { from: '', where: '#dev', text: 'Out', url: 'https://acme.slack.com/archives/C1/p1' });
});

test('anything else is left to the plain result', () => {
  for (const text of ['', 'Draft deleted', '{"ok":true,"ts":"1.0"}', '[]', 'null', '{"threads":[null,{}]}', '{"messages":[1,null]}']) {
    assert.deepEqual(lettersIn(text), [], text);
    assert.deepEqual(slackMessagesIn(text, {}), [], text);
  }
});
