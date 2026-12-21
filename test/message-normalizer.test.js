const test = require('node:test');
const assert = require('node:assert/strict');
const { normalize, normalizeUntyped, messageLabel } = require('../src/vue/message-normalizer.ts');

const assistant = (content) => ({ type: 'assistant', message: { role: 'assistant', content }, session_id: 's' });
const kinds = (items) => items.map(i => i.kind);

test('assistant text becomes a text item', () => {
  const items = normalize(assistant([{ type: 'text', text: 'hello' }]));
  assert.deepEqual(items, [{ kind: 'text', role: 'assistant', text: 'hello' }]);
});

test('empty and whitespace-only text is dropped rather than rendered blank', () => {
  assert.deepEqual(normalize(assistant([{ type: 'text', text: '   ' }])), []);
});

test('thinking, tool_use and tool_result each get their own item', () => {
  const items = normalize(assistant([
    { type: 'thinking', thinking: 'considering' },
    { type: 'tool_use', id: 'toolu_1', name: 'Read', input: { file_path: '/tmp/a' } },
    { type: 'tool_result', tool_use_id: 'toolu_1', content: 'ok' },
  ]));
  assert.deepEqual(kinds(items), ['thinking', 'tool_use', 'tool_result']);
  assert.equal(items[1].name, 'Read');
  assert.deepEqual(items[1].input, { file_path: '/tmp/a' });
  assert.equal(items[2].toolUseId, 'toolu_1');
  assert.equal(items[2].isError, false);
});

test('a failed tool result carries its error flag', () => {
  const items = normalize(assistant([
    { type: 'tool_result', tool_use_id: 't', content: 'boom', is_error: true },
  ]));
  assert.equal(items[0].isError, true);
});

test('string content is accepted as well as blocks', () => {
  assert.deepEqual(normalize(assistant('plain')), [{ kind: 'text', role: 'assistant', text: 'plain' }]);
});

// A screenshot a tool returned and one the user pasted into the composer are
// the same block; only the message they arrive in says which side of the
// transcript they belong on.
test('an image carries the role of the message it came in', () => {
  const block = {
    type: 'image',
    source: { type: 'base64', media_type: 'image/png', data: 'QUJD' },
  };
  assert.deepEqual(normalize(assistant([block])), [
    { kind: 'image', role: 'assistant', mediaType: 'image/png', data: 'QUJD' },
  ]);
  const pasted = normalize({ type: 'user', message: { role: 'user', content: [block] }, session_id: 's' });
  assert.deepEqual(pasted, [
    { kind: 'image', role: 'user', mediaType: 'image/png', data: 'QUJD' },
  ]);
});

test('an image block with no data is dropped rather than drawn broken', () => {
  assert.deepEqual(normalize(assistant([{ type: 'image', source: { type: 'url', url: 'x' } }])), []);
});

// Content blocks are an open set with no exhaustive type to check against, so
// the runtime card is the only thing standing between a new block and silence.
test('an unrecognised content block becomes a visible unknown item', () => {
  const items = normalize(assistant([{ type: 'redacted_thinking', data: 'xx' }]));
  assert.equal(items[0].kind, 'unknown');
  assert.equal(items[0].label, 'block:redacted_thinking');
  assert.deepEqual(items[0].raw, { type: 'redacted_thinking', data: 'xx' });
});

test('a result closes the turn and reports whether it succeeded', () => {
  assert.deepEqual(normalize({ type: 'result', subtype: 'success', result: 'done', session_id: 's' }),
    [{ kind: 'turn_end', ok: true, text: 'done' }]);
  assert.equal(normalize({ type: 'result', subtype: 'error_during_execution', session_id: 's' })[0].ok, false);
});

test('a turn that failed says why, and one that was stopped does not', () => {
  const said = (m) => normalize({ type: 'result', session_id: 's', ...m }).filter(i => i.kind === 'notice').map(i => i.text);
  const note = '[ede_diagnostic] result_type=user';
  assert.deepEqual(said({ subtype: 'error_max_turns', terminal_reason: 'max_turns', errors: ['Reached maximum number of turns (1)'] }),
    ['The turn ended early: the limit on steps in one turn was reached']);
  assert.deepEqual(said({ subtype: 'error_during_execution', terminal_reason: 'model_error', errors: [note, 'Boom'] }), ['The turn ended early: Boom']);
  assert.deepEqual(said({ subtype: 'error_during_execution', terminal_reason: 'prompt_too_long', errors: [note] }), ['The turn ended early: prompt too long']);
  assert.deepEqual(said({ subtype: 'error_during_execution', terminal_reason: 'aborted_streaming', errors: [note] }), []);
  assert.deepEqual(said({ subtype: 'error_during_execution', errors: [note] }), []);
  assert.deepEqual(said({ subtype: 'success', result: 'ok' }), []);
});

