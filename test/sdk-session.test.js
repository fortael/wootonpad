const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createInputQueue, userMessage, isPromptContent, DIALOG_KINDS } = require('../sdk-session');

test('a queued message is delivered to a later reader', async () => {
  const q = createInputQueue();
  q.push('a');
  q.push('b');
  const it = q[Symbol.asyncIterator]();
  assert.deepEqual(await it.next(), { value: 'a', done: false });
  assert.deepEqual(await it.next(), { value: 'b', done: false });
});

// The whole point of the queue: query() asks for the next prompt long before
// the user has typed it, so the read has to park rather than end the stream.
test('a reader waiting on an empty queue is woken by a push', async () => {
  const q = createInputQueue();
  const it = q[Symbol.asyncIterator]();
  const pending = it.next();
  let settled = false;
  pending.then(() => { settled = true; });
  await new Promise(r => setImmediate(r));
  assert.equal(settled, false, 'the read parked instead of ending the stream');
  q.push('typed later');
  assert.deepEqual(await pending, { value: 'typed later', done: false });
});

test('closing ends the stream and wakes a parked reader', async () => {
  const q = createInputQueue();
  const it = q[Symbol.asyncIterator]();
  const pending = it.next();
  q.close();
  assert.deepEqual(await pending, { value: undefined, done: true });
  assert.equal(q.closed, true);
});

test('messages queued before a close are still drained', async () => {
  const q = createInputQueue();
  q.push('first');
  q.close();
  const it = q[Symbol.asyncIterator]();
  assert.deepEqual(await it.next(), { value: 'first', done: false });
  assert.deepEqual(await it.next(), { value: undefined, done: true });
});

test('a closed queue refuses new input', () => {
  const q = createInputQueue();
  q.close();
  assert.equal(q.push('too late'), false);
});

test('the queue is iterable with for-await', async () => {
  const q = createInputQueue();
  q.push('one');
  q.push('two');
  q.close();
  const seen = [];
  for await (const m of q) seen.push(m);
  assert.deepEqual(seen, ['one', 'two']);
});

// supportedDialogKinds is a promise to the CLI, not a preference: declaring a
// kind makes it start parking those dialogs here instead of falling back to
// its no-dialog behaviour. A name on this list with no renderer behind it
// would strand the turn, so the list and the renderer are checked together.
test('every declared dialog kind is one the dialog component renders', () => {
  const source = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'vue', 'components', 'RequestDialog.vue'), 'utf8');
  for (const kind of DIALOG_KINDS) {
    assert.ok(source.includes(kind), `RequestDialog.vue does not mention ${kind}`);
  }
});

test('a prompt is wrapped in the shape the SDK expects', () => {
  const m = userMessage('hello');
  assert.equal(m.type, 'user');
  assert.equal(m.message.role, 'user');
  assert.equal(m.message.content, 'hello');
  assert.equal(m.parent_tool_use_id, null);
});

// A prompt with an attachment is content blocks, not a string — the wrapper
// forwards whichever it is given rather than stringifying one into the other.
test('content blocks survive the wrapper intact', () => {
  const blocks = [
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAA' } },
    { type: 'text', text: 'what is this' },
  ];
  assert.deepEqual(userMessage(blocks).message.content, blocks);
});

test('a prompt the CLI cannot answer is refused before it is queued', () => {
  assert.equal(isPromptContent('hello'), true);
  assert.equal(isPromptContent([{ type: 'text', text: 'hi' }]), true);
  assert.equal(isPromptContent(''), false);
  assert.equal(isPromptContent([]), false);
  assert.equal(isPromptContent(null), false);
  // A block with no `type` fails the whole request, not just itself.
  assert.equal(isPromptContent([{ text: 'no type' }]), false);
  assert.equal(isPromptContent(['just a string']), false);
});

// ── A re-keyed session's permission requests ─────────────────────
//
// The CLI can report a different session id than the one a session was
// started under. A permission request raised after that has to carry the new
// one: the renderer is listening for it, and a request addressed to the old id
// hangs the turn on a dialog nobody is shown.

