const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  isPlanCall, isPlanToolSearch, isPlanResult, stripPlanCalls, createPlan, foldEntry,
  planFromEntries, planCards, stepEntries, serializePlan, deserializePlan,
} = require('../session-plan');
const { readSessionPlan, readPlanStep, readPlanShots } = require('../transcript-window');

const use = (id, name, input, extra = {}) => ({
  type: 'assistant',
  message: { content: [{ type: 'tool_use', id, name, input }] },
  ...extra,
});
const answer = (id, content, toolUseResult, extra = {}) => ({
  type: 'user',
  message: { content: [{ type: 'tool_result', tool_use_id: id, content }] },
  ...(toolUseResult !== undefined ? { toolUseResult } : {}),
  ...extra,
});
const create = (n, subject, activeForm = '') => [
  use(`c${n}`, 'TaskCreate', { subject, description: '', activeForm }),
  answer(`c${n}`, `Task #${n} created successfully: ${subject}`, { task: { id: String(n), subject } }),
];
const update = (n, taskId, fields) => [
  use(`u${n}`, 'TaskUpdate', { taskId, ...fields }),
  answer(`u${n}`, `Updated task #${taskId}`, { success: true, taskId, updatedFields: Object.keys(fields) }),
];
const statuses = plan => plan.steps.map(s => `${s.content}:${s.status}`);

test('TaskCreate adds a pending step keyed by its result id', () => {
  const plan = planFromEntries([...create(1, 'Read code', 'Reading code'), ...create(2, 'Write tests')]);
  assert.deepEqual(plan.steps.map(s => s.id), ['1', '2']);
  assert.deepEqual(statuses(plan), ['Read code:pending', 'Write tests:pending']);
  assert.equal(plan.steps[0].activeForm, 'Reading code');
});

test('the id is read from the result text when the parsed result is missing', () => {
  const plan = planFromEntries([
    use('c1', 'TaskCreate', { subject: 'Ship it' }),
    answer('c1', [{ type: 'text', text: 'Task #7 created successfully: Ship it' }]),
  ]);
  assert.equal(plan.steps[0].id, '7');
});

test('a step shows as soon as it is created, before its result', () => {
  const plan = planFromEntries([use('c1', 'TaskCreate', { subject: 'Draft' })]);
  assert.deepEqual(statuses(plan), ['Draft:pending']);
});

test('TaskUpdate moves status and renames; deleted removes', () => {
  const plan = planFromEntries([
    ...create(1, 'A'), ...create(2, 'B'), ...create(3, 'C'),
    ...update(1, '1', { status: 'completed' }),
    ...update(2, '2', { status: 'in_progress', subject: 'B2', activeForm: 'Doing B' }),
    ...update(3, '3', { status: 'deleted' }),
  ]);
  assert.deepEqual(statuses(plan), ['A:completed', 'B2:in_progress']);
  assert.equal(plan.steps[1].activeForm, 'Doing B');
});

test('a failed TaskCreate leaves no step behind', () => {
  const plan = planFromEntries([
    use('c1', 'TaskCreate', { subject: 'Nope' }),
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'c1', content: 'boom', is_error: true }] } },
  ]);
  assert.equal(plan.steps.length, 0);
});

test('TodoWrite replaces the whole list', () => {
  const plan = planFromEntries([
    use('t1', 'TodoWrite', { todos: [{ content: 'X', status: 'completed', activeForm: 'Xing' }] }),
    use('t2', 'TodoWrite', { todos: [
      { content: 'X', status: 'completed', activeForm: 'Xing' },
      { content: 'Y', status: 'in_progress', activeForm: 'Ying' },
      { content: 'Z', status: 'bogus', activeForm: 'Zing' },
    ] }),
  ]);
  assert.deepEqual(statuses(plan), ['X:completed', 'Y:in_progress', 'Z:pending']);
});

test('TaskList result resyncs the list and keeps known activeForms', () => {
  const plan = planFromEntries([
    ...create(1, 'A', 'Doing A'),
    use('l1', 'TaskList', {}),
    answer('l1', '...', { tasks: [
      { id: '1', subject: 'A', status: 'in_progress', blockedBy: [] },
      { id: '2', subject: 'B', status: 'pending', blockedBy: [] },
    ] }),
  ]);
  assert.deepEqual(statuses(plan), ['A:in_progress', 'B:pending']);
  assert.equal(plan.steps[0].activeForm, 'Doing A');
});

