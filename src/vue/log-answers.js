// log-answers.js — log lines, metrics and alerts in the answers of Kibana's
// Agent Builder (elastic/kibana, tool_result.ts) and Grafana's server
// (grafana/mcp-grafana), and where a Kibana query opens in Discover.

import {
  jsonIn, isObject, line, listIn, timeOf, words, factsOf, rowsCard, cellOf, tableOf, webUrl,
} from './answer-read.js';

// ── Lines ─────────────────────────────────────────────────────────

const SLICES = 20;
/** Fewer than this are seen at a glance. */
const BARS_FROM = 8;

/** The level in one of the four words the card colors. */
function levelOf(value) {
  const name = String(value || '').toLowerCase();
  if (/^(err|fatal|crit|alert|emerg|panic|severe)/.test(name)) return 'error';
  if (/^warn/.test(name)) return 'warn';
  if (/^(info|notice)/.test(name)) return 'info';
  return /^(debug|trace|verbose)/.test(name) ? 'debug' : '';
}

const counted = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function logsCard(logs) {
  const read = logs.filter(l => l.line);
  if (!read.length) return null;
  const of = level => read.filter(l => l.level === level).length;
  const times = read.map(l => l.at).filter(Boolean);
  const [from, to] = [Math.min(...times), Math.max(...times)];
  const card = {
    noun: 'line',
    pills: [
      ...(of('error') ? [[counted(of('error'), 'error'), 'failed']] : []),
      ...(of('warn') ? [[counted(of('warn'), 'warning'), 'waiting']] : []),
    ],
    logs: read,
  };
  if (times.length >= BARS_FROM && to > from) {
    const values = Array(SLICES).fill(0);
    for (const at of times) values[Math.min(SLICES - 1, Math.floor(((at - from) / (to - from)) * SLICES))]++;
    card.bars = { values, from, to };
  }
  return card;
}

// ── Kibana ────────────────────────────────────────────────────────

/** A field of a record: flat with dots in its name, or nested. */
function field(record, ...names) {
  for (const name of names) {
    let value = record?.[name];
    if (value === undefined) value = name.split('.').reduce((at, key) => (isObject(at) ? at[key] : undefined), record);
    if (Array.isArray(value)) [value] = value;
    if (value !== undefined && value !== null && typeof value !== 'object') return value;
  }
  return undefined;
}

const MESSAGE = ['message', 'event.original', 'error.message', 'body.text', 'msg'];
const LEVEL = ['log.level', 'severity_text', 'level'];
const SOURCE = ['service.name', 'resource.attributes.service.name', 'kubernetes.container.name', 'container.name', 'host.name'];

const logFrom = record => ({
  at: timeOf(field(record, '@timestamp', 'timestamp')),
  level: levelOf(field(record, ...LEVEL)),
  source: line(field(record, ...SOURCE)),
  line: line(field(record, ...MESSAGE)),
});

function recordCard(record) {
  const { at, level, source, line: message } = logFrom(record);
  const stack = field(record, 'error.stack_trace', 'exception.stacktrace');
  if (!message && !stack) return null;
  return {
    title: message || line(field(record, 'error.type')) || 'Record',
    pills: level ? [[level, { error: 'failed', warn: 'waiting', info: 'doing' }[level]]] : [],
    facts: factsOf([
      ['Time', at], ['Service', source], ['Host', line(field(record, 'host.name', 'host.hostname'))],
      ['Trace', line(field(record, 'trace.id', 'trace_id'))],
    ]),
    code: typeof stack === 'string' ? stack : '',
  };
}

function recordsCard(records) {
  if (!records.length) return null;
  const said = records.filter(r => field(r, ...MESSAGE) !== undefined);
  if (said.length === records.length) return logsCard(records.map(logFrom));
  const table = tableOf(records);
  return table && { table, noun: 'row' };
}

function esqlCard({ columns, values }) {
  if (!Array.isArray(columns) || !Array.isArray(values)) return null;
  const names = columns.map(c => line(c?.name));
  // A record of its own is read by its fields; a sum of them is a table.
  if (names.includes('@timestamp') && MESSAGE.some(name => names.includes(name))) {
    return recordsCard(values.map(row => Object.fromEntries(names.map((name, i) => [name, row[i]]))));
  }
  return values.length ? { noun: 'row', table: { columns: names, rows: values.map(row => names.map((_, i) => cellOf(row[i]))) } } : null;
}

