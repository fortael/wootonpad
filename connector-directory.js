// The connector directory of claude.ai, for the account page's "Add connector".
//
// The same public list the CLI reads (`/api/directory/servers`, no sign-in
// needed). What comes back is trimmed to what a row shows and what connecting
// needs; the whole answer is several megabytes.
//
// A connector is reached in one of two ways:
//   'cli'  the account's own CLI adds the server and signs in to it, in the
//          browser. It then belongs to this Claude home only.
//   'web'  the service lets only claude.ai sign in (Google, anything that
//          wants an OAuth client of your own). It is connected on claude.ai
//          and reaches every client signed in as that person.

const DIRECTORY_URL = 'https://api.anthropic.com/api/directory/servers';
const PAGE_SIZE = 500;
const MAX_PAGES = 10;
const FRESH_MS = 60 * 60 * 1000;
const TIMEOUT_MS = 20000;

function isHttps(url) {
  try { return new URL(url).protocol === 'https:'; } catch { return false; }
}

// Google's servers turn away a client they were not told about beforehand, and
// the directory does not say so.
function onlyThroughClaude(entry, remote) {
  if (!(entry.works_with || []).includes('claude-code')) return true;
  if ((remote.required_fields || []).some(f => f?.field !== 'url')) return true;
  try { return new URL(remote.url).hostname.endsWith('.googleapis.com'); } catch { return false; }
}

// Slack signs in only a client registered with it; the directory gives that
// client in the command it suggests, and nowhere else.
function oauthFrom(copyText) {
  const text = String(copyText || '');
  const clientId = /--client-id[ =](\S+)/.exec(text)?.[1];
  if (!clientId || /^(YOUR|<|\$|\{)/i.test(clientId)) return null;
  const port = Number(/--callback-port[ =](\d+)/.exec(text)?.[1]);
  return { clientId, ...(port ? { callbackPort: port } : {}) };
}

function serverName(name) {
  const slug = String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return slug.slice(0, 64) || 'connector';
}

function trimEntry(entry) {
  const remote = entry?.remote;
  if (entry?.type !== 'remote' || !remote || !entry.id || !entry.name) return null;
  const options = (remote.url_options || [])
    .filter(o => isHttps(o?.url))
    .map(o => ({ url: o.url, label: o.label || o.url, description: o.description || '' }));
  const url = isHttps(remote.url) ? remote.url : '';
  const urlField = (remote.required_fields || []).find(f => f?.field === 'url');
  const reachable = url || options.length || urlField;
  return {
    id: entry.id,
    name: entry.display_name || entry.name,
    serverName: serverName(entry.slug || entry.name),
    summary: entry.one_liner || entry.description || '',
    description: entry.description || '',
    author: entry.author?.name || '',
    categories: entry.categories || [],
    via: !reachable || onlyThroughClaude(entry, remote) ? 'web' : 'cli',
    url,
    options,
    // The address is the customer's own: asked for, with where to find it.
    ownUrl: !url && !options.length && urlField
      ? { pattern: remote.url_regex || '', help: isHttps(urlField.source_url) ? urlField.source_url : '' } : null,
    transport: remote.transport === 'sse' ? 'sse' : 'http',
    needsSignIn: remote.auth_posture ? remote.auth_posture !== 'no_auth' : !remote.is_authless,
    oauth: oauthFrom(entry.claude_code_copy_text),
    directoryUrl: isHttps(entry.directory_url) ? entry.directory_url : 'https://claude.ai/customize/connectors',
    rank: entry.popularity_rank ?? Number.MAX_SAFE_INTEGER,
  };
}

/** Most used first; a match in the name goes before one in the description. */
function searchConnectors(entries, query, limit = 40) {
  const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
  const found = [];
  for (const entry of entries) {
    const name = entry.name.toLowerCase();
    const rest = `${name} ${entry.summary} ${entry.description} ${entry.author} ${entry.categories.join(' ')}`.toLowerCase();
    if (!words.every(w => rest.includes(w))) continue;
    found.push({ entry, inName: words.length > 0 && words.every(w => name.includes(w)) });
  }
  found.sort((a, b) => Number(b.inName) - Number(a.inName) || a.entry.rank - b.entry.rank);
  return { total: found.length, connectors: found.slice(0, limit).map(f => f.entry) };
}

/**
 * What to hand `claude mcp add-json` for one connector. The renderer names a
 * connector and at most an address; the address counts only if the directory
 * offers it or its pattern allows it.
 */
function connectorDefinition(entry, chosenUrl) {
  if (entry.via !== 'cli') throw new Error(`${entry.name} is connected on claude.ai.`);
  let url = entry.url;
  if (!url && entry.options.length) {
    url = entry.options.find(o => o.url === chosenUrl)?.url;
    if (!url) throw new Error('Pick which address to use.');
  } else if (!url) {
    const typed = String(chosenUrl || '').trim();
    if (!isHttps(typed)) throw new Error('Enter your https:// address for this service.');
    let allowed = true;
    try { allowed = !entry.ownUrl?.pattern || new RegExp(entry.ownUrl.pattern).test(typed); } catch {}
    if (!allowed) throw new Error(`That is not an address of ${entry.name}.`);
    url = typed;
  }
  return {
    name: entry.serverName,
    type: entry.transport,
    url,
    ...(entry.oauth ? { oauth: entry.oauth } : {}),
  };
}

// ── The list itself, kept for an hour ───────────────────────────────

let kept = null;       // { at, entries }
let loading = null;

async function fetchDirectory(fetchImpl) {
  const entries = new Map();
  let cursor = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const query = new URLSearchParams({ limit: String(PAGE_SIZE), visibility: 'commercial' });
    if (cursor) query.set('cursor', cursor);
    const res = await fetchImpl(`${DIRECTORY_URL}?${query}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) throw new Error(`The connector directory answered ${res.status}.`);
    const body = await res.json();
    for (const raw of body.servers || []) {
      const entry = trimEntry(raw);
      if (entry) entries.set(entry.id, entry);
    }
    cursor = body.next_cursor;
    if (!cursor) break;
  }
  return [...entries.values()];
}

async function loadDirectory(fetchImpl = fetch) {
  if (kept && Date.now() - kept.at < FRESH_MS) return kept.entries;
  loading ??= fetchDirectory(fetchImpl)
    .then((entries) => { kept = { at: Date.now(), entries }; return entries; })
    .finally(() => { loading = null; });
  try {
    return await loading;
  } catch (err) {
    if (kept) return kept.entries;   // an old list beats none
    throw err;
  }
}

module.exports = {
  loadDirectory, fetchDirectory, trimEntry, searchConnectors, connectorDefinition, serverName, oauthFrom,
};
