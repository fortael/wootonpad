// mcp-tools.js — what a call to someone else's MCP server did, in words.
//
// Such a call arrives as `mcp__claude_ai_Slack__slack_send_message` and a JSON
// input, and drawn as that it reads as plumbing: which service, what was done
// and to what are all in there, none of it legible. This reads them out — for
// the services people actually connect, as a card like Buddy's own
// (wooton-tools.js), and for any other server as a row that at least says who
// and what. The call as it was made is one click away on the card.
//
// Plain strings, no DOM; the drawing is message-render.js's. Servers rename
// their tools and grow new ones, so nothing here is a list of tools to keep in
// step: the verb is made from the tool's name, the detail from the input's
// usual keys, and only the few that come out badly are spelled out.

import { previewLine } from './chat-text.js';
import { isWootonTool } from './wooton-tools.js';

/** `mcp__<server>__<tool>`, or null for anything else. */
export function parseMcpName(name) {
  if (typeof name !== 'string' || !name.startsWith('mcp__')) return null;
  const rest = name.slice(5);
  const at = rest.indexOf('__');
  return at > 0 ? { server: rest.slice(0, at), tool: rest.slice(at + 2) } : null;
}

// ── Services ──────────────────────────────────────────────────────
//
// Matched on the server's name, which is whatever it was added as: `slack`,
// `claude_ai_Slack`, `plugin_engineering_slack`. First match wins. The glyphs
// are the app's own line icons, not the companies' marks. Exported, like VERBS,
// for the landing page, which can add ones still being designed.

const IDES = {
  goland: 'GoLand', phpstorm: 'PhpStorm', webstorm: 'WebStorm', pycharm: 'PyCharm', rider: 'Rider',
  clion: 'CLion', rubymine: 'RubyMine', datagrip: 'DataGrip', rustrover: 'RustRover',
  intellij: 'IntelliJ IDEA', idea: 'IntelliJ IDEA', jetbrains: 'JetBrains',
};
const IDE_RE = new RegExp(`(?:^|[^a-z])(${Object.keys(IDES).join('|')})(?:$|[^a-z])`, 'i');
const CONFLUENCE_RE = /confluence|page|space|cql|footer|inline/i;

export const SERVICES = [
  { id: 'slack', match: /slack/i, label: 'Slack', icon: 'hash', color: '#b0549f' },
  { id: 'gmail', match: /gmail/i, label: 'Gmail', icon: 'mail', color: '#d9564a' },
  { id: 'calendar', match: /calendar|gcal/i, label: 'Google Calendar', icon: 'calendar-days', color: '#4a86e8' },
  { id: 'drive', match: /google.?drive|gdrive/i, label: 'Google Drive', icon: 'folder', color: '#2f9e68' },
  { id: 'sheets', match: /google.?sheets/i, label: 'Google Sheets', icon: 'table', color: '#2f9e68' },
  { id: 'docs', match: /google.?docs/i, label: 'Google Docs', icon: 'file-text', color: '#4a86e8' },
  {
    id: 'jira', match: /atlassian|jira|confluence/i, color: '#3f7fe0',
    label: tool => (CONFLUENCE_RE.test(tool) ? 'Confluence' : 'Jira'),
    icon: tool => (CONFLUENCE_RE.test(tool) ? 'book-open' : 'square-kanban'),
  },
  {
    id: 'jetbrains', match: IDE_RE, icon: 'code', color: '#c7559a',
    label: (_tool, server) => IDES[IDE_RE.exec(server)[1].toLowerCase()],
  },
  { id: 'github', match: /github/i, label: 'GitHub', icon: 'git-pull-request', color: '#8a7bd8' },
  { id: 'gitlab', match: /gitlab/i, label: 'GitLab', icon: 'git-pull-request', color: '#e07b39' },
  { id: 'linear', match: /linear/i, label: 'Linear', icon: 'circle-dot', color: '#6b74d6' },
  { id: 'notion', match: /notion/i, label: 'Notion', icon: 'notebook-pen', color: '#8b8680' },
  { id: 'figma', match: /figma/i, label: 'Figma', icon: 'pen-tool', color: '#d9694f' },
  { id: 'sentry', match: /sentry/i, label: 'Sentry', icon: 'bug', color: '#8365c0' },
  { id: 'asana', match: /asana/i, label: 'Asana', icon: 'list-todo', color: '#de6f78' },
  { id: 'database', match: /supabase|postgres|(^|[^a-z])neon([^a-z]|$)|mysql|sqlite|bigquery|snowflake|clickhouse/i, label: (_tool, server) => (/supabase/i.test(server) ? 'Supabase' : 'Database'), icon: 'database', color: '#2f9e78' },
  { id: 'browser', match: /playwright|chrome.?devtools|puppeteer/i, label: 'Browser', icon: 'globe', color: '#4f8fc9' },
  { id: 'vercel', match: /vercel/i, label: 'Vercel', icon: 'rocket', color: '#7d8590' },
  { id: 'datadog', match: /datadog/i, label: 'Datadog', icon: 'gauge', color: '#8a63c9' },
  { id: 'pagerduty', match: /pagerduty/i, label: 'PagerDuty', icon: 'triangle-alert', color: '#2fa36b' },
  // Kibana's own server and the older ones for Elasticsearch alone.
  { id: 'elastic', match: /elastic|kibana|opensearch/i, label: (_tool, server) => (/kibana/i.test(server) ? 'Kibana' : 'Elastic'), icon: 'search', color: '#1f9fb0' },
  {
    id: 'grafana', match: /grafana|prometheus|(^|[^a-z])loki([^a-z]|$)/i, icon: 'chart-no-axes-column', color: '#d98324',
    label: (tool, server) => (/loki/i.test(tool + server) ? 'Loki' : /prometheus/i.test(tool + server) ? 'Prometheus' : 'Grafana'),
  },
  { id: 'context7', match: /context7/i, label: 'Context7', icon: 'book-open', color: '#3aa58f' },
];

