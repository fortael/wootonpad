// message-normalizer.ts — one conversation message in, view items out.
//
// The only TypeScript in the renderer, and it is here for one reason: the
// stream this reads is a discriminated union that the SDK grows between patch
// releases. `SDKMessage` has 39 members today, 28 of them `type: 'system'`
// separated only by `subtype`. A switch on `type` alone silently folds those
// 28 into one branch, and a message type added next week disappears without a
// trace — which is exactly the failure the terminal already taught us to fear.
//
// So there are two guards, and they catch different things:
//
//   Compile time — the `never` assignment in each default branch. Add a member
//   to the union upstream, run `npm run typecheck`, and the build tells you
//   where to decide what it looks like.
//
//   Run time — the `unknown` view item. The types are not the whole truth:
//   live sessions were observed emitting `system:post_turn_summary` and
//   `system:task_summary`, neither of which appears in the shipped `.d.ts`.
//   A card that says "unknown message" is a bug report from the field; a
//   dropped message is silence.
//
// Both modes feed this. A PTY session's transcript entries and an SDK
// session's stream messages are the same conversation in the same shapes —
// see sdk-session.js — so the view has one renderer, not two.

import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';

export type ViewItem =
  | { kind: 'text'; role: 'assistant' | 'user'; text: string; injected?: boolean }
  | { kind: 'thinking'; text: string }
  | { kind: 'tool_use'; id: string; name: string; input: unknown }
  | { kind: 'tool_result'; toolUseId: string; content: unknown; isError: boolean }
  // Who sent it matters: a screenshot Claude took and a screenshot the user
  // pasted are the same block in the same union, and they belong on opposite
  // sides of the transcript.
  | { kind: 'image'; role: 'assistant' | 'user'; mediaType: string; data: string }
  | { kind: 'notice'; level: 'info' | 'warn' | 'error'; text: string }
  // What a slash command printed. Live it arrives bare — the `<local-command-stdout>`
  // envelope is only ever written to the transcript — so it has to be told
  // apart here or it renders as Claude having said it.
  | { kind: 'command_output'; text: string; isError: boolean }
  // What the memory supervisor pulled into the turn. The CLI emits this so a
  // renderer can show "Recalled from memory" inline, which is the only way to
  // see that an answer was shaped by something other than the conversation.
  | {
    kind: 'memory';
    mode: 'select' | 'synthesize';
    memories: Array<{ path: string; scope: string; content: string }>;
  }
  // `start` reports what a request went out with, `delta` the answer so far —
  // cumulative within that request, not an increment. A turn makes one request
  // per tool round trip, so only the reader knows which to add and which to
  // replace; see noteUsage in SessionSdkApp.vue.
  | {
    kind: 'usage';
    phase: 'start' | 'delta';
    inputTokens: number;
    cachedTokens: number;
    outputTokens: number;
  }
  // A background task or agent that has ended — see agent-message.js.
  | { kind: 'task_end'; message: unknown }
  | { kind: 'turn_end'; ok: boolean; text: string }
  | { kind: 'delta'; target: 'text' | 'thinking' | 'other'; text: string }
  | { kind: 'silent'; reason: string }
  | { kind: 'unknown'; label: string; raw: unknown };

const silent = (reason: string): ViewItem[] => [{ kind: 'silent', reason }];
const notice = (level: 'info' | 'warn' | 'error', text: string): ViewItem[] =>
  [{ kind: 'notice', level, text }];

/** Label a message the way the logs and the unknown card both want it. */
export function messageLabel(message: unknown): string {
  const m = message as { type?: unknown; subtype?: unknown };
  const type = typeof m?.type === 'string' ? m.type : 'malformed';
  const subtype = typeof m?.subtype === 'string' ? `:${m.subtype}` : '';
  return `${type}${subtype}`;
}

function unknown(message: unknown): ViewItem[] {
  return [{ kind: 'unknown', label: messageLabel(message), raw: message }];
}

// ── Content blocks ────────────────────────────────────────────────
// Anthropic Messages API blocks, shared by assistant and user messages.

