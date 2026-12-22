// wooton-answers.js — what WootonPad's own tools answer with, as rows to draw.
//
// Sessions, projects and groups are read in wooton-tools.js (wootonList). Here
// is the rest: links of a worktree, git, TODO, limits, files, containers. Each
// reads the lines wooton-mcp.js writes, so the two change together; a line it
// does not know leaves the answer as text.
//
// Plain data, no DOM; drawn by message-render.js.

import { describeLink } from '../../work-links.js';
import { wootonResultText } from './wooton-tools.js';

/**
 * @typedef {{ kind: string, title: string, icon?: string, letter?: string, tone?: string,
 *   url?: string, key?: string, path?: string, paths?: string[], branch?: string,
 *   section?: boolean, indent?: boolean, done?: boolean, late?: boolean, code?: boolean, wrap?: boolean,
 *   percent?: number, seen?: { text: string, state: string }, notes: string[], marks: string[], cells: Record<string, string>, snippet?: string }} Row
 * @typedef {{ rows: Row[], columns: string[], more: string, noun?: string, detail?: string,
 *   about?: string, content?: string }} Answer
 */

const row = (kind, title, more = {}) => ({ kind, title, notes: [], marks: [], cells: {}, ...more });
const baseName = path => path.split('/').filter(Boolean).pop() || path;
const linesOf = text => text.split('\n').filter(line => line.trim());
const projectsIn = text => Array.from(text.matchAll(/@project:(\S+)/g), m => m[1]);

/** "2026-09-17 (2d overdue) ⚠️" → "2d overdue", and that it is late. */
function readDue(text) {
  if (!text) return {};
  const [, date, label] = /^(\d{4}-\d\d-\d\d)(?: \((?!list deadline)(.+?)\))?/.exec(text) || [];
  return date ? { due: label || date, late: text.includes('⚠️') } : {};
}

// ── A worktree's links ────────────────────────────────────────────

/**
 * One line of a tree's links. How it stood is at the end of the line; the row
 * shows it only when the app has no newer status of its own (listRow).
 */
const REQUEST_STATES = { Open: 'open', Draft: 'draft', Merged: 'merged', Closed: 'closed' };
const seenIn = (line) => {
  const text = / — (.+?), seen /.exec(line)?.[1];
  return text ? { seen: { text, state: REQUEST_STATES[text] || '' } } : {};
};

function linkRow(line) {
  const task = /^task (\S+)(?: (https?:\S+))?(?: — .*)?$/.exec(line);
  if (task) return row('task', task[1], { icon: 'square-kanban', url: task[2], key: task[1], ...seenIn(line) });
  const request = /^merge request (\S+) (\S+)(?: — .*)?$/.exec(line);
  if (request) return row('request', request[1], { icon: 'git-pull-request', url: request[2], notes: [describeLink(request[2]).project].filter(Boolean), ...seenIn(line) });
  const link = /^link (\S+)$/.exec(line);
  return link && row('link', describeLink(link[1]).label, { icon: 'link', url: link[1], notes: [link[1].replace(/^https?:\/\/[^/]+\/?/, '')].filter(Boolean) });
}

/** What could not be asked; the line after it is for the agent. */
const problemOf = line => /^not updated: (.+)$/.exec(line)?.[1];
const forAgent = line => line.startsWith('For those, read ');

function workLinks(text) {
  const [head, ...lines] = linesOf(text);
  const about = /^@project:(.+?) — (.*)$/.exec(head || '');
  if (!about) return null;
  const rows = [];
  const missing = [];
  const problems = [];
  for (const line of lines) {
    const one = linkRow(line);
    if (one) rows.push(one);
    else if (/^no (task|merge)/.test(line)) missing.push(line.replace(/ (known|saved)$/, ''));
    else if (problemOf(line)) problems.push(problemOf(line));
    else if (!forAgent(line)) return null;
  }
  const more = [missing.join(', ').replace(/^n/, 'N'), ...problems].filter(Boolean).join(' · ');
  return { rows, columns: [], more, noun: 'link', about: about[1], detail: about[2].replace(/label "(.*)"$/, '“$1”') };
}