function serviceOf({ server, tool }) {
  const found = SERVICES.find(s => s.match.test(server));
  if (!found) return null;
  const read = value => (typeof value === 'function' ? value(tool, server) : value);
  return { id: found.id, label: read(found.label), icon: read(found.icon), color: found.color };
}

/** Is this a call to one of the services that get a card? */
export function isServiceTool(name) {
  const parsed = !isWootonTool(name) && parseMcpName(name);
  return !!parsed && !!serviceOf(parsed);
}

/** `claude_ai_My_Server` → "My Server", `plugin_team_deploys` → "Deploys". */
function serverLabel(server) {
  // A connector can be registered under its id, which says nothing to anyone.
  if (/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(server)) return 'Connector';
  const words = server
    .replace(/^claude_ai_/i, '')
    .replace(/^plugin_[^_]+_/i, '')
    .split(/[\s_:.-]+/).filter(Boolean).join(' ');
  return words ? words[0].toUpperCase() + words.slice(1) : server;
}

// ── The act ───────────────────────────────────────────────────────

/** The tool's first word, as a thing done. One absent is left as it is. */
const DONE = {
  list: 'Listed', get: 'Read', read: 'Read', fetch: 'Read', view: 'Read', retrieve: 'Read', download: 'Downloaded',
  search: 'Searched', find: 'Searched', query: 'Queried', lookup: 'Looked up', inspect: 'Inspected', check: 'Checked',
  create: 'Created', add: 'Added', new: 'Created', insert: 'Inserted', append: 'Appended', upload: 'Uploaded',
  send: 'Sent', post: 'Posted', reply: 'Replied to', forward: 'Forwarded', respond: 'Responded to',
  schedule: 'Scheduled', update: 'Updated', edit: 'Edited', set: 'Set', change: 'Changed', rename: 'Renamed',
  move: 'Moved', transition: 'Moved', copy: 'Copied', replace: 'Replaced', apply: 'Applied', assign: 'Assigned',
  label: 'Labelled', unlabel: 'Unlabelled', mark: 'Marked', archive: 'Archived', open: 'Opened', share: 'Shared',
  delete: 'Deleted', remove: 'Removed', trash: 'Trashed', clear: 'Cleared', cancel: 'Cancelled',
  run: 'Ran', execute: 'Ran', build: 'Built', reformat: 'Reformatted', lint: 'Checked', analyze: 'Analysed',
  suggest: 'Suggested', merge: 'Merged', close: 'Closed', resolve: 'Resolved', invalidate: 'Invalidated',
};

const DANGER = new Set(['delete', 'remove', 'trash', 'clear']);
const READS = new Set([
  'list', 'get', 'read', 'fetch', 'view', 'retrieve', 'download', 'search', 'find', 'query', 'lookup', 'inspect',
  'check', 'lint', 'analyze', 'suggest',
]);

