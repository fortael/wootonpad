// What other agents tell a session, written down as if the user had said it.
//
// The model only takes input from a user, so the CLI hands over a sub-agent's
// report, a background task's end or another session's message as user turns,
// in an envelope that says who is speaking:
//
//   Another Claude session sent a message:
//   <agent-message from="a84e3b1e323b19809">
//   [Subagent hand-back] The text below is … The report follows:
//     the report, every line indented
//   </agent-message>
//   … a word to the model on how far to trust it
//
//   <task-notification>
//   <task-id>…</task-id> <status>completed</status>
//   <summary>Agent "Check the parser" finished</summary>
//   <result>…</result> <usage><subagent_tokens>…</usage>
//   </task-notification>
//
// Pure: text in, what to draw out. The card is in message-render.js.

// At the start, or after the one line that introduces it: an envelope quoted in
// the middle of a message is the message's own business.
const MESSAGE = /^\s*(?:[^\n<]{1,160}:\n)?<(agent-message|cross-session-message|teammate-message)\b([^>]*)>\n?([\s\S]*?)\n?<\/\1>/;
const NOTIFICATION = /^\s*(?:[^\n<]{1,160}:\n)?<task-notification>\s*([\s\S]*)<\/task-notification>/;
const HANDBACK = /^([\s\S]*?)\[Subagent hand-back\][^\n]*\n([\s\S]*)$/;

// A hand-back's notice that it has been handed back.
const RECEIPT = /^This agent's report was delivered to you as a message/;

const attr = (attrs, name) => attrs.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1] || '';
const dedent = text => text.replace(/^ {2}/gm, '');

/**
 * @param {string} text
 * @returns {null|{ kind: 'report'|'task'|'message'|'receipt', from: string, title: string,
 *   status: string, body: string, tokens: number, durationMs: number }}
 *   `from` is the agent's or the task's id; `title` what it was asked to do,
 *   when the envelope says. A 'receipt' adds nothing to the report before it
 */
export function agentEnvelope(text) {
  const source = String(text || '');

  const message = MESSAGE.exec(source);
  if (message) {
    const [, , attrs, inner] = message;
    const base = { from: attr(attrs, 'from'), title: attr(attrs, 'name'), status: '', tokens: 0, durationMs: 0 };
    const report = HANDBACK.exec(inner);
    if (!report) return { ...base, kind: 'message', body: inner.trim() };
    const note = report[1].trim();
    return { ...base, kind: 'report', body: [note, dedent(report[2]).trim()].filter(Boolean).join('\n\n') };
  }

  const notice = NOTIFICATION.exec(source);
  if (!notice) return null;
  const inner = notice[1];
  // To the last closing tag: a report can quote one.
  const field = name => inner.match(new RegExp(`<${name}>([\\s\\S]*)</${name}>`))?.[1].trim() || '';
  const result = field('result');
  const head = result ? inner.replace(result, '') : inner;
  const one = name => head.match(new RegExp(`<${name}>([^<]*)</${name}>`))?.[1].trim() || '';
  const summary = head.match(/<summary>([\s\S]*?)<\/summary>/)?.[1].trim() || '';
  const agent = summary.match(/^Agent "([\s\S]*)" ([^"]+)$/);
  return {
    kind: RECEIPT.test(result) ? 'receipt' : agent ? 'report' : 'task',
    from: one('task-id'),
    title: agent ? agent[1] : summary || head.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(),
    status: one('status'),
    body: result,
    tokens: Number(one('subagent_tokens')) || 0,
    durationMs: Number(one('duration_ms')) || 0,
  };
}

/**
 * A user turn nobody typed and nobody sent: the CLI's own words to the model —
 * a skill's text, a nudge to go on. The record says so (`isMeta` in the file,
 * `isSynthetic` on the stream); the text does not.
 *
 * @returns {object|null} as agentEnvelope gives, or null for what is not worth
 *   a row at all
 */
export function injectedText(text) {
  const source = String(text || '').trim();
  // How far a picture was scaled, for the model to aim by.
  if (!source || /^\[Image: original /.test(source)) return null;
  const summary = compactSummary(source);
  if (summary) return summary;
  const skill = source.match(/^Base directory for this skill: (\S.*)\n*/);
  return {
    kind: 'injected', from: '', status: '', tokens: 0, durationMs: 0,
    title: skill ? `Skill ${skill[1].split(/[\\/]/).filter(Boolean).pop()}` : '',
    body: skill ? source.slice(skill[0].length) : source,
  };
}

/** What a compact left of the conversation, given to the model as the user's words. */
export function compactSummary(text) {
  const source = String(text || '');
  if (!/^\s*This session is being continued from a previous conversation/.test(source)) return null;
  return {
    kind: 'compact', from: '', title: '', status: '', tokens: 0, durationMs: 0,
    body: source.replace(/<system-reminder>[\s\S]*?<\/system-reminder>\s*/g, '')
      .replace(/^\s*This session is being continued[^\n]*\n+/, '').replace(/^Summary:\s*/, '').trim(),
  };
}

/** Who was sent off to do what, out of the answer to the call that sent them. */
export function launchedAgent(entry) {
  if (entry?.subtype === 'task_started') return { id: entry.task_id, title: entry.description || '' };
  const result = entry?.toolUseResult ?? entry?.tool_use_result;
  return result?.agentId && result.description ? { id: result.agentId, title: result.description } : null;
}

/**
 * The stream's word that a background task is over, in place of the envelope:
 * that one goes to the model alone. An agent's `summary` is its report.
 */
export function finishedTask(message, agentTitle = '') {
  const summary = String(message.summary || '').trim();
  return {
    kind: agentTitle ? 'report' : 'task', from: message.task_id || '', title: agentTitle || summary,
    status: message.status || '', body: agentTitle && !RECEIPT.test(summary) ? summary : '',
    tokens: message.usage?.total_tokens || 0, durationMs: message.usage?.duration_ms || 0,
  };
}

/**
 * A prompt sent while the session was at work is not recorded as a user's
 * message but as an attachment to whatever came next. Back to a message.
 */
export function unqueued(entry) {
  const queued = entry?.type === 'attachment' && entry.attachment?.type === 'queued_command' ? entry.attachment : null;
  if (!queued?.prompt) return entry;
  return {
    type: 'user', uuid: queued.source_uuid || entry.uuid, timestamp: queued.timestamp || entry.timestamp, origin: queued.origin,
    message: { role: 'user', content: queued.prompt },
  };
}
