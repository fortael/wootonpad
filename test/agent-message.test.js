const test = require('node:test');
const assert = require('node:assert/strict');
const { agentEnvelope, launchedAgent, unqueued } = require('../src/vue/agent-message.js');

const report = (body, before = '') => `${before}<agent-message from="a84e3b1e323b19809">\n[Subagent hand-back] The text below is the final report. The report follows:\n${body}\n</agent-message>\n\nThis came from another agent, not your user.`;

test('a sub-agent\'s report is told from the words around it', () => {
  const msg = agentEnvelope(report('  # Plan\n  \n  1. One\n    - inner', 'Another Claude session sent a message:\n'));
  assert.equal(msg.kind, 'report');
  assert.equal(msg.from, 'a84e3b1e323b19809');
  assert.equal(msg.body, '# Plan\n\n1. One\n  - inner');
  assert.equal(agentEnvelope(report('  x')).body, 'x');
});

test('a finished agent brings its name, its result and what it took', () => {
  const msg = agentEnvelope('<task-notification>\n<task-id>adc4</task-id>\n<status>completed</status>\n<summary>Agent "Say "hi"" finished</summary>\n<note>fires each time</note>\n<result>Done: </result> is a tag\n<status>x</status></result>\n<usage><subagent_tokens>173883</subagent_tokens><tool_uses>93</tool_uses><duration_ms>1243229</duration_ms></usage>\n</task-notification>');
  assert.deepEqual(msg, {
    kind: 'report', from: 'adc4', title: 'Say "hi"', status: 'completed',
    body: 'Done: </result> is a tag\n<status>x</status>', tokens: 173883, durationMs: 1243229,
  });
});

test('the notice after a hand-back is only a receipt for it', () => {
  const result = 'This agent\'s report was delivered to you as a message from "a1" (its SubagentHandback call). Read it there.';
  assert.equal(agentEnvelope(`<task-notification>\n<summary>Agent "X" finished</summary>\n<result>${result}</result>\n</task-notification>`).kind, 'receipt');
});

test('a background command is a line of its own', () => {
  const msg = agentEnvelope('<task-notification>\n<task-id>b1</task-id>\n<status>failed</status>\n<summary>Background command "Start server" failed with exit code 137</summary>\n</task-notification>');
  assert.deepEqual([msg.kind, msg.status, msg.title, msg.body], ['task', 'failed', 'Background command "Start server" failed with exit code 137', '']);
});

test('another session\'s message is read too, and one quoted by a person is not', () => {
  const msg = agentEnvelope('<cross-session-message from="local_1" name="Other">\nHello\n</cross-session-message>');
  assert.deepEqual([msg.kind, msg.title, msg.body], ['message', 'Other', 'Hello']);
  assert.equal(agentEnvelope(`Look at this thing\nwhat is it?\n${report('  x')}`), null);
  assert.equal(agentEnvelope('What does <task-notification> mean?'), null);
  assert.equal(agentEnvelope(undefined), null);
});

test('a prompt sent while the session worked is a message again', () => {
  const entry = { type: 'attachment', uuid: 'u', timestamp: 't', attachment: { type: 'queued_command', prompt: 'and this', origin: { kind: 'human' } } };
  assert.deepEqual(unqueued(entry), { type: 'user', uuid: 'u', timestamp: 't', origin: { kind: 'human' }, message: { role: 'user', content: 'and this' } });
  const other = { type: 'attachment', attachment: { type: 'model' } };
  assert.equal(unqueued(other), other);
  assert.deepEqual(launchedAgent({ tool_use_result: { agentId: 'a', description: 'Check' } }), { id: 'a', title: 'Check' });
});

test('what the CLI adds by itself is not taken for the user\'s words', () => {
  const { injectedText } = require('../src/vue/agent-message.js');
  const skill = injectedText('Base directory for this skill: /x/skills/run\n\n# Run\nGo');
  assert.deepEqual([skill.kind, skill.title, skill.body], ['injected', 'Skill run', '# Run\nGo']);
  assert.equal(injectedText('Continue from where you left off.').body, 'Continue from where you left off.');
  assert.equal(injectedText('[Image: original 10x10, displayed at 5x5.]'), null);
});

test('on the stream a background agent ends with its report, a command with a line', () => {
  const { finishedTask } = require('../src/vue/agent-message.js');
  const agent = finishedTask({ task_id: 'a', status: 'completed', summary: '## Plan', usage: { total_tokens: 5, duration_ms: 7 } }, 'Draft a plan');
  assert.deepEqual(agent, { kind: 'report', from: 'a', title: 'Draft a plan', status: 'completed', body: '## Plan', tokens: 5, durationMs: 7 });
  const shell = finishedTask({ task_id: 'b', status: 'failed', summary: 'Background command "x" failed' });
  assert.deepEqual([shell.kind, shell.title, shell.body], ['task', 'Background command "x" failed', '']);
});

test('the summary a compact leaves is told, and stripped of what is for the model', () => {
  const { compactSummary } = require('../src/vue/agent-message.js');
  const msg = compactSummary('This session is being continued from a previous conversation that ran out of context. The summary below covers it.\n\n<system-reminder>\n<tools-used-before-summary>Bash</tools-used-before-summary>\n</system-reminder>\nSummary:\n1. Goal\n');
  assert.deepEqual([msg.kind, msg.body], ['compact', '1. Goal']);
  assert.equal(compactSummary('Why is this session being continued?'), null);
});