/** Where the name alone reads badly. By service, then by tool. */
export const VERBS = {
  slack: {
    slack_read_channel: 'Read channel', slack_read_thread: 'Read thread', slack_read_canvas: 'Read canvas',
    slack_search_public: 'Searched messages', slack_search_public_and_private: 'Searched messages',
    slack_read_user_profile: 'Read profile', slack_send_message_draft: 'Drafted a message',
    slack_send_message: 'Sent a message', slack_schedule_message: 'Scheduled a message',
  },
  gmail: {
    search_threads: 'Searched mail', search_messages: 'Searched mail', get_thread: 'Read conversation',
    get_message: 'Read email', create_draft: 'Drafted an email', send_message: 'Sent an email',
    reply: 'Replied to an email', forward: 'Forwarded an email',
  },
  calendar: {
    suggest_time: 'Looked for a free slot', find_free_time: 'Looked for a free slot', respond_to_event: 'Responded to invite',
  },
  jira: {
    searchJiraIssuesUsingJql: 'Searched issues', searchConfluenceUsingCql: 'Searched pages', search: 'Searched',
    getJiraIssue: 'Read issue', createJiraIssue: 'Created issue', editJiraIssue: 'Edited issue',
    transitionJiraIssue: 'Moved issue', addCommentToJiraIssue: 'Commented on issue', addWorklogToJiraIssue: 'Logged work',
    getConfluencePage: 'Read page', createConfluencePage: 'Created page', updateConfluencePage: 'Updated page',
    getAccessibleAtlassianResources: 'Listed sites', atlassianUserInfo: 'Read own profile',
  },
  jetbrains: {
    get_file_text_by_path: 'Read file', get_all_open_file_paths: 'Listed open files',
    execute_terminal_command: 'Ran a command', get_file_problems: 'Checked file for problems',
    lint_files: 'Checked files for problems', rename_refactoring: 'Renamed symbol',
    execute_run_configuration: 'Ran configuration', execute_sql_query: 'Ran SQL', apply_patch: 'Applied patch',
    open_file_in_editor: 'Opened in editor', search_text: 'Searched text', search_symbol: 'Searched symbols',
    search_file: 'Searched files', search_regex: 'Searched by pattern', git_status: 'Checked git',
    execute_tool: 'Ran a tool', reformat_file: 'Reformatted file',
  },
  github: { pull_request_read: 'Read pull request', issue_read: 'Read issue' },
  notion: { 'notion-search': 'Searched pages', 'notion-fetch': 'Read page' },
  sentry: { search_issues: 'Searched issues', find_issues: 'Searched issues', get_issue_details: 'Read issue' },
  database: { execute_sql: 'Ran SQL' },
  browser: {
    browser_navigate: 'Opened page', browser_take_screenshot: 'Took a screenshot', browser_click: 'Clicked',
    browser_type: 'Typed', browser_snapshot: 'Read page', browser_evaluate: 'Ran a script',
    browser_console_messages: 'Read console', navigate_page: 'Opened page', take_screenshot: 'Took a screenshot',
  },
  context7: { 'query-docs': 'Searched docs', 'get-library-docs': 'Searched docs', 'resolve-library-id': 'Looked up a library' },
  elastic: {
    platform_core_search: 'Searched records', platform_core_execute_esql: 'Ran ES|QL',
    platform_core_generate_esql: 'Wrote ES|QL', platform_core_get_document_by_id: 'Read document',
    platform_core_list_indices: 'Listed indices', platform_core_index_explorer: 'Looked for indices',
    platform_core_get_index_mapping: 'Read index fields',
  },
  grafana: {
    query_loki_logs: 'Searched logs', query_prometheus: 'Ran a query', query_prometheus_histogram: 'Ran a query',
    alerting_manage_rules: 'Alert rules',
  },
  datadog: { search_datadog_monitors: 'Searched monitors', get_datadog_metric: 'Read metric', search_datadog_logs: 'Searched logs' },
};

/** A tool's name as lower-case words, without the service's own name in it. */
function wordsOf(tool, service) {
  const own = new Set([service?.id, ...String(service?.label || '').toLowerCase().split(' ')]);
  const words = String(tool).replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[\s_.-]+/).filter(Boolean);
  const kept = words.filter(w => !own.has(w));
  return kept.length ? kept : words;
}

function verbOf(words) {
  const [first = 'call', ...rest] = words;
  return [Object.hasOwn(DONE, first) ? DONE[first] : first[0].toUpperCase() + first.slice(1), ...rest].join(' ');
}