/** The links of many trees: each tree a row, its links under it. */
function savedLinks(text) {
  const rows = [];
  const more = [];
  for (const line of linesOf(text)) {
    const tree = /^@project:(.+?) — (.*)$/.exec(line);
    const one = !tree && linkRow(line);
    if (tree) {
      const label = /label "(.*)"$/.exec(tree[2])?.[1];
      const branch = /^branch (.+?)(?: · label ".*")?$/.exec(tree[2])?.[1];
      const group = /^group (.+?)(?: · label ".*")?$/.exec(tree[2])?.[1];
      rows.push(row('project', group || baseName(tree[1]), { path: tree[1], branch, notes: label ? [label] : [] }));
    } else if (one && rows.length) rows.push({ ...one, indent: true });
    else if (problemOf(line)) more.push(problemOf(line));
    else if (line.startsWith('… ')) more.push(line);
    else if (!forAgent(line)) return null;
  }
  return rows.length ? { rows, columns: [], more: more.join(' · '), noun: 'link' } : null;
}

// ── Git ───────────────────────────────────────────────────────────

const FILE_TONE = { M: 'waiting', A: 'done', '??': 'done', D: 'failed', U: 'failed' };

function gitStatus(text) {
  const [head, ...lines] = linesOf(text);
  const about = /^@project:(.+?) — (branch .*)$/.exec(head || '');
  if (!about) return null;
  const rows = [];
  let more = '';
  for (const line of lines) {
    const file = /^ {2}(\S+) (.+)$/.exec(line);
    if (line.startsWith('… ')) more = line.slice(2);
    else if (file) rows.push(row('file', file[2], { letter: file[1] === '??' ? 'N' : file[1], tone: FILE_TONE[file[1]] || FILE_TONE[file[1][0]], code: true }));
  }
  return { rows, columns: [], more: more || (rows.length ? '' : 'Nothing changed'), noun: 'file', about: about[1],
    detail: about[2].split(' · ').filter(bit => !/^0 /.test(bit)).join(' · ') };
}

// ── One session's messages ────────────────────────────────────────

function sessionMessages(text) {
  const [head, ...lines] = linesOf(text);
  if (!/^@session:\S+ — last \d+ message/.test(head || '')) return null;
  const rows = [];
  for (const line of lines) {
    const [, who, time, said] = /^(\w+) · ([^:]+): (.*)$/.exec(line) || [];
    if (!who) return null;
    rows.push(row('message', { user: 'You', assistant: 'Claude' }[who] || who, {
      icon: who === 'user' ? 'message-square' : 'bot', snippet: said, wrap: true, cells: time === 'unknown' ? {} : { time },
    }));
  }
  return { rows, columns: ['time'], more: '', noun: 'message' };
}

// ── Usage limits ──────────────────────────────────────────────────

function limits(text) {
  const rows = [];
  let more = '';
  for (const line of linesOf(text)) {
    const [, label, said] = /^(5-hour|7-day): (.*)$/.exec(line) || [];
    if (label) {
      const percent = Number(/^(\d+)% used/.exec(said)?.[1] ?? NaN);
      const resets = / · (resets .*)$/.exec(said)?.[1];
      const known = Number.isFinite(percent);
      rows.push(row('limit', label === '5-hour' ? '5 hours' : '7 days', {
        icon: 'gauge', ...(known && { percent }), notes: known ? [] : [said], cells: { ...(known && { used: `${percent}%` }), ...(resets && { time: resets }) },
      }));
    } else if (/^\(as of .*\)$/.test(line)) more = line.slice(1, -1).replace(/^a/, 'A');
    else return null;
  }
  return rows.length ? { rows, columns: ['used', 'time'].filter(key => rows.some(r => r.cells[key])), more, noun: 'limit' } : null;
}

// ── TODO ──────────────────────────────────────────────────────────

