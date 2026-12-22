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

// DEV-123: a Jira project key and a number, standing on its own. Or a merge
// request the way GitLab writes one: !27 in this repository, group/app!28 in
// another.
const TASK_KEY = /(?<![A-Za-z0-9])([A-Z][A-Z0-9_]+-[1-9]\d*)(?![A-Za-z0-9])|(?<![\w/.!-])((?:[\w.-]+(?:\/[\w.-]+)+)?![1-9]\d*)(?![\w!])/g;
const REQUEST_REF = /^(?:([\w.-]+(?:\/[\w.-]+)+))?!([1-9]\d*)$/;
// The same shape, and nobody's task.
const NOT_A_TASK = /^(UTF|SHA|ISO|RFC|MD|AES|RSA|CVE|HTTP|ES|GPT)-/;

/** A line of text cut into plain pieces, task numbers and request numbers. */
function splitTasks(text) {
  const line = String(text || '');
  const out = [];
  let from = 0;
  for (const m of line.matchAll(TASK_KEY)) {
    const key = m[1] || m[2];
    if (m[1] && NOT_A_TASK.test(key)) continue;
    if (m.index > from) out.push({ text: line.slice(from, m.index) });
    out.push(m[1] ? { text: key, key } : { text: key, key, request: true });
    from = m.index + key.length;
  }
  if (from < line.length) out.push({ text: line.slice(from) });
  return out;
}

/** The task numbers in a line. */
const taskKeys = text => [...new Set(splitTasks(text).filter(p => p.key && !p.request).map(p => p.key))];
/** Its request numbers, as written: !27, group/app!28. */
const requestKeys = text => [...new Set(splitTasks(text).filter(p => p.request).map(p => p.key))];

/** What was given to find a task's or a request's address with: an object, or just the tracker. */
const whereOf = where => (typeof where === 'object' && where ? where : { base: where || '' });

// git@host:group/app.git, https://host/group/app, ssh://git@host:2222/group/app.git
const REMOTE = /^(?:https?:\/\/|ssh:\/\/)?(?:[^@/]+@)?([^/:]+)(?::\d+(?=\/))?[/:](.+?)(?:\.git)?\/?$/;

/**
 * Where a merge request lives. Its project is the one written before the `!`,
 * else the repository's own; its site is the GitLab address from Settings,
 * else the remote's host — which an ssh alias is not.
 */
function requestUrl(ref, { gitlab = '', remotes = [] } = {}) {
  const m = String(ref || '').trim().match(REQUEST_REF);
  if (!m) return '';
  const at = remotes.map(r => String(r).match(REMOTE)).find(Boolean);
  const project = m[1] || at?.[2];
  if (!project) return '';
  let site = String(gitlab || '').trim();
  if (site) {
    if (!/^[a-z]+:\/\//i.test(site)) site = `https://${site}`;
    if (!isWebUrl(site)) return '';
    // A project's or a page's address in it is as good as the site's.
    site = site.replace(/[?#].*$/, '').replace(/\/-\/.*$/, '').replace(/\/+$/, '');
    if (at?.[2] && site.toLowerCase().endsWith(`/${at[2].toLowerCase()}`)) site = site.slice(0, -at[2].length - 1);
  } else if (at && at[1].includes('.')) {
    site = `https://${at[1]}`;
  } else {
    return '';
  }
  return `${site}/${project}/-/merge_requests/${m[2]}`;
}

/** Where a number found in text leads: a task's, or a request's. */
function refUrl(key, where) {
  const w = whereOf(where);
  return REQUEST_REF.test(key) ? requestUrl(key, w) : taskUrl(key, w.base);
}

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
function expandLink(text, { base = '', gitlab = '', remotes = [] } = {}) {
  const typed = String(text || '').trim();
  if (taskKeys(typed)[0] === typed && typed) {
    const url = taskUrl(typed, base);
    return url ? { url } : { error: `Set the Jira address in Settings → Integrations, or give the full link of ${typed}` };
  }
  // GitHub's are #7, and only ever in the repository's own.
  const pull = typed.match(/^#(\d+)$/)?.[1];
  const hub = pull && remotes.map(r => String(r).match(REMOTE)).find(at => at && /github/i.test(at[1]));
  if (hub) return { url: `https://${hub[1]}/${hub[2]}/pull/${pull}` };
  if (REQUEST_REF.test(typed) || pull) {
    const url = requestUrl(pull ? `!${pull}` : typed, { gitlab, remotes });
    return url ? { url } : { error: `Set the GitLab address in Settings → Integrations, or give the full link of ${typed}` };
  }
  return isWebUrl(typed) ? { url: cleanLink(typed) } : { error: `Not a link, a task number or a request number: ${typed}` };
}

/**
 * The work a tree is for. Its tasks: the ones its label names — its branch,
 * when the label names none — and every one saved by hand. Its links: the
 * saved ones, and the requests its label or branch names (`named`).
 *
 * `where` is the tracker's address, or `{ base, gitlab }`.
 */
function workOf(tree, where) {
  const { base, gitlab } = whereOf(where);
  const links = (tree?.links || []).map(describeLink);
  for (const key of requestKeys(`${tree?.alias || ''} ${tree?.branch || ''}`)) {
    const url = requestUrl(key, { gitlab, remotes: tree?.remotes || [] });
    if (url && !links.some(l => l.url === url)) links.push({ ...describeLink(url), label: key, named: true });
  }
  const saved = links.filter(l => l.kind === 'task');
  const named = [taskKeys(tree?.alias), taskKeys(tree?.branch)].find(k => k.length) || [];
  const keys = [...new Set([...named, ...saved.map(l => l.label)])];
  return {
    tasks: keys.map(key => ({ key, url: saved.find(l => l.label === key)?.url || taskUrl(key, base) })),
    links,
  };
}

/**
 * The same work as rows to show: tasks the label or the branch names, saved
 * tasks, then everything else, each in the order it was saved in.
 *
 * @returns {{ kind: 'task'|'request'|'link', label: string, url: string, saved: boolean, project?: string }[]}
 */
function workRows(tree, where) {
  const { tasks, links } = workOf(tree, where);
  const saved = links.map(({ named, ...l }) => ({ ...l, saved: !named }));
  return [
    ...tasks.filter(t => !links.some(l => l.label === t.key)).map(t => ({ kind: 'task', label: t.key, url: t.url, saved: false })),
    ...saved.filter(l => l.kind === 'task'),
    ...saved.filter(l => l.kind !== 'task'),
  ];
}

/**
 * The links that have to be taken out and put back at the end, in turn, for
 * `now` to come out in `wanted` order: git only ever adds a value at the end.
 */
function linksToMove(now, wanted) {
  const order = wanted.filter((url, i) => now.includes(url) && wanted.indexOf(url) === i);
  // One that is not spoken of stays ahead, where it was.
  let from = 0;
  let kept = 0;
  for (; kept < order.length; kept++) {
    const at = now.indexOf(order[kept], from);
    if (at < 0) break;
    from = at + 1;
  }
  return order.slice(kept);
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
  LINK_KEY, splitTasks, taskKeys, requestKeys, taskUrl, requestUrl, refUrl, isWebUrl, expandLink, describeLink, cleanLink, workOf, workRows, linksToMove, openedRequests, requestIsIn,
};
