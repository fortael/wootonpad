const test = require('node:test');
const assert = require('node:assert/strict');
const { calendarIn } = require('../src/vue/calendar-events.js');

const events = list => calendarIn(JSON.stringify({ events: list })).events;
// Without a zone on them, so the test reads the same anywhere.
const at = (from, to) => ({ start: { dateTime: `2026-12-29T${from}:00` }, end: { dateTime: `2026-12-29T${to}:00` } });

test('an event with its hours, people, own answer and links', () => {
  const [e] = events([{
    summary: 'Demo', ...at('16:30', '17:00'), htmlLink: 'https://www.google.com/calendar/event?eid=1',
    hangoutLink: 'https://meet.google.com/abc', location: 'Room 1', organizer: { displayName: 'Ann' },
    attendees: [{ email: 'me@x', self: true, responseStatus: 'needsAction' }, { email: 'b@x' }, { email: 'room@x', resource: true }],
    description: '<p>Agenda</p>one<br>two &amp; three',
  }]);
  assert.deepEqual({ ...e, at: 0 }, {
    title: 'Demo', day: 'Tue 29 Dec', time: '16:30 – 17:00', at: 0, url: 'https://www.google.com/calendar/event?eid=1',
    call: 'https://meet.google.com/abc', place: 'Room 1', organizer: 'Ann', guests: 2,
    answer: { text: 'Not answered', state: 'waiting' }, cancelled: false, text: 'Agenda\none\ntwo & three',
  });
});

test('whole days end the day before the end they are given', () => {
  const [one, more] = events([
    { summary: 'Off', start: { date: '2026-12-29' }, end: { date: '2026-12-30' } },
    { summary: 'Trip', start: { date: '2026-12-29' }, end: { date: '2027-01-02' } },
  ]);
  assert.deepEqual([one.day, one.time], ['Tue 29 Dec', 'All day']);
  assert.equal(more.time, 'to Fri 1 Jan');
});

test('one past midnight, one cancelled, one with no end or title', () => {
  const [late, off, bare] = events([
    { summary: 'Late', start: { dateTime: '2026-12-29T23:00:00' }, end: { dateTime: '2026-12-30T01:00:00' } },
    { summary: 'Off', ...at('10:00', '11:00'), status: 'cancelled' },
    { start: { dateTime: '2026-12-29T09:00:00' } },
  ]);
  assert.equal(late.time, '23:00 – Wed 30 Dec 01:00');
  assert.equal(off.cancelled, true);
  assert.deepEqual([bare.title, bare.time, bare.answer], ['(no title)', '09:00', null]);
});

test('one event is read bare or wrapped, and an odd link is dropped', () => {
  const event = { summary: 'X', ...at('10:00', '11:00'), htmlLink: 'https://evil.example/', hangoutLink: 'javascript:1' };
  for (const root of [event, { event }]) {
    const [e] = calendarIn(JSON.stringify(root)).events;
    assert.deepEqual([e.title, e.url, e.call], ['X', '', '']);
  }
});

test('a list of calendars', () => {
  const { calendars } = calendarIn(JSON.stringify({ calendars: [{ id: 'me@x', summary: 'Me', primary: true, timeZone: 'Europe/London' }, { id: 'h', summary: 'Holidays' }] }));
  assert.deepEqual(calendars, [{ name: 'Me', primary: true, zone: 'Europe/London' }, { name: 'Holidays', primary: false, zone: '' }]);
});

test('anything else is left to the plain result', () => {
  for (const text of ['Created', 'null', '[]', '{}', '{"events":[]}', '{"events":[null,{"start":{}}]}']) {
    assert.deepEqual(calendarIn(text), { events: [], calendars: [] }, text);
  }
});
