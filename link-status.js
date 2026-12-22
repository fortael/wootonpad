// How the work behind a saved link stands: a task's status, a merge request's
// state, what either is called, and which task it is a part of.
//
// Whatever a session's agent reads in Jira through an MCP server passes the
// PostToolUse hook, and the answer carries the status; requests are read the
// same way, from any tool that prints them. The app also asks by itself, when it
// has a way in: link-refresh.js. A status is as old as the last time either
// looked, and is kept with the time.
//
// Kept by what the link is of (`statusId`), not by link: a task saved in two
// trees has one status. A title and a parent are kept past the status they came
// with: they go on being true after the task moves. Pure but for `readGitlab`, which is given its fetch.

const { describeLink, cleanLink, requestUrl } = require('./work-links');

/** The newest ones kept; a search can bring fifty at once. */
const KEEP = 500;
/** An answer is walked no further than this. */
const MAX_NODES = 20000;

const TASK = /^[A-Z][A-Z0-9_]+-[1-9]\d*$/;
const PRINTS_WORK = /\b(glab|gh|jira|acli|curl)\b/;
const REQUEST_WORDS = { open: 'Open', draft: 'Draft', merged: 'Merged', closed: 'Closed' };

/** What a link's status is kept under: a task's number, a request's address. */
function statusId(url) {
  const link = describeLink(url);
  if (link.kind === 'task') return link.label;
  return link.kind === 'request' ? cleanLink(url) : '';
}

/** Jira's three kinds of status, under whatever name the project gave it. */
function taskState(status) {
  const kind = status?.statusCategory || status?.status_category || status?.category;
  const word = String(kind?.key || kind?.name || kind || '').toLowerCase().replace(/[^a-z]/g, '');
  if (word === 'done' || word === 'complete') return 'done';
  if (word === 'indeterminate' || word === 'inprogress') return 'doing';
  return word === 'new' || word === 'todo' ? 'todo' : '';
}

const titled = (title) => {
  const text = typeof title === 'string' ? title.replace(/\s+/g, ' ').trim().slice(0, 200) : '';
  return text ? { title: text } : {};
};

/** The task it is part of; '' when the answer says there is none, nothing when it does not say. */
function childOf(node) {
  const from = node.fields && typeof node.fields === 'object' ? node.fields : node;
  if (from.parent === null) return { parent: '' };
  const key = from.parent?.key;
  return typeof key === 'string' && TASK.test(key) && key !== node.key ? { parent: key } : {};
}

/** An issue may come without a status: a parent, or one read for its title. */
function taskFrom(node) {
  if (typeof node.key !== 'string' || !TASK.test(node.key)) return null;
  const status = node.fields?.status ?? node.status;
  const text = typeof status === 'string' ? status : status?.name;
  const title = titled(node.fields?.summary ?? node.summary);
  const said = typeof text === 'string' && text.trim();
  const parent = childOf(node);
  if (!said && !title.title && !parent.parent) return null;
  return { id: node.key, ...(said ? { text: said.slice(0, 60), state: taskState(status) } : {}), ...title, ...parent };
}

function requestState({ state, draft = false, merged = false }) {
  const word = String(state || '').toLowerCase();
  if (merged || word === 'merged') return 'merged';
  if (word === 'closed') return 'closed';
  if (word === 'draft') return 'draft';
  if (word === 'open' || word === 'opened' || word === 'locked') return draft ? 'draft' : 'open';
  return '';
}

/** Which branch goes into which, as GitLab, gh and GitHub's API each call them. */
function branchesOf(node) {
  const name = (...all) => all.find(b => typeof b === 'string' && b.trim())?.trim().slice(0, 200);
  const from = name(node.source_branch, node.headRefName, node.head?.ref);
  const into = name(node.target_branch, node.baseRefName, node.base?.ref);
  return from && into ? { from, into } : {};
}

function requestFrom(node) {
  const url = [node.web_url, node.html_url, node.url].find(u => typeof u === 'string' && describeLink(u).kind === 'request');
  if (!url || typeof node.state !== 'string') return null;
  const state = requestState({
    state: node.state,
    draft: !!(node.draft || node.isDraft || node.work_in_progress),
    merged: !!(node.merged === true || node.merged_at || node.mergedAt || node.pull_request?.merged_at),
  });
  return state ? { id: cleanLink(url), text: REQUEST_WORDS[state], state, ...titled(node.title), ...branchesOf(node) } : null;
}

