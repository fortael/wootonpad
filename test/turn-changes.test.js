const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { turnMark, editsOf, sumFiles, changeCards, mergeCards, fileLabels } = require('../turn-changes');
const { readSessionChanges } = require('../transcript-window');

const at = minute => new Date(Date.UTC(2026, 0, 1, 10, minute)).toISOString();
const ms = minute => Date.parse(at(minute));
const plus = n => Array.from({ length: n }, (_, i) => `+line ${i}`);
let serial = 0;
const uuid = () => `u${++serial}`;

const prompt = (minute, text = 'do it') => ({
  type: 'user', uuid: uuid(), timestamp: at(minute), message: { role: 'user', content: text },
});
const says = (minute, stop = 'end_turn') => ({
  type: 'assistant', uuid: uuid(), timestamp: at(minute),
  message: { stop_reason: stop, content: [{ type: 'text', text: 'Done.' }] },
});
const edited = (minute, filePath, added, deleted = 0) => ({
  type: 'user', uuid: uuid(), timestamp: at(minute),
  message: { content: [{ type: 'tool_result', tool_use_id: uuid(), content: 'ok' }] },
  toolUseResult: {
    filePath, structuredPatch: [{ lines: [' same', ...plus(added), ...Array(deleted).fill('-gone')] }],
  },
});
const bigTurn = minute => ['a', 'b', 'c'].map(n => edited(minute, `/p/${n}.js`, 60));

function transcript(records, { agents = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'turn-changes-'));
  const file = path.join(dir, 's.jsonl');
  const write = (name, list) => fs.writeFileSync(name, list.map(r => `${JSON.stringify(r)}\n`).join(''));
  write(file, records);
  const agentsDir = path.join(dir, 'subagents');
  fs.mkdirSync(agentsDir);
  for (const [name, list] of Object.entries(agents)) write(path.join(agentsDir, `agent-${name}.jsonl`), list);
  return { file, agentsDir, read: () => readSessionChanges(file, agentsDir) };
}

test('only what a person said starts a turn', () => {
  assert.equal(turnMark(prompt(0)), 'prompt');
  assert.equal(turnMark(prompt(0, '[Request interrupted by user for tool use]')), 'interrupt');
  assert.equal(turnMark(prompt(0, '<task-notification>\n<task-id>1</task-id>')), null);
  assert.equal(turnMark({ ...prompt(0), isMeta: true }), null);
  assert.equal(turnMark({ ...prompt(0), isCompactSummary: true }), null);
  assert.equal(turnMark(edited(0, '/p/a.js', 1)), null);
});

test('edits come from the edit tools and from shell commands', () => {
  assert.deepEqual(editsOf(edited(0, '/p/a.js', 2, 1)), [{ path: '/p/a.js', added: 2, deleted: 1, status: 'modified' }]);
  assert.deepEqual(
    editsOf({ toolUseResult: { type: 'create', filePath: '/p/n.js', content: 'a\nb\n', structuredPatch: [] } }),
    [{ path: '/p/n.js', added: 2, deleted: 0, status: 'added' }],
  );
  assert.deepEqual(editsOf({
    toolUseResult: {
      stdout: '',
      bashEditDiff: {
        files: [{ filePath: '/p/a.js', deleted: true, hunks: [{ lines: ['-x'] }] }],
        changedFiles: ['/p/a.js', '/p/b.js'], changedLines: [null, { added: 5, removed: 4 }], moreFiles: 1,
      },
    },
  }), [
    { path: '/p/a.js', added: 0, deleted: 1, status: 'deleted' },
    { path: '/p/b.js', added: 5, deleted: 4, status: 'modified' },
  ]);
});

test('scratch files, Claude\'s own files and held edits are left out', () => {
  assert.deepEqual(editsOf(edited(0, '/private/tmp/x/run.py', 9)), []);
  assert.deepEqual(editsOf(edited(0, '/Users/me/.claude/projects/-p/memory/MEMORY.md', 9)), []);
  assert.equal(editsOf(edited(0, '/p/.claude/settings.json', 9)).length, 1);
  const held = edited(0, '/p/a.js', 9);
  held.toolUseResult.staged = true;
  assert.deepEqual(editsOf(held), []);
});