function normalizeBlocks(content: unknown, role: 'assistant' | 'user'): ViewItem[] {
  if (typeof content === 'string') {
    return content.trim() ? [{ kind: 'text', role, text: content }] : [];
  }
  if (!Array.isArray(content)) return [];

  const items: ViewItem[] = [];
  for (const raw of content) {
    const block = raw as Record<string, unknown>;
    switch (block?.type) {
      case 'text':
        if (typeof block.text === 'string' && block.text.trim()) {
          items.push({ kind: 'text', role, text: block.text });
        }
        break;
      case 'thinking':
        if (typeof block.thinking === 'string' && block.thinking.trim()) {
          items.push({ kind: 'thinking', text: block.thinking });
        }
        break;
      case 'tool_use':
        items.push({
          kind: 'tool_use',
          id: String(block.id ?? ''),
          name: String(block.name ?? 'tool'),
          input: block.input,
        });
        break;
      case 'tool_result':
        items.push({
          kind: 'tool_result',
          toolUseId: String(block.tool_use_id ?? ''),
          content: block.content ?? block.output ?? '',
          isError: block.is_error === true,
        });
        break;
      case 'image': {
        const source = block.source as Record<string, unknown> | undefined;
        if (source && typeof source.data === 'string') {
          items.push({
            kind: 'image',
            role,
            mediaType: String(source.media_type ?? 'image/png'),
            data: source.data,
          });
        }
        break;
      }
      // Blocks are their own open set — redacted_thinking, server tool results,
      // whatever ships next. Unlike the message union there is no exhaustive
      // type to check here, so the runtime card is the only guard.
      default:
        items.push({ kind: 'unknown', label: `block:${String(block?.type ?? '?')}`, raw: block });
    }
  }
  return items;
}

// ── system/* ──────────────────────────────────────────────────────

/**
 * Subtypes the CLI really emits that the shipped `.d.ts` does not declare, so
 * the compiler cannot know about them and `default` is the only branch they can
 * reach. Observed in live sessions; each is per-turn bookkeeping the transcript
 * has no use for, and without this every single turn would raise an "unknown
 * message" card and cry wolf.
 *
 * This list is a liability, not a feature: each entry is a place where the app
 * knows something the types do not. When a release declares them, delete the
 * entry and let the switch above handle it — `npm run typecheck` will insist.
 */
const UNDECLARED_SILENT = new Set([
  // Remote Control connecting and dropping — drawn by RemoteControl.vue.
  'bridge_state',
  // A permission check taking its time; the working row says so instead.
  'permission_check_status',
  'post_turn_summary',
  'task_summary',
  // The title reaches the header and the lists from the transcript.
  'session_title_changed',
  // The rest of what CLI 2.1.312 can send about itself: the state of a turn, of
  // the repository, of a request already answered elsewhere.
  'session_metadata',
  'turn_starting',
  'turn_began_before_init',
  'turn_preempted',
  'turn_handoff_available',
  'per_turn_effort_changed',
  'inherited_asks_settled',
  'checkpoint_done',
  'code_change_published',
  'vcs_state_changed',
  'dev_intent',
  'feedback_draft_queued',
  'peer_message_hold',
  'tool_host_result',
]);

/** Undeclared too, but worth a word, and they come without one. */
const UNDECLARED_NOTICES: Record<string, string> = {
  instruction_size_warning: 'The instruction files (CLAUDE.md) are over the recommended size',
  file_attachments_missing: 'Some attachments did not reach the session',
};

/**
 * The same for whole message types. `command_lifecycle` follows a prompt sent
 * with an id — every one sent from here — through queued, started, completed.
 */
const UNDECLARED_SILENT_TYPES = new Set(['command_lifecycle']);

/** `/goal`: what Claude keeps at until it holds. Declared by the SDK, left out of SDKMessage. */
function normalizeGoal(message: { value?: unknown }): ViewItem[] {
  const goal = message.value as { condition?: string; iterations?: number; last_reason?: string } | null;
  if (!goal?.condition) return silent('active_goal');
  const tries = goal.iterations ? ` · attempt ${goal.iterations + 1}` : '';
  return notice('info', `Goal: ${goal.condition}${tries}${goal.last_reason ? ` — not yet: ${goal.last_reason}` : ''}`);
}

