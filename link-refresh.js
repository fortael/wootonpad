// Asking how the work behind saved links stands, without an agent.
//
// GitHub is asked through `gh`, GitLab through `glab`: whoever has them is
// signed in already. Without glab, or when it fails, GitLab is asked with the
// token from Settings; Jira has only a token. What cannot be asked is a problem
// said in words, with the setting that would mend it.
//
// An agent can save any link, and a sign-in goes along with every question. So
// a token is only sent to the address in Settings, and a CLI is only asked
// about its own site or a host the repository has a remote on.
//
// Pure but for what it is given: `run` for a program, `fetch` for the web.

const { describeLink, taskUrl } = require('./work-links');
const { statusId, requestFrom, taskFrom, gitlabApiUrl, readGitlab } = require('./link-status');

/** Something the user can mend. `setting` is the field to fill in; `missing`, that nothing is set up at all. */
class LinkProblem extends Error {
  constructor(message, { setting = '', missing = false } = {}) {
    super(message);
    this.setting = setting;
    this.missing = missing;
  }
}

const isMissing = err => err?.code === 'ENOENT' || err?.code === 127 || /command not found|not found in \$?PATH|No such file or directory/i.test(err?.stderr || '');
const needsLogin = err => /auth login|not logged in|not authenticated|unauthenticated|unauthorized|\b401\b/i.test(err?.stderr || '');
const firstLine = err => String(err?.stderr || err?.message || '').split('\n').map(l => l.trim()).find(Boolean)?.slice(0, 160) || 'no answer';

/** The hosts a repository's remotes are on. An ssh alias is one nobody has a page at. */
const remoteHosts = remotes => (remotes || [])
  .map(r => String(r).match(/^(?:[a-z+]+:\/\/)?(?:[^@/]+@)?([^/:]+)/i)?.[1]?.toLowerCase()).filter(Boolean);

function siteOf(url) {
  try {
    const { protocol, host, username, password } = new URL(url);
    return protocol === 'https:' && !username && !password ? host.toLowerCase() : '';
  } catch { return ''; }
}

const parse = (out) => { try { return JSON.parse(out); } catch { return null; } };

async function askGithub(url, { remotes, run }) {
  const host = siteOf(url);
  if (host !== 'github.com' && !remoteHosts(remotes).includes(host)) return null;
  let out;
  try {
    out = await run(['gh', 'pr', 'view', url, '--json', 'url,state,isDraft,title,mergedAt,headRefName,baseRefName']);
  } catch (err) {
    if (isMissing(err)) throw new LinkProblem('Install GitHub CLI (gh) and sign in to it to update pull requests', { missing: true });
    if (needsLogin(err)) throw new LinkProblem(`Sign in with "gh auth login${host === 'github.com' ? '' : ` --hostname ${host}`}" to update pull requests`, { missing: true });
    throw new LinkProblem(`GitHub: ${firstLine(err)}`);
  }
  return requestFrom({ ...parse(out), url });
}

const GITLAB_REQUEST = /^https:\/\/[^/]+\/(.+?)\/-\/merge_requests\/(\d+)$/;

async function askGitlab(url, { places, remotes, tokens, run, fetch }) {
  const api = gitlabApiUrl(url, { gitlab: places.gitlab, remotes });
  const host = siteOf(url);
  const at = url.match(GITLAB_REQUEST);
  const own = host === 'gitlab.com' || remoteHosts(remotes).includes(host)
    // glab knows a site by its host; one that sits under a path it cannot find.
    || (!!api && api.startsWith(`https://${host}/api/`));
  let failed = null;
  if (at && own) {
    try {
      const out = await run(['glab', 'api', '--hostname', host, `projects/${encodeURIComponent(at[1])}/merge_requests/${at[2]}`]);
      const one = requestFrom({ ...parse(out), web_url: url });
      if (one) return one;
    } catch (err) { failed = err; }
  }
  if (api && tokens.gitlab) {
    try {
      return await readGitlab(url, { gitlab: places.gitlab, remotes }, { token: tokens.gitlab, fetch });
    } catch (err) {
      if (/did not accept/.test(err.message)) throw new LinkProblem(err.message, { setting: 'gitlabToken' });
      throw new LinkProblem(/^GitLab /.test(err.message) ? err.message : 'Could not reach GitLab');
    }
  }
  if (!own && !api) throw new LinkProblem(`Set the GitLab address in Settings to update merge requests on ${host || 'that site'}`, { setting: 'gitlabBaseUrl', missing: true });
  if (failed && !isMissing(failed) && !needsLogin(failed)) throw new LinkProblem(`GitLab: ${firstLine(failed)}`);
  throw new LinkProblem(failed && needsLogin(failed)
    ? `Sign in with "glab auth login --hostname ${host}", or add a GitLab token, to update merge requests`
    : 'Install GitLab CLI (glab) and sign in to it, or add a GitLab token, to update merge requests', { setting: 'gitlabToken', missing: true });
}

