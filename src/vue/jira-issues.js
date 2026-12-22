// jira-issues.js — the issues in a Jira server's answer, for the card.
//
// An answer carries only the fields that were asked for, so everything but the
// key may be missing: absent (undefined) is "not said", null is "nobody". The
// shape differs between servers too: `fields` nested or flat, a description as
// Markdown or as Atlassian's document tree.
//
// Plain data, no DOM; drawn by message-render.js.

import { taskState } from '../../link-status.js';
import { taskUrl } from '../../work-links.js';
import { isDueDate } from '../../todo-due.js';

const KEY = /^[A-Z][A-Z0-9_]+-[1-9]\d*$/;
const MAX_NODES = 5000;
/** Well past five lines of any width; the stylesheet does the cutting. */
const MAX_TEXT = 1500;

const BLOCKS = new Set(['paragraph', 'heading', 'listItem', 'codeBlock', 'blockquote', 'tableRow', 'rule']);

/** Atlassian's document tree as text, a line per block. */
function documentText(node) {
  if (!node || typeof node !== 'object') return '';
  if (node.type === 'hardBreak') return '\n';
  const own = typeof node.text === 'string' ? node.text : node.attrs?.text || '';
  const inner = Array.isArray(node.content) ? node.content.map(documentText).join('') : '';
  return own + inner + (BLOCKS.has(node.type) ? '\n' : '');
}

