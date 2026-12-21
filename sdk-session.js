// sdk-session.js — sessions driven by the Claude Agent SDK instead of a PTY.
//
// The PTY path spawns `claude` in a terminal and reads back a byte stream that
// has already been rendered for a human: colours, cursor moves, a redrawn box.
// Everything WootonPad wants from it — which tool is running, whether the
// turn is over, what the assistant actually said — has to be inferred from
// that rendering, which is why session-status.js exists at all.
//
// The SDK hands over the same conversation as structured messages. Same CLI,
// same account, same `.jsonl` on disk; only the transport differs. A session
// started here is indistinguishable from a PTY one everywhere it matters:
// `sessionId` pins the UUID the CLI would otherwise invent, so the transcript
// lands in the folder the cache already watches.
//
// This module owns the transport and nothing else. It does not know what a
// message looks like on screen — it forwards them — and it does not decide
// what a session's status is; it reports `session_state_changed`, which the
// CLI calls the authoritative turn-over signal, to whoever is listening.

const { randomUUID } = require('crypto');
const { HOOK_EVENTS } = require('./hook-settings');
const { stripInheritedClaudeEnv } = require('./claude-env');
const { foldTask } = require('./session-tasks');
const { subagentMcpContext } = require('./subagent-mcp');

// The SDK ships as ESM and main.js is CommonJS, so the import is dynamic and
// deferred: a user who never opens an SDK session never pays for loading it.
let _sdk = null;
async function sdk() {
  // A stand-in for tests, which cannot start a real CLI.
  if (deps.loadSdk) return deps.loadSdk();
  if (!_sdk) _sdk = await import('@anthropic-ai/claude-agent-sdk');
  return _sdk;
}

// Injected by main.js — see CLAUDE.md on modules that cannot reach
// activeConfigDir() for themselves.
let deps = {
  log: null,
  /** () => string — absolute path to the user's own `claude`. */
  resolveClaudeBinary: () => 'claude',
  /** () => string — PATH the CLI's own child processes need. */
  claudeChildPath: () => process.env.PATH || '',
  /** () => Promise<{ query }> — replaces the SDK import; tests only. */
  loadSdk: null,
};

function configure(next) {
  deps = { ...deps, ...next };
}

const log = {
  info: (m) => deps.log?.info(m),
  warn: (m) => deps.log?.warn(m),
  error: (m) => deps.log?.error(m),
  debug: (m) => deps.log?.debug(m),
};

/**
 * `request_user_dialog` kinds this app can actually draw — see the comment at
 * the call site. Adding a name here without a matching branch in
 * RequestDialog.vue is worse than leaving it out: the CLI would start parking
 * dialogs on a screen that cannot answer them.
 */
const DIALOG_KINDS = ['refusal_fallback_prompt'];

/** @type {Map<string, object>} sessionId → entry */
const sessions = new Map();

// ── Streaming input ───────────────────────────────────────────────

/**
 * An async iterable the caller can push into. `query()` takes the conversation
 * as an iterable of user messages and consumes it for as long as the session
 * lives, so the queue has to outlive any single turn — one push per prompt,
 * many prompts per session.
 *
 * Type-ahead works: a prompt pushed while a turn is still running gets a turn
 * of its own once that one finishes, which is what typing ahead into the
 * terminal does. Measured both with and without the `priority` field on
 * SDKUserMessage; neither was needed for the ordinary case.
 */
function createInputQueue() {
  const pending = [];
  const waiting = [];
  let closed = false;

  return {
    push(message) {
      if (closed) return false;
      const next = waiting.shift();
      if (next) next({ value: message, done: false });
      else pending.push(message);
      return true;
    },
    close() {
      if (closed) return;
      closed = true;
      // Release anyone parked on the next message so the generator can finish.
      while (waiting.length) waiting.shift()({ value: undefined, done: true });
    },
    get closed() { return closed; },
    [Symbol.asyncIterator]() {
      return {
        next() {
          if (pending.length) return Promise.resolve({ value: pending.shift(), done: false });
          if (closed) return Promise.resolve({ value: undefined, done: true });
          return new Promise(resolve => waiting.push(resolve));
        },
        return() {
          closed = true;
          return Promise.resolve({ value: undefined, done: true });
        },
      };
    },
  };
}

/**
 * Wrap a prompt as the SDKUserMessage shape the SDK expects.
 *
 * `content` is a MessageParam's content: a plain string, or the Messages API
 * block array a prompt with an attachment needs — `image` blocks and then the
 * text. Both are forwarded verbatim; the CLI writes whichever arrives into the
 * transcript, which is why a pasted screenshot reads back out of the `.jsonl`
 * the same way one pasted into the CLI's own composer does.
 */