/** @returns {import('./answer-read.js').Card|null} */
export function kibanaIn(text) {
  const root = jsonIn(text);
  // Elasticsearch's own answer, from the servers that only pass it on.
  const hits = listIn(root?.hits || root, 'hits')?.filter(h => isObject(h._source));
  if (hits?.length) return hits.length === 1 ? recordCard(hits[0]._source) || recordsCard([hits[0]._source]) : recordsCard(hits.map(h => h._source));
  const results = Array.isArray(root?.results) ? root.results.filter(r => isObject(r?.data)) : [];
  const esql = results.find(r => r.type === 'esql_results');
  if (esql) return esqlCard(esql.data);
  const resources = results.flatMap(r => (r.type === 'resource' ? [r.data] : r.type === 'resource_list' ? listIn(r.data, 'resources') || [] : []))
    .map(r => r.content).filter(isObject);
  return resources.length === 1 ? recordCard(resources[0]) : recordsCard(resources);
}

// ── Discover ──────────────────────────────────────────────────────

const ISO = /^\d{4}-\d{2}-\d{2}T/;
const UNITS = { s: 1e3, m: 60e3, h: 3600e3, d: 864e5, w: 6048e5 };

/** `now-1h` as it was when it was asked, so the link still shows that tomorrow. */
function moment(value, asked) {
  if (typeof value !== 'string') return '';
  if (ISO.test(value)) return Number.isNaN(Date.parse(value)) ? '' : new Date(value).toISOString();
  const found = /^now(?:-(\d+)([smhdw]))?$/.exec(value);
  if (!found || !asked) return '';
  return new Date(asked - (found[1] ? found[1] * UNITS[found[2]] : 0)).toISOString();
}

