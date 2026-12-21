// subagent-mcp.js — a sub-agent started before the MCP servers are up.
//
// The CLI answers the first prompt without waiting for the servers in its
// config files, and a sub-agent handed "read this Jira issue" in that window
// searches its tools, finds none of Jira's, and reports that there is no
// access. The search does not say a server is on its way unless it comes back
// empty, and it rarely does: it offers WebFetch instead.
//
// So the SubagentStart hook holds the sub-agent until they are up, and then
// tells it how each one stands. Only while the session is starting: a server
// that drops later and reconnects must not hold up every sub-agent after it.

/** The CLI gives up on a server after 30 s; a little over that, from the start. */
const STARTUP_MS = 35000;
const POLL_MS = 500;

/** Agents with a fixed set of tools and no MCP in it: nothing to wait for. */
const WITHOUT_MCP = new Set(['web-fetch', 'statusline-setup']);

const namesOf = (servers, status) => servers.filter(s => s.status === status).map(s => s.name);

/**
 * How the servers stand, in words for the sub-agent. '' with no servers.
 * @param {{name: string, status: string}[]} servers  from `mcpServerStatus()`
 */
function serversNote(servers) {
  const lines = [
    ['Connected', namesOf(servers, 'connected')],
    ['Still connecting', namesOf(servers, 'pending')],
    ['Failed to connect', namesOf(servers, 'failed')],
    ['Waiting for the user to sign in', namesOf(servers, 'needs-auth')],
  ].filter(([, names]) => names.length).map(([label, names]) => `${label}: ${names.join(', ')}.`);
  if (!lines.length) return '';
  return `MCP servers of this session. If you have MCP tools or ToolSearch, they are yours to use too.\n${lines.join('\n')}\n`
    + 'Tools that are not in your list yet are found with ToolSearch, by the server\'s name. '
    + 'Do not say there is no access to a connected server before searching for its tools; '
    + 'if one is still connecting, search again a little later. '
    + 'If one failed or needs a sign-in, say which.';
}

/**
 * Wait for the servers, then describe them.
 *
 * @param {object} opts
 * @param {string} opts.agentType
 * @param {number} opts.startedAt  when the session's process was started
 * @param {() => Promise<{name: string, status: string}[]>} opts.status
 * @param {() => boolean} [opts.stopped]  the session is gone
 * @returns {Promise<string>} context for the sub-agent, or ''
 */
async function subagentMcpContext({
  agentType, startedAt, status, stopped = () => false,
  now = Date.now, sleep = ms => new Promise(r => setTimeout(r, ms)),
}) {
  if (WITHOUT_MCP.has(agentType)) return '';
  let servers = await status();
  while (servers.some(s => s.status === 'pending') && now() - startedAt < STARTUP_MS && !stopped()) {
    await sleep(POLL_MS);
    servers = await status();
  }
  return serversNote(servers);
}

module.exports = { subagentMcpContext, serversNote, STARTUP_MS };