test("a sub-agent's own messages stay out of the chat", () => {
  const from = (parent) => [
    { type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'Look at the logs' }] } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't', name: 'Bash', input: {} }] } },
  ].map(m => normalize({ ...m, parent_tool_use_id: parent, session_id: 's' })[0].kind);
  assert.deepEqual(from('toolu_1'), ['silent', 'silent']);
  assert.deepEqual(from(null), ['text', 'tool_use']);
});

test('a text delta carries the token that was just written', () => {
  assert.deepEqual(normalize({
    type: 'stream_event',
    session_id: 's',
    event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hel' } },
  }), [{ kind: 'delta', target: 'text', text: 'Hel' }]);
});

test('a thinking delta is told apart from a spoken one', () => {
  assert.deepEqual(normalize({
    type: 'stream_event',
    session_id: 's',
    event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'hmm' } },
  }), [{ kind: 'delta', target: 'thinking', text: 'hmm' }]);
});

// Frames with nothing to paint still say the turn is alive, which is what
// keeps the working indicator up through a long silence.
test('every other stream frame is a delta with no text', () => {
  for (const event of [undefined, { type: 'message_start' }, { type: 'content_block_stop' },
    { type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: '{' } }]) {
    assert.deepEqual(normalize({ type: 'stream_event', session_id: 's', event }),
      [{ kind: 'delta', target: 'other', text: '' }]);
  }
});

// What a turn has cost so far, for the working row. The delta is kept
// alongside it — it is what says the turn is still alive.
test('message_start reports the prompt the request went out with', () => {
  assert.deepEqual(normalize({
    type: 'stream_event',
    session_id: 's',
    event: {
      type: 'message_start',
      message: { usage: { input_tokens: 12, cache_read_input_tokens: 400, output_tokens: 1 } },
    },
  }), [
    { kind: 'usage', phase: 'start', inputTokens: 12, cachedTokens: 400, outputTokens: 1 },
    { kind: 'delta', target: 'other', text: '' },
  ]);
});

test('message_delta reports the answer so far', () => {
  assert.deepEqual(normalize({
    type: 'stream_event',
    session_id: 's',
    event: { type: 'message_delta', usage: { output_tokens: 87 } },
  }), [
    { kind: 'usage', phase: 'delta', inputTokens: 0, cachedTokens: 0, outputTokens: 87 },
    { kind: 'delta', target: 'other', text: '' },
  ]);
});

test('session bookkeeping is silent, with the reason recorded', () => {
  const items = normalize({ type: 'system', subtype: 'init', session_id: 's' });
  assert.deepEqual(items, [{ kind: 'silent', reason: 'init' }]);
});

test('a goal, a retry and a refusal of permission say why', () => {
  const text = m => normalize({ session_id: 's', ...m })[0].text;
  assert.equal(text({ type: 'active_goal', value: { condition: 'tests pass', iterations: 1, last_reason: 'two fail' } }), 'Goal: tests pass · attempt 2 — not yet: two fail');
  assert.equal(normalize({ type: 'active_goal', value: null })[0].kind, 'silent');
  assert.equal(text({ type: 'system', subtype: 'api_retry', attempt: 3, max_retries: 10, retry_delay_ms: 4600, error: 'overloaded' }),
    'Retrying the API request — attempt 3 of 10 in 5 s: the API is overloaded');
  assert.match(text({ type: 'system', subtype: 'api_retry', attempt: 1, max_retries: 1, retry_delay_ms: 1, usage_limit: { resets_at: 1797799200 } }), /^Usage limit reached — going on at \d/);
  assert.equal(text({ type: 'system', subtype: 'permission_denied', tool_name: 'Bash', decision_reason: 'outside the project', message: 'No' }), 'Denied: Bash — outside the project');
});

test('a compaction leaves the word to its summary, and a refusal surfaces', () => {
  assert.equal(normalize({ type: 'system', subtype: 'compact_boundary', session_id: 's' })[0].kind, 'silent');
  const refusal = normalize({ type: 'system', subtype: 'model_refusal_no_fallback', session_id: 's' })[0];
  assert.equal(refusal.level, 'error');
});

test('a notification renders its text, and an immediate one is raised to a warning', () => {
  const low = normalize({ type: 'system', subtype: 'notification', text: 'heads up', priority: 'low', key: 'k', session_id: 's' });
  assert.deepEqual(low, [{ kind: 'notice', level: 'info', text: 'heads up' }]);
  const urgent = normalize({ type: 'system', subtype: 'notification', text: 'look now', priority: 'immediate', key: 'k', session_id: 's' });
  assert.equal(urgent[0].level, 'warn');
});