function userMessage(content) {
  return {
    type: 'user',
    message: { role: 'user', content },
    parent_tool_use_id: null,
    session_id: '',
  };
}

/** Is this something the CLI can be asked to answer? */
function isPromptContent(content) {
  if (typeof content === 'string') return content.length > 0;
  // An array is content blocks. Every one must at least name its type — an
  // entry the API cannot read fails the whole turn, not just the block.
  return Array.isArray(content)
    && content.length > 0
    && content.every(block => block && typeof block === 'object' && typeof block.type === 'string');
}

// ── Lifecycle ─────────────────────────────────────────────────────

/**
 * Start an SDK-backed session.
 *
 * @param {string} sessionId          UUID WootonPad already allocated
 * @param {object} opts
 * @param {string} opts.projectPath   cwd for the session
 * @param {boolean} [opts.isNew]      false means resume `sessionId`
 * @param {string} [opts.forkFrom]    resume this id and fork into `sessionId`
 * @param {string} [opts.permissionMode]
 * @param {string} [opts.model]
 * @param {string} [opts.fallbackModel]  for when the model is overloaded
 * @param {boolean} [opts.promptSuggestions]
 * @param {string[]} [opts.additionalDirectories]  extra working roots
 * @param {Record<string,object>|(() => Promise<Record<string,object>>)} [opts.mcpServers]
 * @param {(sessionId: string) => string} [opts.promptContext]
 *   something for the model to know along with the prompt just sent, or ''
 * @param {object|string} [opts.systemPrompt]
 * @param {string[]} [opts.allowedTools]
 * @param {string[]} [opts.disallowedTools]
 * @param {object} [opts.settings]    flag-layer settings for this session only
 * @param {(sessionId: string, input: object) => ({ decision: 'allow'|'deny', reason?: string }|null)} [opts.preToolUse]
 *   a verdict on a tool call before the CLI's own permission rules — the only
 *   gate that also sees tools the CLI would never ask about, like Read
 * @param {Record<string,string>} [opts.env]
 * @param {(sessionId: string, message: object) => void} opts.onMessage
 * @param {(sessionId: string, tasks: object[]) => void} [opts.onTasks]  what is
 *   running now, each time that changes — session-tasks.js
 * @param {(sessionId: string, state: string) => void} [opts.onState]
 * @param {(sessionId: string, realId: string) => void} [opts.onSessionId]
 * @param {(toolName: string, input: object, ctx: object, liveSessionId: string) => Promise<object>} [opts.canUseTool]
 * @returns {Promise<{ ok: boolean, error?: string }>}
 */