/** Markdown with its marks off: this is a glance, not the document. */
function plainText(source) {
  return String(source)
    .replace(/\r/g, '')
    .replace(/^\s*(```|~~~).*$/gm, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^(\s*)[*+-]\s+/gm, '$1• ')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .split('\n').map(line => line.trim()).filter(Boolean).join('\n')
    .slice(0, MAX_TEXT);
}

function person(value) {
  if (value === undefined || value === null) return value;
  if (typeof value === 'string') return value.trim() || null;
  return value.displayName || value.display_name || value.name || undefined;
}

const fieldsOf = node => (node.fields && typeof node.fields === 'object' ? node.fields : node);
const oneLine = value => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '');
const nameOf = value => oneLine(typeof value === 'string' ? value : value?.name);

function statusOf(f) {
  const text = nameOf(f.status);
  return text ? { text, state: taskState(f.status) } : null;
}

/** High by its name or by its icon's file: the name is in the site's language. */
function priorityOf(f) {
  const text = nameOf(f.priority);
  if (!text) return undefined;
  const icon = /\/([a-z]+)[^/]*\.\w+(?:\?.*)?$/i.exec(f.priority.iconUrl || f.priority.icon_url || '')?.[1] || '';
  const high = [text, icon].some(word => /^(highest|high|critical|blocker|urgent)$/i.test(word));
  return { text, high };
}

/**
 * The sprint is a custom field, `customfield_` and a number of the site's own,
 * so it is known by its shape. An issue keeps its past sprints: the running one
 * counts, or else the one to come.
 */
function sprintOf(f) {
  const sprints = Object.values(f).find(v => Array.isArray(v) && v.length
    && v.every(s => s && typeof s === 'object' && s.name && s.state && ('boardId' in s || 'originBoardId' in s))) || [];
  const at = state => sprints.find(s => String(s.state).toLowerCase() === state);
  return oneLine((at('active') || at('future'))?.name) || undefined;
}

/** The issues it hangs on: its parent, then its links, in the site's own words. */
function relatedOf(f, link) {
  const related = [];
  const add = (node, how) => {
    if (!node || typeof node !== 'object' || !KEY.test(node.key || '')) return;
    const own = fieldsOf(node);
    related.push({ key: node.key, url: link(node), how, summary: oneLine(own.summary), status: statusOf(own) });
  };
  add(f.parent, 'Parent');
  for (const { type, inwardIssue, outwardIssue } of Array.isArray(f.issuelinks) ? f.issuelinks.filter(Boolean) : []) {
    const how = oneLine(outwardIssue ? type?.outward : type?.inward) || 'linked';
    add(outwardIssue || inwardIssue, how[0].toUpperCase() + how.slice(1));
  }
  return related;
}

/** The last thing said about it. */
function commentOf(f) {
  const all = Array.isArray(f.comment?.comments) ? f.comment.comments : Array.isArray(f.comments) ? f.comments : [];
  const last = all.filter(c => c && c.body)
    .map(c => ({ ...c, at: Date.parse(c.created) || 0 }))
    .reduce((a, b) => (a && a.at > b.at ? a : b), null);
  const text = last && plainText(typeof last.body === 'object' ? documentText(last.body) : last.body);
  return text ? { by: person(last.author) || '', at: last.at, text } : undefined;
}

/** What not every answer carries, left out rather than empty. */
function extras(f, link) {
  const due = String(f.duedate || f.due_date || '').slice(0, 10);
  const subtasks = Array.isArray(f.subtasks) ? f.subtasks.filter(Boolean) : [];
  const files = [f.attachment, f.attachments].find(Array.isArray)?.length;
  const related = relatedOf(f, link);
  const all = {
    type: nameOf(f.issuetype || f.issue_type) || undefined,
    priority: priorityOf(f),
    due: isDueDate(due) ? due : undefined,
    sprint: sprintOf(f),
    subtasks: subtasks.length
      ? { done: subtasks.filter(s => statusOf(fieldsOf(s))?.state === 'done').length, all: subtasks.length }
      : undefined,
    files: files || undefined,
    related: related.length ? related : undefined,
    comment: commentOf(f),
  };
  return Object.fromEntries(Object.entries(all).filter(([, value]) => value !== undefined));
}

function issueFrom(node, link) {
  const f = fieldsOf(node);
  const text = f.description && typeof f.description === 'object' ? documentText(f.description) : f.description;
  return {
    key: node.key,
    url: link(node),
    summary: oneLine(f.summary),
    status: statusOf(f),
    assignee: person(f.assignee),
    reporter: person(f.reporter),
    text: text ? plainText(text) : '',
    ...extras(f, link),
  };
}

/**
 * Where an issue opens. The answer's own address counts only if it is that
 * issue's page; otherwise it is put together from the site the call named, or
 * the one in Settings.
 */
function linker(input, base) {
  const site = String(input?.cloudId || '').replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
  const known = /^[a-z0-9-]+\.atlassian\.net$/i.test(site) ? site : base;
  return (node) => {
    for (const own of [node.webUrl, node.web_url, node.url]) {
      try {
        const { protocol, pathname } = new URL(own);
        if (/^https?:$/.test(protocol) && pathname.endsWith(`/browse/${node.key}`)) return own;
      } catch { /* not an address */ }
    }
    return taskUrl(node.key, known);
  };
}

/**
 * @param {string} text  the answer as it came
 * @param {object} [input]  what the call was given
 * @param {string} [base]  the tracker's address from Settings
 * @returns {{ key: string, url: string, summary: string, status: {text: string, state: string}|null,
 *   assignee?: string|null, reporter?: string|null, text: string, type?: string,
 *   priority?: {text: string, high: boolean}, due?: string, sprint?: string,
 *   subtasks?: {done: number, all: number}, files?: number,
 *   related?: {key: string, url: string, how: string, summary: string, status: object|null}[],
 *   comment?: {by: string, at: number, text: string} }[]}
 */
export function issuesIn(text, input, base = '') {
  let root;
  try { root = JSON.parse(text); } catch { return []; }
  const link = linker(input, base);
  const found = new Map();
  const queue = [root];
  for (let i = 0; i < queue.length && i < MAX_NODES; i++) {
    const node = queue[i];
    if (!node || typeof node !== 'object') continue;
    if (typeof node.key === 'string' && KEY.test(node.key)) {
      // What is inside an issue is its parent and its links, not the answer.
      if (!found.has(node.key)) found.set(node.key, issueFrom(node, link));
      continue;
    }
    queue.push(...Object.values(node));
  }
  return [...found.values()];
}
