// turn-changes.js — what a stretch of work did to the files, and when to say so.
//
// The official client draws "Changed 29 files +673 −291" under the answer. The
// SDK has no message for it: the client adds it up from the edits the turn made
// and draws it under every finished turn that made one. In a working session
// that is over half of them, so here it is kept for the end of something big:
//
//   - a plan of several steps was finished in the turn. Counted from the start
//     of the plan, which may be several prompts back;
//   - or the turn was a large one by itself: MIN_FILES and MIN_LINES, both.
//
// The edits come from the answers to the tools that made them, not from git:
// they are this session's own, and are still there once committed. A shell
// command's edits are in its answer too (`bashEditDiff`). Lines are added up
// edit by edit, so a line written twice counts twice.
//
// Pure. transcript-window.js reads the records, SessionSdkApp.vue draws the card.

const MIN_FILES = 3;
const MIN_LINES = 150;
/** Fewer steps than this is not a plan anyone waited for the end of. */
const MIN_STEPS = 2;

const INTERRUPTED = /^\s*\[Request interrupted by user/;
// Written as the user, said by the CLI: a background task reporting back goes
// on with the same work, and a command's output is not a prompt.
const NOT_SAID = /^\s*<(task-notification|local-command-\w+|bash-stdout|bash-stderr)\b/;

// Not the project: scratch files, and Claude's own memory, plans and transcripts.
const ELSEWHERE = /^(\/private)?\/(tmp|var\/folders)\/|^[a-z]:\/.*\/appdata\/local\/temp\/|\/\.claude\/(projects|plans|todos)\//i;

/**
 * Where a user record stands between turns: 'prompt' starts one, 'interrupt'
 * ends one, null is neither.
 */
function turnMark(entry) {
  if (entry?.type !== 'user' || entry.isMeta || entry.isSidechain || entry.isCompactSummary) return null;
  if (entry.toolUseResult !== undefined) return null;
  const content = entry.message?.content;
  const blocks = typeof content === 'string' ? [{ type: 'text', text: content }] : content;
  if (!Array.isArray(blocks) || blocks.some(b => b?.type === 'tool_result')) return null;
  const text = blocks.map(b => (typeof b?.text === 'string' ? b.text : '')).join('\n');
  if (INTERRUPTED.test(text)) return 'interrupt';
  if (NOT_SAID.test(text)) return null;
  return text.trim() || blocks.some(b => b?.type === 'image') ? 'prompt' : null;
}

function countHunks(hunks) {
  let added = 0;
  let deleted = 0;
  for (const hunk of hunks || []) {
    for (const line of hunk?.lines || []) {
      if (line.startsWith('+')) added++;
      else if (line.startsWith('-')) deleted++;
    }
  }
  return { added, deleted };
}

function lineCount(text) {
  if (!text) return 0;
  return text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
}

/**
 * The files one tool answer says were changed.
 * @returns {Array<{ path: string, added: number, deleted: number,
 *   status: 'added'|'modified'|'deleted' }>}
 */
function editsOf(entry) {
  const result = entry?.toolUseResult;
  if (!result || typeof result !== 'object') return [];
  const out = [];
  const push = (path, counts, status) => {
    if (typeof path === 'string' && path && !ELSEWHERE.test(path.replace(/\\/g, '/'))) {
      out.push({ path, ...counts, status });
    }
  };

  // `staged`: held for review, the file is as it was.
  if (Array.isArray(result.structuredPatch) && !result.staged) {
    const created = result.type === 'create';
    const counts = created && !result.structuredPatch.length
      ? { added: lineCount(result.content), deleted: 0 }
      : countHunks(result.structuredPatch);
    push(result.filePath, counts, created ? 'added' : 'modified');
  }

  const shell = result.bashEditDiff;
  if (shell && typeof shell === 'object') {
    const shown = new Set();
    for (const file of shell.files || []) {
      shown.add(file.filePath);
      push(file.filePath, countHunks(file.hunks), file.created ? 'added' : file.deleted ? 'deleted' : 'modified');
    }
    // Past a size the CLI keeps the names and the counts and drops the text.
    (shell.changedFiles || []).forEach((path, i) => {
      if (shown.has(path)) return;
      const lines = shell.changedLines?.[i];
      push(path, { added: lines?.added || 0, deleted: lines?.removed || 0 },
        shell.createdFiles?.includes(path) ? 'added' : shell.deletedFiles?.includes(path) ? 'deleted' : 'modified');
    });
  }
  return out;
}

/** Edits into files, the most changed first. */
function sumFiles(edits) {
  const files = new Map();
  for (const edit of edits) {
    const known = files.get(edit.path);
    if (!known) { files.set(edit.path, { ...edit }); continue; }
    known.added += edit.added;
    known.deleted += edit.deleted;
    if (edit.status === 'deleted') {
      // Made and thrown away within the same work: nothing to show for it.
      if (known.status === 'added') files.delete(edit.path);
      else known.status = 'deleted';
    } else if (known.status === 'deleted') {
      known.status = 'modified';
    }
  }
  return [...files.values()].sort((a, b) => (b.added + b.deleted) - (a.added + a.deleted));
}

/**
 * The cards of one session, oldest first.
 *
 * @param {object} work
 * @param {Array<{ id: string, at: number, endedAt: number }>} work.turns  when
 *   each prompt was sent and the last answer to it came; 0 while it is running
 * @param {Array<{ at: number, files: ReturnType<typeof editsOf> }>} work.edits
 * @param {Array<{ startedAt: number, doneAt: number, steps: Array }>} [work.plans]
 * @returns {Array<{ id: string, kind: 'changes', doneAt: number, nextAt: number,
 *   files: ReturnType<typeof editsOf>, added: number, deleted: number }>}
 *   `nextAt`: when the next turn began, 0 for the last one
 */
function changeCards({ turns, edits, plans = [] }) {
  const cards = [];
  turns.forEach((turn, i) => {
    if (!turn.endedAt) return;
    const nextAt = turns[i + 1]?.at || 0;
    const until = nextAt || Infinity;
    const done = plans.filter(p => p.steps.length >= MIN_STEPS && p.steps.every(s => s.status === 'completed') && p.doneAt >= turn.at && p.doneAt < until);
    const from = Math.min(turn.at, ...done.map(p => p.startedAt || turn.at));
    const files = sumFiles(edits.filter(e => e.at >= from && e.at < until).flatMap(e => e.files));
    if (!files.length) return;
    const added = files.reduce((n, f) => n + f.added, 0);
    const deleted = files.reduce((n, f) => n + f.deleted, 0);
    if (!done.length && (files.length < MIN_FILES || added + deleted < MIN_LINES)) return;
    cards.push({ id: `changes:${turn.id}`, kind: 'changes', doneAt: turn.endedAt, nextAt, files, added, deleted });
  });
  return cards;
}

/**
 * Plans and changes in the order they go down the transcript: by when each was
 * done, what is still under way last.
 */
function mergeCards(plans, changes) {
  const when = card => card.doneAt || Infinity;
  return [
    ...plans.map((card, i) => ({ ...card, nextAt: plans[i + 1]?.startedAt || 0 })),
    ...changes,
  ].sort((a, b) => (when(a) === when(b) ? 0 : when(a) - when(b)));
}

/**
 * What to call each file: its name, and the folder too where two share one.
 * @param {string[]} paths
 * @returns {Array<{ name: string, folder: string }>}
 */
function fileLabels(paths) {
  const split = paths.map(p => p.split(/[\\/]/).filter(Boolean));
  const tailOf = (parts, n) => parts.slice(-n).join('/');
  return split.map((parts, i) => {
    const twins = split.filter((other, j) => j !== i && other.at(-1) === parts.at(-1));
    let depth = 1;
    while (depth < parts.length && twins.some(other => tailOf(other, depth) === tailOf(parts, depth))) depth++;
    return { name: parts.at(-1) || paths[i], folder: parts.slice(-depth, -1).join('/') };
  });
}

module.exports = { turnMark, editsOf, sumFiles, changeCards, mergeCards, fileLabels, MIN_FILES, MIN_LINES };