function normalizeUndeclared(message: { subtype?: unknown; error?: unknown; content?: unknown; level?: unknown }): ViewItem[] {
  if (typeof message.subtype !== 'string') return unknown(message);
  if (UNDECLARED_SILENT.has(message.subtype)) return silent(`undeclared:${message.subtype}`);
  // Mod pushes (`ui_panes`, `ui_invalidate`, `ui_status`, …): drawn beside the
  // transcript by mod-surface.js, never in it. The protocol is internal to the
  // CLI, so no release will declare them.
  if (message.subtype.startsWith('ui_')) return silent(`mod:${message.subtype}`);

  // `system:error` is how the session says it could not start or could not go
  // on — a CLI binary that will not launch, a worker that died. It is not in
  // the shipped types either, and as an "unknown message" card it was the one
  // thing in the transcript that mattered most, rendered as the thing that
  // looks most like a glitch.
  if (message.subtype === 'error' && typeof message.error === 'string' && message.error.trim()) {
    return notice('error', message.error.trim());
  }

  if (Object.hasOwn(UNDECLARED_NOTICES, message.subtype)) return notice('warn', UNDECLARED_NOTICES[message.subtype]);
  // One that brings its own sentence — `model_fallback` and its like — has
  // said what it is.
  if (typeof message.content === 'string' && message.content.trim()) {
    return notice(message.level === 'error' ? 'error' : message.level === 'warning' ? 'warn' : 'info', message.content.trim());
  }

  return unknown(message);
}

/** Why a request is tried again, in words. */
const RETRY_REASONS: Record<string, string> = {
  overloaded: 'the API is overloaded',
  rate_limit: 'too many requests',
  server_error: 'the API failed',
  authentication_failed: 'signing in failed',
};

const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

type SystemMessage = Extract<SDKMessage, { type: 'system' }>;

function normalizeSystem(message: SystemMessage): ViewItem[] {
  switch (message.subtype) {
    // Session context, already shown in the header and the status pill.
    case 'init':
    case 'status':
    case 'session_state_changed':
      return silent(message.subtype);

    // Status machinery the sidebar renders, not the transcript.
    case 'hook_started':
    case 'hook_progress':
    case 'hook_response':
    case 'task_started':
    case 'task_updated':
    case 'task_progress':
    case 'background_tasks_changed':
    case 'thinking_tokens':
    case 'commands_changed':
    case 'files_persisted':
    case 'worker_shutting_down':
    case 'control_request_progress':
      return silent(message.subtype);

    case 'task_notification':
      return [{ kind: 'task_end', message }];

    // The summary that follows is drawn with what this says — see noteCompact.
    case 'compact_boundary':
      return silent('compact_boundary');

    case 'api_retry': {
      const resets = message.usage_limit?.resets_at;
      if (resets) return notice('warn', `Usage limit reached — going on at ${clock(resets * 1000)}`);
      const why = message.no_response ? 'no answer' : RETRY_REASONS[message.error] || (message.error_status ? `error ${message.error_status}` : '');
      return notice('warn', `Retrying the API request — attempt ${message.attempt} of ${message.max_retries}`
        + ` in ${Math.max(1, Math.round(message.retry_delay_ms / 1000))} s${why ? `: ${why}` : ''}`);
    }

    case 'model_refusal_fallback':
      return notice('warn', 'The model declined; continued on the fallback model');

    case 'model_refusal_no_fallback':
      return notice('error', 'The model declined and no fallback was configured');

    case 'permission_denied':
      return notice('warn', [`Denied: ${message.tool_name || 'a tool call'}`, message.decision_reason || message.message]
        .filter(Boolean).join(' — '));

    case 'mirror_error':
      return notice('error', 'Transcript mirror failed');

    case 'elicitation_complete':
      return silent('elicitation_complete');

    case 'memory_recall': {
      // A 'select' entry has an on-disk path and no body — the renderer is
      // meant to lazy-load it, which here means the path is a chip you click.
      // 'synthesize' and organization entries carry theirs, having no file.
      const memories = (message.memories || [])
        .filter(m => m && typeof m.path === 'string')
        .map(m => ({ path: m.path, scope: String(m.scope || ''), content: String(m.content || '') }));
      return memories.length
        ? [{ kind: 'memory', mode: message.mode, memories }]
        : silent('memory_recall');
    }

    case 'session_writes_lost':
      return notice('error', message.lost.includes('transcript')
        ? 'The disk is full: part of this conversation was not saved'
        : 'The disk is full: changes to the Claude settings were not saved');

    case 'plugin_install':
      if (message.status === 'failed') return notice('error', `Plugin ${message.name || ''} did not install: ${message.error || 'unknown error'}`);
      return message.status === 'installed' ? notice('info', `Plugin ${message.name || ''} installed`) : silent('plugin_install');

    case 'local_command_output':
      return message.content.trim()
        ? [{ kind: 'command_output', text: message.content.trim(), isError: false }]
        : silent('local_command_output');

    case 'informational':
      return typeof message.content === 'string' && message.content.trim()
        ? notice('info', message.content)
        : silent('informational');

    case 'notification':
      // `priority` is the CLI's own ranking; anything it calls immediate is
      // the kind of thing the user is being asked to look at.
      return message.text.trim()
        ? notice(message.priority === 'immediate' ? 'warn' : 'info', message.text)
        : silent('notification');

    default: {
      // Compile time: a new system subtype upstream lands here and fails
      // `npm run typecheck`, naming the member that has no decision yet.
      const _exhaustive: never = message;
      void _exhaustive;
      // Run time: the CLI emits subtypes the shipped types do not declare, so
      // this must still produce something.
      return normalizeUndeclared(message);
    }
  }
}