/** Every string in an answer, and every object: JSON inside a string counts. */
function walk(root, onObject, onText) {
  const queue = [root];
  for (let i = 0; i < queue.length && i < MAX_NODES; i++) {
    const node = queue[i];
    if (typeof node === 'string') {
      if (/^\s*[[{]/.test(node)) {
        try { queue.push(JSON.parse(node)); continue; } catch { /* text that starts like it */ }
      }
      onText(node);
    } else if (node && typeof node === 'object') {
      if (!Array.isArray(node)) onObject(node);
      for (const v of Object.values(node)) if (v && (typeof v === 'object' || typeof v === 'string')) queue.push(v);
    }
  }
}

/** `glab mr view` and `gh pr view`, as they print for a program: `state:` and `url:` lines. */
function requestFromText(text) {
  const line = name => text.match(new RegExp(`^${name}:[ \\t]+(\\S+)[ \\t]*$`, 'mi'))?.[1];
  const url = line('url');
  const state = url && describeLink(url).kind === 'request' ? requestState({ state: line('state') }) : '';
  const title = text.match(/^title:[ \t]+(.+)$/mi)?.[1];
  return state ? { id: cleanLink(url), text: REQUEST_WORDS[state], state, ...titled(title) } : null;
}

/**
 * What a tool's answer says about tasks and requests.
 *
 * @returns {{ found: { id: string, text?: string, state?: string, title?: string, parent?: string, from?: string, into?: string }[], stale: string[] }}
 *   `stale` is a task that was just moved, by an answer that does not say where
 */
function statusesIn({ tool_name: tool = '', tool_input: input, tool_response: response } = {}) {
  const none = { found: [], stale: [] };
  const mcp = tool.startsWith('mcp__');
  if (!mcp && !(tool === 'Bash' && PRINTS_WORK.test(input?.command || ''))) return none;
  const found = new Map();
  const add = (one) => { if (one) found.set(one.id, { ...one, ...found.get(one.id) }); };
  const asked = [input?.issueIdOrKey, input?.issue_key, input?.issueKey].find(k => TASK.test(k || ''));
  walk(response, (node) => { add(taskFrom(node)); add(requestFrom(node)); }, (text) => {
    add(requestFromText(text));
    // Some servers answer in Markdown: "**Status:** In Progress".
    const said = mcp && asked && text.match(/^[\s*#-]*status[\s*]*:[\s*]*([^\n*|]{1,60}?)[\s*]*$/im)?.[1];
    if (said) add({ id: asked, text: said, state: '' });
  });
  const moved = mcp && asked && /transition/i.test(tool) && !/__get/i.test(tool);
  return { found: [...found.values()], stale: moved && !found.get(asked)?.text ? [asked] : [] };
}

/** The kept statuses with what was just learnt, or the same object when nothing was. */
function mergeStatuses(kept, { found, stale = [] }, now) {
  if (!found.length && !stale.some(id => kept[id])) return kept;
  const next = { ...kept };
  for (const id of stale) {
    const { text: _text, state: _state, at, ...lasting } = next[id] || {};
    if (Object.keys(lasting).length) next[id] = { ...lasting, at };
    else delete next[id];
  }
  // `at` is when the status was seen; a title alone does not make it newer.
  for (const { id, ...learnt } of found) next[id] = { ...next[id], ...learnt, at: learnt.text ? now : next[id]?.at ?? now };
  const ids = Object.keys(next);
  if (ids.length <= KEEP) return next;
  return Object.fromEntries(Object.entries(next).sort((a, b) => b[1].at - a[1].at).slice(0, KEEP));
}

/**
 * Rows in stacks: a task with the tasks that are part of it under it, however
 * deep, and everything else on its own. A stack stands where the first of its
 * rows stood. Only a parent that is itself among the rows makes a stack.
 *
 * @template {{ kind: string, label: string }} R
 * @param {R[]} rows
 * @param {(key: string) => string|undefined} parentOf
 * @returns {{ row: R, depth: number }[][]}
 */
function stackRows(rows, parentOf) {
  const tasks = new Map(rows.filter(r => r.kind === 'task').map(r => [r.label, r]));
  const above = row => (row.kind === 'task' && tasks.get(parentOf(row.label))) || null;
  const placed = new Set();
  const stacks = [];
  for (const row of rows) {
    if (placed.has(row)) continue;
    let top = row;
    for (const seen = new Set([row]); above(top) && !seen.has(above(top)); seen.add(top)) top = above(top);
    const stack = [];
    const place = (one, depth) => {
      if (placed.has(one)) return;
      placed.add(one);
      stack.push({ row: one, depth });
      for (const other of rows) if (above(other) === one) place(other, depth + 1);
    };
    place(top, 0);
    stacks.push(stack);
  }
  return stacks;
}

/**
 * The saved links in the order that puts one of them a step up (-1) or down (1)
 * among its neighbours, or null when it cannot go there. A task takes the ones
 * under it along. One named by the tree's label is not saved, so it stays where
 * it is, and so does whatever shares a stack with it.
 *
 * @param {{ row: { kind: string, url: string, saved?: boolean }, depth: number }[][]} stacks  stackRows'
 * @returns {string[]|null} addresses
 */
function moveRow(stacks, url, step) {
  const flat = stacks.flat();
  const at = flat.findIndex(({ row }) => row.saved && row.url === url);
  if (at < 0) return null;
  const { depth, row } = flat[at];
  const endOf = (i) => {
    let end = i + 1;
    while (end < flat.length && flat[end].depth > flat[i].depth) end++;
    return end;
  };
  let other = endOf(at);
  if (step < 0) for (other = at - 1; other >= 0 && flat[other].depth > depth;) other--;
  const near = flat[other];
  if (!near || near.depth !== depth || (near.row.kind === 'task') !== (row.kind === 'task')) return null;
  const [first, second] = [Math.min(at, other), Math.max(at, other)];
  const end = endOf(second);
  if (flat.slice(first, end).some(one => !one.row.saved)) return null;
  return [...flat.slice(0, first), ...flat.slice(second, end), ...flat.slice(first, second), ...flat.slice(end)]
    .filter(one => one.row.saved).map(one => one.row.url);
}

/**
 * The two that speak for a tree beside its name: the task furthest down, of
 * equals the last, and the first request. Either may have no status yet.
 *
 * @param {object[]} rows  workRows'
 * @param {Record<string, object>} statuses
 */
function headline(rows, statuses) {
  let task = null;
  for (const one of stackRows(rows, key => statuses[key]?.parent).flat()) {
    if (one.row.kind === 'task' && (!task || one.depth >= task.depth)) task = one;
  }
  const request = rows.find(r => r.kind === 'request');
  return [task?.row, request].filter(Boolean).map(row => ({ row, status: statuses[rowStatusId(row)] || null }));
}

/** What the status of a row is kept under: a task's may have no address. */
const rowStatusId = row => (row.kind === 'task' ? row.label : statusId(row.url));

/**
 * Where the GitLab API answers for a request, or '' when it is not on the
 * user's own GitLab. An agent can save any link, and the token goes with the
 * question: it is only ever sent to the address in Settings, or gitlab.com.
 */
function gitlabApiUrl(url, { gitlab = '', remotes = [] } = {}) {
  const probe = requestUrl('a/b!1', { gitlab: String(gitlab || '').trim() || 'https://gitlab.com', remotes });
  const site = probe.replace(/\/a\/b\/-\/merge_requests\/1$/, '');
  const link = cleanLink(url);
  if (!site || !link.startsWith(`${site}/`)) return '';
  const at = link.slice(site.length + 1).match(/^(.+?)\/-\/merge_requests\/(\d+)$/);
  return at ? `${site}/api/v4/projects/${encodeURIComponent(at[1])}/merge_requests/${at[2]}` : '';
}

/** Ask GitLab about one request. Throws with a line fit to show. */
async function readGitlab(url, where, { token, fetch }) {
  const api = gitlabApiUrl(url, where);
  if (!api) return null;
  // A redirect would take the token along.
  const res = await fetch(api, { headers: { 'PRIVATE-TOKEN': token }, redirect: 'error', signal: AbortSignal.timeout(10000) });
  if (res.status === 401 || res.status === 403) throw new Error('GitLab did not accept the token from Settings → Integrations');
  if (!res.ok) throw new Error(`GitLab answered ${res.status} for ${describeLink(url).label}`);
  const one = requestFrom({ ...await res.json(), web_url: url });
  return one && { ...one, id: statusId(url) };
}

module.exports = {
  taskState, taskFrom, requestFrom, statusId, rowStatusId, statusesIn, mergeStatuses, stackRows, moveRow, headline, gitlabApiUrl, readGitlab,
};