async function startSdkSession(sessionId, opts) {
  if (sessions.has(sessionId)) return { ok: false, error: 'Session already running' };

  const inputs = createInputQueue();
  const abort = new AbortController();

  // Registered before the first await. Loading the SDK and starting the CLI
  // takes a moment, and a prompt sent in that window has to queue rather than
  // be rejected for a session the caller has already been told to start.
  const entry = {
    sessionId,
    realSessionId: sessionId,
    projectPath: opts.projectPath,
    tasks: new Map(),
    // The last turn's suggestion, for a view opened after it arrived.
    suggestion: '',
    inputs,
    // Ids of the prompts sent from here, to know their echoes by.
    sent: new Set(),
    // Those still waiting for their turn: uuid → content.
    queued: new Map(),
    // What each `/clear` still to come asked the next conversation to be called.
    clearNames: [],
    abort,
    exited: false,
    startedAt: Date.now(),
  };
  sessions.set(sessionId, entry);

  let query;
  try {
    ({ query } = await sdk());
  } catch (err) {
    sessions.delete(sessionId);
    return { ok: false, error: `Could not load the Agent SDK: ${err.message}` };
  }
  let mcpServers = opts.mcpServers;
  if (typeof mcpServers === 'function') {
    // Extra tools are no reason for a session not to start.
    mcpServers = await mcpServers().catch((err) => { log.error(`[sdk] MCP servers: ${err.message}`); });
  }
  if (entry.exited) return { ok: false, error: 'Session stopped before it started' };

  const options = {
    cwd: opts.projectPath,
    abortController: abort,
    // The user's own CLI, not the 200MB copy the SDK would otherwise bundle:
    // same version, same account resolution, same `.jsonl` layout as every
    // PTY session WootonPad has already indexed.
    pathToClaudeCodeExecutable: deps.resolveClaudeBinary(),
    // Partial messages are what makes the answer appear as it is written
    // rather than in one lump when the turn ends.
    includePartialMessages: true,
    // Stop ends the turn and leaves what runs behind it, which has a stop of its
    // own — see stopSdkTask.
    perTaskStopAffordance: true,
    // Copies of files before they are edited, for rewindSdkFiles.
    enableFileCheckpointing: true,
    // What the user may want to say next, after a turn — see `prompt_suggestion`.
    promptSuggestions: opts.promptSuggestions === true,
    // A prompt sent from a phone over Remote Control is only reported with
    // this on; without it the chat shows an answer to nothing. It also echoes
    // the prompts sent from here, which isOwnEcho takes back out.
    //
    // Without `thinking-display` a session run this way gets its thinking
    // blocks empty. The flag rather than the `thinking` option, which would also
    // turn thinking on for someone who has it off; the `showThinkingSummaries`
    // setting is not read here.
    extraArgs: { 'replay-user-messages': null, 'thinking-display': 'summarized' },
    // What a sub-agent is doing, in a line, about every 30 s — see foldTask.
    agentProgressSummaries: true,
    // The CLI runs as a child process; without this its stderr goes nowhere
    // and a session that fails to start is indistinguishable from one that is
    // simply quiet.
    stderr: (data) => {
      const line = String(data).trim();
      if (line) log.debug(`[sdk] session=${sessionId} stderr: ${line.slice(0, 500)}`);
      opts.onStderr?.(sessionId, String(data));
    },
    // Not `process.env` wholesale: a parent Claude Code session's variables
    // describe a different conversation, and the CLI believes them — see
    // claude-env.js. The one that was actually noticed turns off the Haiku
    // titling the CLI does on the first turn, so every session started this
    // way stayed unnamed.
    env: {
      ...stripInheritedClaudeEnv(process.env),
      // The CLI gives a non-interactive session no task tools (TaskCreate,
      // TaskUpdate) unless asked — and they are what the chat's pinned plan
      // is drawn from. See session-plan.js.
      CLAUDE_CODE_ENABLE_TODO_TOOLS: '1',
      // Asked for by name, or the CLI goes quiet once the plan's limit is
      // near, and gives one in ten after twenty in a row nobody took.
      ...(opts.promptSuggestions === true ? { CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION: '1' } : {}),
      ...(opts.env || {}),
      PATH: deps.claudeChildPath(),
    },
  };

  if (opts.forkFrom) {
    // Fork keeps the parent transcript intact and starts a new one; naming the
    // child id here is what lets session-transitions.js stay out of it.
    options.resume = opts.forkFrom;
    options.forkSession = true;
    options.sessionId = sessionId;
  } else if (opts.isNew) {
    options.sessionId = sessionId;
  } else {
    options.resume = sessionId;
  }

  // A group session's cwd is the group's own folder, which holds nothing but
  // its instructions — the projects it spans are mounted here. Without them the
  // session can read its CLAUDE.md and nothing it names. See session-groups.js.
  if (opts.additionalDirectories?.length) {
    options.additionalDirectories = [...opts.additionalDirectories];
  }
  // In-process MCP servers. The manager chat's toolset arrives this way rather
  // than as a spawned server: it calls straight into this process, so there is
  // no socket, no second copy of the session cache and no lifetime to manage.
  // The SDK refuses to start with the two the same.
  if (opts.fallbackModel && opts.fallbackModel !== opts.model) options.fallbackModel = opts.fallbackModel;
  if (mcpServers) options.mcpServers = mcpServers;
  // `systemPrompt` replaces the CLI's own preset unless it says otherwise —
  // callers pass the `{ type: 'preset', append }` shape when they mean to add.
  if (opts.systemPrompt) options.systemPrompt = opts.systemPrompt;
  if (opts.allowedTools?.length) options.allowedTools = [...opts.allowedTools];
  if (opts.disallowedTools?.length) options.disallowedTools = [...opts.disallowedTools];
  // Settings for this session alone, on top of the account's files — the
  // manager chat pins where its auto-memory lives this way.
  if (opts.settings) options.settings = opts.settings;

  if (opts.permissionMode) {
    options.permissionMode = opts.permissionMode;
    // The SDK refuses `bypassPermissions` unless the host says it meant it —
    // and the only way to get here on that mode is the setting that says so.
    if (opts.permissionMode === 'bypassPermissions') options.allowDangerouslySkipPermissions = true;
  }
  if (opts.model) options.model = opts.model;
  // Effort has no query() option — it lives in the session-scoped flag layer,
  // which only takes a control request, and a control request needs a session
  // that is already answering. Parked here and applied on the first init.
  entry.pendingEffort = opts.effort || null;
  // The live id rides along as a fourth argument. A session can be re-keyed
  // after it starts (onSessionId below), and the caller's closure would still
  // hold the id it was started with — a permission request raised under that
  // id reaches a renderer that is now listening for the new one, and the turn
  // hangs on a question nobody is shown.
  if (opts.canUseTool) {
    options.canUseTool = (toolName, input, ctx) => opts.canUseTool(toolName, input, ctx, entry.realSessionId);
  }

  // The second way a session can stop and wait for a person: an MCP server
  // asking for input directly rather than through a tool call. Without this
  // the SDK declines every one of them automatically, which looks from the
  // outside like a server that silently refuses to connect.
  if (opts.onElicitation) {
    options.onElicitation = (request) => opts.onElicitation(entry.realSessionId, request);
  }

  // The third way, and the one that fails closed: the CLI only emits a dialog
  // kind that the host has declared it can draw. Declare nothing and the flow
  // behind it degrades silently — a refusal ends the turn with the classic
  // error instead of offering to retry on the fallback model.
  //
  // So the list is exactly what RequestDialog renders, no more. A kind that
  // turns up anyway is answered `cancelled`, which is what the SDK requires of
  // a host that does not recognise one: the CLI then applies that dialog's own
  // default rather than waiting out its park deadline.
  if (opts.onUserDialog && DIALOG_KINDS.length) {
    options.supportedDialogKinds = [...DIALOG_KINDS];
    options.onUserDialog = (request) => (DIALOG_KINDS.includes(request?.dialogKind)
      ? opts.onUserDialog(entry.realSessionId, request)
      : Promise.resolve({ behavior: 'cancelled' }));
  }

  // Lifecycle hooks, in process. The PTY path has to reach these through a
  // local HTTP server and a generated settings file (hook-server.js) because
  // there is no other way to talk to a CLI running in a terminal. Here they
  // are plain callbacks: same payloads, same event names, same state machine
  // on the other end — minus the socket, the token and the temp file.
  if (opts.onHook || opts.preToolUse) {
    options.hooks = {};
    const events = opts.onHook ? HOOK_EVENTS : ['PreToolUse'];
    for (const event of events) {
      options.hooks[event] = [{
        hooks: [async (input) => {
          if (opts.onHook) {
            try { opts.onHook(entry.realSessionId, input); }
            catch (err) { log.error(`[sdk] hook ${event} handler threw: ${err.message}`); }
          }
          // The one hook that decides as well as watches. PreToolUse runs for
          // every call, including those no permission prompt would ever stop
          // — Read is never asked about — so a path rule has to live here.
          if (event === 'PreToolUse' && opts.preToolUse) {
            let verdict = null;
            try { verdict = opts.preToolUse(entry.realSessionId, input); }
            catch (err) { verdict = { decision: 'deny', reason: `Tool check failed: ${err.message}` }; }
            if (verdict?.decision) {
              return {
                hookSpecificOutput: {
                  hookEventName: 'PreToolUse',
                  permissionDecision: verdict.decision,
                  permissionDecisionReason: verdict.reason || '',
                },
              };
            }
          }
          if (event === 'UserPromptSubmit' && opts.promptContext) {
            let context = '';
            try { context = opts.promptContext(entry.realSessionId); }
            catch (err) { log.error(`[sdk] prompt context: ${err.message}`); }
            if (context) return { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: context } };
          }
          if (event === 'SubagentStart' && entry.query?.mcpServerStatus) {
            let context = '';
            try {
              context = await subagentMcpContext({
                agentType: input.agent_type,
                startedAt: entry.startedAt,
                status: () => entry.query.mcpServerStatus(),
                stopped: () => entry.exited,
              });
            } catch (err) { log.error(`[sdk] sub-agent MCP servers: ${err.message}`); }
            if (context) return { hookSpecificOutput: { hookEventName: 'SubagentStart', additionalContext: context } };
          }
          return {};   // no decision — observe only
        }],
      }];
    }
  }

  let q;
  try {
    q = query({ prompt: inputs, options });
  } catch (err) {
    sessions.delete(sessionId);
    return { ok: false, error: err.message };
  }
  entry.query = q;
  attachModSurface(entry);

  // Drained in the background: query() is an async generator that runs for the
  // life of the session, so awaiting it here would never return.
  (async () => {
    try {
      for await (const message of q) {
        if (entry.exited) break;
        route(entry, message, opts);
      }
    } catch (err) {
      if (!entry.exited) {
        log.error(`[sdk] session=${sessionId} stream failed: ${err.message}`);
        opts.onMessage?.(entry.realSessionId, {
          type: 'system', subtype: 'error', error: err.message, session_id: entry.realSessionId,
        });
      }
    } finally {
      entry.exited = true;
      forget(entry);
      if (entry.tasks.size) { entry.tasks.clear(); opts.onTasks?.(entry.realSessionId, []); }
      opts.onState?.(entry.realSessionId, 'exited');
      log.info(`[sdk] session=${entry.realSessionId} ended`);
    }
  })();

  log.info(`[sdk] session=${sessionId} started cwd=${opts.projectPath} mode=${opts.forkFrom ? 'fork' : opts.isNew ? 'new' : 'resume'}`);
  return { ok: true };
}

