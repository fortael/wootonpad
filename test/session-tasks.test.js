const test = require('node:test');
const assert = require('node:assert/strict');
const { foldTask } = require('../session-tasks');

const sys = (subtype, rest) => ({ type: 'system', subtype, ...rest });
const agent = { task_id: 'a', tool_use_id: 't1', description: 'Count files', task_type: 'local_agent', is_backgrounded: true };

test('an agent says what it is doing, and goes when it is over', () => {
  const tasks = new Map();
  assert.ok(foldTask(tasks, sys('task_started', agent)));
  assert.ok(foldTask(tasks, sys('task_progress', { task_id: 'a', description: 'Running ls', usage: { total_tokens: 18611, tool_uses: 1 } })));
  const { doing, tokens, toolUses, kind, background } = tasks.get('a');
  assert.deepEqual([doing, tokens, toolUses, kind, background], ['Running ls', 18611, 1, 'agent', true]);
  // Its own commands are its own business.
  assert.ok(!foldTask(tasks, sys('task_started', { task_id: 'b', parent_task_id: 'a', task_type: 'local_bash' })));
  assert.ok(foldTask(tasks, sys('task_updated', { task_id: 'a', patch: { status: 'completed' } })));
  assert.ok(!foldTask(tasks, sys('task_notification', { task_id: 'a' })));
  assert.equal(tasks.size, 0);
});

test('a command is moved to the background, and one that ended unseen is let go', () => {
  const tasks = new Map();
  foldTask(tasks, sys('task_started', { task_id: 'c', tool_use_id: 't2', description: 'Build', task_type: 'local_bash', is_backgrounded: false }));
  // Not in the list of what is behind the turn, because it is not behind it.
  assert.ok(!foldTask(tasks, sys('background_tasks_changed', { tasks: [] })));
  assert.ok(foldTask(tasks, sys('task_updated', { task_id: 'c', patch: { is_backgrounded: true } })));
  assert.equal(tasks.get('c').background, true);
  assert.ok(foldTask(tasks, sys('background_tasks_changed', { tasks: [] })));
  assert.equal(tasks.size, 0);
  assert.ok(!foldTask(tasks, { type: 'assistant' }));
});
