// service-answers.js — the answers of the services people connect, as cards.
//
// One reader a service, tolerant on purpose: servers for one service differ and
// change, and most fields may be missing. What a reader does not know comes back
// as null, and the card shows the answer as it came.
//
// Read against the servers' own sources: github-mcp-server, mcp-grafana,
// Kibana's Agent Builder, sentry-mcp, pagerduty-mcp-server, supabase-mcp,
// playwright, IntelliJ's mcp-server, mcp-atlassian. The hosted ones — Notion,
// Linear, Asana, Vercel, Datadog — publish no shape, so those readers go by the
// field names the services' APIs use.
//
// Jira, Gmail, Slack and Calendar have readers of their own (jira-issues.js,
// message-lists.js, calendar-events.js). Plain data, no DOM.

import {
  jsonIn, isObject, line, nameOf, namesOf, listIn, webUrl, timeOf, plainText, words, factsOf, pillsOf, rowsCard, tableOf, cellOf,
} from './answer-read.js';
import { requestsIn } from './request-answers.js';
import { kibanaIn, grafanaIn, seriesCard } from './log-answers.js';
import { dueStatus, dueShortDate, localToday, isDueDate } from '../../todo-due.js';

// ── JetBrains ─────────────────────────────────────────────────────

const SEVERITY = { error: 'failed', warning: 'waiting', 'weak warning': 'waiting' };
const TAIL_LINES = 8;

const atLine = (file, number) => [file, number].filter(v => v !== undefined && v !== null && v !== '').join(':');

function problemsCard(problems) {
  const of = p => line(p.severity || p.kind).toLowerCase();
  const count = kind => problems.filter(p => of(p) === kind).length;
  const said = (n, word) => (n ? [`${n} ${word}${n === 1 ? '' : 's'}`, SEVERITY[word]] : null);
  const card = rowsCard(problems.map(p => ({
    ref: p.file ? '' : p.line ? `line ${p.line}` : '',
    title: line(p.description || p.message),
    note: p.file ? atLine(line(p.file), p.line) : line(p.lineContent || p.lineText),
    pills: of(p) ? [[words(of(p)), SEVERITY[of(p)] || '']] : [],
  })), 'problem');
  return card && { ...card, pills: pillsOf([said(count('error'), 'error'), said(count('warning'), 'warning')].filter(Boolean)) };
}

