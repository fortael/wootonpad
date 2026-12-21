// message-lists.js — the letters in a Gmail answer and the messages in a Slack
// one, for the card.
//
// Both come out as the same few things: who, when, about what, how it starts
// and where to open it. Whatever cannot be read gives an empty list, and the
// card then shows the answer as it came, as it does for any other tool.
//
// Plain data, no DOM; drawn by message-render.js.

/**
 * @typedef {object} Letter
 * @property {string} from
 * @property {string} [to]
 * @property {string} [where]  the Slack channel
 * @property {number} [at]  ms since the epoch
 * @property {string} [subject]
 * @property {string} text
 * @property {string} url  '' when there is nowhere to go
 * @property {boolean} [unread]
 * @property {number} [count]  letters in the conversation
 */

/** Well past five lines of any width; the stylesheet does the cutting. */
const MAX_TEXT = 1500;

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function unescapeEntities(text) {
  return text.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]+));/gi, (whole, dec, hex, name) => {
    if (name) return ENTITIES[name.toLowerCase()] ?? whole;
    const code = dec ? Number(dec) : parseInt(hex, 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

/** Without the invisible characters a newsletter pads its preview with. */
export function cleanText(value) {
  if (typeof value !== 'string') return '';
  return unescapeEntities(value)
    .replace(/[\u00ad\u034f\u200b\u200c\u200e\u200f\u2060-\u2064\ufeff]/g, '')
    .replace(/\r/g, '')
    .split('\n').map(line => line.replace(/[^\S\n]+/g, ' ').trim()).filter(Boolean).join('\n')
    .slice(0, MAX_TEXT);
}

export const oneLine = value => cleanText(value).replace(/\n/g, ' ');

function parse(text) {
  try { return JSON.parse(text); } catch { return null; }
}

/** An address out of an answer, only if it leads to the service itself. */
export function linkTo(address, host) {
  try {
    const url = new URL(address);
    return url.protocol === 'https:' && host.test(url.hostname) ? String(address) : '';
  } catch { return ''; }
}

// ── Gmail ─────────────────────────────────────────────────────────

const GMAIL = /^mail\.google\.com$/;

/** `Ann (@ann)` and `Ann <ann@x>` are both Ann. */
const nameOnly = value => oneLine(value).replace(/\s*(<[^>]*>|\(@[^)]*\))\s*$/, '').replace(/^"(.*)"$/, '$1');

function letterFrom(node) {
  const names = new Map((Array.isArray(node.addressDisplayNames) ? node.addressDisplayNames : [])
    .map(a => [a?.emailAddress, a?.displayName]));
  const who = address => nameOnly(names.get(address) || address) || oneLine(address);
  const to = [].concat(node.toRecipients ?? node.to ?? []).filter(a => typeof a === 'string');
  const at = Date.parse(node.date) || Number(node.internalDate) || undefined;
  const body = [node.plaintextBody, node.body, node.snippet].find(v => typeof v === 'string' && v.trim());
  return {
    from: who(node.sender ?? node.from ?? ''),
    to: to.length ? who(to[0]) + (to.length > 1 ? ` + ${to.length - 1}` : '') : '',
    at,
    subject: oneLine(node.subject),
    text: cleanText(body),
    url: linkTo(node.viewUrl, GMAIL),
    unread: Array.isArray(node.labelIds) && node.labelIds.includes('UNREAD'),
  };
}

const isLetter = node => !!node && typeof node === 'object'
  && ['sender', 'from', 'subject', 'snippet'].some(key => typeof node[key] === 'string');

/** A conversation as its last letter, with how many there are. */
function conversation(thread) {
  const letters = (Array.isArray(thread?.messages) ? thread.messages : []).filter(isLetter).map(letterFrom);
  if (!letters.length) return isLetter(thread) ? letterFrom(thread) : null;
  const last = letters.reduce((a, b) => ((b.at || 0) >= (a.at || 0) ? b : a));
  return {
    ...last,
    url: linkTo(thread.viewUrl, GMAIL) || last.url,
    unread: letters.some(l => l.unread),
    count: Number(thread.messageCount) || letters.length,
  };
}

/**
 * @param {string} text  the answer as it came
 * @returns {Letter[]} conversations found by a search; the letters of one that
 *   was read; or the one letter
 */
export function lettersIn(text) {
  const root = parse(text);
  if (!root || typeof root !== 'object') return [];
  if (Array.isArray(root.threads)) return root.threads.map(conversation).filter(Boolean);
  if (Array.isArray(root.messages)) return root.messages.filter(isLetter).map(letterFrom);
  return isLetter(root) ? [letterFrom(root)] : [];
}

// ── Slack ─────────────────────────────────────────────────────────
//
// Slack's own API answers in JSON objects. Its MCP server writes the messages
// out as text inside the JSON: a heading per message, lines of `Key: value`,
// then what was said.

const SLACK = /^([a-z0-9-]+\.)*slack\.com$/i;

/** Slack's markup with its marks off: `<@U1|ann>`, `<https://x|here>`, `*bold*`. */
function slackText(value) {
  return cleanText(String(value ?? '')
    .replace(/<([@#!]?)([^<>|\s]+)(?:\|([^<>]*))?>/g, (_, mark, target, label) => {
      if (mark === '@' || mark === '#') return mark + (label || target).replace(/^[@#]/, '');
      if (mark === '!') return `@${label || target}`;
      return label || target;
    })
    .replace(/(^|[\s(])\*(\S(?:[^*\n]*\S)?)\*(?=$|[\s.,:;!?)])/gm, '$1$2'));
}

const stampMs = ts => (/^\d{9,11}(\.\d+)?$/.test(String(ts ?? '')) ? Math.floor(Number(ts) * 1000) : undefined);
/** `Ann Lee (ID: U012)` → Ann Lee. */
const withoutId = value => oneLine(value).replace(/\s*\((?:ID:\s*)?[A-Z][A-Z0-9]{2,}\)\s*$/, '');
const channelName = value => {
  const name = withoutId(value);
  return !name || /^[CDG][A-Z0-9]{7,}$/.test(name) ? '' : `#${name.replace(/^#/, '')}`;
};

const HEADS = [
  /^#{2,4}\s*Result \d+ of \d+/i,
  /^={3,}\s*Message from (?<from>.+?) at (?<time>.+?)\s*={3,}$/i,
  /^={3,}\s*THREAD PARENT MESSAGE\s*={3,}$/i,
  /^-{3,}\s*Reply \d+ of \d+\s*-{3,}$/i,
];
const FIELD = /^(Channel|From|Time|Message[_ ]TS|Permalink|Participants|Text|User|Thread[_ ]TS|Reply count)\s*:\s*(.*)$/i;
/** What follows a message and is not part of it. */
const AFTER = /^(-{3,}|={3,}.*|#{1,4}\s.*|(Context( before| after)?|Reactions|Files)\s*:.*)$/i;

/** The messages out of the server's own layout. */
function messagesInLayout(text) {
  const found = [];
  let now = null;
  for (const line of text.split('\n')) {
    const row = line.trim();
    const head = HEADS.map(re => re.exec(row)).find(Boolean);
    if (head) {
      now = { ...head.groups, body: [], state: 'fields' };
      found.push(now);
      continue;
    }
    if (!now || now.state === 'over') continue;
    const field = now.state === 'fields' && FIELD.exec(row);
    if (field) {
      const key = field[1].toLowerCase().replace(' ', '_');
      if (key !== 'text') { now[key] = field[2]; continue; }
      now.state = 'body';
      if (field[2]) now.body.push(field[2]);
    } else if (AFTER.test(row)) {
      now.state = 'over';
    } else if (row) {
      now.state = 'body';
      now.body.push(row);
    }
  }
  return found.map(m => ({
    from: withoutId(m.from || m.user || ''),
    where: channelName(m.channel),
    at: stampMs(m.message_ts) ?? (Date.parse(m.time) || undefined),
    text: slackText(m.body.join('\n')),
    url: linkTo(/\((https:[^)\s]+)\)/.exec(m.permalink || '')?.[1] || m.permalink, SLACK),
  })).filter(m => m.from && m.text);
}

function messageFrom(node) {
  const who = node.user_profile?.real_name || node.user_name || node.username || node.user || node.bot_profile?.name;
  return {
    from: withoutId(typeof who === 'string' ? who : who?.real_name || who?.name || ''),
    where: channelName(typeof node.channel === 'string' ? node.channel : node.channel?.name),
    at: stampMs(node.ts),
    text: slackText(node.text),
    url: linkTo(node.permalink, SLACK),
  };
}

/**
 * @param {string} text  the answer as it came
 * @param {object} [input]  what the call was given: a message just sent is
 *   answered with its address alone
 * @returns {Letter[]}
 */
export function slackMessagesIn(text, input) {
  const root = parse(text);
  if (!root || typeof root !== 'object') return messagesInLayout(String(text || ''));
  const list = [root.messages, root.messages?.matches, root.matches, root.results].find(Array.isArray);
  if (list) {
    return list.filter(m => m && typeof m === 'object' && typeof m.text === 'string').map(messageFrom)
      .filter(m => m.from && m.text);
  }
  const link = linkTo(root.message_link || root.permalink, SLACK);
  if (link && typeof input?.message === 'string') {
    return [{ from: '', where: channelName(input.channel_id), text: slackText(input.message), url: link }];
  }
  return [root.results, root.messages, root.result, root.text]
    .filter(part => typeof part === 'string').flatMap(messagesInLayout);
}