// The reason this module exists. Live sessions were seen emitting
// `system:post_turn_summary` and `system:task_summary`, neither of which is in
// the shipped .d.ts — so the compiler could not have caught them.
test('a system subtype nobody has ever seen is surfaced, not swallowed', () => {
  const items = normalize({ type: 'system', subtype: 'something_from_2027', session_id: 's' });
  assert.equal(items[0].kind, 'unknown');
  assert.equal(items[0].label, 'system:something_from_2027');
});

// These two are emitted on every turn but are absent from the shipped types,
// so the compiler cannot route them and they would otherwise raise an unknown
// card per turn. Silencing them is a deliberate, documented exception.
test('subtypes known only from observation are silent, not unknown', () => {
  for (const subtype of ['post_turn_summary', 'task_summary', 'bridge_state', 'permission_check_status', 'session_title_changed', 'vcs_state_changed']) {
    const items = normalize({ type: 'system', subtype, session_id: 's' });
    assert.equal(items[0].kind, 'silent', `${subtype} should not cry wolf`);
    assert.equal(items[0].reason, `undeclared:${subtype}`);
  }
});

test('an undeclared message that says something is shown as what it says', () => {
  const [item] = normalize({ type: 'system', subtype: 'model_fallback', content: 'Switched to Sonnet', level: 'warning', session_id: 's' });
  assert.deepEqual(item, { kind: 'notice', level: 'warn', text: 'Switched to Sonnet' });
  assert.equal(normalize({ type: 'system', subtype: 'instruction_size_warning', session_id: 's' })[0].kind, 'notice');
});

// Mod pushes are drawn beside the transcript — see mod-surface.js.
test('mod pushes stay out of the transcript', () => {
  for (const subtype of ['ui_panes', 'ui_invalidate', 'ui_status', 'ui_toast']) {
    const items = normalize({ type: 'system', subtype, session_id: 's' });
    assert.equal(items[0].kind, 'silent');
    assert.equal(items[0].reason, `mod:${subtype}`);
  }
});

test('a message type the types do not declare is surfaced too', () => {
  const items = normalize({ type: 'telepathy', session_id: 's' });
  assert.equal(items[0].kind, 'unknown');
  assert.equal(items[0].label, 'telepathy');
});

test('malformed input never throws and never disappears', () => {
  for (const bad of [null, undefined, 42, 'string', {}, { type: 7 }]) {
    const items = normalizeUntyped(bad);
    assert.equal(items.length, 1);
    assert.equal(items[0].kind, 'unknown');
  }
});

test('labels read the way the logs and the card both need', () => {
  assert.equal(messageLabel({ type: 'system', subtype: 'init' }), 'system:init');
  assert.equal(messageLabel({ type: 'assistant' }), 'assistant');
  assert.equal(messageLabel(null), 'malformed');
});

// ── Recalled memory ───────────────────────────────────────────────
//
// The one thing that shapes an answer without appearing in the conversation.
// The CLI emits it so a renderer can show it; silencing it meant the reply
// simply knew something, with nothing on screen saying where from.

test('recalled memories become one item carrying every entry', () => {
  const items = normalize({
    type: 'system', subtype: 'memory_recall', mode: 'select', session_id: 's', uuid: 'u',
    memories: [
      { path: '/home/me/.claude/memory/prefers-tabs.md', scope: 'personal' },
      { path: 'https://example.test/org.md', scope: 'organization', content: 'Ship on Fridays.' },
    ],
  });
  assert.deepEqual(items, [{
    kind: 'memory',
    mode: 'select',
    memories: [
      { path: '/home/me/.claude/memory/prefers-tabs.md', scope: 'personal', content: '' },
      { path: 'https://example.test/org.md', scope: 'organization', content: 'Ship on Fridays.' },
    ],
  }]);
});

// A file-backed entry has no body — the renderer lazy-loads from the path — so
// an absent `content` must not become the string "undefined".
test('a memory with no body carries an empty one, not undefined', () => {
  const [item] = normalize({
    type: 'system', subtype: 'memory_recall', mode: 'select', session_id: 's', uuid: 'u',
    memories: [{ path: '/a.md', scope: 'personal' }],
  });
  assert.equal(item.memories[0].content, '');
});

