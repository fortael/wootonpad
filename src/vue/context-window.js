import { computed } from 'vue';
import { store } from './store.js';

const STANDARD_WINDOW = 200_000;
const LONG_WINDOW = 1_000_000;

// Last resort: what the app has seen elsewhere. Preferred over this, in order:
// the live session's own answer (store.contextUsage, the same numbers its
// footer draws), then the window recorded for the session in the cache — by
// the CLI when it reports one, or by a `cost-state` naming a `[1m]` model,
// which recent CLI builds no longer write.
// The largest window anything here is known to have, rather than the first one
// found: which session the loop happens to reach first is not an answer, and a
// row whose own window is unknown is better off drawn against the big one — too
// full is the reading that gets acted on by mistake.
const inferredWindowLimit = computed(() => {
  let best = 0;
  for (const project of store.projects) {
    for (const session of project.sessions || []) {
      if (session.contextLimit > best) best = session.contextLimit;
      if ((session.contextTokens || 0) > STANDARD_WINDOW && best < LONG_WINDOW) best = LONG_WINDOW;
    }
  }
  return best || STANDARD_WINDOW;
});

/** What the running session says about itself, or null when it is not open. */
function liveReading(session) {
  const id = session?.sessionId;
  return (id && store.contextUsage.get(id)) || null;
}

function contextLimitFor(session) {
  return liveReading(session)?.maxTokens || session?.contextLimit || inferredWindowLimit.value;
}

/**
 * How full the window is, for a row drawing it. The live count when the
 * session is open — it knows about a compact the moment it happens — and the
 * transcript's last turn otherwise.
 */
export function contextTokensFor(session) {
  return liveReading(session)?.totalTokens || session?.contextTokens || 0;
}

// null when the session has no usage recorded yet — the ring is hidden rather
// than drawn empty, which would read as "0% used" instead of "unknown".
export function contextPercent(tokens, session) {
  const n = Number(tokens) || 0;
  if (n <= 0) return null;
  return Math.min(100, Math.round((n / contextLimitFor(session)) * 100));
}

export function formatContextLabel(tokens, session) {
  const pct = contextPercent(tokens, session);
  if (pct === null) return '';
  const k = Math.round(Number(tokens) / 1000);
  return `Context ${pct}% — ${k}k of ${Math.round(contextLimitFor(session) / 1000)}k tokens`;
}