/** A text in Rison, which Kibana keeps its state in. */
const rison = value => `'${String(value).replace(/[!']/g, '!$&')}'`;
const encoded = value => encodeURIComponent(value).replace(/'/g, '%27').replace(/[()]/g, c => (c === '(' ? '%28' : '%29'));

/** Kibana's address, its space with it, from the server's own. */
export function kibanaBase(mcpUrl) {
  const found = /^(.*?)\/api\/agent_builder\/mcp(?:[/?#].*)?$/.exec(webUrl(mcpUrl));
  return found ? found[1] : '';
}

/**
 * Where what a call found is seen in Kibana. Nothing without the query or the
 * time it was asked for: a link that shows something else is worse than none.
 *
 * @param {string} text  the answer
 * @param {{ input?: object, asked?: number, base?: string }} call  `asked`: when, ms
 */
export function discoverUrl(text, { input = {}, asked, base } = {}) {
  if (!webUrl(base)) return '';
  const results = jsonIn(text)?.results;
  if (!Array.isArray(results)) return '';
  const of = type => results.find(r => r?.type === type)?.data;
  const record = results.length === 1 && of('resource')?.reference;
  let query = of('esql_results')?.query || of('query')?.esql || '';
  if (!query && record?.id && record?.index) {
    query = `FROM ${record.index} METADATA _id | WHERE _id == ${JSON.stringify(String(record.id))}`;
  }
  if (!query && /^\s*(FROM|TS|ROW)\s/i.test(input?.query || '')) query = input.query;
  // Named parameters Discover does not know: it has only these two.
  if (typeof query !== 'string' || !query.trim() || /\?(?!_tstart\b|_tend\b)\w+/.test(query.replace(/"(?:[^"\\]|\\.)*"/g, ''))) return '';
  const range = of('esql_results')?.time_range || input?.time_range;
  if (!range && /\?_t(start|end)\b/.test(query)) return '';
  // Asked without a range, it looked at all there is.
  const from = range ? moment(range.from, asked) : new Date(0).toISOString();
  const to = range ? moment(range.to, asked) : asked ? new Date(asked).toISOString() : '';
  if (!from || !to) return '';
  const g = `(time:(from:${rison(from)},to:${rison(to)}))`;
  const a = `(dataSource:(type:esql),query:(esql:${rison(query.trim())}))`;
  return `${base.replace(/\/+$/, '')}/app/discover#/?_g=${encoded(g)}&_a=${encoded(a)}`;
}

// ── Grafana ───────────────────────────────────────────────────────

const inLine = (text, key) => new RegExp(`(?:^|[\\s{,])"?${key}"?\\s*[=:]\\s*"?([\\w.-]+)`, 'i').exec(text)?.[1] || '';

function lokiLine(entry, shared = {}) {
  const labels = { ...shared, ...entry.labels, ...entry.structuredMetadata, ...entry.parsed };
  const said = String(entry.line || '');
  const body = said.startsWith('{') ? jsonIn(said) : null;
  return {
    at: timeOf(entry.timestamp),
    level: levelOf(labels.level || labels.detected_level || labels.severity || inLine(said.slice(0, 500), 'level')),
    source: line(labels.service_name || labels.service || labels.app || labels.container || labels.job),
    line: line(body?.message || body?.msg || said),
  };
}

export function lokiIn(text) {
  const root = jsonIn(text);
  const streams = listIn(root, 'streams');
  if (!Array.isArray(root) && streams?.length) {
    return logsCard(streams.flatMap(s => (Array.isArray(s.lines) ? s.lines : [])
      .map(l => lokiLine(l, { ...s.labels, ...s.structuredMetadata, ...s.parsed }))));
  }
  const data = listIn(root, 'data');
  if (!data?.length) return null;
  if (data.some(e => typeof e.line === 'string')) return logsCard(data.map(e => lokiLine(e)));
  return seriesCard(data.map(e => ({
    name: seriesName(e.labels),
    points: (Array.isArray(e.values) ? e.values : [{ timestamp: e.timestamp, value: e.value }])
      .map(p => [timeOf(p?.timestamp), Number(p?.value)]),
  })));
}

function seriesName(labels) {
  const { __name__: name = '', ...rest } = isObject(labels) ? labels : {};
  return [name, Object.entries(rest).slice(0, 3).map(([k, v]) => `${k}=${v}`).join(', ')].filter(Boolean).join(' ') || 'value';
}

const plain = value => Number(value.toPrecision(3)).toLocaleString('en-GB', { maximumFractionDigits: 6 });

const clock = at => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/** One series is a line; several are a table, the highest first. */
export function seriesCard(all, unit = '') {
  const read = all.map(s => ({ ...s, points: s.points.filter(p => Number.isFinite(p[1])) })).filter(s => s.points.length);
  if (!read.length) return null;
  const said = value => `${plain(value)}${unit ? ` ${unit}` : ''}`;
  const peak = s => s.points.reduce((a, b) => (b[1] > a[1] ? b : a));
  if (read.length === 1) {
    const [{ points }] = read;
    if (points.length === 1) return { facts: [['Value', said(points[0][1])]] };
    const top = peak(read[0]);
    return {
      facts: [['Last', said(points.at(-1)[1])], ['Highest', said(top[1]) + (top[0] ? ` at ${clock(top[0])}` : '')]],
      trend: { values: points.map(p => p[1]), from: points[0][0], to: points.at(-1)[0] },
    };
  }
  const long = read.some(s => s.points.length > 1);
  return {
    noun: 'series',
    table: {
      columns: long ? ['Series', 'Last', 'Highest'] : ['Series', 'Value'],
      rows: read.map(s => [s.name, s.points.at(-1)[1], ...(long ? [peak(s)[1]] : [])]).sort((a, b) => b.at(-1) - a.at(-1)),
    },
  };
}

export function prometheusIn(text) {
  const root = jsonIn(text);
  const data = listIn(root, 'data', 'result') || listIn(root?.data, 'result');
  if (!data?.length || !data.every(s => Array.isArray(s.values) || Array.isArray(s.value))) return null;
  const card = seriesCard(data.map(s => ({
    name: seriesName(s.metric),
    points: (Array.isArray(s.values) ? s.values : [s.value]).map(p => [timeOf(p?.[0]), Number(p?.[1])]),
  })));
  const url = webUrl(root.exploreUrl);
  return card && url ? { ...card, link: { text: 'Open in Explore', url } } : card;
}

const ALERTS = { firing: ['Firing', 'failed', 0], pending: ['Pending', 'waiting', 1], error: ['Error', 'failed', 1], inactive: ['Normal', 'done', 3], normal: ['Normal', 'done', 3] };

export function alertsIn(text) {
  const rules = listIn(jsonIn(text), 'rules');
  if (!rules?.length || !rules.every(r => r.title || r.name)) return null;
  const of = rule => {
    const state = String(rule.state || '').toLowerCase();
    return Object.hasOwn(ALERTS, state) ? ALERTS[state] : [words(state), '', 2];
  };
  return rowsCard([...rules].sort((a, b) => of(a)[2] - of(b)[2]).map(rule => ({
    title: line(rule.title || rule.name),
    note: line(rule.annotations?.summary || rule.last_error || rule.rule_group),
    pills: of(rule)[0] ? [of(rule).slice(0, 2)] : [],
  })), 'rule');
}

export const grafanaIn = (text, { tool }) => (/alert/i.test(tool) ? alertsIn(text)
  : prometheusIn(text) || lokiIn(text));
