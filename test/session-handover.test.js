const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const h = require('../session-handover');

test('a tool call is traced back to its session through the hook', () => {
  const callers = h.createToolCallers();
  callers.note({ hook_event_name: 'PreToolUse', tool_name: 'mcp__wooton__rename_session', tool_use_id: 't1', session_id: 's1' });
  callers.note({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 't2', session_id: 's1' });
  assert.equal(callers.find('t1'), 's1');
  assert.equal(callers.find('t2'), null);
  assert.equal(h.toolUseIdOf({ _meta: { 'claudecode/toolUseId': 't1' } }), 't1');
  assert.equal(h.toolUseIdOf(undefined), null);
});

test('or through a fresh transcript, when no hook was heard', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wooton-callers-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, '-p'));
  fs.writeFileSync(path.join(dir, '-p', 'abc.jsonl'), '{"message":{"content":[{"id":"toolu_9"}]}}\n');
  assert.equal(h.findCallerInTranscripts(['/nowhere', dir], 'toolu_9'), 'abc');
  assert.equal(h.findCallerInTranscripts([dir], 'toolu_8'), null);
  assert.equal(h.findCallerInTranscripts([dir], 'toolu_9', Date.now() + 10 * 60000), null);
});

test('a moved transcript stops before the message that asked for it', () => {
  const line = (o) => JSON.stringify({ sessionId: 'old', cwd: '/a', ...o });
  const text = [
    line({ type: 'user', message: { content: 'hi' } }),
    line({ type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: 'hello' }] } }),
    line({ type: 'assistant', message: { id: 'm2', content: [{ type: 'thinking' }] } }),
    line({ type: 'assistant', message: { id: 'm2', content: [{ type: 'tool_use', id: 'toolu_1' }] } }),
    line({ type: 'attachment' }),
  ].join('\n');
  const out = h.carryTranscript(text, { from: 'old', to: 'new', cwd: '/g', toolUseId: 'toolu_1' }).trim().split('\n').map(JSON.parse);
  assert.deepEqual(out.map(e => [e.type, e.sessionId, e.cwd]), [['user', 'new', '/g'], ['assistant', 'new', '/g']]);
  // Moved from outside: the conversation is whole, so all of it goes.
  assert.equal(h.carryTranscript(text, { from: 'old', to: 'new', cwd: '/g' }).trim().split('\n').length, 5);
});
