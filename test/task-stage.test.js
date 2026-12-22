const test = require('node:test');
const assert = require('node:assert/strict');
const { taskStage } = require('../src/vue/task-stage.js');
const { LUCIDE_ICONS, ...rest } = require('../src/vue/lucide-icons.js');

const names = (tone, list, state = '') => {
  for (const text of list) assert.equal(taskStage({ text, state }).tone, tone, text);
};

test('a status is coloured by its name', () => {
  names('doing', ['In Progress', 'IN_PROGRESS', 'InProgress', 'in-process', 'Processing', 'Dev', 'In development', 'Developing', 'Ready for dev', 'Dev done', 'WIP', 'В работе', 'В разработке']);
  names('review', ['Testing', 'Ready for test', 'In QA', 'Retest', 'Code Review', 'In review', 'Waiting for review', 'Reviewing', 'Dev review', 'Deployed to test', 'Testing done', 'Verification', 'Тестирование', 'На проверке', 'Готово к тестированию']);
  names('done', ['Done', 'Released', 'Deployed', 'Closed', 'Resolved', 'Completed', 'Merged', 'Processed', 'In production', 'Готово', 'Закрыта']);
  names('todo', ['Cancelled', "Won't do", 'On hold', 'Blocked'], 'done');
});

test('words that only look like one', () => {
  names('', ['To be released', 'Not done', 'Not started', 'Latest', 'Waiting for device', 'Preview', '', 'Backlog']);
  assert.equal(taskStage(null).tone, '');
});

test('the category decides when the name says nothing', () => {
  names('doing', ['To be released', 'Waiting for customer'], 'doing');
  names('todo', ['Backlog', 'Open'], 'todo');
  names('done', ['Archived', 'Testing done', 'Dev done'], 'done');
  names('done', ['Processed'], 'doing');
});

test('every stage has a glyph the app carries', () => {
  const icons = LUCIDE_ICONS || Object.values(rest).find(v => v && typeof v === 'object');
  const all = [['Dev', 'hammer'], ['QA', 'flask-conical'], ['Review', 'eye'], ['Done', 'circle-check'], ['Blocked', 'circle-pause'], ['Rejected', 'circle-x']];
  for (const [text, icon] of all) {
    assert.equal(taskStage({ text }).icon, icon);
    assert.ok(icons[icon], icon);
  }
  assert.ok(icons[taskStage({ text: 'New', state: 'todo' }).icon]);
});
