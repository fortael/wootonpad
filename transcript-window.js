// transcript-window.js — read a slice of a .jsonl transcript instead of all of it.
//
// A long session's transcript reaches tens of megabytes, and the chat view only
// ever shows the end of it. Reading the whole file and JSON.parsing every line
// cost 190ms of blocked main thread and ~270MB of garbage per call on a 44MB
// transcript; the same window costs ~47ms cold and ~1ms warm, because parsing
// is what is expensive and only the requested lines are parsed.
//
// The file is scanned as a Buffer — no utf8 decode of 44MB — to record where
// each record starts and which of them are compact boundaries. That index is
// cached per file and reused until the file's size or mtime moves, which is
// what makes paging back through a transcript cheap.
//
// ── Compact boundaries ────────────────────────────────────────────
//
// `/compact` writes a `{ type: 'system', subtype: 'compact_boundary' }` record
// carrying how many tokens went in and came out, followed by the summary the
// next turn was resumed from. Everything above it was dropped from the model's
// context, so it is also the natural floor for the view: a window never spans
// one. Reaching it is a thing the reader is told about and can step over on
// purpose, not something an upward scroll does by accident.

const fs = require('fs');
const path = require('path');
const { createPlan, foldEntry, planCards, stepEntries, serializePlan } = require('./session-plan');
const { turnMark, editsOf, changeCards } = require('./turn-changes');

const NEWLINE = 10;
const BOUNDARY_NEEDLE = Buffer.from('"compact_boundary"');
const TIMESTAMP_NEEDLE = Buffer.from('"timestamp":"');
/** A tool that came back failed, and an API call that did. */
const ERROR_NEEDLES = [
  Buffer.from('"is_error":true'),
  Buffer.from('"isApiErrorMessage":true'),
];

/** Cache of line indexes, keyed by path. One entry per file, not per window. */
const indexCache = new Map();
/** Enough to page back through the longest transcripts without unbounded growth. */
const MAX_CACHED_INDEXES = 8;

/**
 * Record offsets and compact-boundary positions for one file.
 *
 * Blank lines are skipped here rather than by the caller, so a record index is
 * the same number on both sides of the IPC boundary and `before` from a
 * previous window can be handed straight back.
 *
 * @param {Buffer} buf
 * @param {{ starts: number[], ends: number[], boundaries: number[] }} [known]
 *   the index of what comes before `from`, added to in place
 * @param {number} [from]  a line's first byte
 * @returns {{ starts: number[], ends: number[], boundaries: number[] }}
 */
function indexBuffer(buf, known = { starts: [], ends: [], boundaries: [] }, from = 0) {
  const { starts, ends, boundaries } = known;
  const boundaryBytes = [];

  let at = from;
  let found = 0;
  while ((found = buf.indexOf(BOUNDARY_NEEDLE, at)) !== -1) {
    boundaryBytes.push(found);
    at = found + BOUNDARY_NEEDLE.length;
  }

  let lineStart = from;
  let boundaryCursor = 0;
  while (lineStart < buf.length) {
    let lineEnd = buf.indexOf(NEWLINE, lineStart);
    if (lineEnd === -1) lineEnd = buf.length;
    // Blank or whitespace-only lines carry no record and must not consume an index.
    let blank = true;
    for (let i = lineStart; i < lineEnd; i++) {
      const c = buf[i];
      if (c !== 32 && c !== 9 && c !== 13) { blank = false; break; }
    }
    if (!blank) {
      const index = starts.length;
      starts.push(lineStart);
      ends.push(lineEnd);
      // The byte hits are in file order, so one cursor walks them alongside the
      // lines rather than searching per line.
      while (boundaryCursor < boundaryBytes.length && boundaryBytes[boundaryCursor] < lineStart) boundaryCursor++;
      if (boundaryCursor < boundaryBytes.length && boundaryBytes[boundaryCursor] < lineEnd) {
        boundaries.push(index);
        boundaryCursor++;
      }
    }
    lineStart = lineEnd + 1;
  }

  return known;
}

/** Bytes before the old end that have to be the same for a file to have grown. */
const TAIL_CHECK = 256;

/**
 * Take in what was appended to a file since it was indexed. A session at work
 * writes every second and its file is tens of megabytes: read and searched over
 * from the top each time, it held the whole window up for a quarter of a second.
 *
 * @returns {boolean} false when the file is not the old one with more at its end
 */
