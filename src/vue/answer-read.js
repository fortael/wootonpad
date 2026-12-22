// answer-read.js — what the readers of MCP answers share (service-answers.js).
//
// A reader turns an answer into a Card, or null when it does not know it: then
// the card shows the answer as it came. Only what the answer says goes in.
//
// Plain data, no DOM; drawn by message-render.js.

import { cleanText, oneLine } from './message-lists.js';

/**
 * @typedef {[text: string, tone?: ''|'doing'|'done'|'waiting'|'failed', url?: string]} Pill
 *
 * @typedef {object} Row
 * @property {string} title
 * @property {string} [ref]  its number or place, in front
 * @property {string} [url]
 * @property {string} [note]  after the title, quieter
 * @property {string} [by]
 * @property {Pill[]} [pills]
 * @property {string} [status]  a task's status by name, for task-stage.js
 * @property {number} [at]  ms since the epoch
 *
 * @typedef {object} Card
 * @property {string} [title]
 * @property {string} [ref]
 * @property {string} [url]
 * @property {Pill[]} [pills]
 * @property {string} [status]
 * @property {[label: string, value: string|number][]} [facts]  a number is a time
 * @property {[from: string, into: string]} [branches]
 * @property {string} [text]
 * @property {string} [code]
 * @property {{ values: number[], from: number, to: number }} [bars]
 * @property {{ at?: number, level: string, source: string, line: string }[]} [logs]
 * @property {Row[]} [rows]
 * @property {string} [noun]  what a row is, for counting them
 * @property {{ columns: string[], rows: (string|number)[][] }} [table]
 * @property {{ values: number[], from?: number, to?: number }} [trend]
 * @property {{ text: string, url: string }} [link]
 */

/** Well past eight lines of any width; the stylesheet does the cutting. */
const MAX_LINE = 400;

export const isObject = value => !!value && typeof value === 'object' && !Array.isArray(value);

/** The first JSON in a text, also behind the words some servers put around it. */
export function jsonIn(text) {
  const source = String(text || '').trim();
  try { return JSON.parse(source); } catch { /* maybe wrapped */ }
  const at = source.search(/[[{]/);
  if (at < 0) return null;
  const end = source.lastIndexOf(source[at] === '[' ? ']' : '}');
  try { return JSON.parse(source.slice(at, end + 1)); } catch { return null; }
}

/** A short text on one line; '' for anything that is not one. */
export function line(value) {
  if (typeof value === 'number') return String(value);
  return oneLine(value).slice(0, MAX_LINE);
}

/** The name of a person or a thing, given as text or as an object. */
export function nameOf(value) {
  if (!isObject(value)) return line(value);
  return line(value.name || value.displayName || value.display_name || value.summary || value.title || value.login || value.username || value.email);
}
export const namesOf = list => (Array.isArray(list) ? list : []).map(nameOf).filter(Boolean).join(', ');

/** The first list under one of these keys, or the root itself if it is one. */
export function listIn(root, ...keys) {
  if (Array.isArray(root)) return root.filter(isObject);
  for (const key of keys) {
    const value = root?.[key];
    const list = Array.isArray(value) ? value : value?.nodes;
    if (Array.isArray(list)) return list.filter(isObject);
  }
  return null;
}

/** An address to open: the web's, and nothing else. */
export function webUrl(value) {
  try {
    const url = new URL(value);
    return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url.href : '';
  } catch { return ''; }
}

/** Seconds, milliseconds or nanoseconds since the epoch, or a date in words. */
export function timeOf(value) {
  if (value === null || value === undefined || value === '') return undefined;
  const number = Number(value);
  if (!Number.isFinite(number)) return Date.parse(value) || undefined;
  if (number < 1e8) return undefined;
  if (number < 1e11) return Math.round(number * 1000);
  return Math.round(number < 1e14 ? number : number < 1e17 ? number / 1e3 : number / 1e6);
}

/** Markdown or HTML with its marks off: this is a glance, not the document. */
export function plainText(value) {
  if (typeof value !== 'string') return '';
  return cleanText(value
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/<li\b[^>]*>/gi, '\n• ')
    .replace(/<\/?(p|div|h[1-6]|br|tr|ul|ol|table)\b[^>]*>/gi, '\n')
    .replace(/<\/?[a-z][\w:-]*(\s[^<>]*)?\/?>/gi, '')
    .replace(/^\s*(```|~~~).*$/gm, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^(\s*)[*+-]\s+/gm, '$1• ')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1'));
}

/** `IN_PROGRESS` → "In progress". */
export function words(value) {
  const text = line(value).replace(/[_-]+/g, ' ').toLowerCase();
  return text && text[0].toUpperCase() + text.slice(1);
}

/** Facts that say something; the rest were not in the answer. */
export const factsOf = pairs => pairs.filter(([, value]) => value !== undefined && value !== null && value !== '');
export const pillsOf = pills => pills.filter(pill => pill?.[0]);

/** A list of rows, or nothing when none could be read. */
export function rowsCard(rows, noun) {
  const read = rows.filter(row => row?.title);
  return read.length ? { rows: read, noun } : null;
}

const short = value => (value.length > 120 ? `${value.slice(0, 119)}…` : value);

export function cellOf(value) {
  if (typeof value === 'number') return value;
  if (value === null || value === undefined) return '';
  return short(typeof value === 'object' ? JSON.stringify(value) : String(value).replace(/\s+/g, ' '));
}

/** Records as a table; the columns are those of all of them, in order. */
export function tableOf(records) {
  const columns = [...new Set(records.slice(0, 50).flatMap(Object.keys))];
  return columns.length ? { columns, rows: records.map(r => columns.map(c => cellOf(r[c]))) } : null;
}