/** `a.md — "Release" · 1/3 done · list due … · edited 2d ago · @project:…` */
function todoHead(line) {
  const [, , title, rest] = /^(\S.*?) — "(.*?)"(?= · |$)(.*)$/.exec(line) || [];
  if (title === undefined) return null;
  const facts = rest.split(' · ').filter(Boolean);
  const { due, late } = readDue(facts.find(f => /^(list )?due /.test(f))?.replace(/^(list )?due /, ''));
  const progress = facts.find(f => / done$/.test(f))?.replace(' done', '');
  return row('note', title, {
    icon: 'list-todo', late, paths: projectsIn(rest), notes: facts.includes('archived') ? ['archived'] : [],
    cells: { ...(progress && { progress }), ...(due && { due }) },
  });
}

function todoLists(text) {
  const rows = [];
  let more = '';
  for (const line of linesOf(text)) {
    if (line.startsWith('Today is ')) continue;
    const item = /^ {2}\[(x| )\] \d+ (.*?)(?: · due (\d{4}-\d\d-\d\d.*))?$/.exec(line);
    if (item) {
      const { due, late } = readDue(item[3]);
      const done = item[1] === 'x';
      rows.push(row('todo', item[2], { icon: done ? 'square-check-big' : 'square', indent: true, done, late, cells: due ? { due } : {} }));
    } else if (/^\s*… and /.test(line)) rows.push(row('rest', line.trim().slice(2), { indent: true }));
    else {
      const head = todoHead(line);
      if (!head) return null;
      rows.push(head);
    }
  }
  return rows.length ? { rows, columns: ['progress', 'due'].filter(key => rows.some(r => r.cells[key])), more, noun: 'note' } : null;
}

function agenda(text) {
  const rows = [];
  let more = '';
  let detail = '';
  for (const line of linesOf(text)) {
    const item = /^ {2}\S.*?#\d+ — (.*?)(?: · due (\d{4}-\d\d-\d\d.*?))? · in "(.*?)"((?: · @project:.*)?)$/.exec(line);
    if (line.startsWith('Today is ')) detail = /\)\. (.*)\.$/.exec(line)?.[1] || '';
    else if (item) {
      const { due, late } = readDue(item[2]);
      rows.push(row('todo', item[1], { icon: 'square', late, notes: [item[3]], paths: projectsIn(item[4]), cells: due ? { due } : {} }));
    } else if (/^[A-Z][a-z ]+:$/.test(line)) rows.push(row('heading', line.slice(0, -1), { section: true }));
    else if (line.startsWith('… ')) more = line.slice(2);
    else return null;
  }
  return rows.length ? { rows, columns: rows.some(r => r.cells.due) ? ['due'] : [], more, noun: 'todo', detail } : null;
}

function madeTodo(text) {
  const made = /^Created note (.*)$/.exec(text.trim());
  const note = made && todoHead(made[1]);
  // Its projects are in the header, from the call.
  return note ? { rows: [{ ...note, paths: [] }], columns: note.cells.due ? ['due'] : [], more: '', noun: 'note', detail: '' } : null;
}

// ── Files ─────────────────────────────────────────────────────────

/**
 * What follows the project in an answer about its files. Both paths may have
 * spaces, so where one ends is known only from the call.
 */
function afterProject(text, path) {
  const start = `@project:${path} `;
  return path && text.startsWith(start) ? text.slice(start.length) : '';
}

function folder(text, { projectPath } = {}) {
  const [head, ...lines] = linesOf(afterProject(text, projectPath));
  if (!/ — \d+ entries$/.test(head || '')) return null;
  const rows = [];
  let more = '';
  for (const line of lines) {
    const file = /^(.+?) {2}([\d.]+ [KMG]?B)$/.exec(line);
    if (line === '(empty)') more = 'Nothing in it';
    else if (line.startsWith('… ')) more = line.slice(2);
    else if (file) rows.push(row('file', file[1], { icon: 'file', cells: { size: file[2] } }));
    else rows.push(row('folder', line.replace(/\/$/, ''), { icon: 'folder' }));
  }
  return { rows, columns: rows.some(r => r.cells.size) ? ['size'] : [], more, noun: 'entry', about: projectPath };
}

