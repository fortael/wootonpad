#!/usr/bin/env node
// Keeps personal data out of the repository: it is public, and tests are easily
// written from what a real session happened to show.
//
//   node scripts/check-private.js            every tracked file (CI, npm test)
//   node scripts/check-private.js --staged   what is about to be committed
//                                            (.githooks/pre-commit)
//
// Rules only know what looks real by its shape. Names they cannot know — a
// company, a colleague, a project — go in `.git/info/private-words`, one a line:
// that file is never committed. A line that is meant to be so ends in
// `private-ok`.

const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

/** Home folders that are nobody's; so is any of one letter. */
const NOBODY = new Set(['me', 'foo', 'demo', 'user', 'username', 'you', 'name', 'home', 'dev', 'runner', 'shared']);
const EXAMPLE_DOMAIN = /(^|\.)(example|test|invalid|localhost)$|(^|\.)example\.(com|org|net)$|(^|\.)acme\.com(\.|$)|^evil\.io$/i;
const EXAMPLE_SITES = new Set(['acme', 'company', 'example', 'your-company', 'api', 'www', 'mcp']);

const RULES = [
  {
    what: 'a home folder',
    re: /(?:\/Users\/|\/home\/|\\Users\\+|\\home\\+|-Users-|-home-)([A-Za-z0-9_]+)/g,
    ok: m => m[1].length === 1 || NOBODY.has(m[1].toLowerCase()),
  },
  {
    what: 'an email address',
    re: /[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})\b/g,
    // git@host is an address of a repository; icon@2x.png is a picture.
    ok: m => EXAMPLE_DOMAIN.test(m[1]) || /^git@/.test(m[0]) || /\.(png|jpe?g|svg|webp)$/i.test(m[0])
      || /@users\.noreply\.github\.com$|^noreply@/.test(m[0]),
  },
  {
    what: "a company's site",
    re: /\b([a-z0-9-]+)\.(?:atlassian\.net|slack\.com)\b/gi,
    ok: m => EXAMPLE_SITES.has(m[1].toLowerCase()),
  },
  {
    what: 'a key or a token',
    re: /\b(?:glpat-[\w-]{16,}|xox[abeprs]-[\w-]{10,}|sk-ant-[\w-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|AKIA[0-9A-Z]{16}|eyJ[\w-]{15,}\.eyJ[\w-]{10,})|-----BEGIN [A-Z ]*PRIVATE KEY-----/g,
  },
  {
    what: 'a task number that looks real (use DEV-1 or DEV-123)',
    re: /\b(?!SHA-|ISO-|UTF-|RFC-)[A-Z][A-Z0-9]+-([1-9]\d{2,})\b/g,
    only: /^test\//,
    ok: m => m[1] === '123',
  },
];

const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g;
const FILES = /\.(jsonl|db|db-wal|db-shm|sqlite3?|log|pem|p12|key)$|(^|\/)\.env(\.|$)|(^|\/)CLAUDE\.local\.md$|(^|\/)settings\.local\.json$/i;
/** Written by tools, or saying who made this on purpose. */
const SKIP = new Set(['package-lock.json', 'LICENSE']);

/**
 * What in a file should not be public.
 * @param {string} file  path in the repository
 * @param {string} text
 * @param {{ words?: string[], sessions?: Set<string> }} [known]  this machine's
 * @returns {{ file: string, line: number, what: string, found: string }[]}
 */
function findPrivate(file, text, { words = [], sessions = new Set() } = {}) {
  if (SKIP.has(file)) return [];
  const problems = [];
  if (FILES.test(file)) problems.push({ file, line: 0, what: 'a file that is kept out of git', found: path.posix.basename(file) });
  if (text.includes('\0')) return problems;
  text.split('\n').forEach((line, i) => {
    if (/\bprivate-ok\b/.test(line)) return;
    if (file === 'package.json' && /^\s*"author":/.test(line)) return;
    const add = (what, found) => problems.push({ file, line: i + 1, what, found });
    for (const rule of RULES) {
      if (rule.only && !rule.only.test(file)) continue;
      for (const m of line.matchAll(rule.re)) if (!rule.ok?.(m)) add(rule.what, m[0]);
    }
    for (const [id] of line.matchAll(UUID)) if (sessions.has(id)) add('the id of a session on this computer', id);
    const lower = line.toLowerCase();
    for (const word of words) if (lower.includes(word.toLowerCase())) add('a word from .git/info/private-words', word);
  });
  return problems;
}

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });

function privateWords() {
  try {
    const file = git('rev-parse', '--git-path', 'info/private-words').trim();
    return fs.readFileSync(file, 'utf8').split('\n').map(w => w.trim()).filter(w => w && !w.startsWith('#'));
  } catch { return []; }
}

/** The sessions Claude Code keeps here, by the names of their transcripts. */
function localSessions() {
  const found = new Set();
  const root = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');
  try {
    for (const dir of fs.readdirSync(root)) {
      try { for (const f of fs.readdirSync(path.join(root, dir))) if (f.endsWith('.jsonl')) found.add(f.slice(0, -6)); } catch {}
    }
  } catch {}
  return found;
}

function checkRepository({ staged = false } = {}) {
  process.chdir(git('rev-parse', '--show-toplevel').trim());
  const list = staged ? git('diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z') : git('ls-files', '-z');
  const known = { words: privateWords(), sessions: localSessions() };
  return list.split('\0').filter(Boolean).flatMap((file) => {
    let text;
    // Staged: as it will be committed, not as it is on disk.
    try { text = staged ? git('show', `:${file}`) : fs.readFileSync(file, 'utf8'); } catch { return []; }
    return findPrivate(file, text, known);
  });
}

module.exports = { findPrivate, checkRepository };

if (require.main === module) {
  const problems = checkRepository({ staged: process.argv.includes('--staged') });
  if (problems.length) {
    console.error('This repository is public, and this looks like personal data:\n');
    for (const p of problems) console.error(`  ${p.file}${p.line ? `:${p.line}` : ''}  ${p.what}: ${p.found}`);
    console.error('\nPut a made-up value there (demo, acme, x.example), or end the line with "private-ok" if it is meant to be so.');
    process.exit(1);
  }
}
