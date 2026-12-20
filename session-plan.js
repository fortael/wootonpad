// session-plan.js — Claude's working plan, folded out of its task tool calls.
//
// The official client pins the plan above its prompt: one line per step, a
// spinner on the one in progress. There is no message for that list — it lives
// only in the calls Claude makes to keep it — so it is rebuilt from them:
//
//   TodoWrite             the whole list, every time. Older CLIs; still read.
//   TaskCreate/TaskUpdate one step at a time. What the CLI emits today (seen
//                         from 2.1.312, deferred behind ToolSearch). The new
//                         step's id is only in the call's result —
//                         `toolUseResult.task.id`, or "Task #3 created" in the
//                         text — so a step is keyed by its call until then.
//   TaskList              the CLI's own copy of the list; taken as the truth.
//   TaskGet               a read, nothing to fold.
//
// One fold reads both sources: a `.jsonl` record and an SDK stream message are
// the same `{ type, message: { content } }`, the parsed result riding along as
// `toolUseResult` in the file and `tool_use_result` on the stream.
//
// A step is also a stretch of the transcript: what Claude did between marking it
// in progress and marking it done. Nothing in the SDK ties a call to a step, so
// that stretch (`spans`, record indexes, known only when folding the file) is
// the link — and a step that was never marked in progress has none.
//
// Pure, and shared: main.js folds the whole transcript with it (the chat view
// only ever loads the end of one), and the chat folds live messages on top.

const PLAN_TOOLS = new Set(['TodoWrite', 'TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet']);
const STATUSES = new Set(['pending', 'in_progress', 'completed']);
const CREATED_RE = /Task #(\S+?) created/;

/** One of the tools that keeps the plan, whose rows the chat leaves out. */
function isPlanTool(name) {
  return PLAN_TOOLS.has(name);
}

/**
 * A ToolSearch that only loads the plan tools. The CLI defers them, so every
 * session's first plan is preceded by one of these — plumbing, not work.
 */
function isPlanToolSearch(name, input) {
  if (name !== 'ToolSearch') return false;
  const query = typeof input?.query === 'string' ? input.query.trim() : '';
  if (!query.startsWith('select:')) return false;
  const names = query.slice('select:'.length).split(',').map(s => s.trim()).filter(Boolean);
  return names.length > 0 && names.every(isPlanTool);
}

/** A row the chat leaves out because the pinned plan already says it. */
function isPlanCall(name, input) {
  return isPlanTool(name) || isPlanToolSearch(name, input);
}

/**
 * The parsed result of a plan tool, recognised without its call — a page of
 * history can hold the answer while the call is still on the page above it.
 */
function isPlanResult(result) {
  if (!result || typeof result !== 'object') return false;
  if (Array.isArray(result.oldTodos) && Array.isArray(result.newTodos)) return true;
  if (result.task && typeof result.task === 'object' && 'subject' in result.task) return true;
  if (result.task === null) return true;
  if (typeof result.taskId === 'string' && Array.isArray(result.updatedFields)) return true;
  if (Array.isArray(result.tasks) && result.tasks.every(t => t && 'subject' in t && 'status' in t)) return true;
  if (Array.isArray(result.matches) && isPlanToolSearch('ToolSearch', result)) return true;
  return false;
}

/**
 * The record without its plan calls and their answers. `seen` collects the ids
 * of the calls taken out, so an answer in a later record goes with them.
 * Returns the record itself when nothing was taken out; an emptied record
 * comes back with an empty `content`.
 */
function stripPlanCalls(entry, seen) {
  const blocks = entry?.message?.content;
  if (!Array.isArray(blocks)) return entry;
  const parsed = entry.toolUseResult ?? entry.tool_use_result;
  const kept = blocks.filter((block) => {
    if (block?.type === 'tool_use' && isPlanCall(block.name, block.input)) {
      if (block.id) seen?.add(block.id);
      return false;
    }
    if (block?.type === 'tool_result') {
      return !(seen?.has(block.tool_use_id) || isPlanResult(parsed));
    }
    return true;
  });
  if (kept.length === blocks.length) return entry;
  return { ...entry, message: { ...entry.message, content: kept } };
}

function createPlan() {
  return {
    // The call that started this list; '' while there is none.
    id: '',
    startedAt: 0,
    // Lists finished before this one, oldest first: { id, steps, startedAt, doneAt }
    finished: [],
    // In order of creation: { key, id, content, activeForm, status, spans }
    steps: [],
    // tool_use_id → the call, until its result says how it went.
    calls: new Map(),
    // When the last step was ticked, in ms; 0 while anything is left to do.
    doneAt: 0,
  };
}

