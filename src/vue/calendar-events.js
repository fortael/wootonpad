// calendar-events.js — the events and calendars in a Google Calendar answer,
// for the card.
//
// Read as Google's API writes them: `start.dateTime` for an hour, `start.date`
// for a whole day (whose end is the day after the last one), one's own answer
// among the attendees. Absent is "not said"; whatever cannot be read gives an
// empty list, and the card shows the answer as it came.
//
// Plain data, no DOM; drawn by message-render.js.

import { cleanText, oneLine, linkTo } from './message-lists.js';

const CALENDAR = /^(calendar|www)\.google\.com$/;
const CALL = /^(meet\.google\.com|([a-z0-9-]+\.)*zoom\.us|teams\.microsoft\.com)$/;

const ANSWERS = {
  accepted: { text: 'Going', state: 'done' },
  declined: { text: 'Declined', state: '' },
  tentative: { text: 'Maybe', state: 'doing' },
  needsAction: { text: 'Not answered', state: 'waiting' },
};

const DAY = { weekday: 'short', day: 'numeric', month: 'short' };
const day = date => date.toLocaleDateString('en-GB', DAY).replace(',', '');
const hour = date => date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

/** One end of an event: an hour, or a date alone, which is no hour in any zone. */
function moment(value) {
  const raw = value && typeof value === 'object' ? value.dateTime || value.date : value;
  if (typeof raw !== 'string') return null;
  const whole = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  const date = whole ? new Date(+whole[1], whole[2] - 1, +whole[3]) : new Date(raw);
  return Number.isNaN(date.getTime()) ? null : { date, whole: !!whole };
}

function timesOf(start, end) {
  const first = day(start.date);
  if (start.whole) {
    const last = end && new Date(end.date.getFullYear(), end.date.getMonth(), end.date.getDate() - 1);
    return { day: first, time: last && last > start.date ? `to ${day(last)}` : 'All day' };
  }
  if (!end || end.whole) return { day: first, time: hour(start.date) };
  const until = day(end.date) === first ? hour(end.date) : `${day(end.date)} ${hour(end.date)}`;
  return { day: first, time: `${hour(start.date)} – ${until}` };
}

const nameOf = person => oneLine(person?.displayName || person?.email);

function eventFrom(node) {
  const start = moment(node.start);
  if (!start) return null;
  // A meeting room is invited like a person and is not one.
  const guests = (Array.isArray(node.attendees) ? node.attendees : []).filter(a => a && !a.resource);
  const own = guests.find(a => a.self)?.responseStatus;
  const calls = [node.hangoutLink, ...(node.conferenceData?.entryPoints || []).map(p => p?.uri)];
  return {
    title: oneLine(node.summary || node.title) || '(no title)',
    ...timesOf(start, moment(node.end)),
    at: start.date.getTime(),
    url: linkTo(node.htmlLink, CALENDAR),
    call: calls.map(address => linkTo(address, CALL)).find(Boolean) || '',
    place: oneLine(node.location),
    organizer: nameOf(node.organizer),
    guests: guests.length,
    answer: Object.hasOwn(ANSWERS, own ?? '') ? ANSWERS[own] : null,
    cancelled: node.status === 'cancelled',
    text: cleanText(String(node.description || '').replace(/<(br|\/p|\/li|\/div)\b[^>]*>/gi, '\n').replace(/<\/?[a-z][^>]*>/gi, '')),
  };
}

const isEvent = node => !!node && typeof node === 'object' && !!node.start;

/**
 * @param {string} text  the answer as it came
 * @returns {{ events: object[], calendars: { name: string, primary: boolean, zone: string }[] }}
 */
export function calendarIn(text) {
  const nothing = { events: [], calendars: [] };
  let root;
  try { root = JSON.parse(text); } catch { return nothing; }
  if (!root || typeof root !== 'object') return nothing;
  const list = Array.isArray(root) ? root : [root.events, root.items, root.calendars].find(Array.isArray);
  if (!list) {
    const one = [root.event, root].find(isEvent);
    return { events: one ? [eventFrom(one)].filter(Boolean) : [], calendars: [] };
  }
  const events = list.filter(isEvent).map(eventFrom).filter(Boolean);
  if (events.length) return { events, calendars: [] };
  return {
    events: [],
    calendars: list.filter(c => c && typeof c.id === 'string' && oneLine(c.summary || c.name)).map(c => ({
      name: oneLine(c.summaryOverride || c.summary || c.name), primary: !!c.primary, zone: oneLine(c.timeZone),
    })),
  };
}