test('files add up, biggest first, and one made and deleted is gone', () => {
  const file = (p, added, deleted, status) => ({ path: p, added, deleted, status });
  assert.deepEqual(sumFiles([
    file('/a', 1, 0, 'modified'), file('/b', 5, 5, 'modified'), file('/a', 2, 1, 'modified'),
    file('/t', 9, 0, 'added'), file('/t', 0, 9, 'deleted'),
  ]), [file('/b', 5, 5, 'modified'), file('/a', 3, 1, 'modified')]);
});

test('a small turn gets no card, a large one does', () => {
  const { read } = transcript([
    prompt(0), edited(1, '/p/a.js', 500), says(2),          // many lines, one file
    prompt(3), edited(4, '/p/a.js', 1), edited(4, '/p/b.js', 1), edited(4, '/p/c.js', 1), says(5),
    prompt(6), ...bigTurn(7), says(8),
  ]);
  const cards = read();
  assert.equal(cards.length, 1);
  assert.equal(cards[0].added, 180);
  assert.equal(cards[0].doneAt, ms(8));
  assert.equal(cards[0].nextAt, 0);
});

test('a finished plan gets a card whatever its size, counted from its start', () => {
  const step = { key: 's', status: 'completed' };
  const work = {
    turns: [{ id: '1', at: 10, endedAt: 19 }, { id: '2', at: 20, endedAt: 29 }],
    edits: [
      { at: 5, files: [{ path: '/before', added: 1, deleted: 0, status: 'modified' }] },
      { at: 15, files: [{ path: '/a', added: 1, deleted: 0, status: 'modified' }] },
      { at: 25, files: [{ path: '/b', added: 1, deleted: 0, status: 'modified' }] },
    ],
  };
  const cards = changeCards({ ...work, plans: [{ startedAt: 12, doneAt: 26, steps: [step, step] }] });
  assert.deepEqual(cards.map(c => c.files.map(f => f.path)), [['/a', '/b']]);
  assert.deepEqual(changeCards({ ...work, plans: [{ startedAt: 12, doneAt: 0, steps: [step, step] }] }), []);
  assert.deepEqual(changeCards({ ...work, plans: [{ startedAt: 12, doneAt: 26, steps: [step] }] }), []);
});

test('a turn still running has no card until it ends', () => {
  const records = [prompt(0), ...bigTurn(1), says(2, 'tool_use')];
  const { file, read } = transcript(records);
  assert.deepEqual(read(), []);
  fs.appendFileSync(file, `${JSON.stringify(edited(3, '/p/d.js', 10))}\n${JSON.stringify(says(4))}\n`);
  const [card] = read();
  assert.equal(card.files.length, 4);
  assert.equal(card.added, 190);
});

test('a turn stopped by hand is over', () => {
  const { read } = transcript([
    prompt(0), says(1, 'tool_use'), ...bigTurn(2), prompt(3, '[Request interrupted by user]'),
  ]);
  assert.equal(read()[0].doneAt, ms(3));
});

test('subagents\' edits belong to the turn that sent them', () => {
  const { read } = transcript([prompt(0), says(5), prompt(6), says(7)], {
    agents: { x: bigTurn(2).map(r => ({ ...r, isSidechain: true })) },
  });
  const cards = read();
  assert.equal(cards.length, 1);
  assert.equal(cards[0].doneAt, ms(5));
});

test('history written into the file twice counts once', () => {
  const turn = [prompt(0), ...bigTurn(1), says(2)];
  const { read } = transcript([...turn, prompt(3), says(4), ...turn, prompt(5), says(6)]);
  const cards = read();
  assert.equal(cards.length, 1);
  assert.equal(cards[0].added, 180);
  assert.equal(cards[0].doneAt, ms(2));
});

test('cards go down the transcript in the order they were done', () => {
  const plans = [{ id: 'p1', startedAt: 1, doneAt: 5 }, { id: 'p2', startedAt: 12, doneAt: 0 }];
  const merged = mergeCards(plans, [{ id: 'c1', doneAt: 9, nextAt: 11 }]);
  assert.deepEqual(merged.map(c => [c.id, c.nextAt]), [['p1', 12], ['c1', 11], ['p2', 0]]);
});

test('a file is named by its folder too only when another shares its name', () => {
  assert.deepEqual(fileLabels(['/p/a/x.ts', '/p/b/x.ts', '/p/y.ts', '/q/b/x.ts']), [
    { name: 'x.ts', folder: 'a' }, { name: 'x.ts', folder: 'p/b' },
    { name: 'y.ts', folder: '' }, { name: 'x.ts', folder: 'q/b' },
  ]);
});