/** What a test runner said last: PHPUnit, Jest, pytest and the like. */
function testsIn(output) {
  const number = re => Number(re.exec(output)?.[1] || 0);
  const all = number(/^Tests:\s+(\d+), /m) || number(/^OK \((\d+) tests?/m);
  const failed = /^Tests:\s+\d+, /m.test(output)
    ? number(/\bFailures: (\d+)/) + number(/\bErrors: (\d+)/)
    : number(/\b(\d+) failed\b/);
  const passed = all ? all - failed : number(/\b(\d+) passed\b/);
  return pillsOf([failed && [`${failed} failed`, 'failed'], passed > 0 && [`${passed} passed`, 'done']].filter(Boolean));
}

function runCard(root) {
  const exit = root.exitCode ?? root.command_exit_code;
  const output = root.output ?? root.command_output;
  if (typeof output !== 'string') return null;
  const lines = output.replace(/\u001b\[[0-9;]*m/g, '').split('\n').map(l => l.trimEnd()).filter(Boolean);
  return {
    pills: testsIn(lines.join('\n')),
    facts: factsOf([['Exit code', exit === undefined || exit === null ? undefined : String(exit)]]),
    code: lines.slice(-TAIL_LINES).join('\n'),
  };
}

function jetbrainsIn(text) {
  const root = jsonIn(text);
  if (!isObject(root)) return null;
  if (Array.isArray(root.errors) && root.filePath) {
    return problemsCard(root.errors) || { pills: [['No problems', 'done']] };
  }
  if ('isSuccess' in root) {
    const card = problemsCard(listIn(root, 'problems') || []);
    const said = root.isSuccess ? ['Built', 'done'] : ['Build failed', 'failed'];
    return { ...card, pills: [said, ...(card?.pills || [])] };
  }
  const items = listIn(root, 'items');
  if (items?.length && items.every(i => Array.isArray(i.problems))) {
    const all = items.flatMap(i => i.problems.map(p => ({ ...p, file: i.filePath })));
    return problemsCard(all) || { pills: [['No problems', 'done']] };
  }
  if (items?.length && items.every(i => i.filePath)) {
    return rowsCard(items.map(i => {
      const found = line(i.name || i.presentation || i.matchedLine || i.lineText);
      const place = atLine(line(i.filePath), i.startLine);
      return found ? { title: found, note: place } : { title: place };
    }), 'match');
  }
  return runCard(root);
}

// ── Confluence, Drive, Sheets, Notion ─────────────────────────────

/** A search marks what it found: `@@@hl@@@release@@@endhl@@@`. */
const unmarked = value => line(plainText(String(value || '').replace(/@@@(end)?hl@@@/g, '')));

function confluencePage(node) {
  const page = isObject(node.metadata) ? node.metadata : node;
  const version = isObject(page.version) ? page.version : { number: page.version };
  const body = [page.content?.value, page.content, page.body?.storage?.value, page.body?.view?.value, page.body?.value, page.body].find(v => typeof v === 'string');
  if (!line(page.title)) return null;
  return {
    title: line(page.title),
    url: confluenceUrl(page),
    facts: factsOf([
      ['Space', nameOf(page.space)], ['Edited by', nameOf(page.version_author || version.by || page.author)],
      ['Updated', timeOf(version.createdAt || version.when || page.updated || page.lastModified)], ['Version', line(version.number)],
    ]),
    text: plainText(body || ''),
  };
}

function confluenceUrl(node) {
  const links = node._links || {};
  return webUrl(node.webUrl || node.url || (links.base && links.webui ? links.base + links.webui : links.webui));
}

function confluenceIn(text) {
  const root = jsonIn(text);
  const list = listIn(root, 'results', 'pages');
  if (!list) return isObject(root) ? confluencePage(root) : null;
  return rowsCard(list.map((found) => {
    const page = isObject(found.content) ? { ...found, ...found.content } : found;
    return {
      title: unmarked(found.title || page.title), url: confluenceUrl(found) || confluenceUrl(page),
      note: unmarked(found.excerpt || page.excerpt),
      by: nameOf(page.space) || line(found.resultGlobalContainer?.title),
      at: timeOf(found.lastModified || page.updated || page.version?.createdAt),
    };
  }), 'page');
}

const KINDS = {
  document: 'Doc', spreadsheet: 'Sheet', presentation: 'Slides', folder: 'Folder', form: 'Form', shortcut: 'Shortcut',
};
function kindOfFile({ mimeType = '', fileExtension }) {
  const own = /^application\/vnd\.google-apps\.(\w+)$/.exec(mimeType)?.[1];
  if (own) return KINDS[own] || words(own);
  return (line(fileExtension) || (/\/([\w-]{2,5})$/.exec(mimeType)?.[1] ?? '')).toUpperCase();
}

const fileRow = file => ({
  title: line(file.title || file.name), url: webUrl(file.viewUrl || file.webViewLink),
  by: line(file.ownerName || file.owner_name) || nameOf(file.owner || file.owners?.[0]),
  pills: pillsOf([[kindOfFile(file)]]),
  at: timeOf(file.modifiedTime || file.createdTime),
});

function driveIn(text) {
  const root = jsonIn(text);
  const list = listIn(root, 'files');
  if (list) return rowsCard(list.map(fileRow), 'file');
  if (!isObject(root) || !root.mimeType) return null;
  const { title, url, by, pills, at } = fileRow(root);
  return title ? { title, url, pills, facts: factsOf([['Owner', by], ['Changed', at]]) } : null;
}

/** Cells as they are shown in the sheet; its first row names the columns. */
function sheetsIn(text) {
  const root = jsonIn(text);
  const range = Array.isArray(root?.valueRanges) ? root.valueRanges[0] : root;
  const values = Array.isArray(range?.values) ? range.values.filter(Array.isArray) : [];
  if (values.length < 2 || range.majorDimension === 'COLUMNS') return null;
  const width = Math.max(...values.map(r => r.length));
  const full = row => Array.from({ length: width }, (_, i) => cellOf(row[i]));
  return { table: { columns: full(values[0]).map(String), rows: values.slice(1).map(full) }, noun: 'row' };
}

const STATUS_NAMES = /^(status|state|stage)$/i;

function notionPage(root) {
  const said = String(root.text || '');
  const title = line(root.title);
  if (!title) return null;
  const properties = jsonIn(/<properties>([\s\S]*?)<\/properties>/.exec(said)?.[1]);
  const facts = [];
  let status;
  for (const [key, value] of Object.entries(isObject(properties) ? properties : {})) {
    // A person is an id here, which says nothing to anyone.
    if (!['string', 'number'].includes(typeof value) || /^(user|collection|view):\/\/|^\[|^https?:/.test(value)) continue;
    const name = /^date:(.+):start$/.exec(key)?.[1] || key;
    const text = line(value);
    if (!text || text === title || text.length > 60 || /^(date:|url$|id$)/i.test(name)) continue;
    if (STATUS_NAMES.test(name) && !status) status = text;
    else facts.push([name, text]);
  }
  const content = /<content>([\s\S]*?)<\/content>/.exec(said)?.[1] ?? (said.includes('<page') ? '' : said);
  return { title, url: webUrl(root.url), status, facts: facts.slice(0, 5), text: plainText(content) };
}

function notionIn(text) {
  const root = jsonIn(text);
  const list = listIn(root, 'results');
  if (!list) return isObject(root) ? notionPage(root) : null;
  return rowsCard(list.map(page => ({
    title: line(page.title), url: webUrl(page.url), note: unmarked(page.highlight),
    pills: page.type && page.type !== 'page' ? [[words(page.type)]] : [], at: timeOf(page.timestamp),
  })), 'page');
}

// ── Linear, Asana ─────────────────────────────────────────────────

const day = value => String(value || '').slice(0, 10);
const shownDay = value => (isDueDate(day(value)) ? dueShortDate(day(value), localToday()) : undefined);
const isLate = (value, done) => isDueDate(day(value)) && dueStatus(day(value), localToday(), done) === 'overdue';

const PRIORITIES = { 1: 'Urgent', 2: 'High' };
/** Said only when it is out of the ordinary. */
function urgency(node) {
  const given = node.priorityLabel || node.priority;
  const name = typeof given === 'number' ? PRIORITIES[given] : nameOf(given);
  return /^(urgent|high)$/i.test(name || '') ? [name, 'waiting'] : null;
}

function linearIssue(node) {
  const ref = [node.identifier, node.id].map(line).find(id => /^[A-Z][A-Z0-9]*-\d+$/.test(id));
  if (!ref || !line(node.title)) return null;
  const status = nameOf(node.status || node.state);
  const done = !!(node.completedAt || node.canceledAt) || /^(done|cancell?ed|duplicate)$/i.test(status);
  const due = shownDay(node.dueDate);
  return { ref, title: line(node.title), url: webUrl(node.url), status, node, due, late: isLate(node.dueDate, done) };
}

function linearIn(text) {
  const root = jsonIn(text);
  const list = listIn(root, 'issues', 'nodes');
  if (list) {
    return rowsCard(list.map(linearIssue).filter(Boolean).map(({ ref, title, url, status, node, due, late }) => ({
      ref, title, url, status, by: nameOf(node.assignee), note: late ? `Overdue since ${due}` : '', pills: pillsOf([urgency(node)]),
    })), 'issue');
  }
  const issue = isObject(root) && linearIssue(isObject(root.issue) ? root.issue : root);
  if (!issue) return null;
  const { ref, title, url, status, node, due, late } = issue;
  return {
    ref, title, url, status, pills: pillsOf([urgency(node), late && ['Overdue', 'failed']]),
    facts: factsOf([['Assignee', nameOf(node.assignee)], ['Project', nameOf(node.project)], ['Due', due]]),
    text: plainText(node.description || ''),
  };
}

function asanaTask(node) {
  const done = node.completed === true;
  return {
    title: line(node.name), url: webUrl(node.permalink_url),
    pill: done ? ['Done', 'done'] : isLate(node.due_on || node.due_at, false) ? ['Overdue', 'failed']
      : node.completed === false ? ['Open', 'doing'] : null,
    due: shownDay(node.due_on || node.due_at),
    project: nameOf(node.projects?.[0] || node.memberships?.[0]?.project),
  };
}

function asanaIn(text) {
  const root = jsonIn(text);
  const data = root?.data ?? root;
  const isTask = node => isObject(node) && node.name && ('completed' in node || 'due_on' in node || node.resource_type === 'task');
  if (Array.isArray(data)) {
    return data.length && data.every(isTask) ? rowsCard(data.map(asanaTask).map(({ title, url, pill, due, project }) => ({
      title, url, by: project, note: due ? `Due ${due}` : '', pills: pillsOf([pill]),
    })), 'task') : null;
  }
  if (!isTask(data)) return null;
  const { title, url, pill, due, project } = asanaTask(data);
  return {
    title, url, pills: pillsOf([pill]),
    facts: factsOf([['Assignee', nameOf(data.assignee)], ['Project', project], ['Due', due]]), text: plainText(data.notes || ''),
  };
}

// ── Databases ─────────────────────────────────────────────────────

/** Rows of a query. Supabase fences them off as data nobody should obey. */
function databaseIn(text, { tool }) {
  if (!/sql|query|select/i.test(tool)) return null;
  const root = jsonIn(text);
  const said = typeof root?.result === 'string' ? root.result : String(text || '');
  const fenced = /<untrusted-data-([\w-]+)>\s*([\s\S]*?)\s*<\/untrusted-data-\1>/.exec(said)?.[2];
  const found = fenced !== undefined ? jsonIn(fenced) : root;
  const rows = listIn(found, 'rows', 'result', 'results', 'data');
  if (!rows) return null;
  const table = rows.length ? tableOf(rows) : null;
  return table ? { table, noun: 'row' } : { facts: [['Rows', '0']] };
}

// ── Browsers, Figma ───────────────────────────────────────────────

function browserIn(text) {
  const said = key => new RegExp(`^- ${key}: (.+)$`, 'm').exec(text)?.[1].trim() || '';
  const url = webUrl(said('Page URL'));
  if (!url) return null;
  const [, errors, warnings] = /(\d+) errors?, (\d+) warnings?/.exec(said('Console')) || [];
  const http = said('HTTP status');
  const { host, pathname } = new URL(url);
  return {
    title: line(said('Page Title')) || host, url,
    pills: pillsOf([
      http && [`HTTP ${line(http)}`, 'failed'],
      Number(errors) > 0 && [`${errors} console error${errors === '1' ? '' : 's'}`, 'failed'],
      Number(warnings) > 0 && [`${warnings} warning${warnings === '1' ? '' : 's'}`, 'waiting'],
    ].filter(Boolean)),
    facts: [['Page', host + (pathname === '/' ? '' : pathname)]],
  };
}

// ── Vercel, Sentry, PagerDuty, Datadog ────────────────────────────

const DEPLOYS = {
  READY: ['Ready', 'done'], ERROR: ['Failed', 'failed'], BUILDING: ['Building', 'doing'], INITIALIZING: ['Building', 'doing'],
  QUEUED: ['Queued', 'waiting'], CANCELED: ['Cancelled'], CANCELLED: ['Cancelled'],
};

function deployRow(node) {
  const state = String(node.state || node.readyState || '').toUpperCase();
  const meta = node.meta || {};
  const host = line(node.url);
  return {
    title: line(String(meta.githubCommitMessage || meta.gitlabCommitMessage || node.name || '').split('\n')[0]),
    url: webUrl(/^https?:/.test(host) ? host : host && `https://${host}`),
    note: line(meta.githubCommitRef || meta.gitlabCommitRef),
    by: node.target === 'production' ? 'Production' : 'Preview',
    pills: pillsOf([Object.hasOwn(DEPLOYS, state) ? DEPLOYS[state] : [words(state)]]),
    at: timeOf(node.created || node.createdAt),
  };
}

function vercelIn(text) {
  const root = jsonIn(text);
  const list = listIn(root, 'deployments') || listIn(root?.deployments, 'deployments');
  if (list) return list.every(d => d.state || d.readyState) ? rowsCard(list.map(deployRow), 'deployment') : null;
  if (!isObject(root) || !root.readyState) return null;
  const { title, url, note, by, pills, at } = deployRow(root);
  return { title, url, pills, facts: factsOf([['For', by], ['Branch', note], ['Started', at]]), code: line(root.errorMessage) };
}

const SENTRY = { unresolved: ['Unresolved', 'failed'], resolved: ['Resolved', 'done'], ignored: ['Ignored'], archived: ['Archived'] };
const sentryState = status => {
  const name = String(status || '').toLowerCase();
  return Object.hasOwn(SENTRY, name) ? SENTRY[name] : [words(name)];
};
const FRAMES = 4;

function framesOf(event) {
  const exceptions = Array.isArray(event?.exceptions) ? event.exceptions : [];
  const frames = exceptions.at(-1)?.stacktrace?.frames;
  if (!Array.isArray(frames)) return '';
  const own = frames.filter(f => f?.inApp);
  // The last frame is where it broke.
  return (own.length ? own : frames).filter(isObject).slice(-FRAMES).reverse()
    .map(f => [atLine(line(f.filename || f.absPath), f.lineNo), line(f.function)].filter(Boolean).join('   ')).join('\n');
}

function sentryRow(issue) {
  const events = issue.occurrences ?? issue.count;
  const users = issue.usersImpacted ?? issue.userCount;
  return {
    ref: line(issue.shortId), title: line(issue.title), url: webUrl(issue.url || issue.permalink),
    by: [events != null && `${events} events`, users != null && `${users} users`].filter(Boolean).join(' · '),
    pills: issue.status && issue.status !== 'unresolved' ? [sentryState(issue.status)] : [],
    at: timeOf(issue.lastSeen),
  };
}

/** Older servers wrote an issue out as Markdown. */
function sentryDocument(text) {
  const ref = /^# Issue ([A-Z0-9][A-Z0-9_-]*-[A-Z0-9]+)/m.exec(text)?.[1];
  const said = key => line(new RegExp(`^\\*\\*${key}\\*\\*:\\s*(.+)$`, 'm').exec(text)?.[1]);
  if (!ref || !said('Description')) return null;
  return {
    ref, title: said('Description'), url: webUrl(said('URL')), pills: said('Status') ? [sentryState(said('Status'))] : [],
    facts: factsOf([
      ['Events', said('Occurrences')], ['Users', said('Users Impacted')],
      ['First seen', timeOf(said('First Seen'))], ['Last seen', timeOf(said('Last Seen'))],
    ]),
  };
}

function sentryIn(text) {
  const root = jsonIn(text);
  const list = listIn(root, 'issues');
  if (list) return rowsCard(list.map(sentryRow), 'issue');
  const issue = root?.issue;
  if (!isObject(issue) || !issue.title) return sentryDocument(text);
  return {
    ref: line(issue.shortId), title: line(issue.title), url: webUrl(issue.url), pills: pillsOf([sentryState(issue.status)]),
    facts: factsOf([
      ['Events', line(issue.occurrences ?? issue.count)], ['Users', line(issue.usersImpacted)],
      ['First seen', timeOf(issue.firstSeen)], ['Last seen', timeOf(issue.lastSeen)],
    ]),
    code: framesOf(root.event),
  };
}

const INCIDENTS = { triggered: ['Triggered', 'failed'], acknowledged: ['Acknowledged', 'waiting'], resolved: ['Resolved', 'done'] };

function incidentCard(node) {
  const status = String(node.status || '');
  return {
    ref: node.incident_number ? `#${node.incident_number}` : '', title: line(node.title || node.summary), url: webUrl(node.html_url),
    note: nameOf(node.service),
    by: namesOf((Array.isArray(node.assignments) ? node.assignments : []).map(a => a?.assignee)),
    pills: pillsOf([Object.hasOwn(INCIDENTS, status) ? INCIDENTS[status] : [words(status)]]), at: timeOf(node.created_at),
  };
}

function pagerdutyIn(text) {
  const root = jsonIn(text);
  const list = listIn(root, 'response', 'incidents');
  if (list) return list.every(i => i.incident_number) ? rowsCard(list.map(incidentCard), 'incident') : null;
  if (!root?.incident_number) return null;
  const { note, by, at, ...card } = incidentCard(root);
  return { ...card, facts: factsOf([['Service', note], ['Assigned to', by || 'nobody'], ['Started', at]]) };
}

const MONITORS = { alert: ['Alert', 'failed', 0], warn: ['Warning', 'waiting', 1], 'no data': ['No data', '', 2], ok: ['OK', 'done', 3] };

function datadogIn(text) {
  const root = jsonIn(text);
  const series = listIn(root, 'series');
  if (series?.length) {
    const unit = u => line(Array.isArray(u) ? u[0]?.short_name : isObject(u) ? u.short_name : u);
    return seriesCard(series.map(s => ({
      name: [line(s.metric || s.display_name), line(s.scope)].filter(Boolean).join(' '),
      points: (Array.isArray(s.pointlist) ? s.pointlist : Array.isArray(s.points) ? s.points : [])
        .map(p => (Array.isArray(p) ? [timeOf(p[0]), p[1] === null ? NaN : Number(p[1])] : [timeOf(p?.timestamp), Number(p?.value)])),
    })), unit(series[0].unit));
  }
  const of = m => MONITORS[String(m.overall_state || m.status || '').toLowerCase()];
  const monitors = listIn(root, 'monitors');
  if (!monitors?.length || !monitors.every(m => m.name && of(m))) return null;
  return rowsCard([...monitors].sort((a, b) => of(a)[2] - of(b)[2]).map(m => ({
    title: line(m.name), url: webUrl(m.url), pills: [of(m).slice(0, 2)], at: timeOf(m.overall_state_modified),
  })), 'monitor');
}

// ── Documentation ─────────────────────────────────────────────────

/** The pages an answer is made of: a heading, `Source:`, then the text. */
function docsIn(text) {
  const parts = String(text || '').split(/^(?=### )/m).slice(1);
  return rowsCard(parts.map((part) => {
    const url = webUrl(/^Source: (\S+)/m.exec(part)?.[1]);
    if (!url) return null;
    const { host, pathname } = new URL(url);
    return {
      title: line(/^### (.+)$/m.exec(part)?.[1]), url, note: host + pathname.replace(/\/$/, ''),
      pills: /^(```|~~~)/m.test(part) ? [['With code']] : [],
    };
  }), 'page');
}

const READERS = {
  gitlab: text => requestsIn(text, '!'),
  github: text => requestsIn(text, '#'),
  elastic: kibanaIn,
  grafana: grafanaIn,
  jetbrains: jetbrainsIn,
  jira: confluenceIn,
  drive: driveIn,
  sheets: sheetsIn,
  notion: notionIn,
  linear: linearIn,
  asana: asanaIn,
  database: databaseIn,
  browser: browserIn,
  vercel: vercelIn,
  sentry: sentryIn,
  pagerduty: pagerdutyIn,
  datadog: datadogIn,
  context7: docsIn,
};

/**
 * @param {string} service  its id in mcp-tools.js
 * @param {string} text  the answer as it came
 * @param {{ tool?: string }} [call]
 * @returns {import('./answer-read.js').Card|null}  null when there is nothing to draw
 */
export function serviceAnswer(service, text, { tool = '' } = {}) {
  if (!text || !Object.hasOwn(READERS, service)) return null;
  // A reader meets whatever a server sends: a shape it did not expect is not
  // worth losing the transcript over.
  try { return READERS[service](text, { tool }); } catch (err) {
    console.warn(`[mcp] ${service}: the answer could not be read`, err);
    return null;
  }
}