function growIndex(entry, filePath, stat) {
  const old = entry.size;
  if (!old || stat.size <= old) return false;
  const fd = fs.openSync(filePath, 'r');
  try {
    const check = Math.min(TAIL_CHECK, old);
    const tail = Buffer.alloc(check);
    fs.readSync(fd, tail, 0, check, old - check);
    if (!tail.equals(entry.buf.subarray(old - check, old))) return false;
    // Room to spare, so that the next hundred times need no copy.
    if (!entry.store || entry.store.length < stat.size) {
      entry.store = Buffer.allocUnsafeSlow(Math.ceil(stat.size * 1.25) + (1 << 20));
      entry.buf.copy(entry.store);
    }
    let end = old;
    while (end < stat.size) {
      const read = fs.readSync(fd, entry.store, end, stat.size - end, end);
      if (!read) break;
      end += read;
    }
    // A line that was cut short is read again, under the number it had.
    let from = old;
    if (entry.buf[old - 1] !== NEWLINE && entry.starts.length) {
      from = entry.starts.pop();
      entry.ends.pop();
      if (entry.boundaries.at(-1) === entry.starts.length) entry.boundaries.pop();
    }
    entry.buf = entry.store.subarray(0, end);
    entry.size = end;
    entry.mtimeMs = stat.mtimeMs;
    indexBuffer(entry.buf, entry, from);
    return true;
  } finally {
    fs.closeSync(fd);
  }
}

/** How many of the records are written to the end: the last may not be yet. */
function wholeRecords(index) {
  const count = index.starts.length;
  if (!count || index.buf[index.buf.length - 1] === NEWLINE) return count;
  return parseRecord(index, count - 1) ? count : count - 1;
}

/** Read the file and index it, reusing the last index while the file has not moved. */
function loadIndex(filePath) {
  const stat = fs.statSync(filePath);
  const cached = indexCache.get(filePath);
  if (cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) {
    // Refresh recency so the cap evicts the least recently used file.
    indexCache.delete(filePath);
    indexCache.set(filePath, cached);
    return cached;
  }
  if (cached && growIndex(cached, filePath, stat)) {
    indexCache.delete(filePath);
    indexCache.set(filePath, cached);
    return cached;
  }

  const buf = fs.readFileSync(filePath);
  const entry = { size: stat.size, mtimeMs: stat.mtimeMs, buf, ...indexBuffer(buf) };
  indexCache.set(filePath, entry);
  while (indexCache.size > MAX_CACHED_INDEXES) {
    indexCache.delete(indexCache.keys().next().value);
  }
  return entry;
}

/** Parse one record, or null if the line is not JSON. */
function parseRecord(entry, index) {
  try {
    return JSON.parse(entry.buf.toString('utf8', entry.starts[index], entry.ends[index]));
  } catch {
    return null;
  }
}

/**
 * The last compact boundary strictly before `before`, or -1.
 * Boundaries are in ascending order, so a backward walk finds it immediately —
 * a transcript has single digits of them at most.
 */
function boundaryBelow(boundaries, before) {
  for (let i = boundaries.length - 1; i >= 0; i--) {
    if (boundaries[i] < before) return boundaries[i];
  }
  return -1;
}

/**
 * The records from `since` on: what was written after a window was read. A last
 * line still being written is left for the next call.
 *
 * @returns {{ entries: object[], to: number }}
 */
function readTranscriptSince(filePath, since) {
  const index = loadIndex(filePath);
  const whole = wholeRecords(index);
  const entries = [];
  for (let i = Math.max(0, since); i < whole; i++) {
    const record = parseRecord(index, i);
    if (record) entries.push(record);
  }
  return { entries, to: Math.max(since, whole) };
}

/**
 * A window of records ending just before `before`.
 *
 * @param {string} filePath
 * @param {{ before?: number|null, limit?: number }} [opts]
 *   `before` is the exclusive upper record index — pass the previous window's
 *   `from` to page upward, or a compact boundary's own index to step over it.
 * @returns {{
 *   entries: object[], from: number, to: number, total: number,
 *   hasMore: boolean,
 *   compact: null | { index: number, timestamp: string|null, trigger: string|null,
 *                     preTokens: number, postTokens: number },
 * }}
 */
