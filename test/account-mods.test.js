const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { readMods, copyPlan, marketplaceArg } = require('../account-mods.js');

function write(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data));
}

// A Claude home with one mod, one ordinary plugin and one project-scoped mod.
function home() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acct-mods-'));
  const modDir = path.join(dir, 'plugins', 'cache', 'my-mods', 'robot', '0.1.0');
  const plainDir = path.join(dir, 'plugins', 'cache', 'gh', 'plain', '1.0.0');
  const projDir = path.join(dir, 'plugins', 'cache', 'my-mods', 'local', '0.1.0');
  write(path.join(modDir, 'hooks', 'hooks.json'), { modules: ['./register.tsx'] });
  write(path.join(plainDir, 'hooks', 'hooks.json'), { hooks: { Stop: [] } });
  write(path.join(projDir, 'hooks', 'hooks.json'), { modules: ['./register.tsx'] });
  write(path.join(dir, 'plugins', 'installed_plugins.json'), {
    version: 2,
    plugins: {
      'robot@my-mods': [{ scope: 'user', installPath: modDir, version: '0.1.0' }],
      'plain@gh': [{ scope: 'user', installPath: plainDir }],
      'local@my-mods': [{ scope: 'project', installPath: projDir, projectPath: '/x' }],
    },
  });
  write(path.join(dir, 'plugins', 'known_marketplaces.json'), {
    'my-mods': { source: { source: 'directory', path: '/home/me/my-mods' } },
    gh: { source: { source: 'github', repo: 'o/r' } },
  });
  return dir;
}

function emptyHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'acct-empty-'));
}

test('only user-scoped plugins with a hooks module count as mods', () => {
  const mods = readMods(home());
  assert.deepEqual(mods.map(m => m.key), ['robot@my-mods']);
  assert.equal(mods[0].marketplaceSource, '/home/me/my-mods');
});

test('copying into an empty account adds the marketplace and installs the mod', () => {
  const plan = copyPlan(home(), emptyHome());
  assert.deepEqual(plan.marketplaces, [{ name: 'my-mods', source: '/home/me/my-mods' }]);
  assert.equal(plan.mods[0].installed, false);
  assert.equal(plan.mods[0].copyable, true);
});

test('a mod the target already has is not copied again', () => {
  const from = home();
  const plan = copyPlan(from, from);
  assert.equal(plan.mods[0].installed, true);
  assert.deepEqual(plan.marketplaces, []);
});

test('marketplace sources map onto what `marketplace add` takes', () => {
  assert.equal(marketplaceArg({ source: 'github', repo: 'o/r' }), 'o/r');
  assert.equal(marketplaceArg({ source: 'directory', path: '/p' }), '/p');
  assert.equal(marketplaceArg({ source: 'git', url: 'https://x/y.git' }), 'https://x/y.git');
  assert.equal(marketplaceArg({ source: 'npm', package: 'z' }), null);
  assert.equal(marketplaceArg(null), null);
});
