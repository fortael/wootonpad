const test = require('node:test');
const assert = require('node:assert/strict');
const {
  handleModMessage, modState, hasModPanes, invalidates, onModPaneOpened,
} = require('../src/vue/mod-surface.js');
const { cssColor, space, boxStyle, textStyle } = require('../src/vue/mod-style.js');

const panes = (list, shown = null) => ({
  type: 'system', subtype: 'ui_panes', panes: list, shown_id: shown, focused_id: null,
});

test('a ui_panes push becomes the session roster and announces new panes once', () => {
  const opened = [];
  const off = onModPaneOpened((id, pane) => opened.push(`${id}:${pane.id}`));
  handleModMessage('s-roster', panes([{ id: 'limit-robot', title: 'Лимит', plugin: 'limit-robot' }], 'limit-robot'));
  handleModMessage('s-roster', panes([{ id: 'limit-robot', title: 'Лимит', plugin: 'limit-robot' }], 'limit-robot'));
  off();
  assert.equal(hasModPanes('s-roster'), true);
  assert.equal(modState('s-roster').shownId, 'limit-robot');
  assert.deepEqual(opened, ['s-roster:limit-robot']);

  handleModMessage('s-roster', panes([]));
  assert.equal(hasModPanes('s-roster'), false);
});

test('a status line is pinned per plugin and cleared by null', () => {
  handleModMessage('s-status', { type: 'system', subtype: 'ui_status', plugin: 'a', text: 'one' });
  handleModMessage('s-status', { type: 'system', subtype: 'ui_status', plugin: 'b', text: 'two' });
  handleModMessage('s-status', { type: 'system', subtype: 'ui_status', plugin: 'a', text: null });
  assert.deepEqual({ ...modState('s-status').statuses }, { b: 'two' });
});

test('messages that are not mod pushes change nothing', () => {
  handleModMessage('s-none', { type: 'system', subtype: 'init' });
  handleModMessage('s-none', { type: 'assistant', message: {} });
  assert.equal(modState('s-none'), null);
});

test('an invalidation without a list names every site; with one, only those', () => {
  handleModMessage('s-inv', { type: 'system', subtype: 'ui_invalidate', event: 'ui.render' });
  const all = modState('s-inv').invalidated;
  assert.equal(all.epoch, 1);
  assert.equal(invalidates(all, 'Pane', 'x'), true);

  handleModMessage('s-inv', {
    type: 'system', subtype: 'ui_invalidate', event: 'ui.render',
    instances: [{ surface: 'desktop', component: 'Pane', instance_id: 'limit-robot' }],
  });
  const some = modState('s-inv').invalidated;
  assert.equal(some.epoch, 2);
  assert.equal(invalidates(some, 'Pane', 'limit-robot'), true);
  assert.equal(invalidates(some, 'AbovePrompt', 'above-prompt'), false);
});

test('colours: theme keys, Ink names and CSS colours pass; anything else does not', () => {
  assert.equal(cssColor('error'), 'var(--status-danger)');
  assert.equal(cssColor('yellow'), '#d29922');
  assert.equal(cssColor('ansi:red'), '#f85149');
  assert.equal(cssColor('#3fb950'), '#3fb950');
  assert.equal(cssColor('rgb(1, 2, 3)'), 'rgb(1, 2, 3)');
  assert.equal(cssColor('red; background: url(x)'), undefined);
  assert.equal(cssColor(undefined), undefined);
});

test('cells become ch across and rows down; named steps are pixels', () => {
  assert.equal(space(2, 'x'), '2ch');
  assert.equal(space(1, 'y'), 'calc(1 * var(--mod-row, 1.45em))');
  assert.equal(space('md', 'y'), '8px');
  const col = boxStyle({ flexDirection: 'column', gap: 1, paddingX: 2 });
  assert.equal(col.gap, 'calc(1 * var(--mod-row, 1.45em))');
  assert.equal(col.paddingLeft, '2ch');
  assert.equal(boxStyle({ flexDirection: 'row', gap: 1 }).gap, '1ch');
  assert.equal(boxStyle({ display: 'none' }).display, 'none');
});

test('text styles follow the props a mod sets', () => {
  const s = textStyle({ bold: true, dimColor: true, color: 'green', strikethrough: true, underline: true });
  assert.equal(s.fontWeight, 600);
  assert.equal(s.opacity, 0.6);
  assert.equal(s.color, '#3fb950');
  assert.equal(s.textDecoration, 'underline line-through');
  assert.equal(textStyle({ weight: 'medium' }).fontWeight, 500);
});

test('an Svg box is the mod\'s size, shrinking with its proportions', () => {
  const { svgBoxStyle } = require('../src/vue/mod-style.js');
  const s = svgBoxStyle({ width: 118, height: 75 });
  assert.equal(s.width, '118px');
  assert.equal(s.height, 'auto');
  assert.equal(s.aspectRatio, '118 / 75');
  assert.equal(s.maxWidth, '100%');
  assert.equal(svgBoxStyle({ height: 40 }).height, '40px');
});