// ── Stream events ─────────────────────────────────────────────────
//
// One Anthropic Messages API streaming frame. Read structurally rather than
// through the beta union: the interesting part is two fields deep in a shape
// that changes shape per event, the union has a dozen members this view has no
// opinion about, and narrowing all of them to reach `delta.text` buys nothing.
// Anything not recognised is still reported as a delta with no text, which is
// what keeps the "working" indicator alive during a long thinking block.

type StreamFrame = {
  type?: string;
  delta?: { type?: string; text?: string; thinking?: string };
  message?: { usage?: Record<string, unknown> };
  usage?: Record<string, unknown>;
};

function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

/**
 * What the turn has cost so far, if this frame says.
 *
 * `message_start` carries the prompt the request went out with — cached reads
 * included, because they were still read — and `message_delta` carries the
 * answer as it is written. The working row adds them up so a turn can be priced
 * while it is still running rather than only in the receipt at the end.
 */
function usageOf(frame: StreamFrame | undefined): ViewItem | null {
  const phase = frame?.type === 'message_start' ? 'start'
    : frame?.type === 'message_delta' ? 'delta'
      : null;
  if (!phase) return null;
  const usage = phase === 'start' ? frame?.message?.usage : frame?.usage;
  if (!usage) return null;
  return {
    kind: 'usage',
    phase,
    // Split, because they mean different things to a reader: fresh material the
    // model had to read, versus prompt it re-read from cache. On a turn with
    // many tool round trips the cached figure is nearly the whole prompt, every
    // time — adding the two together produced a headline in the millions that
    // grew with the number of round trips rather than with the work.
    inputTokens: num(usage.input_tokens) + num(usage.cache_creation_input_tokens),
    cachedTokens: num(usage.cache_read_input_tokens),
    outputTokens: num(usage.output_tokens),
  };
}

function normalizeStreamEvent(event: unknown): ViewItem[] {
  const frame = event as StreamFrame | undefined;
  if (frame?.type === 'content_block_delta') {
    const delta = frame.delta;
    if (delta?.type === 'text_delta' && typeof delta.text === 'string') {
      return [{ kind: 'delta', target: 'text', text: delta.text }];
    }
    if (delta?.type === 'thinking_delta' && typeof delta.thinking === 'string') {
      return [{ kind: 'delta', target: 'thinking', text: delta.thinking }];
    }
  }
  // The delta is kept either way: it is what says the turn is still alive.
  const usage = usageOf(frame);
  const alive: ViewItem = { kind: 'delta', target: 'other', text: '' };
  return usage ? [usage, alive] : [alive];
}

// ── Messages ──────────────────────────────────────────────────────

/**
 * The model id the CLI stamps on assistant messages it wrote itself.
 *
 * A local slash command's output is delivered as an assistant message — there
 * is no `local_command_output` on this path and no `<local-command-stdout>`
 * envelope, both of which are transcript-only. This id is the only thing
 * separating "the CLI printed this" from "Claude said this", and without it
 * `/usage` rendered as Claude reciting your usage. The SDK's own types name it:
 * see the `/context` note on SDKAssistantMessage.
 */
