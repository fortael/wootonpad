const test = require('node:test');
const assert = require('node:assert/strict');
const { compareLines, patchOf, hunksOfCall, countLines, rowsOf } = require('../src/vue/edit-diff.js');

test('two texts are compared line by line, and what both have stays', () => {
  assert.deepEqual(compareLines('a\nb\nc', 'a\nx\nc'), [' a', '-b', '+x', ' c']);
  assert.deepEqual(compareLines('a\nb\nc\nd', 'a\nc\nd\ne'), [' a', '-b', ' c', ' d', '+e']);
  assert.deepEqual(compareLines('', 'a\nb\n'), ['+a', '+b']);
  assert.deepEqual(compareLines('a\n', ''), ['-a']);
  assert.deepEqual(compareLines('a\na', 'a'), [' a', '-a']);
  assert.deepEqual(compareLines('a', 'a'), [' a']);
});

test('texts too long to compare are all out and all in, not a frozen window', () => {
  const many = mark => Array.from({ length: 1500 }, (_, i) => `${mark}${i}`).join('\n');
  assert.deepEqual(countLines([{ lines: compareLines(many('a'), many('b')) }]), { added: 1500, deleted: 1500 });
});

test('the patch comes from the answer; a new file is all added', () => {
  const hunk = { oldStart: 4, newStart: 4, lines: [' a', '-b', '+c'] };
  assert.deepEqual(patchOf({ filePath: '/p/a.js', originalFile: 'x', structuredPatch: [hunk] }), [hunk]);
  assert.deepEqual(patchOf({ type: 'create', content: 'a\nb\n', structuredPatch: [] })[0].lines, ['+a', '+b']);
  assert.deepEqual(patchOf({ type: 'update', content: 'a', structuredPatch: [] }), []);
  assert.equal(patchOf({ staged: true, structuredPatch: [hunk] }), null);
  assert.equal(patchOf({ stdout: '' }), null);
  assert.equal(patchOf('done'), null);
});

test('without an answer the call itself is compared', () => {
  assert.deepEqual(countLines(hunksOfCall('Edit', { old_string: 'a\nb', new_string: 'a\nc\nd' })), { added: 2, deleted: 1 });
  assert.deepEqual(countLines(hunksOfCall('Write', { content: 'a\nb\n' })), { added: 2, deleted: 0 });
  assert.deepEqual(hunksOfCall('Edit', { old_string: 'a' }), []);
  assert.deepEqual(hunksOfCall('Write', undefined), []);
});

test('rows are numbered as in the file, before and after', () => {
  const [rows] = rowsOf([{ oldStart: 4, newStart: 9, lines: [' a', '-b', '+c', '+d', ' e', '\\ No newline at end of file'] }]);
  assert.deepEqual(rows.map(r => [r.kind, r.before, r.after, r.text]), [
    ['same', 4, 9, 'a'], ['deleted', 5, null, 'b'], ['added', null, 10, 'c'], ['added', null, 11, 'd'], ['same', 6, 12, 'e'],
  ]);
  assert.equal(rowsOf([{ lines: ['+a'] }])[0][0].after, null);
});