test('a permission request after a re-key carries the new session id', async () => {
  const sdkSession = require('../sdk-session');
  let options = null;
  let release;
  const parked = new Promise(r => { release = r; });
  sdkSession.configure({
    loadSdk: async () => ({
      query: ({ options: o }) => {
        options = o;
        return (async function* () {
          yield { type: 'system', subtype: 'init', session_id: 'new-id' };
          await parked;
        })();
      },
    }),
  });

  const seen = [];
  const rekeyed = new Promise(resolve => {
    sdkSession.startSdkSession('old-id', {
      projectPath: '/tmp',
      isNew: true,
      onMessage: () => {},
      onSessionId: (from, to) => resolve([from, to]),
      canUseTool: async (tool, input, ctx, liveId) => { seen.push(liveId); return { behavior: 'allow' }; },
    });
  });

  assert.deepEqual(await rekeyed, ['old-id', 'new-id']);
  await options.canUseTool('AskUserQuestion', {}, {});
  assert.deepEqual(seen, ['new-id']);

  sdkSession.stopSdkSession('new-id');
  release();
  sdkSession.configure({ loadSdk: null });
});

// Read never reaches a permission prompt, so a path rule for it can only live
// in the PreToolUse hook — and the hook has to hand the verdict back to the
// CLI in the shape it reads, for every tool, with or without lifecycle hooks.

test('a PreToolUse verdict reaches the CLI as a permission decision', async () => {
  const sdkSession = require('../sdk-session');
  let options = null;
  let release;
  const parked = new Promise(r => { release = r; });
  const started = new Promise(resolve => {
    sdkSession.configure({
      loadSdk: async () => ({
        query: ({ options: o }) => {
          options = o;
          resolve();
          return (async function* () { await parked; })();
        },
      }),
    });
  });

  sdkSession.startSdkSession('guarded', {
    projectPath: '/tmp',
    isNew: true,
    onMessage: () => {},
    settings: { autoMemoryEnabled: true },
    preToolUse: (_id, input) => (input.tool_name === 'Read'
      ? { decision: 'deny', reason: 'not here' }
      : null),
  });
  await started;

  assert.deepEqual(options.settings, { autoMemoryEnabled: true });
  const hook = options.hooks.PreToolUse[0].hooks[0];
  assert.deepEqual(await hook({ hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: '/etc/passwd' } }), {
    hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'not here' },
  });
  assert.deepEqual(await hook({ hook_event_name: 'PreToolUse', tool_name: 'mcp__wooton__list_todos', tool_input: {} }), {});
  assert.equal(options.hooks.PostToolUse, undefined, 'without onHook only PreToolUse is hooked');

  sdkSession.stopSdkSession('guarded');
  release();
  sdkSession.configure({ loadSdk: null });
});

// ── Remote Control ────────────────────────────────────────────────

/** A session on a fake CLI whose stream the test writes. */
async function fakeSession(id, query = {}) {
  const sdkSession = require('../sdk-session');
  const stream = createInputQueue();
  let prompts;
  sdkSession.configure({
    loadSdk: async () => ({
      query: ({ prompt }) => { prompts = prompt[Symbol.asyncIterator](); return Object.assign(stream, query); },
    }),
  });
  const seen = [];
  const moves = [];
  await sdkSession.startSdkSession(id, {
    projectPath: '/tmp', isNew: true, onMessage: (_, m) => seen.push(m), onSessionId: (...move) => moves.push(move),
  });
  return {
    sdkSession,
    seen,
    moves,
    nextPrompt: async () => (await prompts.next()).value,
    emit: async (m) => { stream.push(m); await new Promise(r => setImmediate(r)); },
    end: () => { sdkSession.stopSdkSession(id); stream.close(); sdkSession.configure({ loadSdk: null }); },
  };
}

test('remote control reports its link, its drops and its end', async () => {
  const calls = [];
  const s = await fakeSession('remote-1', {
    enableRemoteControl: async (on, name) => { calls.push([on, name]); return { session_url: 'https://claude.ai/code/session_x' }; },
  });
  const bridge = (state, detail) => s.emit({ type: 'system', subtype: 'bridge_state', state, detail });
  const state = () => s.sdkSession.getSdkRemote('remote-1').state;
  assert.equal(state(), 'off');
  const on = await s.sdkSession.setSdkRemote('remote-1', true, 'My session');
  assert.deepEqual([on.state, on.url], ['on', 'https://claude.ai/code/session_x']);
  await bridge('reconnecting'); assert.equal(state(), 'reconnecting');
  await bridge('connected'); assert.equal(state(), 'on');
  await bridge('failed', 'signed out');
  assert.deepEqual(s.sdkSession.getSdkRemote('remote-1'), { state: 'failed', url: '', error: 'signed out' });
  await s.sdkSession.setSdkRemote('remote-1', false);
  await bridge('connected'); assert.equal(state(), 'off', 'a straggler does not turn it back on');
  assert.deepEqual(calls, [[true, 'My session'], [false, undefined]]);
  s.end();
});

