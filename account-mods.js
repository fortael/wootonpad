// Mods one account has, and what it takes to give them to another.
//
// A mod is a plugin whose hooks module draws or hooks the CLI from TypeScript:
// its `hooks/hooks.json` lists `modules`, where an ordinary plugin's lists
// shell hooks. Every account keeps its own — the CLI reads plugins out of its
// CLAUDE_CONFIG_DIR — so the account page offers to copy the default account's
// into another one.
//
// Copying is not a file copy. A plugin is installed from a marketplace, and
// the target account may not know that marketplace yet; the CLI is the only
// thing that should write its plugin files. So this module reads both homes
// and returns the plan — which marketplaces to add, which mods to install —
// and main.js runs it as `claude plugin …` under the target account.

const fs = require('fs');
const path = require('path');

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/** Whether the plugin at `dir` is a mod: its hooks file names a module. */
function isModDir(dir) {
  if (!dir) return false;
  const hooks = readJson(path.join(dir, 'hooks', 'hooks.json'));
  return Array.isArray(hooks?.modules) && hooks.modules.length > 0;
}

/**
 * The argument `claude plugin marketplace add` takes for a marketplace, from
 * the source the account recorded for it; null when it has no such form.
 */
function marketplaceArg(source) {
  if (!source || typeof source !== 'object') return null;
  if (source.source === 'github' && source.repo) return source.repo;
  if (source.source === 'directory' && source.path) return source.path;
  if ((source.source === 'git' || source.source === 'url') && source.url) return source.url;
  return null;
}

/**
 * The user-scoped mods installed in an account, by `name@marketplace`.
 * Project-scoped ones belong to a checkout, not to the account, and are left
 * where they are.
 */
function readMods(configDir) {
  const installed = readJson(path.join(configDir, 'plugins', 'installed_plugins.json'))?.plugins || {};
  const known = readJson(path.join(configDir, 'plugins', 'known_marketplaces.json')) || {};
  const mods = [];
  for (const [key, entries] of Object.entries(installed)) {
    const user = (Array.isArray(entries) ? entries : []).find(e => e?.scope === 'user');
    if (!user || !isModDir(user.installPath)) continue;
    const at = key.lastIndexOf('@');
    const name = at > 0 ? key.slice(0, at) : key;
    const marketplace = at > 0 ? key.slice(at + 1) : '';
    const source = known[marketplace]?.source || null;
    mods.push({
      key,
      name,
      marketplace,
      version: user.version || '',
      marketplaceSource: marketplaceArg(source),
    });
  }
  mods.sort((a, b) => a.name.localeCompare(b.name));
  return mods;
}

/** Every plugin key installed in an account at the user scope. */
function userPluginKeys(configDir) {
  const installed = readJson(path.join(configDir, 'plugins', 'installed_plugins.json'))?.plugins || {};
  return new Set(Object.entries(installed)
    .filter(([, entries]) => Array.isArray(entries) && entries.some(e => e?.scope === 'user'))
    .map(([key]) => key));
}

/**
 * What copying `fromDir`'s mods into `toDir` would do.
 *
 * @returns {{ mods: object[], marketplaces: {name: string, source: string}[] }}
 *   every mod of the source with `installed` (already in the target) and
 *   `copyable` (its marketplace can be added there); the marketplaces the
 *   target lacks, each once, for the mods still to copy.
 */
function copyPlan(fromDir, toDir) {
  const targetKeys = userPluginKeys(toDir);
  const targetMarkets = readJson(path.join(toDir, 'plugins', 'known_marketplaces.json')) || {};
  const mods = readMods(fromDir).map(m => ({
    ...m,
    installed: targetKeys.has(m.key),
    copyable: !!m.marketplace && (!!targetMarkets[m.marketplace] || !!m.marketplaceSource),
  }));
  const marketplaces = [];
  for (const m of mods) {
    if (m.installed || !m.copyable || targetMarkets[m.marketplace]) continue;
    if (marketplaces.some(x => x.name === m.marketplace)) continue;
    marketplaces.push({ name: m.marketplace, source: m.marketplaceSource });
  }
  return { mods, marketplaces };
}

module.exports = { readMods, copyPlan, isModDir, marketplaceArg };
