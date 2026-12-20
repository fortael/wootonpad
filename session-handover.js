// Two things an agent may ask about the session it is itself working in:
// which one that is, and to carry it on somewhere else.
//
// An agent is never told its session's id, so "rename this session" has nothing
// to name. But Claude Code puts the id of the tool call in every MCP request
// (`_meta["claudecode/toolUseId"]`), and the PreToolUse hook has already
// reported that same call together with its session. Put side by side, the two
// say who is asking.
//
// Carrying on somewhere else: Claude Code looks for a conversation in the
// folder it is started in, so moving one means a copy of its transcript under a
// new id, in the other folder's place.

const fs = require('fs');
const path = require('path');

const META_KEY = 'claudecode/toolUseId';
const KEPT = 500;
/** A caller this app did not start is looked for in transcripts this fresh. */
const FRESH_MS = 2 * 60 * 1000;
const TAIL_BYTES = 256 * 1024;

const toolUseIdOf = (extra) => extra?._meta?.[META_KEY] || null;

function createToolCallers() {
  const sessions = new Map();   // tool call id → session id, oldest first
  return {
    /** A lifecycle hook's payload; only calls to MCP tools are kept. */
    note(payload) {
      if (payload?.hook_event_name !== 'PreToolUse' || !payload.tool_use_id) return;
      if (!String(payload.tool_name || '').startsWith('mcp__')) return;
      sessions.set(payload.tool_use_id, payload.session_id);
      if (sessions.size > KEPT) sessions.delete(sessions.keys().next().value);
    },
    find: toolUseId => sessions.get(toolUseId) || null,
  };
}

function tailOf(file, size) {
  const length = Math.min(size, TAIL_BYTES);
  const buffer = Buffer.alloc(length);
  const fd = fs.openSync(file, 'r');
  try { fs.readSync(fd, buffer, 0, length, size - length); } finally { fs.closeSync(fd); }
  return buffer.toString('utf8');
}

/**
 * The session whose transcript holds this tool call: for a `claude` started
 * outside the app, whose hooks nobody hears.
 */
function findCallerInTranscripts(projectsDirs, toolUseId, now = Date.now()) {
  for (const projectsDir of projectsDirs) {
    let folders = [];
    try { folders = fs.readdirSync(projectsDir, { withFileTypes: true }).filter(d => d.isDirectory()); } catch { continue; }
    for (const folder of folders) {
      const dir = path.join(projectsDir, folder.name);
      for (const name of fs.readdirSync(dir).filter(f => f.endsWith('.jsonl'))) {
        const file = path.join(dir, name);
        try {
          const stat = fs.statSync(file);
          if (now - stat.mtimeMs < FRESH_MS && tailOf(file, stat.size).includes(toolUseId)) return path.basename(name, '.jsonl');
        } catch { /* deleted under us */ }
      }
    }
  }
  return null;
}

/**
 * A transcript's lines under a new session id and folder: the app files a
 * session under the `cwd` it names, and resumes it there.
 *
 * Asked for from inside the conversation, it ends in the very call that asks:
 * a tool call with no answer, which the copy must not begin from. That message
 * and whatever follows it stay behind.
 *
 * @param {string} text
 * @param {{ from: string, to: string, cwd: string, toolUseId?: string|null }} ids
 */
function carryTranscript(text, { from, to, cwd, toolUseId = null }) {
  let lines = text.split('\n').filter(line => line.trim());
  if (toolUseId) {
    const messageOf = (line) => { try { return JSON.parse(line).message?.id || null; } catch { return null; } };
    const asking = lines.findIndex(line => line.includes(toolUseId));
    if (asking !== -1) {
      const message = messageOf(lines[asking]);
      const first = message ? lines.findIndex(line => line.includes(message) && messageOf(line) === message) : asking;
      lines = lines.slice(0, first);
    }
  }
  const moved = lines.map((line) => {
    const renamed = line.split(from).join(to);
    try {
      const entry = JSON.parse(renamed);
      return 'cwd' in entry ? JSON.stringify({ ...entry, cwd }) : renamed;
    } catch { return renamed; }
  });
  return moved.join('\n') + (moved.length ? '\n' : '');
}

/** The model the last answer came from, or null. */
function lastModel(text) {
  const named = [...text.matchAll(/"model":"(claude-[^"]+)"/g)];
  return named.length ? named[named.length - 1][1] : null;
}

/** The first thing said in the new place. */
function handoverPrompt(projects, prompt) {
  return [
    'This conversation continues here as a group session. The working folder is now the group\'s own, '
    + 'and these projects are all open to you — use their absolute paths:',
    ...projects.map(p => `- ${p}`),
    '',
    String(prompt || '').trim() || 'Carry on with the task.',
  ].join('\n');
}

module.exports = { createToolCallers, findCallerInTranscripts, toolUseIdOf, carryTranscript, lastModel, handoverPrompt };
