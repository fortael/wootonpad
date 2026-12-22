const test = require('node:test');
const assert = require('node:assert/strict');
const { matchProjectPaths, projectName } = require('../src/vue/project-search.js');

const projects = [
  { projectPath: '/Users/demo/Projects/wootonpad' },
  { projectPath: '/Users/demo/Projects/notes-site' },
  { projectPath: '/Users/demo/work/invoices' },
  { projectPath: '/srv/deploy/wootonpad-staging' },
];

const paths = (query) => [...matchProjectPaths(projects, query)];

test('matches on the project name', () => {
  assert.deepEqual(paths('invoices'), ['/Users/demo/work/invoices']);
});

test('matching is case-insensitive and partial', () => {
  assert.deepEqual(paths('WOOTON'), [
    '/Users/demo/Projects/wootonpad',
    '/srv/deploy/wootonpad-staging',
  ]);
});

test('matches on the folder the project sits in', () => {
  assert.deepEqual(paths('work'), ['/Users/demo/work/invoices']);
});

// The whole path would match every project on the machine for these two, which
// is the reason folder matching starts below the home directory.
test('the home directory is not part of the folder', () => {
  assert.deepEqual(paths('users'), []);
  assert.deepEqual(paths('demo'), []);
});

test('a name that only the path carries still matches from the folder', () => {
  assert.deepEqual(paths('deploy'), ['/srv/deploy/wootonpad-staging']);
});

test('an empty query matches nothing', () => {
  assert.deepEqual(paths(''), []);
  assert.deepEqual(paths('   '), []);
  assert.deepEqual([...matchProjectPaths(projects, null)], []);
});

test('survives a missing or malformed project list', () => {
  assert.deepEqual([...matchProjectPaths(null, 'x')], []);
  assert.deepEqual([...matchProjectPaths([{}, { projectPath: '' }], 'x')], []);
});

test('projectName is the last segment, trailing slash or not', () => {
  assert.equal(projectName('/Users/demo/Projects/wootonpad'), 'wootonpad');
  assert.equal(projectName('/Users/demo/Projects/wootonpad/'), 'wootonpad');
  assert.equal(projectName(''), '');
  assert.equal(projectName('C:\\Users\\u\\wootonpad'), 'wootonpad');
});

// The palette matches loosely (src/vue/fuzzy-match.js); the tabs do not. A
// list you can see the whole of wants the tight answer.
test('tab search stays substring — initials do not match', () => {
  assert.deepEqual(paths('wp'), []);
});
