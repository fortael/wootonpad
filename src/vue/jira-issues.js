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

function issueFrom(node, link) {
  const f = node.fields && typeof node.fields === 'object' ? node.fields : node;
  const status = typeof f.status === 'string' ? f.status : f.status?.name;
  const text = f.description && typeof f.description === 'object' ? documentText(f.description) : f.description;
  return {
    key: node.key,
    url: link(node),
    summary: typeof f.summary === 'string' ? f.summary.replace(/\s+/g, ' ').trim() : '',
    status: status ? { text: status, state: taskState(f.status) } : null,
    assignee: person(f.assignee),
    reporter: person(f.reporter),
    text: text ? plainText(text) : '',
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
 *   assignee?: string|null, reporter?: string|null, text: string }[]}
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
