// Copies of one conversation, drawn as one row of the session list.
//
// Claude Code names every conversation (its `slug`) and writes the name into
// the transcript. A fork copies the transcript, name and all, so sessions of
// one project that share a slug are one conversation carried on in several
// places. One of them stands in the list; the others go under it.

/**
 * The session that stands for the conversation. A live one before a stopped
 * one. Between live ones the oldest, not the latest to speak: two running side
 * by side would otherwise trade places with every reply. With nothing running,
 * the one last worked in.
 */
function leadOf(sessions, activePtyIds) {
  const live = sessions.filter(s => activePtyIds.has(s.sessionId));
  const born = s => new Date(s.created || s.modified).getTime();
  if (live.length) return live.reduce((a, b) => (born(b) < born(a) ? b : a));
  return sessions.reduce((a, b) => (new Date(b.modified) > new Date(a.modified) ? b : a));
}

/** One `{ session, forks }` per conversation, forks latest first. */
export function groupForks(sessions, activePtyIds = new Set()) {
  const bySlug = new Map();
  const out = [];
  for (const s of sessions || []) {
    const same = s.slug && bySlug.get(s.slug);
    if (same) { same.push(s); continue; }
    const list = [s];
    if (s.slug) bySlug.set(s.slug, list);
    out.push(list);
  }
  return out.map((list) => {
    const session = leadOf(list, activePtyIds);
    const forks = list.filter(s => s !== session)
      .sort((a, b) => new Date(b.modified) - new Date(a.modified));
    return { session, forks };
  });
}
