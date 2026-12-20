// drafts.js — what was typed into a chat and not sent yet.
//
// A chat view is torn down and rebuilt on every switch between sessions, and
// the half-written prompt went with it. Text is kept per session in
// localStorage, so it outlives a restart too; attachments are held in memory
// only — a pasted screenshot is megabytes of base64, and localStorage has five.

const KEY = 'chatDrafts';
/** Oldest dropped past this, so abandoned half-sentences do not pile up. */
const MAX_DRAFTS = 100;
const SAVE_MS = 300;

/** sessionId → text, least recently changed first. */
let texts = null;
/** @type {Map<string, Array<object>>} sessionId → attachments */
const files = new Map();
let saveTimer = 0;

function load() {
  if (texts) return texts;
  texts = new Map();
  try {
    for (const [id, text] of JSON.parse(localStorage.getItem(KEY)) || []) texts.set(id, text);
  } catch { /* nothing saved, or not ours to read */ }
  return texts;
}

/** Write now what a timer was about to. */
export function flushDrafts() {
  if (!saveTimer) return;
  clearTimeout(saveTimer);
  saveTimer = 0;
  try { localStorage.setItem(KEY, JSON.stringify([...load()])); } catch { /* full: kept in memory */ }
}

export function draftText(sessionId) {
  return load().get(sessionId) || '';
}

export function setDraftText(sessionId, text) {
  if (!sessionId) return;
  const all = load();
  if ((all.get(sessionId) || '') === text) return;
  all.delete(sessionId);
  if (text) all.set(sessionId, text);
  while (all.size > MAX_DRAFTS) all.delete(all.keys().next().value);
  if (!saveTimer) saveTimer = setTimeout(flushDrafts, SAVE_MS);
}

export function draftFiles(sessionId) {
  return files.get(sessionId) || [];
}

export function setDraftFiles(sessionId, list) {
  if (!sessionId) return;
  if (list.length) files.set(sessionId, list);
  else files.delete(sessionId);
}

// A reload or a quit inside the save delay.
if (typeof window !== 'undefined') window.addEventListener?.('beforeunload', flushDrafts);

/**
 * Should this key press go to the composer although nothing has focus?
 *
 * Someone reading a chat who starts typing means the message box. Only
 * characters: Escape, arrows and shortcuts mean what they always do, and a
 * space with nothing focused scrolls.
 */
export function isStrayTyping(event, activeElement, body) {
  if (event.defaultPrevented || event.isComposing) return false;
  if (event.ctrlKey || event.metaKey || event.altKey) return false;
  if (event.key?.length !== 1 || event.key === ' ') return false;
  return !activeElement || activeElement === body;
}
