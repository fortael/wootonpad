// Transcript records → the rows of a chat.
//
// message-render.js knows what one message looks like. A conversation is more
// than its messages one after another: an answer belongs inside the call it
// answers, calls in a row share one frame, days are marked off, a message says
// when it was sent, and plans are cards rather than the calls that wrote them.
// That assembly is here, for everything that shows a transcript: the chat
// (SessionSdkApp.vue), and what only reads one (TranscriptView.vue).

import {
  renderJsonlEntry, mergeLocalCommandEntries, groupOfEntry,
  adoptOrphanResults, joinCardRuns, refreshDayMarkers, refreshStamps,
} from './message-render.js';
import { unqueued } from './agent-message.js';
import { patchOf } from './edit-diff.js';
import { stripPlanCalls } from '../../session-plan.js';

/**
 * A run of records as a fragment, oldest first.
 *
 * @param {Array<object>} records
 * @param {{ toolNames?: Map<string, string>, planCallIds?: Set<string>|null }} [known]
 *   carried from one run to the next when a transcript is painted in pages: the
 *   next page up can hold the call whose answer this one already showed.
 *   Without `planCallIds`, plan calls are drawn like any other.
 */
export function paintRecords(records, { toolNames = new Map(), planCallIds = null } = {}) {
  let entries = mergeLocalCommandEntries((records || []).map(unqueued));
  if (planCallIds) {
    entries = entries.map(entry => stripPlanCalls(entry, planCallIds))
      .filter(entry => !Array.isArray(entry.message?.content) || entry.message.content.length);
  }
  // A tool's result lands in a later entry than its call. Collect them first
  // so each call renders with its own result folded in — and with it the
  // entry's own timestamp, which is the only record of how long the call took
  // once the session is over.
  const results = new Map();
  const toolTimes = new Map();
  for (const entry of entries) {
    const blocks = entry.message?.content || entry.content;
    if (!Array.isArray(blocks)) continue;
    for (const block of blocks) {
      if (block.type === 'tool_use' && block.id) toolNames.set(block.id, block.name);
      if (block.type === 'tool_result' && block.tool_use_id) {
        results.set(block.tool_use_id, {
          content: block.content || block.output || '',
          isError: block.is_error === true,
          // One per record, so it is this answer's.
          patch: patchOf(entry.toolUseResult),
        });
        if (entry.timestamp) toolTimes.set(block.tool_use_id, entry.timestamp);
      }
    }
  }
  const frag = document.createDocumentFragment();
  const opts = { foldTools: true, timestamps: true, toolTimes, toolNames };
  for (const entry of entries) {
    const el = renderJsonlEntry(entry, results, opts);
    if (!el) continue;
    // Calls from consecutive entries are still one run of calls.
    const incoming = groupOfEntry(el);
    const open = groupOfEntry(frag.lastElementChild);
    if (incoming && open) {
      while (incoming.firstChild) open.appendChild(incoming.firstChild);
      // The block is dated by its last call, so folding one in moves its time.
      if (el.dataset.ts) frag.lastElementChild.dataset.ts = el.dataset.ts;
      continue;
    }
    frag.appendChild(el);
  }
  joinCardRuns(frag);
  return frag;
}

/**
 * One plan step's work as chat rows. They are copies of rows that may also be
 * in the transcript, so they give up the ids by which a late result finds its
 * call.
 */
export function paintStep(records, known) {
  const frag = paintRecords(records, known);
  for (const el of frag.querySelectorAll('[data-tool-use-id], [data-orphan-for]')) {
    delete el.dataset.toolUseId;
    delete el.dataset.orphanFor;
  }
  return frag;
}

/**
 * What depends on the neighbours, after rows came or went: loose answers find
 * their calls, days are marked off again, and each message is dated or not.
 * Returns the last day marked.
 */
export function settleRows(body) {
  adoptOrphanResults(body);
  const day = refreshDayMarkers(body);
  refreshStamps(body);
  return day;
}

/** When an entry was sent — read off disk it is on the entry, live on its stamp. */
function entryTime(el) {
  return Number(el.dataset.ts || el.querySelector(':scope > .jsonl-when')?.dataset.ts) || 0;
}

/**
 * Put plan cards where they belong: a plan with work left goes under the latest
 * message, and a finished one stays with the turn that finished it — above the
 * next prompt, or above whatever the next plan began with.
 *
 * A node is moved only when it is in the wrong place: re-inserting one restarts
 * its spinner.
 *
 * @param {HTMLElement} body
 * @param {Array<object>} cards  planCards(), oldest first, or mergeCards() — whose
 *   `nextAt` says when what came after a card began
 * @param {(id: string) => HTMLElement} nodeFor  the node a card is drawn into
 * @param {{ skip?: Array, floor?: HTMLElement|null, moreAbove?: boolean }} [live]
 *   `skip`: rows still being written. `floor`: what stays below every card.
 *   `moreAbove`: the transcript starts mid-way, so a card above its first row
 *   may belong further up.
 * @returns {HTMLElement[]} the cards left under the latest message
 */
export function placePlanCards(body, cards, nodeFor, { skip = [], floor = null, moreAbove = false } = {}) {
  const entries = [...body.querySelectorAll(':scope > .jsonl-entry')]
    .filter(el => !skip.includes(el))
    .map(el => ({ el, at: entryTime(el), prompt: el.classList.contains('jsonl-user') }));
  const after = cards.map((card, i) => {
    if (!card.doneAt) return null;
    const nextAt = (card.nextAt ?? cards[i + 1]?.startedAt) || Infinity;
    return entries.find(e => e.at > card.doneAt && (e.prompt || e.at >= nextAt))?.el || null;
  });

  // Last first, so each has the one below it to stand on.
  let below = null;
  let belowFor;
  for (let i = cards.length - 1; i >= 0; i--) {
    const node = nodeFor(cards[i].id);
    const next = after[i];
    if (next && next === entries[0].el && moreAbove) {
      node.remove();
      continue;
    }
    if (belowFor !== next) {
      belowFor = next;
      const dayline = next?.previousElementSibling;
      below = next ? (dayline?.classList.contains('sbx-dayline') ? dayline : next)
        : (floor?.parentNode === body ? floor : null);
    }
    if (node.parentNode !== body || node.nextElementSibling !== below) body.insertBefore(node, below);
    below = node;
  }
  return cards.filter((_, i) => !after[i]).map(c => nodeFor(c.id));
}

/**
 * Past the end, which the browser clamps to the end.
 *
 * `el.scrollTop = el.scrollHeight` reads a layout-dependent property before
 * writing one, so it forces the document to be laid out synchronously *twice*.
 * A number no transcript can reach does the same job with the read removed —
 * and the chat does this on every painted frame of every streamed answer.
 */
export const BOTTOM = 1e9;

/**
 * To the end of rows just painted — over the next few frames, not once: every
 * entry carries `content-visibility: auto`, so the height right after the first
 * paint is an estimate that is about to be replaced by the real one.
 */
export function scrollToEnd(body, done) {
  let settle = 3;
  const step = () => {
    body.scrollTop = BOTTOM;
    if (--settle > 0) requestAnimationFrame(step);
    else done?.();
  };
  step();
}