test('creating a step after every step is done starts a new plan', () => {
  const plan = planFromEntries([
    ...create(1, 'Old'), ...update(1, '1', { status: 'completed' }),
    ...create(2, 'New'),
  ]);
  assert.deepEqual(statuses(plan), ['New:pending']);
});

test('subagent calls are not the session plan', () => {
  const plan = planFromEntries([
    use('c1', 'TaskCreate', { subject: 'Sub' }, { isSidechain: true }),
    use('c2', 'TaskCreate', { subject: 'Live sub' }, { parent_tool_use_id: 'toolu_x' }),
  ]);
  assert.equal(plan.steps.length, 0);
});

test('live stream results carry tool_use_result', () => {
  const plan = createPlan();
  foldEntry(plan, use('c1', 'TaskCreate', { subject: 'Live' }));
  foldEntry(plan, { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'c1', content: 'ok' }] }, tool_use_result: { task: { id: '4', subject: 'Live' } } });
  foldEntry(plan, use('u1', 'TaskUpdate', { taskId: '4', status: 'in_progress' }));
  assert.equal(plan.steps[0].id, '4');
  assert.equal(plan.steps[0].status, 'in_progress');
});

test('every finished plan is kept as a card, the current one last', () => {
  assert.deepEqual(planCards(createPlan()), []);
  const plan = planFromEntries([
    ...create(1, 'A'), ...update(1, '1', { status: 'completed' }),
    ...create(2, 'B'), ...create(3, 'C'),
  ]);
  const cards = planCards(plan);
  assert.deepEqual(cards.map(c => c.id), ['c1', 'c2']);
  assert.ok(cards[0].doneAt > 0);
  assert.deepEqual(cards[1].steps.map(s => s.content), ['B', 'C']);
  assert.equal(cards[1].doneAt, 0);
});

test('a TodoWrite list that drops finished steps is a new plan; a longer one is not', () => {
  const todo = (id, ...todos) => use(id, 'TodoWrite', { todos: todos.map(([content, status]) => ({ content, status })) });
  const plan = planFromEntries([
    todo('t1', ['X', 'completed']),
    todo('t2', ['X', 'completed'], ['Y', 'completed']),
    todo('t3', ['Z', 'in_progress']),
  ]);
  assert.deepEqual(planCards(plan).map(c => [c.id, c.steps.length]), [['t1', 2], ['t3', 1]]);
});

test('TaskList does not bring back steps of a plan already put away', () => {
  const plan = planFromEntries([
    ...create(1, 'A'), ...update(1, '1', { status: 'completed' }), ...create(2, 'B'),
    use('l1', 'TaskList', {}),
    answer('l1', '...', { tasks: [
      { id: '1', subject: 'A', status: 'completed', blockedBy: [] },
      { id: '2', subject: 'B', status: 'pending', blockedBy: [] },
    ] }),
  ]);
  assert.deepEqual(statuses(plan), ['B:pending']);
});

test('only a step that was marked in progress has work to open', () => {
  const plan = planFromEntries([
    ...create(1, 'A'), ...create(2, 'B'),
    ...update(1, '1', { status: 'in_progress' }), ...update(2, '1', { status: 'completed' }),
    ...update(3, '2', { status: 'completed' }),
  ]);
  assert.deepEqual(plan.steps[0].spans, [[4, 6]]);
  assert.deepEqual(planCards(plan)[0].steps.map(s => s.canOpen), [true, false]);
});

test('stepEntries keeps the work and drops prompts, plan calls and foreign answers', () => {
  const out = stepEntries([
    answer('earlier', 'from before'),
    use('u1', 'TaskUpdate', { taskId: '1', status: 'in_progress' }),
    answer('u1', 'Updated'),
    { type: 'user', message: { content: [{ type: 'text', text: 'hurry' }] } },
    use('b1', 'Bash', { command: 'ls' }),
    use('s1', 'Bash', { command: 'sub' }, { isSidechain: true }),
    answer('b1', 'file'),
  ]);
  assert.deepEqual(out.map(e => e.message.content[0].name || e.message.content[0].tool_use_id), ['Bash', 'b1']);
});

test('serialized plans round-trip, pending calls included', () => {
  const plan = planFromEntries([use('c1', 'TaskCreate', { subject: 'A' })]);
  const back = deserializePlan(JSON.parse(JSON.stringify(serializePlan(plan))));
  foldEntry(back, answer('c1', 'Task #1 created', { task: { id: '1', subject: 'A' } }));
  assert.equal(back.steps[0].id, '1');
});