test('a refused remote control says why, and an SDK without it is not called', async () => {
  const s = await fakeSession('remote-2', { enableRemoteControl: async () => { throw new Error('needs a claude.ai login'); } });
  assert.deepEqual(await s.sdkSession.setSdkRemote('remote-2', true), { state: 'failed', url: '', error: 'needs a claude.ai login' });
  s.end();
  const old = await fakeSession('remote-3');
  assert.equal((await old.sdkSession.setSdkRemote('remote-3', true)).state, 'failed');
  old.end();
});

test('a prompt from the phone is shown; a sub-agent too; echoes of our own and of nobody are not', async () => {
  const s = await fakeSession('remote-4');
  s.sdkSession.sendSdkInput('remote-4', 'from here');
  const own = await s.nextPrompt();
  const echo = (extra) => ({ type: 'user', isReplay: true, message: { role: 'user', content: 'x' }, ...extra });
  await s.emit(echo({ uuid: own.uuid }));
  await s.emit(echo({ uuid: 'a', isSynthetic: true }));
  await s.emit(echo({ uuid: 'b', origin: { kind: 'task-notification' } }));
  await s.emit(echo({ uuid: 'phone', origin: { kind: 'human' } }));
  await s.emit(echo({ uuid: 'agent', isSynthetic: true, origin: { kind: 'peer', from: 'a1' }, message: { role: 'user', content: '<agent-message from="a1">\nDone\n</agent-message>' } }));
  assert.deepEqual(s.seen.map(m => m.uuid), ['phone', 'agent']);
  s.end();
});

// ── /clear ────────────────────────────────────────────────────────

test('/clear moves the process to the new id and lets go of the old one', async () => {
  const sdkSession = require('../sdk-session');
  const stream = createInputQueue();
  sdkSession.configure({ loadSdk: async () => ({ query: () => stream }) });
  const moves = [];
  await sdkSession.startSdkSession('before', {
    projectPath: '/tmp', isNew: true, onMessage: () => {},
    onSessionId: (from, to, info) => moves.push([from, to, info.cleared]),
  });
  const emit = async (m) => { stream.push(m); await new Promise(r => setImmediate(r)); };
  await emit({ type: 'system', subtype: 'init', session_id: 'before' });
  await emit({ type: 'conversation_reset', trigger: 'clear', new_conversation_id: 'decoy', session_id: 'before' });
  await emit({ type: 'system', subtype: 'init', session_id: 'after' });

  assert.deepEqual(moves, [['before', 'after', true]]);
  assert.equal(sdkSession.sendSdkInput('after', 'hi').ok, true);
  assert.equal(sdkSession.isSdkSession('before'), false, 'the archived one can be resumed on its own');
  assert.deepEqual(sdkSession.activeSdkSessions(), ['after']);

  sdkSession.stopSdkSession('after');
  stream.close();
  sdkSession.configure({ loadSdk: null });
});

test('/clear NAME names the conversation that begins, not the one that ends', async () => {
  const s = await fakeSession('clear-1');
  s.sdkSession.sendSdkInput('clear-1', '/clear', 'u1');
  s.sdkSession.sendSdkInput('clear-1', ' /clear  DEV-1\n button ', 'u2');
  s.sdkSession.sendSdkInput('clear-1', '/clearly not a command', 'u3');
  assert.equal((await s.nextPrompt()).message.content, '/clear');
  assert.equal((await s.nextPrompt()).message.content, '/clear', 'the CLI would give the name to the old one');
  assert.equal((await s.nextPrompt()).message.content, '/clearly not a command');
  for (const id of ['clear-2', 'clear-3']) {
    await s.emit({ type: 'conversation_reset', trigger: 'clear' });
    await s.emit({ type: 'system', subtype: 'init', session_id: id });
  }
  assert.deepEqual(s.moves.map(([, to, info]) => [to, info.cleared, info.name]), [['clear-2', true, ''], ['clear-3', true, 'DEV-1 button']]);
  s.sdkSession.stopSdkSession('clear-3');
  s.end();
});