function status(value, fallback = 'pending') {
  return STATUSES.has(value) ? value : fallback;
}

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function stepById(plan, id) {
  return plan.steps.find(s => s.id === id) || null;
}

function allDone(plan) {
  return plan.steps.length > 0 && plan.steps.every(s => s.status === 'completed');
}

/** Move a step on, opening or closing the stretch of records it was worked in. */
function setStatus(step, next, at) {
  if (next === step.status) return;
  const last = step.spans[step.spans.length - 1];
  if (last && last[1] === null) last[1] = at;
  if (next === 'in_progress') step.spans.push([at, null]);
  step.status = next;
}

/** A step as first seen, with whatever status it arrived in. */
function makeStep(fields, next, at) {
  const step = { ...fields, status: 'pending', spans: [] };
  setStatus(step, next, at);
  return step;
}

/** Put a finished list away, so the next one starts empty. */
function archive(plan) {
  const { id, steps, startedAt, doneAt } = plan;
  plan.finished.push({ id, steps, startedAt, doneAt });
  Object.assign(plan, { id: '', steps: [], startedAt: 0, doneAt: 0 });
}

function begin(plan, id, time) {
  if (plan.id) return;
  plan.id = id;
  plan.startedAt = time;
}

function applyUse(plan, id, name, input, at, time) {
  const args = input && typeof input === 'object' ? input : {};
  switch (name) {
    case 'TodoWrite': {
      if (!Array.isArray(args.todos)) return;
      const todos = args.todos.filter(t => t && text(t.content));
      // The same list is sent again with each change; one that has dropped what
      // was finished is another list.
      const named = new Set(todos.map(t => text(t.content)));
      if (allDone(plan) && !plan.steps.every(s => named.has(s.content))) archive(plan);
      if (!todos.length) { plan.steps = []; plan.id = ''; return; }
      begin(plan, id, time);
      const before = new Map(plan.steps.map(s => [s.content, s]));
      plan.steps = todos.map((t, i) => {
        const fields = {
          key: `todo:${i}`, id: String(i + 1), content: text(t.content), activeForm: text(t.activeForm),
        };
        const known = before.get(fields.content);
        if (!known) return makeStep(fields, status(t.status), at);
        // Two steps can carry one name; only the first is the one known.
        before.delete(fields.content);
        Object.assign(known, fields);
        setStatus(known, status(t.status), at);
        return known;
      });
      return;
    }
    case 'TaskCreate': {
      const content = text(args.subject);
      // Folded twice when a live message lands while the file is being read.
      const key = `call:${id}`;
      const seen = [plan, ...plan.finished].some(p => p.steps.some(s => s.key === key));
      if (!content || seen) return;
      // A finished plan followed by a new step is a new plan, the way the CLI
      // starts its own list over rather than growing a column of ticks.
      if (allDone(plan)) archive(plan);
      begin(plan, id, time);
      plan.steps.push(makeStep({ key, id: null, content, activeForm: text(args.activeForm) }, 'pending', at));
      plan.calls.set(id, { name });
      return;
    }
    case 'TaskUpdate': {
      const step = stepById(plan, String(args.taskId ?? ''));
      if (!step) return;
      if (args.status === 'deleted') {
        plan.steps = plan.steps.filter(s => s !== step);
        return;
      }
      if (text(args.subject)) step.content = text(args.subject);
      if (text(args.activeForm)) step.activeForm = text(args.activeForm);
      if (args.status !== undefined) setStatus(step, status(args.status, step.status), at);
      return;
    }
    case 'TaskList':
      plan.calls.set(id, { name });
      return;
    default:
  }
}

function resultText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map(b => (typeof b?.text === 'string' ? b.text : '')).join('\n');
  }
  return '';
}

function applyResult(plan, toolUseId, content, isError, parsed, at, time) {
  const call = plan.calls.get(toolUseId);
  if (!call) return;
  plan.calls.delete(toolUseId);

  if (call.name === 'TaskCreate') {
    const step = plan.steps.find(s => s.key === `call:${toolUseId}`);
    if (!step) return;
    if (isError) {
      plan.steps = plan.steps.filter(s => s !== step);
      return;
    }
    const id = parsed?.task?.id ?? resultText(content).match(CREATED_RE)?.[1];
    if (id !== undefined && id !== null) step.id = String(id);
    return;
  }

  if (call.name === 'TaskList' && !isError && Array.isArray(parsed?.tasks)) {
    const before = new Map(plan.steps.filter(s => s.id).map(s => [s.id, s]));
    // The CLI may still be listing steps of a plan already put away here.
    const past = new Set(plan.finished.flatMap(p => p.steps.map(s => `${s.id} ${s.content}`)));
    plan.steps = parsed.tasks
      .filter(t => t && text(t.subject) && !past.has(`${t.id} ${text(t.subject)}`))
      .map(t => {
        const id = String(t.id);
        const known = before.get(id);
        if (!known) {
          return makeStep({ key: `task:${id}`, id, content: text(t.subject), activeForm: '' }, status(t.status), at);
        }
        known.content = text(t.subject);
        setStatus(known, status(t.status), at);
        return known;
      });
    if (plan.steps.length) begin(plan, toolUseId, time);
  }
}