function readTranscriptWindow(filePath, opts = {}) {
  const index = loadIndex(filePath);
  const total = index.starts.length;

  const limit = Math.max(1, opts.limit || 50);
  let before = opts.before === null || opts.before === undefined ? total : opts.before;
  before = Math.max(0, Math.min(total, Math.trunc(before)));

  const boundary = boundaryBelow(index.boundaries, before);
  // The boundary itself is not a message; the window starts after it and the
  // caller is handed its metadata to draw the marker from.
  const floor = boundary === -1 ? 0 : boundary + 1;
  const from = Math.max(floor, before - limit);

  const entries = [];
  for (let i = from; i < before; i++) {
    const record = parseRecord(index, i);
    if (record) entries.push(record);
  }

  let compact = null;
  if (boundary !== -1 && from === floor) {
    const record = parseRecord(index, boundary) || {};
    const meta = record.compactMetadata || {};
    compact = {
      index: boundary,
      timestamp: record.timestamp || null,
      trigger: meta.trigger || null,
      preTokens: meta.preTokens || 0,
      postTokens: meta.postTokens || 0,
    };
  }

  return {
    entries,
    from,
    to: before,
    total,
    // The marker is itself something to step over, so a window sitting on one
    // has more above it even when `from` is only one record past the start.
    hasMore: from > 0,
    compact,
  };
}

// ── The timeline rail ─────────────────────────────────────────────
//
// A compact is not the only thing in a session's shape that a scrollbar cannot
// show. The rail also marks where something failed and where the calendar
// turned over.
//
// The end of each turn was on here too, and it was a mistake: a working day is
// hundreds of turns, and hundreds of notches down an eight-pixel strip is a
// striped bar rather than a map. A rail earns its width by being mostly empty.
//
// All three are found in the buffer rather than by parsing records: a 44MB
// transcript is 40k records, and JSON.parsing them to read four fields is the
// cost this module exists to avoid. Each kind is one native substring search
// over the bytes, matched back to record indices by walking the line index
// alongside it.

/**
 * Record indices whose own line contains `needle`, in order.
 *
 * One hit per record: the search resumes at the end of the record it landed in,
 * so a record mentioning the needle twice is still one index. `from` is the
 * first record looked at.
 */
function recordsMatching(index, needle, from = 0) {
  const { buf, starts, ends } = index;
  const out = [];
  if (from >= starts.length) return out;
  let at = starts[from];
  let rec = from;
  let found = 0;
  while ((found = buf.indexOf(needle, at)) !== -1) {
    while (rec < starts.length && ends[rec] <= found) rec++;
    if (rec >= starts.length) break;
    if (found >= starts[rec]) {
      out.push(rec);
      at = ends[rec];
      rec++;
    } else {
      // In the newline between two records — impossible for a real needle, but
      // a corrupt file must not spin here.
      at = found + needle.length;
    }
  }
  return out;
}

/** The record's own timestamp in ms, or NaN when it carries none. */
function recordTime(index, at) {
  const start = index.starts[at];
  const end = index.ends[at];
  if (start === undefined) return NaN;
  const found = index.buf.indexOf(TIMESTAMP_NEEDLE, start);
  if (found === -1 || found >= end) return NaN;
  const from = found + TIMESTAMP_NEEDLE.length;
  // ISO-8601 with milliseconds and a zone is 24 characters; latin1 because the
  // field is ASCII by construction and decoding it as utf8 is not free.
  const iso = index.buf.toString('latin1', from, Math.min(end, from + 24));
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : NaN;
}

