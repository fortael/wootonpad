const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'accent.js'), 'utf8');

/** The script as a page runs it, with what it put on <html>. */
function load(stored) {
  const props = new Map();
  const storage = new Map(stored === undefined ? [] : [['accentColor', stored]]);
  const window = {};
  vm.runInNewContext(source, {
    window,
    document: { documentElement: { style: {
      setProperty: (k, v) => props.set(k, v),
      removeProperty: (k) => props.delete(k),
    } } },
    localStorage: { getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v) },
  });
  return { window, storage, base: () => props.get('--accent-base') };
}

test('the kept accent is on the page as soon as the script has run', () => {
  assert.strictEqual(load('#5b9dff').base(), '#5b9dff');
  assert.strictEqual(load().base(), undefined);
});

test('anything that is not a #rrggbb is the default', () => {
  for (const bad of ['red', '#fff', 'url(x)', '']) assert.strictEqual(load(bad).base(), undefined);
});

test('a preview is not kept, an applied accent is', () => {
  const page = load();
  page.window._previewAccent('#3DBD84');
  assert.strictEqual(page.base(), '#3dbd84');
  assert.strictEqual(page.storage.get('accentColor'), undefined);
  page.window._applyAccent('#5b9dff');
  assert.strictEqual(page.storage.get('accentColor'), '#5b9dff');
});

test('the default is the same in the script and the stylesheet', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'style.css'), 'utf8');
  assert.strictEqual(css.match(/--accent-base: (#[0-9a-f]{6})/)[1], load().window.ACCENT_DEFAULT);
});