/**
 * Everything the stream produces goes to the renderer; two message types are
 * also acted on here.
 */
function route(entry, message, opts) {
  // `system/init` arrives at the head of every turn and carries the id the CLI
  // actually used. It should equal the one we asked for, but a fork or an
  // older CLI can disagree, and the transcript on disk follows the CLI.
  // The first sign the session is answering control requests, which is when a
  // parked effort level can finally be set.
  if (message.type === 'system' && message.subtype === 'init' && entry.pendingEffort) {
    const level = entry.pendingEffort;
    entry.pendingEffort = null;
    entry.query?.applyFlagSettings({ effortLevel: level })
      .then(() => log.info(`[sdk] session=${entry.realSessionId} effort=${level}`))
      .catch(err => log.warn(`[sdk] session=${entry.realSessionId} effort=${level} refused: ${err.message}`));
  }

  // `/clear` ends the conversation, not the process: the next `init` carries a
  // new id and the old transcript is closed. That id is the one to follow —
  // `new_conversation_id` here is a different one.
  if (message.type === 'conversation_reset') {
    entry.cleared = message.trigger === 'clear';
    if (entry.cleared) entry.nextName = entry.clearNames.shift() || '';
  }

  if (message.type === 'system' && message.subtype === 'init' && message.session_id) {
    if (message.session_id !== entry.realSessionId) {
      const previous = entry.realSessionId;
      const cleared = !!entry.cleared;
      entry.realSessionId = message.session_id;
      // The cleared conversation can be opened again while this process goes on
      // with the next one, so its id must stop leading here.
      if (cleared) {
        forget(entry);
        sessions.set(message.session_id, entry);
      }
      log.info(`[sdk] session=${previous} ${cleared ? 'cleared, now' : 're-keyed to'} ${message.session_id}`);
      opts.onSessionId?.(previous, message.session_id, { cleared, name: cleared ? entry.nextName : '' });
    }
    entry.cleared = false;
  }

  // Status, when the caller has not wired lifecycle hooks. With `onHook` the
  // session reports the same events a PTY session reports over HTTP, which is
  // richer than anything derivable here — it names the running tool and knows
  // when a permission prompt is up — so this path stays out of the way.
  //
  // Without it: `session_state_changed` is documented as the authoritative
  // turn-over signal and speaks the same three states, so it wins when it
  // appears, but it was not observed in this mode at all. `system/init` opens
  // every turn and `result` closes it; both were seen on every turn.
  if (!opts.onHook) {
    if (message.type === 'system' && message.subtype === 'session_state_changed') {
      entry.sawStateMessages = true;
      opts.onState?.(entry.realSessionId, message.state);
    } else if (!entry.sawStateMessages) {
      if (message.type === 'system' && message.subtype === 'init') {
        opts.onState?.(entry.realSessionId, 'running');
      } else if (message.type === 'result') {
        opts.onState?.(entry.realSessionId, 'idle');
      }
    }
  }

  if (message.type === 'system' && message.subtype === 'init') entry.capabilities = message.capabilities || [];

  if (message.type === 'system' && message.subtype === 'bridge_state') noteRemoteState(entry, message);

  // Out of the queue: the CLI says so, or echoes the prompt as it begins.
  if (message.type === 'command_lifecycle' && message.state !== 'queued') entry.queued.delete(message.command_uuid);
  if (message.type === 'user' && message.isReplay) entry.queued.delete(message.uuid);

  if (message.type === 'prompt_suggestion') entry.suggestion = String(message.suggestion || '').trim();
  else if (message.type === 'system' && message.subtype === 'init') entry.suggestion = '';

  if (foldTask(entry.tasks, message)) opts.onTasks?.(entry.realSessionId, [...entry.tasks.values()]);

  if (isOwnEcho(entry, message)) return;
  opts.onMessage?.(entry.realSessionId, message);
}