test('a recall that surfaced nothing stays silent', () => {
  assert.deepEqual(
    normalize({ type: 'system', subtype: 'memory_recall', mode: 'select', memories: [], session_id: 's', uuid: 'u' }),
    [{ kind: 'silent', reason: 'memory_recall' }]);
});

// A slash command's output is not Claude talking. Live it arrives bare — the
// `<local-command-stdout>` envelope is only ever written to the transcript —
// so the type is the only thing that can tell the two apart.
test('local command output is its own kind, not assistant prose', () => {
  assert.deepEqual(
    normalize({ type: 'system', subtype: 'local_command_output', content: '  0% used\n', session_id: 's' }),
    [{ kind: 'command_output', text: '0% used', isError: false }]);
});

test('a command that printed nothing is silent', () => {
  assert.deepEqual(
    normalize({ type: 'system', subtype: 'local_command_output', content: '   ', session_id: 's' }),
    [{ kind: 'silent', reason: 'local_command_output' }]);
});

// A local command's output is delivered as an assistant message the CLI wrote
// itself. There is no local_command_output on that path and no
// <local-command-stdout> envelope — both are transcript-only — so the synthetic
// model id is the only thing separating "the CLI printed this" from "Claude
// said this". Without it, /usage read as Claude reciting your usage.
const synthetic = (content) => ({
  type: 'assistant', session_id: 's',
  message: { role: 'assistant', model: '<synthetic>', content },
});

test('a synthetic assistant message is command output, not Claude talking', () => {
  assert.deepEqual(normalize(synthetic([{ type: 'text', text: '  0% used  ' }])),
    [{ kind: 'command_output', text: '0% used', isError: false }]);
});

test('a real assistant message with the same words stays prose', () => {
  assert.deepEqual(normalize(assistant([{ type: 'text', text: '0% used' }])),
    [{ kind: 'text', role: 'assistant', text: '0% used' }]);
});

// Only the prose is re-labelled; a synthetic message carrying anything else
// keeps it as whatever it is.
test('non-text blocks on a synthetic message are left alone', () => {
  const items = normalize(synthetic([
    { type: 'text', text: 'ran it' },
    { type: 'tool_use', id: 't1', name: 'Read', input: {} },
  ]));
  assert.deepEqual(kinds(items), ['command_output', 'tool_use']);
});

// `system:error` is how a session says it could not start or could not go on.
// It is not in the shipped types, so it lands in the undeclared handler — and
// as an "unknown message" card it was the one thing in the transcript that
// mattered most, drawn as the thing that looks most like a glitch.
test('a session error is a notice, not an unknown card', () => {
  assert.deepEqual(normalize({
    type: 'system', subtype: 'error', session_id: 's',
    error: 'Claude Code native binary at /usr/local/bin/claude exists but failed to launch.',
  }), [{
    kind: 'notice', level: 'error',
    text: 'Claude Code native binary at /usr/local/bin/claude exists but failed to launch.',
  }]);
});

// Without a message there is nothing to show but the shape, and the unknown
// card is still the honest answer for that.
test('an error with no message stays an unknown card', () => {
  for (const message of [
    { type: 'system', subtype: 'error', session_id: 's' },
    { type: 'system', subtype: 'error', session_id: 's', error: '   ' },
  ]) {
    assert.equal(normalize(message)[0].kind, 'unknown');
  }
});

// Split apart on purpose. A turn is one request per tool round trip and each
// re-sends the whole prompt, so at a large context the cached figure is nearly
// all of it, every time. Added together they made a headline in the millions
// that grew with round trips rather than with work.
test('cache reads are reported apart from new input', () => {
  const [usage] = normalize({
    type: 'stream_event', session_id: 's',
    event: {
      type: 'message_start',
      message: {
        usage: {
          input_tokens: 1200,
          cache_creation_input_tokens: 300,
          cache_read_input_tokens: 796000,
          output_tokens: 4,
        },
      },
    },
  });
  assert.equal(usage.inputTokens, 1500);     // read for the first time
  assert.equal(usage.cachedTokens, 796000);  // re-read
  assert.equal(usage.outputTokens, 4);
});

test('the queue reports on our own prompts are silent, other new types are not', () => {
  assert.equal(normalize({ type: 'command_lifecycle', state: 'queued', session_id: 's' })[0].kind, 'silent');
  assert.equal(normalize({ type: 'type_from_2027', session_id: 's' })[0].kind, 'unknown');
});

test('a transcript the disk had no room for is said out loud', () => {
  const [item] = normalize({ type: 'system', subtype: 'session_writes_lost', error_code: 'ENOSPC', lost: ['transcript'], session_id: 's' });
  assert.equal(item.level, 'error');
  assert.match(item.text, /not saved/);
});