const SYNTHETIC_MODEL = '<synthetic>';

/** Ends the user brought about, or that are no failure: nothing to explain. */
const QUIET_ENDS = new Set(['aborted_streaming', 'aborted_tools', 'background_requested']);

const FAILED_TURNS: Record<string, string> = {
  error_max_turns: 'the limit on steps in one turn was reached',
  error_max_budget_usd: 'the spending limit was reached',
  error_max_structured_output_retries: 'the answer never matched the format asked for',
};

/**
 * Why a turn ended without finishing, or nothing. A failure the CLI has put in
 * words as an answer comes as a `success`, so it is not said twice here.
 */
function failedTurn(message: Extract<SDKMessage, { type: 'result' }>): ViewItem[] {
  if (message.subtype === 'success' || QUIET_ENDS.has(message.terminal_reason || '')) return [];
  // `[ede_diagnostic] …` is the CLI's note to its own developers.
  const told = (message.errors || []).filter(e => typeof e === 'string' && e.trim() && !e.startsWith('[ede_diagnostic]'));
  // An older CLI gives a stopped turn no reason, and the note alone.
  if (!told.length && !message.terminal_reason && message.errors?.length) return [];
  const why = FAILED_TURNS[message.subtype] || told.join('; ') || (message.terminal_reason || '').replace(/_/g, ' ');
  return notice('error', `The turn ended early${why ? `: ${why}` : ''}`);
}

export function normalize(message: SDKMessage): ViewItem[] {
  // A sub-agent's own conversation, its instructions included: they would read
  // as the user's. It is drawn under its call (paintTasks) and in Background
  // tasks, and the transcript on disk keeps it apart too.
  if ('parent_tool_use_id' in message && message.parent_tool_use_id) return silent('subagent');

  switch (message.type) {
    case 'assistant': {
      const items = normalizeBlocks(message.message?.content, 'assistant');
      if (message.message?.model !== SYNTHETIC_MODEL) return items;
      // Only the prose is re-labelled; anything else the CLI attaches stays
      // whatever it is.
      return items.map(item => (item.kind === 'text'
        ? { kind: 'command_output', text: item.text.trim(), isError: false }
        : item));
    }

    case 'user':
      // Said by nobody: the CLI talking to the model.
      return normalizeBlocks(message.message?.content, 'user')
        .map(item => (item.kind === 'text' && message.isSynthetic ? { ...item, injected: true } : item));

    case 'system':
      return normalizeSystem(message);

    // Token deltas — the answer as it is being written. The view appends these
    // to a paragraph already on screen rather than adding a transcript item;
    // the finished `assistant` message arrives afterwards and replaces it.
    case 'stream_event':
      return normalizeStreamEvent(message.event);

    case 'result':
      return [{
        kind: 'turn_end',
        ok: message.subtype === 'success',
        text: 'result' in message && typeof (message as { result?: unknown }).result === 'string'
          ? (message as { result: string }).result
          : '',
      }, ...failedTurn(message)];

    case 'rate_limit_event':
      return silent('rate_limit_event');

    case 'tool_progress':
    case 'tool_use_summary':
    case 'auth_status':
    case 'prompt_suggestion':
      return silent(message.type);

    case 'conversation_reset':
      return notice('info', 'Conversation reset');

    default: {
      const _exhaustive: never = message;
      void _exhaustive;
      const { type } = message as { type?: unknown };
      if (type === 'active_goal') return normalizeGoal(message as { value?: unknown });
      if (typeof type === 'string' && UNDECLARED_SILENT_TYPES.has(type)) return silent(`undeclared:${type}`);
      return unknown(message);
    }
  }
}

/**
 * The same for anything that is not a typed SDKMessage — a raw `.jsonl` entry
 * read back from a transcript, or a message from a CLI newer than these types.
 * Nothing is trusted here; everything unrecognised becomes a visible card.
 */
export function normalizeUntyped(message: unknown): ViewItem[] {
  if (!message || typeof message !== 'object') return unknown(message);
  const m = message as { type?: unknown; message?: { content?: unknown } };
  if (typeof m.type !== 'string') return unknown(message);
  return normalize(message as SDKMessage);
}