function kindOf(words) {
  if (words.some(w => DANGER.has(w))) return 'danger';
  // One whose name does not start with an act is taken as a look, not a change:
  // `git_status`, `user_info`.
  return READS.has(words[0]) || !Object.hasOwn(DONE, words[0]) ? 'read' : 'write';
}

// ── On what ───────────────────────────────────────────────────────

/** Keys that name a thing, then keys that hold words; the first of each is said. */
const NAMES = [
  'channel_name', 'channel', 'channel_id', 'to', 'recipient', 'issueIdOrKey', 'issueKey', 'issue_key', 'projectKey',
  'projectIdOrKey', 'spaceKey', 'pathInProject', 'file_path', 'filePath', 'path', 'relative_path', 'configurationName',
  'fileName', 'repo', 'repository', 'url', 'fileId', 'spreadsheetId', 'pageId', 'threadId', 'messageId', 'eventId',
];
const WORDS = [
  'jql', 'cql', 'query', 'q', 'searchText', 'search_text', 'regexPattern', 'regex', 'pattern', 'nameKeyword',
  'symbolName', 'symbol_name', 'command', 'sql', 'logql', 'expr', 'subject', 'summary', 'title', 'name', 'newName', 'message', 'text',
  'body', 'commentBody', 'comment',
];

function firstOf(input, keys) {
  for (const key of keys) {
    const value = Array.isArray(input[key]) ? input[key].filter(v => typeof v === 'string').join(', ') : input[key];
    if (typeof value === 'number') return String(value);
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

/** `2026-12-20T15:00:00+02:00` → "2026-12-20 15:00"; a calendar's start may be nested. */
function whenOf(input) {
  const raw = input.start ?? input.startTime ?? input.start_time ?? input.timeMin ?? input.time_min;
  const value = typeof raw === 'object' && raw ? raw.dateTime || raw.date : raw;
  const found = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}))?/.exec(String(value || ''));
  return found ? [found[1], found[2]].filter(Boolean).join(' ') : '';
}

function detailOf(input, service) {
  const thing = firstOf(input, NAMES);
  const words = firstOf(input, WORDS);
  return [
    previewLine(thing, 64),
    words ? `“${previewLine(words, 80)}”` : '',
    service?.id === 'calendar' ? whenOf(input) : '',
  ].filter(Boolean).join(' · ');
}

/**
 * What one call did, in the card's terms.
 *
 * @param {string} name   `mcp__<server>__<tool>`
 * @param {object} [input]
 * @returns {{ service: string|null, label: string, icon: string, color: string, tool: string,
 *             verb: string, detail: string, kind: 'read'|'write'|'danger' }|null}
 */
export function describeMcpCall(name, input) {
  const parsed = parseMcpName(name);
  if (!parsed) return null;
  const service = serviceOf(parsed);
  const args = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const words = wordsOf(parsed.tool, service);
  const spelled = VERBS[service?.id];
  return {
    service: service?.id || null,
    label: service?.label || serverLabel(parsed.server),
    icon: service?.icon || 'plug',
    color: service?.color || '',
    tool: parsed.tool,
    verb: (spelled && Object.hasOwn(spelled, parsed.tool) && spelled[parsed.tool]) || verbOf(words),
    detail: detailOf(args, service),
    kind: kindOf(words),
  };
}

/** One line for a call under way: "Slack: read channel". Null for a built-in tool. */
export function mcpActivity(name) {
  return parseMcpName(name) ? describeToolNames(name) : null;
}

/**
 * A `select:` tool search as who it loads what from — the names it holds are
 * the ones nobody should have to read.
 *
 * @param {string} names  comma-separated tool names
 * @returns {string} "Buddy: list todos, list projects · Slack: send message · WebFetch"
 */
export function describeToolNames(names) {
  const groups = new Map();
  const plain = [];
  for (const name of String(names || '').split(',').map(s => s.trim()).filter(Boolean)) {
    const parsed = parseMcpName(name);
    if (!parsed) { plain.push(name); continue; }
    const service = isWootonTool(name) ? { id: 'wooton', label: 'Buddy' } : serviceOf(parsed);
    const label = service?.label || serverLabel(parsed.server);
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(wordsOf(parsed.tool, service).join(' '));
  }
  return [...[...groups].map(([label, tools]) => `${label}: ${tools.join(', ')}`), ...plain].join(' · ');
}

/** A server's answer is often JSON on one line; laid out, it can be read. */
export function readableResult(text) {
  const source = String(text || '').trim();
  if (!/^[[{]/.test(source)) return source;
  try { return JSON.stringify(JSON.parse(source), null, 2); } catch { return source; }
}
