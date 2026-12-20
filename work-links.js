// What a branch is for: its task in the tracker and its merge requests.
//
// The task's number is read out of text people write anyway — a working tree's
// label, a branch name. Links are kept in the repository's own git config,
// several to a branch:
//
//   [branch "feature/DEV-123-retry"]
//       wooton-link = https://gitlab.com/group/app/-/merge_requests/42
//
// Git moves that section when the branch is renamed and drops it when the
// branch is deleted, every working tree sees it, and anything on the machine
// can read it: git config --get-all "branch.<name>.wooton-link".
//
// Pure, and shared by main and the renderer.

const LINK_KEY = 'wooton-link';

// DEV-123: a Jira project key and a number, standing on its own.
const TASK_KEY = /(?<![A-Za-z0-9])([A-Z][A-Z0-9_]+-[1-9]\d*)(?![A-Za-z0-9])/g;
// The same shape, and nobody's task.
const NOT_A_TASK = /^(UTF|SHA|ISO|RFC|MD|AES|RSA|CVE|HTTP|ES|GPT)-/;

/** A line of text cut into plain pieces and task numbers. */
function splitTasks(text) {
  const line = String(text || '');
  const out = [];
  let from = 0;
  for (const m of line.matchAll(TASK_KEY)) {
    if (NOT_A_TASK.test(m[1])) continue;
    if (m.index > from) out.push({ text: line.slice(from, m.index) });
    out.push({ text: m[1], key: m[1] });
    from = m.index + m[1].length;
  }
  if (from < line.length) out.push({ text: line.slice(from) });
  return out;
}

const taskKeys = text => [...new Set(splitTasks(text).filter(p => p.key).map(p => p.key))];

/**
 * Where a task lives. `base` is whatever address of the tracker was at hand: a
 * Jira site, or a board in it. `{key}` in it says where the number goes, for
 * trackers that are not Jira.
 */
function taskUrl(key, base) {
  let site = String(base || '').trim();
  if (!site || !key) return '';
  if (!/^[a-z]+:\/\//i.test(site)) site = `https://${site}`;
  if (!isWebUrl(site.replace('{key}', 'A-1'))) return '';
  if (site.includes('{key}')) return site.replaceAll('{key}', encodeURIComponent(key));
  // A board's address is the site's plus where the board is. The site itself
  // may sit under a path: https://company.com/jira/browse/DEV-1.
  // A cloud site is always at the root of its host.
  if (/^https?:\/\/[^/]+\.atlassian\.net(\/|$)/i.test(site)) site = new URL(site).origin;
  site = site.replace(/[?#].*$/, '')
    .replace(/\/(jira\/(software|core|servicedesk|dashboards|your-work|projects)|secure|browse|projects|issues)(\/.*)?$/, '');
  return `${site.replace(/\/+$/, '')}/browse/${encodeURIComponent(key)}`;
}

function isWebUrl(url) {
  if (/\s/.test(String(url || ''))) return false;
  try { return /^https?:$/.test(new URL(url).protocol); } catch { return false; }
}

const REQUEST = /^https?:\/\/[^/]+\/(.+?)(?:\/-)?\/(merge_requests|pull|pulls|pull-requests)\/(\d+)(?=$|[/?#])/;

/** What a saved link is, and how to call it in a word. */
function describeLink(url) {
  const req = String(url).match(REQUEST);
  if (req) {
    const merge = req[2] === 'merge_requests';
    return { url, kind: 'request', label: `${merge ? '!' : '#'}${req[3]}`, project: req[1] };
  }
  const task = String(url).match(/\/(?:browse|issue|issues)\/([A-Z][A-Z0-9_]+-\d+)(?=$|[/?#])/)
    || String(url).match(/[?&]selectedIssue=([A-Z][A-Z0-9_]+-\d+)/);
  if (task) return { url, kind: 'task', label: task[1] };
  let host = url;
  try { host = new URL(url).host.replace(/^www\./, ''); } catch { /* shown as it is */ }
  return { url, kind: 'link', label: host };
}

/** A request's address without the tab of it that was open. */
function cleanLink(url) {
  const text = String(url || '').trim();
  return text.match(REQUEST)?.[0] || text;
}

/**
 * A link out of what was typed: an address, a task's number, or a request's as
 * `!42`. The last two need to know the tracker and the repository.
 */
function expandLink(text, { base = '', remotes = [] } = {}) {
  const typed = String(text || '').trim();
  if (taskKeys(typed)[0] === typed && typed) {
    const url = taskUrl(typed, base);
    return url ? { url } : { error: `Set the Jira address in Settings → Integrations, or give the full link of ${typed}` };
  }
  const number = typed.match(/^[!#](\d+)$/)?.[1];
  if (number) {
    // An ssh alias has no dot in it and is no address for a browser.
    const at = remotes.map(r => String(r).match(/^(?:https?:\/\/|ssh:\/\/)?(?:[^@/]+@)?([^/:]+\.[^/:]+)(?::\d+(?=\/))?[/:](.+?)(?:\.git)?\/?$/)).find(Boolean);
    if (!at) return { error: `Give the full link of ${typed}: this repository's remote does not say where it is` };
    return { url: `https://${at[1]}/${at[2]}/${/github/i.test(at[1]) ? 'pull' : '-/merge_requests'}/${number}` };
  }
  return isWebUrl(typed) ? { url: cleanLink(typed) } : { error: `Not a link, a task number or a request number: ${typed}` };
}

/**
 * The work a tree is for. Its tasks: the ones its label names — its branch,
 * when the label names none — and every one saved by hand.
 */
function workOf(tree, base) {
  const links = (tree?.links || []).map(describeLink);
  const saved = links.filter(l => l.kind === 'task');
  const named = [taskKeys(tree?.alias), taskKeys(tree?.branch)].find(k => k.length) || [];
  const keys = [...new Set([...named, ...saved.map(l => l.label)])];
  return {
    tasks: keys.map(key => ({ key, url: saved.find(l => l.label === key)?.url || taskUrl(key, base) })),
    links,
  };
}

// ── Noticing a request being opened ───────────────────────────────

const OPENS_REQUEST = /\b(glab\s+mr\s+(create|new)|gh\s+pr\s+(create|new)|git\s+(-\S+\s+\S+\s+)*push)\b/;
const REQUEST_TOOL = /create_(merge|pull)_request$/;

/** Links to requests a tool call has just opened, or none. */
function openedRequests({ tool_name: tool, tool_input: input, tool_response: response } = {}) {
  const runs = tool === 'Bash' && OPENS_REQUEST.test(input?.command || '');
  if (!runs && !REQUEST_TOOL.test(tool || '')) return [];
  const text = typeof response === 'string' ? response
    : [response?.stdout, response?.stderr].filter(Boolean).join('\n') || JSON.stringify(response ?? '');
  const urls = text.match(/https?:\/\/[^\s"'<>\\)\]]+/g) || [];
  return [...new Set(urls.filter(u => REQUEST.test(u)).map(cleanLink))];
}

/** Is this request in the repository with these remotes? By path: hosts have aliases. */
function requestIsIn(url, remotes) {
  const project = describeLink(url).project?.toLowerCase();
  return !!project && (remotes || []).some((r) => {
    const at = String(r).toLowerCase().replace(/\/+$/, '').replace(/\.git$/, '');
    return at.endsWith(`/${project}`) || at.endsWith(`:${project}`);
  });
}

module.exports = {
  LINK_KEY, splitTasks, taskKeys, taskUrl, isWebUrl, expandLink, describeLink, cleanLink, workOf, openedRequests, requestIsIn,
};