/** The ISO string, for a label the renderer can format in the user's locale. */
function recordStamp(index, at) {
  const ms = recordTime(index, at);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/** Local calendar day — the rail marks the days the user lived, not UTC's. */
function localDay(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

/**
 * Evenly thinned to at most `max`, keeping the first and the last.
 *
 * The rail is a few hundred pixels tall. A session that failed a thousand times
 * cannot draw a thousand notches, and the honest way to lose the rest is to
 * keep the shape rather than the tail.
 */
function thin(list, max) {
  if (list.length <= max) return list;
  const out = [];
  const step = (list.length - 1) / (max - 1);
  for (let i = 0; i < max; i++) out.push(list[Math.round(i * step)]);
  return [...new Set(out)];
}

/** At most this many notches of any one kind — see thin(). */
const MAX_MARKS_PER_KIND = 90;

/** The marks of a transcript, going on from where the last look left off. */
function buildLandmarks(index) {
  const seen = index.landmarks ||= { to: 0, compacts: [], errors: [], days: [], day: '', marks: [] };
  const total = wholeRecords(index);
  if (seen.to === total) return seen.marks;
  const from = seen.to;
  seen.to = total;

  for (const at of index.boundaries) {
    if (at < from || at >= total) continue;
    const record = parseRecord(index, at) || {};
    const meta = record.compactMetadata || {};
    seen.compacts.push({
      kind: 'compact',
      index: at,
      timestamp: record.timestamp || null,
      trigger: meta.trigger || null,
      preTokens: meta.preTokens || 0,
      postTokens: meta.postTokens || 0,
    });
  }

  const errors = new Set(ERROR_NEEDLES.flatMap(needle => recordsMatching(index, needle, from)).filter(at => at < total));
  seen.errors.push(...[...errors].sort((a, b) => a - b));

  // Days are walked rather than searched: there is no needle for "the first
  // record of a Tuesday", and reading one bounded field per record is cheap
  // next to the searches above. The first day is not a mark — a session
  // starting is not a day changing.
  for (let at = from; at < total; at++) {
    const ms = recordTime(index, at);
    if (!Number.isFinite(ms)) continue;
    const key = localDay(ms);
    if (key === seen.day) continue;
    if (seen.day) seen.days.push({ kind: 'day', index: at, timestamp: new Date(ms).toISOString() });
    seen.day = key;
  }

  seen.marks = [
    ...seen.compacts,
    ...thin(seen.errors, MAX_MARKS_PER_KIND).map(at => ({ kind: 'error', index: at, timestamp: recordStamp(index, at) })),
    ...seen.days,
  ].sort((a, b) => a.index - b.index);
  return seen.marks;
}

/**
 * Everything the chat's timeline rail draws, for one transcript.
 *
 * Cached on the line index, so it is rebuilt exactly when the file moves —
 * which is also when a mark could have been added.
 *
 * @returns {{ total: number, marks: Array<{ kind: 'compact'|'error'|'day',
 *   index: number, timestamp: string|null }> }}
 */
function readSessionLandmarks(filePath) {
  const index = loadIndex(filePath);
  return { total: index.starts.length, marks: buildLandmarks(index) };
}

/**
 * The first record at or after `ms`.
 *
 * What a chat that has dropped its oldest messages from the DOM asks to find
 * out where it now starts: the nodes on screen carry the timestamps they were
 * rendered with, and a transcript is written in order, so one is the anchor for
 * the other. Records with no timestamp of their own — `custom-title`, `ai-title`
 * — take the time of the nearest record that has one, which is what puts them
 * on the right side of the answer.
 *
 * @returns {{ index: number, total: number }} `index` is `total` when every
 *   record is older than `ms`.
 */
function recordIndexAtTime(filePath, ms) {
  const index = loadIndex(filePath);
  const total = index.starts.length;
  if (!Number.isFinite(ms) || !total) return { index: total, total };

  /** The record's time, or the nearest one after it — NaN if there is none. */
  const timeAt = (at) => {
    for (let i = at; i < Math.min(total, at + 40); i++) {
      const found = recordTime(index, i);
      if (Number.isFinite(found)) return found;
    }
    return NaN;
  };

  let low = 0;
  let high = total;
  while (low < high) {
    const mid = (low + high) >> 1;
    const found = timeAt(mid);
    // A stretch with no timestamp at all cannot be ordered; treat it as older
    // so the search keeps moving rather than stalling on it.
    if (!Number.isFinite(found) || found < ms) low = mid + 1;
    else high = mid;
  }
  return { index: low, total };
}

const PLAN_NEEDLES = ['TodoWrite', 'TaskCreate', 'TaskUpdate', 'TaskList', 'mcp__ccd_turn__update_plan', 'mcp__ccd_turn__wrap_up']
  .map(name => Buffer.from(`"name":"${name}"`));
/** How far below a call its answer is looked for. Answers follow within a few. */
const PLAN_RESULT_REACH = 50;

/**
 * Claude's working plan as the whole transcript leaves it — see session-plan.js.
 *
 * The chat loads only the end of a session, and the plan was usually made long
 * before it. Only the records that name a plan tool are parsed, plus the answer
 * to each, which lands a few records below its call.
 *
 * @returns {object} serialized — see serializePlan
 */
function readSessionPlan(filePath) {
  const index = loadIndex(filePath);
  const seen = index.plan ||= { to: 0, plan: createPlan(), asked: new Set(), waiting: new Map() };
  const total = wholeRecords(index);
  if (seen.to < total) {
    const calls = new Set(PLAN_NEEDLES.flatMap(needle => recordsMatching(index, needle, seen.to)));
    for (let at = seen.to; at < total; at++) {
      // An answer is told by the id of its call, and only near it.
      let answered = null;
      for (const [id, asked] of seen.waiting) {
        if (at - asked.at > PLAN_RESULT_REACH) { seen.waiting.delete(id); continue; }
        if (index.buf.subarray(index.starts[at], index.ends[at]).includes(asked.needle)) { answered = id; break; }
      }
      if (!answered && !calls.has(at)) continue;
      const record = parseRecord(index, at);
      if (!record) continue;
      foldEntry(seen.plan, record, at);
      if (answered) seen.waiting.delete(answered);
      for (const id of seen.plan.calls.keys()) {
        if (seen.asked.has(id)) continue;
        seen.asked.add(id);
        seen.waiting.set(id, { at, needle: Buffer.from(`"tool_use_id":"${id}"`) });
      }
    }
    seen.to = total;
  }
  return serializePlan(seen.plan);
}

/** The most records one step's work is read from; the rest is in the chat. */
const MAX_STEP_RECORDS = 400;

/**
 * What Claude did during one step of a plan: the records between the step being
 * marked in progress and being done, ready to render.
 *
 * @returns {{ entries: object[], truncated: boolean }}
 */
function readPlanStep(filePath, planId, stepKey) {
  const { finished, ...current } = readSessionPlan(filePath);
  const step = [...finished, current].find(p => p.id === planId)?.steps.find(s => s.key === stepKey);
  const index = loadIndex(filePath);
  const records = [];
  let truncated = false;
  for (const [from, to] of step?.spans || []) {
    const last = to ?? index.starts.length - 1;
    for (let at = from; at <= last; at++) {
      if (records.length >= MAX_STEP_RECORDS) { truncated = true; break; }
      const record = parseRecord(index, at);
      if (record) records.push(record);
    }
  }
  return { entries: stepEntries(records), truncated };
}

const PICTURE_NEEDLE = Buffer.from('"type":"image"');

/** The pictures in a record's tool answers, as addresses an `img` can show. */
function picturesOf(record) {
  const blocks = record?.message?.content;
  if (record?.type !== 'user' || record.isSidechain || !Array.isArray(blocks)) return [];
  return blocks
    .filter(b => b?.type === 'tool_result' && Array.isArray(b.content))
    .flatMap(b => b.content)
    .filter(b => b?.type === 'image' && b.source?.data)
    .map(b => `data:${b.source.media_type || 'image/jpeg'};base64,${b.source.data}`);
}

/**
 * What Claude was shown during the steps of a plan: how many pictures, and the
 * last `keep` of them.
 *
 * @param {string} [stepKey]  only this step
 * @returns {Record<string, { total: number, last: string[] }>} by step key,
 *   without the steps that had none
 */
function readPlanShots(filePath, planId, { stepKey = null, keep = 3 } = {}) {
  const { finished, ...current } = readSessionPlan(filePath);
  const plan = [...finished, current].find(p => p.id === planId);
  const index = loadIndex(filePath);
  const pictures = index.pictures ||= { to: 0, at: [] };
  const whole = wholeRecords(index);
  pictures.at.push(...recordsMatching(index, PICTURE_NEEDLE, pictures.to).filter(at => at < whole));
  pictures.to = whole;
  const out = {};
  for (const step of plan?.steps || []) {
    if (stepKey && step.key !== stepKey) continue;
    let total = 0;
    let last = [];
    for (const [from, to] of step.spans) {
      for (const at of pictures.at) {
        if (at < from || (to !== null && at > to)) continue;
        const found = picturesOf(parseRecord(index, at));
        total += found.length;
        last = [...last, ...found].slice(Math.max(0, last.length + found.length - keep));
      }
    }
    if (total) out[step.key] = { total, last };
  }
  return out;
}

const USER_NEEDLE = Buffer.from('"type":"user"');
const ASSISTANT_NEEDLE = Buffer.from('"type":"assistant"');
const ANSWER_NEEDLE = Buffer.from('"tool_use_id"');
const EDIT_NEEDLES = ['"structuredPatch"', '"bashEditDiff"'].map(s => Buffer.from(s));

/**
 * What was read of each transcript for its changes, the subagents' included.
 * An answer to an edit carries the whole file it edited, so the ones already
 * read are kept: a transcript only grows.
 */
const workCache = new Map();
const MAX_CACHED_WORK = 200;

/**
 * The turns and the edits of one transcript file.
 * @param {() => ReturnType<typeof loadIndex>} read  the file's index, asked for
 *   only when the file has moved
 */
function readWork(filePath, read) {
  const stat = fs.statSync(filePath);
  let work = workCache.get(filePath);
  if (work?.size !== stat.size || work.mtimeMs !== stat.mtimeMs) {
    const index = read();
    const { starts, buf } = index;
    // The last line may still be being written.
    const total = buf[buf.length - 1] === NEWLINE ? starts.length : Math.max(0, starts.length - 1);
    if (!work || work.total > total || (work.total && starts[work.total - 1] !== work.lastStart)) {
      work = { total: 0, marks: [], edits: [], seen: new Set() };
    }
    const from = work.total;
    const within = needle => recordsMatching(index, needle, from).filter(at => at < total);

    // The CLI can write a stretch of history into the file again, word for word.
    const isRepeat = (record) => {
      if (!record?.uuid) return false;
      if (work.seen.has(record.uuid)) return true;
      work.seen.add(record.uuid);
      return false;
    };
    const line = at => buf.subarray(starts[at], index.ends[at]);
    for (const at of within(USER_NEEDLE)) {
      if (line(at).includes(ANSWER_NEEDLE)) continue;
      const record = parseRecord(index, at);
      const kind = turnMark(record);
      if (kind && !isRepeat(record)) work.marks.push({ kind, id: record.uuid || String(at), index: at, at: Date.parse(record.timestamp) || 0 });
    }
    for (const at of within(ASSISTANT_NEEDLE)) {
      // Every one is an answer, and the last before a prompt is the one that
      // ended its turn: the rest are dropped as they are passed.
      const last = work.marks.findLast(m => m.index < at);
      const time = recordTime(index, at);
      // Older than what it would follow: history written again.
      if (!last || !(time >= Math.max(last.at, last.answeredAt || 0))) continue;
      last.answeredAt = time;
      last.answer = at;
    }
    const edited = new Set(EDIT_NEEDLES.flatMap(within));
    for (const at of [...edited].sort((a, b) => a - b)) {
      const record = parseRecord(index, at);
      const files = editsOf(record);
      if (files.length && !isRepeat(record)) work.edits.push({ at: Date.parse(record.timestamp) || 0, files });
    }

    const open = work.marks.at(-1);
    const stop = open?.answer === undefined ? null : parseRecord(index, open.answer)?.message?.stop_reason;
    Object.assign(work, {
      size: stat.size, mtimeMs: stat.mtimeMs, total, lastStart: starts[total - 1],
      // A turn waiting on a tool is still going, whoever is asking.
      settled: !!stop && stop !== 'tool_use',
    });
  }
  workCache.delete(filePath);
  workCache.set(filePath, work);
  while (workCache.size > MAX_CACHED_WORK) workCache.delete(workCache.keys().next().value);
  return work;
}

/**
 * The "changed files" cards of one session — see turn-changes.js for which
 * turns get one.
 *
 * @param {string} filePath
 * @param {string} [agentsDir]  its subagents' transcripts: their edits are the
 *   work of the turn that sent them
 */
function readSessionChanges(filePath, agentsDir) {
  const { marks, edits, settled } = readWork(filePath, () => loadIndex(filePath));
  const all = [...edits];
  let agents = [];
  try { agents = agentsDir ? fs.readdirSync(agentsDir).filter(f => f.endsWith('.jsonl')) : []; } catch { /* none */ }
  for (const name of agents) {
    const agentPath = path.join(agentsDir, name);
    try {
      all.push(...readWork(agentPath, () => {
        const buf = fs.readFileSync(agentPath);
        return { buf, ...indexBuffer(buf) };
      }).edits);
    } catch { /* went away while being read */ }
  }

  const turns = [];
  marks.forEach((mark, i) => {
    const over = i < marks.length - 1 || settled;
    if (mark.kind === 'prompt') turns.push({ id: mark.id, at: mark.at, endedAt: (over && mark.answeredAt) || 0 });
    // Stopped by hand: over, whatever it was in the middle of.
    else if (turns.length) turns.at(-1).endedAt = Math.max(mark.at, mark.answeredAt || 0);
  });
  return changeCards({ turns, edits: all, plans: planCards(readSessionPlan(filePath)) });
}

/** Drop a file's cached index — used when a session is deleted or re-keyed. */
function forgetTranscript(filePath) {
  indexCache.delete(filePath);
  workCache.delete(filePath);
}

module.exports = {
  readTranscriptWindow,
  readTranscriptSince,
  readSessionLandmarks,
  readSessionPlan,
  readPlanStep,
  readPlanShots,
  readSessionChanges,
  recordIndexAtTime,
  forgetTranscript,
};