test('a prompt is queued until the CLI takes it up, and a stopped session says it is gone', async () => {
  const s = await fakeSession('queue-1');
  const waiting = () => s.sdkSession.queuedSdkInput('queue-1').map(q => q.uuid);
  assert.equal(s.sdkSession.sendSdkInput('queue-1', 'one', 'u1').ok, true);
  assert.equal(s.sdkSession.sendSdkInput('queue-1', 'two', 'u2').ok, true);
  assert.equal((await s.nextPrompt()).uuid, 'u1');
  await s.emit({ type: 'command_lifecycle', command_uuid: 'u1', state: 'queued' });
  assert.deepEqual(waiting(), ['u1', 'u2']);
  await s.emit({ type: 'command_lifecycle', command_uuid: 'u1', state: 'started' });
  assert.deepEqual(waiting(), ['u2']);
  await s.emit({ type: 'user', isReplay: true, uuid: 'u2', message: { role: 'user', content: 'two' } });
  assert.deepEqual(waiting(), []);
  s.end();
  assert.equal(s.sdkSession.sendSdkInput('queue-1', 'three').gone, true);
});

test('a waiting prompt is sent now only by a CLI that can, and only while it waits', async () => {
  const asked = [];
  const s = await fakeSession('now-1', { sendQueuedNow: async (uuid) => { asked.push(uuid); return 'stopped'; } });
  s.sdkSession.sendSdkInput('now-1', 'one', 'u1');
  assert.equal((await s.sdkSession.sendSdkQueuedNow('now-1', 'u1')).ok, false);
  await s.emit({ type: 'system', subtype: 'init', session_id: 'now-1', capabilities: ['interrupt_send_now_v1'] });
  assert.equal((await s.sdkSession.sendSdkQueuedNow('now-1', 'u1')).ok, true);
  await s.emit({ type: 'command_lifecycle', command_uuid: 'u1', state: 'started' });
  assert.equal((await s.sdkSession.sendSdkQueuedNow('now-1', 'u1')).ok, true);
  assert.deepEqual(asked, ['u1'], 'a prompt already begun must not be stopped');
  s.end();
  assert.equal((await s.sdkSession.sendSdkQueuedNow('now-1', 'u1')).ok, false);
});

test("a command's output is read from the session, or the reason it cannot be", async () => {
  const s = await fakeSession('out-1', { getTaskOutput: async () => ({ output: 'line 1', truncated: true, total_bytes: 9000 }) });
  assert.deepEqual(await s.sdkSession.sdkTaskOutput('out-1', 't'), { ok: true, value: { output: 'line 1', truncated: true } });
  s.end();
  const old = await fakeSession('out-2');
  assert.equal((await old.sdkSession.sdkTaskOutput('out-2', 't')).ok, false);
  old.end();
});

test('a suggestion is kept for a view opened later, until the next turn', async () => {
  const s = await fakeSession('suggest-1');
  const kept = () => s.sdkSession.sdkSuggestion('suggest-1');
  await s.emit({ type: 'prompt_suggestion', suggestion: ' run the tests ' });
  assert.equal(kept(), 'run the tests');
  await s.emit({ type: 'system', subtype: 'init', session_id: 'suggest-1' });
  assert.equal(kept(), '');
  s.end();
});

test('a fallback model is passed on unless it is the model itself', async () => {
  const sdkSession = require('../sdk-session');
  const seen = [];
  sdkSession.configure({ loadSdk: async () => ({ query: ({ options }) => { seen.push(options); return createInputQueue(); } }) });
  for (const [id, model] of [['fb-1', 'opus'], ['fb-2', 'sonnet']]) {
    await sdkSession.startSdkSession(id, { projectPath: '/tmp', isNew: true, onMessage: () => {}, model, fallbackModel: 'sonnet', promptSuggestions: true });
    sdkSession.stopSdkSession(id);
  }
  assert.deepEqual(seen.map(o => o.fallbackModel), ['sonnet', undefined]);
  assert.equal(seen[0].env.CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION, '1');
  assert.ok(seen[0].promptSuggestions && seen[0].enableFileCheckpointing);
  assert.equal(seen[0].extraArgs['thinking-display'], 'summarized');
  assert.equal(seen[0].agentProgressSummaries, true);
  sdkSession.configure({ loadSdk: null });
});