/**
 * `/clear NAME`, or one of its other names. The CLI would title the conversation
 * being left; here the name is for the one that begins, so the CLI is sent the
 * bare command and the name is kept until the new session has an id.
 *
 * @returns {{ name: string }|null} null for any other prompt
 */
function clearCommand(content) {
  const found = typeof content === 'string' && content.trim().match(/^\/(?:clear|reset|new)(?:\s+([\s\S]+))?$/);
  return found ? { name: (found[1] || '').replace(/\s+/g, ' ').trim() } : null;
}

/**
 * Queue a prompt. Accepted while a turn is running — it lands after it.
 *
 * @param {string} sessionId
 * @param {string | Array<object>} content  text, or Messages API content blocks
 * @param {string} [uuid]  the caller's id for it, to follow it through the queue
 * @returns {{ ok: boolean, gone?: boolean, error?: string }} `gone` when there
 *   is no process, which starting the session again would put right
 */
function sendSdkInput(sessionId, content, uuid = randomUUID()) {
  const entry = find(sessionId);
  if (!entry || entry.exited) return { ok: false, gone: true, error: 'The session is not running' };
  if (!isPromptContent(content)) return { ok: false, error: 'Empty input' };
  entry.sent.add(uuid);
  entry.queued.set(uuid, content);
  const clear = clearCommand(content);
  if (clear) entry.clearNames.push(clear.name);
  entry.inputs.push({ ...userMessage(clear?.name ? '/clear' : content), uuid });
  return { ok: true };
}