/** Where Jira's API answers for a task, or '' when it is not in the Jira from Settings. */
function jiraApiUrl(task, base) {
  if (!base || String(base).includes('{key}')) return '';
  const page = taskUrl(task.key, base);
  const site = page.replace(/\/browse\/[^/]+$/, '');
  if (!page || (task.url && !task.url.startsWith(`${site}/`))) return '';
  return `${site}/rest/api/2/issue/${encodeURIComponent(task.key)}?fields=summary,status,parent`;
}

async function askJira(task, { places, tokens, fetch }) {
  if (!places.base) throw new LinkProblem('Set the Jira address in Settings to update tasks', { setting: 'taskBaseUrl', missing: true });
  const api = jiraApiUrl(task, places.base);
  if (!api) return [];
  const token = String(tokens.jira || '').trim();
  const email = String(tokens.jiraEmail || '').trim();
  if (!token) throw new LinkProblem('Add a Jira API token to update tasks without an agent', { setting: 'jiraToken', missing: true });
  const cloud = /\.atlassian\.net$/.test(new URL(api).host);
  if (cloud && !email) throw new LinkProblem('Jira Cloud needs the e-mail the API token belongs to', { setting: 'jiraEmail', missing: true });
  // A token of one's own server goes alone; the cloud's goes with its account.
  const auth = email ? `Basic ${Buffer.from(`${email}:${token}`).toString('base64')}` : `Bearer ${token}`;
  let res;
  try {
    // A redirect would take the token along.
    res = await fetch(api, { headers: { Authorization: auth, Accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(10000) });
  } catch { throw new LinkProblem('Could not reach Jira'); }
  if (res.status === 401 || res.status === 403) throw new LinkProblem('Jira did not accept the token from Settings → Integrations', { setting: 'jiraToken' });
  if (res.status === 404) throw new LinkProblem(`Jira has no ${task.key}, or the token does not see it`);
  if (!res.ok) throw new LinkProblem(`Jira answered ${res.status} for ${task.key}`);
  const issue = await res.json().catch(() => null);
  if (!issue) throw new LinkProblem('Jira did not answer with a task');
  const parent = issue.fields?.parent || null;
  return [taskFrom({ ...issue, key: task.key, fields: { ...issue.fields, parent } }), parent && taskFrom(parent)].filter(Boolean);
}

/**
 * Ask about everything saved with a tree.
 *
 * @param {{ remotes?: string[] }} tree
 * @param {{ tasks: { key: string, url: string }[], links: object[] }} work  workOf's
 * @param {object} ctx
 * @param {{ base: string, gitlab: string }} ctx.places
 * @param {{ gitlab?: string, jira?: string, jiraEmail?: string }} ctx.tokens
 * @param {(argv: string[]) => Promise<string>} ctx.run  rejects with `code` and `stderr`
 * @param {(id: string) => boolean} [ctx.skip]  what is known well enough already
 * @param {Map<string, Promise>} [ctx.asked]  shared by trees asked about together
 * @returns {Promise<{ found: object[], problems: { text: string, setting: string, missing: boolean }[] }>}
 */
async function askAboutWork(tree, work, { places, tokens, run, fetch, skip = () => false, asked = new Map() }) {
  const ctx = { places, tokens, run, fetch, remotes: tree.remotes || [] };
  const jobs = [];
  const ask = (id, how) => {
    if (!id || skip(id)) return;
    if (!asked.has(id)) asked.set(id, how());
    jobs.push(asked.get(id));
  };
  for (const task of work.tasks) ask(task.key, () => askJira(task, ctx));
  for (const { kind, url } of work.links) {
    if (kind !== 'request') continue;
    if (/\/merge_requests\/\d+$/.test(url)) ask(statusId(url), () => askGitlab(url, ctx));
    else if (/\/pull\/\d+$/.test(url)) ask(statusId(url), () => askGithub(url, ctx));
  }
  const answers = await Promise.allSettled(jobs);
  const problems = new Map();
  for (const { reason } of answers) {
    if (reason) problems.set(reason.message, { text: reason.message, setting: reason.setting || '', missing: !!reason.missing });
  }
  return { found: answers.flatMap(a => a.value || []), problems: [...problems.values()] };
}

module.exports = { askAboutWork, jiraApiUrl };