test('plan calls, plan-only ToolSearch and plan results are recognised', () => {
  assert.ok(isPlanCall('TaskCreate', {}));
  assert.ok(isPlanCall('TodoWrite', {}));
  assert.ok(!isPlanCall('Bash', {}));
  assert.ok(isPlanToolSearch('ToolSearch', { query: 'select:TaskCreate,TaskUpdate' }));
  assert.ok(!isPlanToolSearch('ToolSearch', { query: 'select:TaskCreate,WebFetch' }));
  assert.ok(!isPlanToolSearch('ToolSearch', { query: 'task tracking' }));
  assert.ok(isPlanResult({ task: { id: '1', subject: 'A' } }));
  assert.ok(isPlanResult({ success: true, taskId: '1', updatedFields: ['status'] }));
  assert.ok(isPlanResult({ oldTodos: [], newTodos: [] }));
  assert.ok(isPlanResult({ tasks: [{ id: '1', subject: 'A', status: 'pending' }] }));
  assert.ok(!isPlanResult({ stdout: '', stderr: '' }));
  assert.ok(!isPlanResult(null));
});

test('readSessionPlan folds the whole transcript, answers included', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wootonpad-plan-'));
  try {
    const file = path.join(dir, 's.jsonl');
    const filler = Array.from({ length: 5 }, (_, i) => ({ type: 'user', message: { content: `hi ${i}` } }));
    const records = [
      ...filler,
      use('c1', 'TaskCreate', { subject: 'A' }),
      { type: 'assistant', message: { content: [{ type: 'text', text: 'between' }] } },
      answer('c1', 'Task #1 created successfully: A', { task: { id: '1', subject: 'A' } }),
      ...create(2, 'B'),
      ...filler,
      ...update(1, '1', { status: 'in_progress' }),
    ];
    fs.writeFileSync(file, records.map(r => JSON.stringify(r)).join('\n') + '\n');
    const plan = deserializePlan(readSessionPlan(file));
    assert.deepEqual(statuses(plan), ['A:in_progress', 'B:pending']);
    assert.equal(plan.calls.size, 0);

    fs.appendFileSync(file, [
      use('b1', 'Bash', { command: 'ls' }), answer('b1', 'file.txt'),
      ...update(2, '1', { status: 'completed' }),
      use('b2', 'Bash', { command: 'after' }),
    ].map(r => JSON.stringify(r)).join('\n') + '\n');
    const work = readPlanStep(file, 'c1', 'call:c1');
    assert.deepEqual(work.entries.map(e => e.message.content[0].type), ['tool_use', 'tool_result']);
    assert.equal(work.truncated, false);
    assert.deepEqual(readPlanStep(file, 'c1', 'call:c2').entries, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('stripPlanCalls takes out plan calls and their answers, nothing else', () => {
  const seen = new Set();
  const mixed = {
    type: 'assistant',
    message: { content: [
      { type: 'text', text: 'Planning' },
      { type: 'tool_use', id: 'c1', name: 'TaskCreate', input: { subject: 'A' } },
      { type: 'tool_use', id: 's1', name: 'ToolSearch', input: { query: 'select:TaskCreate' } },
      { type: 'tool_use', id: 'b1', name: 'Bash', input: { command: 'ls' } },
    ] },
  };
  const out = stripPlanCalls(mixed, seen);
  assert.deepEqual(out.message.content.map(b => b.name || b.type), ['text', 'Bash']);
  assert.deepEqual([...seen], ['c1', 's1']);
  assert.equal(mixed.message.content.length, 4, 'the record itself is untouched');

  assert.equal(stripPlanCalls(answer('c1', 'Task #1 created'), seen).message.content.length, 0);
  const bash = answer('b1', 'file.txt', { stdout: 'file.txt', stderr: '' });
  assert.equal(stripPlanCalls(bash, seen), bash);
  // An answer whose call is on a page not loaded yet, known by its shape.
  assert.equal(stripPlanCalls(answer('zz', 'ok', { task: { id: '9', subject: 'Z' } }), new Set()).message.content.length, 0);
});

test('a TaskCreate folded twice stays one step', () => {
  const plan = planFromEntries([...create(1, 'A'), ...create(1, 'A')]);
  assert.equal(plan.steps.length, 1);
});

test('doneAt is when the last step was ticked, and clears with new work', () => {
  const at = '2026-10-28T13:22:05.450Z';
  const plan = planFromEntries([...create(1, 'A')]);
  assert.equal(plan.doneAt, 0);
  foldEntry(plan, use('u1', 'TaskUpdate', { taskId: '1', status: 'completed' }, { timestamp: at }));
  assert.equal(plan.doneAt, Date.parse(at));
  foldEntry(plan, { type: 'user', message: { content: [] }, timestamp: '2026-10-29T00:00:00Z' });
  assert.equal(deserializePlan(serializePlan(plan)).doneAt, Date.parse(at));
  foldEntry(plan, create(2, 'B')[0]);
  assert.equal(plan.doneAt, 0);
});

// ── The Claude desktop app's plan ─────────────────────────────────

const PLAN = 'mcp__ccd_turn__update_plan';
const items = (...list) => ({ scope: 'continuation', items: list.map(([content, st = 'pending']) => ({ content, status: st })) });

test('the desktop app\'s plan moves by step numbers and ends with the turn', () => {
  const plan = createPlan();
  const go = (n, input, name = PLAN) => foldEntry(plan, use(`d${n}`, name, input, { timestamp: new Date(n * 1000).toISOString() }), n);
  go(1, { ...items(['Read', 'in_progress'], ['Fix'], ['Docs'], ['Test']), intro: 'Fixing it.' });
  go(2, { advance: true });
  assert.deepEqual(statuses(plan), ['Read:completed', 'Fix:in_progress', 'Docs:pending', 'Test:pending']);
  go(3, { done: [2, 3], start: 4 });
  assert.deepEqual(statuses(plan), ['Read:completed', 'Fix:completed', 'Docs:completed', 'Test:in_progress']);
  // Changed on the way: the same list, and what was done stays done.
  go(4, items(['Read', 'completed'], ['Fix', 'completed'], ['Test', 'in_progress'], ['Commit']));
  assert.equal(plan.finished.length, 0);
  go(5, { recap: 'Done.' }, 'mcp__ccd_turn__wrap_up');
  assert.ok(plan.steps.every(s => s.status === 'completed'));
  assert.equal(plan.doneAt, 5000);
  assert.deepEqual(plan.steps[0].spans, [[1, 2]]);
  // The next request's, though a step is called the same.
  go(6, items(['Look', 'in_progress'], ['Test']));
  assert.deepEqual(plan.finished.map(p => p.steps.length), [4]);
  // Left half way for something else: kept, with nothing spinning in it.
  go(7, items(['Other', 'in_progress']));
  assert.deepEqual(plan.finished[1].steps.map(s => s.status), ['pending', 'pending']);
  assert.deepEqual(planCards(plan).map(c => c.doneAt), [5000, 7000, 0]);
  assert.deepEqual(planCards(plan).map(c => c.intro), ['Fixing it.', '', '']);
});

test('its calls and their answers are left out of the chat', () => {
  assert.ok(isPlanCall(PLAN, {}));
  const orphan = answer('x', [{ type: 'text', text: 'Plan updated: step 2 of 3 is in progress.' }]);
  assert.deepEqual(stripPlanCalls(orphan, new Set()).message.content, []);
  const other = answer('y', [{ type: 'text', text: 'Planned work' }]);
  assert.equal(stripPlanCalls(other, new Set()), other);
});

test('a step tells how many screenshots it saw, and hands over the last ones', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wootonpad-shots-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 's.jsonl');
  const shot = (id, ...data) => answer(id, data.map(d => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: d } })));
  fs.writeFileSync(file, [
    shot('early', 'before'),
    use('p1', PLAN, items(['Look', 'in_progress'], ['Fix'])),
    shot('s1', 'a', 'b'),
    { type: 'user', message: { content: [{ type: 'image', source: { data: 'pasted' } }] } },
    shot('s2', 'c', 'd'),
    use('p2', PLAN, { advance: true }),
    answer('b', 'text'),
  ].map(r => JSON.stringify(r)).join('\n') + '\n');
  const src = d => `data:image/png;base64,${d}`;
  assert.deepEqual(readPlanShots(file, 'p1'), { 'todo:0': { total: 4, last: ['b', 'c', 'd'].map(src) } });
  assert.deepEqual(readPlanShots(file, 'p1', { stepKey: 'todo:0', keep: Infinity })['todo:0'].last.length, 4);
  assert.deepEqual(readPlanShots(file, 'nope'), {});
});