/** Prompts accepted and not begun, for a chat opened while they wait. */
function queuedSdkInput(sessionId) {
  return [...(find(sessionId)?.queued || [])].map(([uuid, content]) => ({ uuid, content }));
}

/**
 * Stop the turn that runs and begin this waiting prompt. The SDK has the method
 * and leaves it out of its types. A CLI that does not know it would take it for
 * a plain Stop, so it is asked for only where the session says it can.
 */
async function sendSdkQueuedNow(sessionId, uuid) {
  const entry = find(sessionId);
  // Taken up between the click and here.
  if (entry && !entry.queued.has(uuid)) return { ok: true };
  if (entry && !(entry.capabilities?.includes('interrupt_send_now_v1') && typeof entry.query?.sendQueuedNow === 'function')) {
    return { ok: false, error: 'This version of Claude Code cannot do that. The prompt goes after the current turn' };
  }
  return sdkControl(sessionId, q => q.sendQueuedNow(uuid));
}

/** Stop the current turn without ending the session — the Escape key. */
async function interruptSdkSession(sessionId) {
  const entry = find(sessionId);
  if (!entry || entry.exited) return { ok: false, error: 'No such session' };
  try {
    await entry.query?.interrupt();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/**
 * Session-scoped knobs the composer's control bar drives. Each is a control
 * request, so each needs a live session and a streaming input — which is
 * exactly what this module keeps.
 */
async function sdkControl(sessionId, fn) {
  const entry = find(sessionId);
  if (!entry || entry.exited || !entry.query) return { ok: false, error: 'No such session' };
  try {
    return { ok: true, value: await fn(entry.query) };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/** Commands with their descriptions, for the composer's menu. */
/** What the session has running now — see session-tasks.js. */
const sdkTasks = sessionId => [...(find(sessionId)?.tasks.values() || [])];

/** What may be asked next, from the last turn; empty once another begins. */
const sdkSuggestion = sessionId => find(sessionId)?.suggestion || '';

/** Stop one background task; its end arrives as a `task_notification`. */
const stopSdkTask = (sessionId, taskId) => sdkControl(sessionId, q => q.stopTask(taskId));

/**
 * The end of what a command has printed so far (the CLI gives the last 8 KB).
 * Another method the types leave out.
 */
const sdkTaskOutput = (sessionId, taskId) => sdkControl(sessionId, async (q) => {
  if (typeof q.getTaskOutput !== 'function') throw new Error('This version of the Agent SDK cannot read it');
  const res = await q.getTaskOutput(taskId);
  return { output: String(res?.output || ''), truncated: !!res?.truncated };
});

/** Let the turn go on without waiting for this call, as Ctrl+B does. */
const backgroundSdkTask = (sessionId, toolUseId) => sdkControl(sessionId, q => q.backgroundTasks(toolUseId));

/**
 * Put the files Claude edited back to how they were when a message was sent.
 * What a shell command did to files is not undone: only edits are copied first.
 *
 * @param {boolean} dryRun  only say what would change
 */
const rewindSdkFiles = (sessionId, messageId, dryRun) =>
  sdkControl(sessionId, q => q.rewindFiles(messageId, { dryRun: !!dryRun }));

/** Connect an MCP server again, in a session that is running. */
const reconnectSdkMcp = (sessionId, name) => sdkControl(sessionId, q => q.reconnectMcpServer(name));

const listSdkCommands = (sessionId) => sdkControl(sessionId, q => q.supportedCommands());

/** Available models, for the picker. */
const listSdkModels = (sessionId) => sdkControl(sessionId, q => q.supportedModels());

/** Switch the model for everything after this turn. */
const setSdkModel = (sessionId, model) => sdkControl(sessionId, q => q.setModel(model || undefined));

/**
 * Effort is not a dedicated setter: it rides the session-scoped flag layer,
 * which is also the only place 'max' is accepted.
 */
const setSdkEffort = (sessionId, effortLevel) =>
  sdkControl(sessionId, q => q.applyFlagSettings({ effortLevel }));

/**
 * What the CLI's own /context would show, for the ring in the control bar and
 * the breakdown behind it.
 *
 * 'full' rather than 'summary': the summary is the ring's three numbers, and
 * the rest — which MCP servers, which memory files, which skills are spending
 * the window — is the whole question anyone hovering the ring is asking. It is
 * one local control request per finished turn, not per hover.
 */
const getSdkContextUsage = (sessionId) =>
  sdkControl(sessionId, q => q.getContextUsage({ detail: 'full' }));

// ── Mods (plugin UI) ──────────────────────────────────────────────
//
// A Claude Code mod draws through `ui.render` hooks, and the CLI draws them
// itself in a terminal. Headless — which is what the SDK runs — it draws for
// whoever attaches as a remote surface, over control requests the SDK does not
// type but carries: `ui_attach` puts us on the roster, `ui_render` asks for
// one site's tree, `ui_press`/`ui_input`/`ui_select` run a handler, and the
// CLI pushes `ui_panes`, `ui_invalidate`, `ui_status`, `ui_toast` as system
// messages through the ordinary stream. We attach as `desktop`, the surface
// whose element table (Svg, Input, Select) a page can draw whole.

const MOD_SURFACE = 'desktop';
const MOD_CLIENT_ID = 'wootonpad';

// Everything the renderer may ask for. Not a passthrough: the control channel
// also carries requests that change settings or end the session.
const MOD_REQUESTS = new Set([
  'ui_render', 'ui_press', 'ui_input', 'ui_select',
  'ui_panes', 'ui_pane_show', 'ui_pane_focus', 'ui_close', 'ui_scroll',
]);

/**
 * Join the session's roster of surfaces. Sent as soon as the query exists: a
 * mod opens its pane from `session.start`, and a pane opened while no surface
 * that places panes is attached waits unplaced.
 */
function attachModSurface(entry) {
  const q = entry.query;
  if (typeof q?.request !== 'function') return;
  q.request({ subtype: 'ui_attach', surface: MOD_SURFACE, client_id: MOD_CLIENT_ID })
    .then(() => log.debug(`[sdk] session=${entry.realSessionId} mod surface attached`))
    // A CLI that predates mods answers "Unsupported control request subtype";
    // that is a session with no mods, not a failure.
    .catch(err => log.debug(`[sdk] session=${entry.realSessionId} mod surface refused: ${err.message}`));
}

/**
 * One mod control request from the renderer: surface and client filled in, so
 * the page never names them.
 */
function sdkModRequest(sessionId, body) {
  if (!body || !MOD_REQUESTS.has(body.subtype)) {
    return Promise.resolve({ ok: false, error: `Not a mod request: ${body?.subtype}` });
  }
  return sdkControl(sessionId, async (q) => {
    const withClient = { ...body, client_id: MOD_CLIENT_ID };
    if (body.subtype !== 'ui_panes') withClient.surface = MOD_SURFACE;
    // A press may carry its site's ui_render body, to be answered with the redraw.
    if (body.render) withClient.render = { ...body.render, surface: MOD_SURFACE, client_id: MOD_CLIENT_ID };
    const res = await q.request(withClient);
    return res?.response ?? res;
  });
}

/** Change the permission mode of a live session. */
// ── Remote Control ────────────────────────────────────────────────
//
// The session shown and steered from claude.ai/code and the Claude app, under
// the account it runs as. The terminal has `/remote-control` for this; the SDK
// has `enableRemoteControl`, which works and is missing from its types and
// docs, so its presence is checked rather than assumed. The link lasts as long
// as this process does. Connection changes arrive as `system/bridge_state`.

const REMOTE_OFF = { state: 'off', url: '', error: '' };

/** States after which the session is no longer reachable from outside. */
const REMOTE_ENDED = new Set(['failed', 'policy_disabled']);

const AGENT_ENVELOPE = /<(agent-message|cross-session-message|teammate-message)\b/;

/**
 * An echoed user message the chat must not draw: one it already drew when it
 * was sent, or one nobody typed (a reminder). A message from another
 * agent is typed by nobody too, and drawn: see src/vue/agent-message.js. (A
 * background task's end is not one of them: it has an event of its own.)
 */
function isOwnEcho(entry, message) {
  if (message.type !== 'user' || !message.isReplay) return false;
  if (entry.sent.has(message.uuid)) return true;
  if (message.origin?.kind === 'peer' && AGENT_ENVELOPE.test(JSON.stringify(message.message?.content ?? ''))) return false;
  if (message.isSynthetic) return true;
  return !!message.origin && message.origin.kind !== 'human';
}

function noteRemoteState(entry, message) {
  // A straggler from a link already turned off.
  if (!entry.remote || entry.remote.state === 'off') return;
  if (REMOTE_ENDED.has(message.state)) {
    entry.remote = { state: 'failed', url: '', error: message.detail || 'Remote Control disconnected.' };
    log.warn(`[sdk] session=${entry.realSessionId} remote control ended: ${entry.remote.error}`);
  } else {
    entry.remote.state = message.state === 'reconnecting' ? 'reconnecting' : 'on';
  }
}

/** @returns {{ state: 'off'|'starting'|'on'|'reconnecting'|'failed', url: string, error: string }} */
function getSdkRemote(sessionId) {
  return find(sessionId)?.remote || REMOTE_OFF;
}

/** Turn it on or off. Resolves to the state it ended up in. */
async function setSdkRemote(sessionId, enabled, name) {
  const entry = find(sessionId);
  if (!entry || entry.exited || !entry.query) return { ...REMOTE_OFF, state: 'failed', error: 'The session is not running.' };
  if (typeof entry.query.enableRemoteControl !== 'function') {
    return { ...REMOTE_OFF, state: 'failed', error: 'This version of the Agent SDK has no Remote Control.' };
  }
  entry.remote = enabled ? { ...REMOTE_OFF, state: 'starting' } : { ...REMOTE_OFF };
  const mine = entry.remote;
  try {
    const res = await entry.query.enableRemoteControl(!!enabled, enabled ? (name || undefined) : undefined);
    // Turned the other way, or failed, while this was being answered.
    if (entry.remote !== mine) return entry.remote;
    if (enabled) Object.assign(mine, { state: 'on', url: res?.session_url || res?.connect_url || '' });
    log.info(`[sdk] session=${entry.realSessionId} remote control ${enabled ? 'on' : 'off'}`);
  } catch (err) {
    log.warn(`[sdk] session=${entry.realSessionId} remote control refused: ${err.message}`);
    if (entry.remote === mine) entry.remote = { ...REMOTE_OFF, state: 'failed', error: err.message };
  }
  return entry.remote;
}

async function setSdkPermissionMode(sessionId, mode) {
  const entry = find(sessionId);
  if (!entry || entry.exited) return { ok: false, error: 'No such session' };
  try {
    await entry.query?.setPermissionMode(mode);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/** End the session. Closing the input is the graceful path; abort is the fallback. */
function stopSdkSession(sessionId) {
  const entry = find(sessionId);
  if (!entry) return { ok: false, error: 'No such session' };
  entry.exited = true;
  try { entry.inputs.close(); } catch {}
  try { entry.abort.abort(); } catch {}
  forget(entry);
  return { ok: true };
}

function stopAllSdkSessions() {
  for (const id of [...sessions.keys()]) stopSdkSession(id);
}

/** Off the list, and not by the id it started under: after a `/clear` that can
 * be another session's. */
function forget(entry) {
  for (const [key, value] of sessions) if (value === entry) sessions.delete(key);
}

/** Sessions are addressable by the id they were started with or their real one. */
function find(sessionId) {
  const direct = sessions.get(sessionId);
  if (direct) return direct;
  for (const entry of sessions.values()) {
    if (entry.realSessionId === sessionId) return entry;
  }
  return null;
}

function isSdkSession(sessionId) {
  return !!find(sessionId);
}

function activeSdkSessions() {
  return [...sessions.values()].map(e => e.realSessionId);
}

/**
 * The project each live SDK session is working in. An SDK session counts as
 * activity in its project exactly as a PTY one does — see project-polling.js.
 * May repeat; the caller de-duplicates.
 */
function activeSdkProjectPaths() {
  return [...sessions.values()].map(e => e.projectPath).filter(Boolean);
}

/** The folder one live session works in, or null. */
function sdkProjectPath(sessionId) {
  return find(sessionId)?.projectPath || null;
}

module.exports = {
  configure,
  startSdkSession,
  listSdkCommands,
  listSdkModels,
  setSdkModel,
  setSdkEffort,
  getSdkContextUsage,
  getSdkRemote,
  setSdkRemote,
  sdkModRequest,
  sendSdkInput,
  queuedSdkInput,
  sendSdkQueuedNow,
  interruptSdkSession,
  sdkTasks,
  sdkSuggestion,
  stopSdkTask,
  sdkTaskOutput,
  backgroundSdkTask,
  rewindSdkFiles,
  reconnectSdkMcp,
  setSdkPermissionMode,
  stopSdkSession,
  stopAllSdkSessions,
  isSdkSession,
  activeSdkSessions,
  activeSdkProjectPaths,
  sdkProjectPath,
  DIALOG_KINDS,
  // exported for tests
  createInputQueue,
  userMessage,
  isPromptContent,
};