function fileText(text, { projectPath } = {}) {
  const [, path, size, content] = /^(.+?) — (\d+ lines.*)\n\n([\s\S]*)$/.exec(afterProject(text, projectPath)) || [];
  return path ? { rows: [], columns: [], more: '', about: projectPath, detail: `${path} · ${size}`, content } : null;
}

// ── Containers ────────────────────────────────────────────────────

function containers(text) {
  const [head, ...lines] = linesOf(text);
  if (!/^\d+ running/.test(head || '')) return null;
  const rows = [];
  let more = '';
  for (const line of lines) {
    const [, name, rest] = /^(\S+) — (.*)$/.exec(line) || [];
    if (/^\(no containers/.test(line)) more = 'No containers';
    else if (line.startsWith('… ')) more = line.slice(2);
    else if (!name) return null;
    else {
      const facts = rest.split(' · ');
      const up = facts.findIndex(f => /^(Up|Exited|Created|Restarting|Paused|Dead|Removal)\b/i.test(f));
      const cpu = facts.find(f => f.startsWith('CPU '));
      const ram = facts.find(f => f.startsWith('RAM '));
      const ports = facts.filter((f, i) => i > up && f !== cpu && f !== ram && !f.startsWith('@project:'));
      const running = /^up/i.test(facts[up] || '');
      rows.push(row('container', name, {
        icon: 'container', tone: running ? 'done' : '', done: !running, paths: projectsIn(rest),
        notes: facts.slice(0, Math.max(up, 0)), snippet: ports.join(' · '),
        cells: { ...(cpu && { cpu }), ...(ram && { ram: ram.replace(/ \(.*\)$/, '') }), ...(up >= 0 && { time: facts[up] }) },
      }));
    }
  }
  return { rows, columns: ['cpu', 'ram', 'time'].filter(key => rows.some(r => r.cells[key])), more, noun: 'container', detail: head };
}

function stopped(text) {
  const [ran, ...said] = text.trim().split('\n');
  if (!ran || /^Could not/.test(ran)) return null;
  return { rows: [row('command', ran, { icon: 'terminal', code: true, snippet: said.join(' ') })], columns: [], more: '', noun: 'command' };
}

function madeTree(text) {
  const [, path, branch, label] = /^Created @project:(.+?) on branch (.+?)(?:, labelled "(.*)")?\.$/.exec(text.trim()) || [];
  return path ? { rows: [row('project', baseName(path), { icon: 'git-branch', path, branch, notes: label ? [label] : [] })], columns: [], more: '', noun: 'project', detail: '' } : null;
}

const READERS = {
  work_context: workLinks, link_work: workLinks, refresh_links: workLinks, list_links: savedLinks, git_status: gitStatus, read_session: sessionMessages,
  account_limits: limits, list_todos: todoLists, todo_agenda: agenda, create_todo: madeTodo,
  list_project_files: folder, read_project_file: fileText, list_containers: containers,
  stop_containers: stopped, create_worktree: madeTree,
};

/** An answer to one of these tools; null when it is another's, or reads otherwise. */
export function wootonAnswer(tool, text, input) {
  return Object.hasOwn(READERS, tool) ? READERS[tool](wootonResultText(text), input || {}) : null;
}

/** An empty TODO or limits answer, in its own words; '' when there is something. */
export function emptyAnswer(tool, text) {
  if (!['list_todos', 'todo_agenda', 'account_limits', 'read_session', 'list_links'].includes(tool)) return '';
  const last = linesOf(wootonResultText(text)).at(-1) || '';
  if (/^(No |Nothing |This account reports no)/.test(last)) return last;
  return /^@session:\S+ has no messages yet\.$/.test(last) ? 'No messages yet.' : '';
}
