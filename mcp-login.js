// `claude mcp login`, read from its terminal output.
//
// The CLI signs in to a server only from a terminal, so main.js runs it in a
// pseudo-terminal nobody sees. It opens the browser itself and exits once the
// redirect reaches it; the link it prints is for when the browser did not open.

const LINK_RE = /\x1b\]8;;(https:\/\/[^\x07\x1b]+)(?:\x07|\x1b\\)/;

function plain(text) {
  return String(text || '')
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '');
}

function loginLink(output) {
  const marked = LINK_RE.exec(output);
  if (marked) return marked[1];
  // Without link marks: whole only once something follows it.
  return /(https:\/\/\S+)\s/.exec(plain(output))?.[1] || null;
}

/** Why it did not work: `onClaude` when only claude.ai can sign in there. */
function loginFailure(output, code) {
  const text = plain(output);
  if (/does not require authentication/i.test(text)) return { notNeeded: true, onClaude: false, error: '' };
  if (/dynamic client registration/i.test(text)) {
    return { notNeeded: false, onClaude: true, error: 'This service lets only claude.ai sign in. Connect it there.' };
  }
  const said = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean).pop() || '';
  return {
    notNeeded: false,
    onClaude: false,
    error: said.replace(/^Couldn't complete authentication for "[^"]*":\s*/, '') || `claude exited with code ${code}.`,
  };
}

module.exports = { loginLink, loginFailure, plain };