/**
 * Fold one transcript record or SDK message into the plan. Anything that is
 * not a plan call or the answer to one passes through untouched.
 *
 * @param {number} [at] the record's index in the transcript, when there is one
 */
function foldEntry(plan, entry, at = -1) {
  if (!entry || typeof entry !== 'object') return plan;
  // A subagent's own steps are not the session's plan.
  if (entry.isSidechain || entry.parent_tool_use_id) return plan;
  const blocks = entry.message?.content;
  if (!Array.isArray(blocks)) return plan;
  // A live message carries no time of its own: it is happening now.
  const time = Date.parse(entry.timestamp) || Date.now();

  if (entry.type === 'assistant') {
    for (const block of blocks) {
      if (block?.type === 'tool_use' && isPlanTool(block.name)) {
        applyUse(plan, String(block.id ?? ''), block.name, block.input, at, time);
      }
    }
  } else if (entry.type === 'user') {
    const parsed = entry.toolUseResult ?? entry.tool_use_result;
    const results = blocks.filter(b => b?.type === 'tool_result');
    for (const block of results) {
      // The parsed result belongs to the record, which holds one answer.
      applyResult(plan, String(block.tool_use_id ?? ''), block.content,
        block.is_error === true, results.length === 1 ? parsed : null, at, time);
    }
  }
  if (!allDone(plan)) plan.doneAt = 0;
  else if (!plan.doneAt) plan.doneAt = time;
  return plan;
}

function planFromEntries(entries) {
  const plan = createPlan();
  (entries || []).forEach((entry, at) => foldEntry(plan, entry, at));
  return plan;
}

/**
 * The cards the chat draws, oldest first: every finished plan, then the current
 * one. `startedAt` and `doneAt` (0 while unfinished) say where each belongs in
 * the transcript; `canOpen` is whether a step has a stretch of work behind it.
 *
 * @returns {Array<{ id: string, startedAt: number, doneAt: number,
 *   steps: Array<{ key: string, content: string, status: string, canOpen: boolean }> }>}
 */
function planCards(plan) {
  return [...plan.finished, plan]
    .filter(p => p.steps.length)
    .map(({ id, steps, startedAt, doneAt }) => ({
      id,
      startedAt,
      doneAt,
      steps: steps.map(s => ({
        key: s.key, content: s.content, status: s.status, canOpen: s.spans.length > 0,
      })),
    }));
}

/**
 * The records of one step's work, out of those its spans cover: what Claude
 * said and called, and the answers to those calls. Prompts, subagents' own
 * records and answers to calls made before the step are left out.
 */
function stepEntries(entries) {
  const calls = new Set();
  const out = [];
  for (const entry of entries) {
    const blocks = entry?.message?.content;
    if (!Array.isArray(blocks) || entry.isSidechain) continue;
    if (entry.type === 'assistant') {
      for (const b of blocks) if (b?.type === 'tool_use') calls.add(b.id);
      out.push(entry);
    } else if (entry.type === 'user') {
      const kept = blocks.filter(b => b?.type === 'tool_result' && calls.has(b.tool_use_id));
      if (kept.length) out.push({ ...entry, message: { ...entry.message, content: kept } });
    }
  }
  const seen = new Set();
  return out.map(e => stripPlanCalls(e, seen)).filter(e => e.message.content.length);
}

/** The plan as plain data, for the IPC boundary — `calls` is a Map. */
function serializePlan(plan) {
  return { ...plan, calls: [...plan.calls] };
}

/** A copy to fold further: the data may be the main process's own cache. */
function deserializePlan(data) {
  const { calls = [], ...rest } = structuredClone(data || {});
  return { ...createPlan(), ...rest, calls: new Map(calls) };
}

module.exports = {
  isPlanTool,
  isPlanToolSearch,
  isPlanCall,
  isPlanResult,
  stripPlanCalls,
  createPlan,
  foldEntry,
  planFromEntries,
  planCards,
  stepEntries,
  serializePlan,
  deserializePlan,
};
