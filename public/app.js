// DOM refs — App.vue (in vue-bundle.js) has mounted and rendered these before this script runs
const terminalsEl = document.getElementById('terminals');
const sidebarContent = document.getElementById('sidebar-content'); // used by grid-view.js for DOM session order
const placeholder = document.getElementById('placeholder');
const terminalHeader = document.getElementById('terminal-header');
const terminalHeaderName = document.getElementById('terminal-header-name');
const terminalHeaderId = document.getElementById('terminal-header-id');
const terminalHeaderStatus = document.getElementById('terminal-header-status');
const terminalHeaderShell = document.getElementById('terminal-header-shell');
const terminalStopBtn = document.getElementById('terminal-stop-btn');
const terminalArea = document.getElementById('terminal-area');
const projectViewer = document.getElementById('project-viewer');
const gridViewer = document.getElementById('grid-viewer');
let gridViewActive = localStorage.getItem('gridViewActive') === '1';

// Map<sessionId, { terminal, element, fitAddon, session, closed }>
const openSessions = new Map();
window._openSessions = openSessions;
let activeSessionId = sessionStorage.getItem('activeSessionId') || null;
function setActiveSession(id) {
  // Leaving a session you have already read retires its card. Only a read one:
  // a session in responseReady has never been looked at and keeps its card
  // until it is.
  //
  // "Read and left" is the honest reading of closed here. You can only look at
  // one session at a time, and a session you are not looking at has no close
  // button to press — so switching away is the only gesture that means done
  // with it. Requiring the explicit close left cards stranded in DONE with no
  // way to clear them.
  for (const sid of readPendingSessions) {
    if (sid !== id) setReadPending(sid, false);
  }
  activeSessionId = id;
  if (id) sessionStorage.setItem('activeSessionId', id);
  else sessionStorage.removeItem('activeSessionId');
  if (typeof switchPanel === 'function') switchPanel(id);
  window.vueSidebar?.setActiveSession(id);
}
let showArchived = false;
let showStarredOnly = false;
let showRunningOnly = false;
let showTodayOnly = false;
let cachedProjects = [];
let cachedAllProjects = [];
let activePtyIds = new Set();
let sortedOrder = []; // kept for grid-view.js project-heading ordering; no longer updated by sidebar
let activeTab = 'sessions';
let visibleSessionCount = 10;
let sessionMaxAgeDays = 3;
const pendingSessions = new Map(); // sessionId → { session, projectPath, folder }

window._setVisibleSessionCount = (v) => { visibleSessionCount = v; };
window._setSessionMaxAge = (v) => { sessionMaxAgeDays = v; };
window._applyTerminalTheme = (themeName) => {
  currentThemeName = themeName;
  TERMINAL_THEME = getTerminalTheme();
  for (const [, entry] of openSessions) {
    entry.terminal.options.theme = TERMINAL_THEME;
    entry.element.style.backgroundColor = TERMINAL_THEME.background;
  }
  // The side panel's scratch shell is not in openSessions — see terminal-manager.js.
  window._applyPanelTerminalTheme?.(TERMINAL_THEME);
};
let searchMatchIds = null; // null = no search active; Set<string> = matched session IDs
let searchMatchProjectPaths = null; // Set<string> of project paths matched by name

// --- Activity tracking ---
//
// Activity is determined by two signals:
//   1. OSC 0 braille spinner (authoritative: Claude CLI sets title to spinner chars)
//   2. Noise-filtered terminal output (fallback: non-noise, non-TUI-repaint data)
//
// Both feed into setActivity(sessionId, active):
//   active=true  → cli-busy (spinner dot)
//   active=false → response-ready if not focused (terminal state until user clicks)
// OSC 0 idle signal is the authoritative source for marking sessions as idle.
//
const attentionSessions = new Set(); // sessions needing user action (OSC 9)
// The subset of the above that is *blocked*: a permission prompt, a question, an
// MCP elicitation. The difference matters because attention has two sources
// with opposite lifetimes. A notification is dismissed by being read, so
// opening the session clears it. A session parked on a dialog is still parked
// after you look at it and after you close the view — nothing but an answer
// releases it, and the status tracker in the main process is the only thing
// that knows one arrived.
const blockedSessions = new Set();
const responseReadySessions = new Set(); // Claude finished, user hasn't looked (terminal state)
// Claude finished and the user has already seen it — either because the
// session was open when the turn landed, or because they opened it afterwards.
// The sidebar clears its blue dot on open, which is what people expect from an
// unread marker, but the board's DONE column means "finished and not yet put
// away". So the id is parked here rather than dropped, and leaving the session
// or closing its view retires it. Board state = responseReady || readPending.
const readPendingSessions = new Set();
const sessionBusyState = new Map(); // sessionId → boolean (currently active)
const lastActivityTime = new Map(); // sessionId → Date of last terminal output
window.lastActivityTime = lastActivityTime; // exposed for Vue components

// Noise patterns — these don't count as activity
const activityNoiseRe = /file-history-snapshot|^\s*$/;

// A finished turn is the moment the .jsonl gets its last write, so it is also
// the moment the cached message count and context usage stop matching what the
// session is really at. The sidebar's timeago comes from terminal output and
// keeps ticking regardless, which is what made a stale row look current.
// Debounced: several sessions can settle at once.
let counterRefreshTimer = null;
function scheduleCounterRefresh() {
  clearTimeout(counterRefreshTimer);
  counterRefreshTimer = setTimeout(() => {
    counterRefreshTimer = null;
    loadProjects();
  }, 1500);
}

// SDK-backed sessions render from `sdk-message`, not from terminal bytes.
// The set drives which component App.vue mounts over the session area.
function markSessionMode(sessionId, mode) {
  if (mode === 'sdk') window.vueStore?.sdkSessionIds?.add(sessionId);
  else window.vueStore?.sdkSessionIds?.delete(sessionId);
}

// Central activity dispatcher
function setActivity(sessionId, active) {
  if (responseReadySessions.has(sessionId)) return;

  const wasActive = sessionBusyState.get(sessionId) || false;
  sessionBusyState.set(sessionId, active);
  if (wasActive && !active) scheduleCounterRefresh();

  // The Chat tab's assistant has no row, no card and no way to be "opened" by
  // the gestures that clear an unread mark — so a finished turn there would
  // light the dock badge for good. Its turns are read in the tab they happen in.
  if (wasActive && !active && sessionId === window.vueStore?.chatSession?.sessionId) {
    window.vueSidebar?.setBusy(sessionId, active);
    return;
  }

  if (wasActive && !active) {
    // A finished turn always owes the board a DONE card, whether or not you
    // happened to be looking when it landed. Which set it goes in decides only
    // the sidebar's unread dot: a session you are watching is read on arrival,
    // one you are not is not.
    if (sessionId === activeSessionId) {
      setReadPending(sessionId, true);
    } else {
      responseReadySessions.add(sessionId);
      window.vueSidebar?.setResponseReady(sessionId);
    }
  }

  window.vueSidebar?.setBusy(sessionId, active);
}

// Terminal output activity — updates lastActivityTime only, busy state driven by backend
function trackActivity(sessionId, data) {
  if (activityNoiseRe.test(data)) return;
  lastActivityTime.set(sessionId, new Date());
}

// The board reads this set straight off the store, so every write has to be
// mirrored there — app.js owns the truth, Vue only renders it. Through the
// bridge rather than into the store directly, so one module owns the shape of
// these collections.
function setReadPending(sessionId, pending) {
  if (pending) readPendingSessions.add(sessionId);
  else readPendingSessions.delete(sessionId);
  window.vueSidebar?.setReadPending(sessionId, pending);
}

function clearUnread(sessionId) {
  const wasUnread = responseReadySessions.delete(sessionId);
  // Opening a finished session is not the same as leaving it: hold the card in
  // DONE until setActiveSession() moves the focus somewhere else.
  if (wasUnread && sessionId === activeSessionId) setReadPending(sessionId, true);
  window.vueSidebar?.clearResponseReady(sessionId);
}

function clearNotifications(sessionId) {
  clearUnread(sessionId);
  // Looking at a blocked session is not answering it. Opening one used to clear
  // its attention here, which turned it green and dropped the card into IDLE
  // while Claude was still sitting on the dialog.
  if (blockedSessions.has(sessionId)) return;
  attentionSessions.delete(sessionId);
  window.vueSidebar?.clearNotifications(sessionId);
}

/** Is this session in any of the collections a sweep would have to clear? */
function hasSessionState(sessionId) {
  return attentionSessions.has(sessionId)
    || responseReadySessions.has(sessionId)
    || readPendingSessions.has(sessionId)
    || blockedSessions.has(sessionId)
    || sessionBusyState.has(sessionId);
}

/** Only the status tracker moves this — see applySessionStatus. */
function setBlocked(sessionId, blocked) {
  if (blocked) blockedSessions.add(sessionId);
  else blockedSessions.delete(sessionId);
}
// Terminal themes, utils (cleanDisplayName, formatDate, escapeHtml, shellEscape)
// are defined in terminal-themes.js and utils.js (loaded before app.js).

// Terminal key bindings, write buffering, isAtBottom, safeFit, fitAndScroll → terminal-manager.js

// --- IPC listeners from main process ---

window.api.onTerminalData((sessionId, data) => {
  const entry = openSessions.get(sessionId);
  if (entry) {
    let buf = terminalWriteBuffers.get(sessionId);
    if (!buf) {
      buf = { chunks: [], syncDepth: 0, rafId: 0, timerId: 0 };
      terminalWriteBuffers.set(sessionId, buf);
    }
    buf.chunks.push(data);

    // Track sync start/end nesting
    if (data.includes(ESC_SYNC_START)) buf.syncDepth++;
    if (data.includes(ESC_SYNC_END)) buf.syncDepth = Math.max(0, buf.syncDepth - 1);

    if (buf.syncDepth > 0) {
      // Inside a synchronized update — keep buffering.
      // Set a safety timeout so we never hold data forever.
      cancelAnimationFrame(buf.rafId);
      if (!buf.timerId) {
        buf.timerId = setTimeout(() => flushTerminalBuffer(sessionId), SYNC_BUFFER_TIMEOUT);
      }
    } else {
      // Not in a sync block (or sync just ended) — flush on next frame.
      clearTimeout(buf.timerId);
      buf.timerId = 0;
      scheduleFlush(sessionId, buf);
    }
  }
  // Update last activity time (noise-filtered)
  trackActivity(sessionId, data);
});

window.api.onSessionDetected((tempId, realId) => {
  const entry = openSessions.get(tempId);
  if (!entry) return;

  entry.session.sessionId = realId;
  if (activeSessionId === tempId) setActiveSession(realId);

  // Re-key in openSessions
  openSessions.delete(tempId);
  openSessions.set(realId, entry);

  terminalHeaderId.textContent = realId;
  terminalHeaderName.textContent = 'New session';

  // Refresh sidebar to show the new session, then select it
  loadProjects().then(() => {
    const item = document.querySelector(`[data-session-id="${realId}"]`);
    if (item) {
      document.querySelectorAll('.session-item.active').forEach(el => el.classList.remove('active'));
      item.classList.add('active');
    }
  });
  pollActiveSessions();
});

// `/clear` in a chat: the process goes on under a new id with an empty
// conversation, and main has archived the old one. So the old row stays what it
// was, and the open view moves on to a new session — pending, because there is
// no transcript until something is said in it.
// `name` is what `/clear NAME` called it.
function followClearedSession(oldId, newId, name) {
  const old = sessionMap.get(oldId) || openSessions.get(oldId)?.session;
  markSessionMode(oldId, null);
  if (!old) { loadProjects(); return; }
  old.archived = 1;

  const now = new Date().toISOString();
  const session = {
    ...groupFields(old.group),
    sessionId: newId, summary: 'New session', firstPrompt: '', projectPath: old.projectPath,
    name: name || null, starred: 0, archived: 0, messageCount: 0, modified: now, created: now,
    accountId: old.accountId,
  };
  const listPath = old.group
    ? cachedAllProjects.find(p => p.sessions.some(s => s.sessionId === oldId))?.projectPath || null
    : null;
  const pending = {
    session, projectPath: old.projectPath, folder: encodeProjectPath(listPath || old.projectPath), listPath,
  };
  pendingSessions.delete(oldId);
  pendingSessions.set(newId, pending);
  sessionMap.set(newId, session);
  injectSessionRow(session, pending);

  const entry = openSessions.get(oldId);
  if (entry) {
    entry.session = session;
    openSessions.delete(oldId);
    openSessions.set(newId, entry);
  }
  if (activeSessionId === oldId) {
    setActiveSession(newId);
    showTerminalHeader(session);
  }
  loadProjects();
}

window.api.onSessionForked((oldId, newId, { cleared, name } = {}) => {
  const store = window.vueStore;
  if (store?.sdkSessionIds?.has(oldId)) {
    markSessionMode(newId, 'sdk');
    const controls = store.carriedControls.get(oldId);
    store.carriedControls.delete(oldId);
    if (controls) store.carriedControls.set(newId, controls);
  }
  if (cleared) { followClearedSession(oldId, newId, name); return; }

  const entry = openSessions.get(oldId);
  if (!entry) return;

  entry.session.sessionId = newId;
  if (activeSessionId === oldId) setActiveSession(newId);

  openSessions.delete(oldId);
  openSessions.set(newId, entry);

  // Re-key file panel state for the new session ID
  if (typeof rekeyFilePanelState === 'function') rekeyFilePanelState(oldId, newId);

  // Re-key pending session to newId so sidebar item persists until DB has real data
  const pendingEntry = pendingSessions.get(oldId);
  pendingSessions.delete(oldId);
  if (pendingEntry) {
    pendingEntry.sessionId = newId;
    pendingSessions.set(newId, pendingEntry);
  }
  sessionMap.delete(oldId);
  sessionMap.set(newId, entry.session);

  terminalHeaderId.textContent = newId;

  loadProjects().then(() => {
    const item = document.querySelector(`[data-session-id="${newId}"]`);
    if (item) {
      document.querySelectorAll('.session-item.active').forEach(el => el.classList.remove('active'));
      item.classList.add('active');
      const summary = item.querySelector('.session-summary');
      if (summary) terminalHeaderName.textContent = summary.textContent;
    }
  });
  pollActiveSessions();
});

window.api.onProcessExited((sessionId, exitCode) => {
  const entry = openSessions.get(sessionId);
  const session = sessionMap.get(sessionId);
  if (entry) {
    entry.closed = true;
  }

  // Clean up terminal UI on exit (uses destroySession to handle grid cards too)
  if (entry) {
    destroySession(sessionId);
  }
  if (gridViewActive) {
    setGridViewerCount();
  } else if (activeSessionId === sessionId) {
    setActiveSession(null);
    terminalHeader.style.display = 'none';
    window.vueSidebar?.clearHeader();
    placeholder.style.display = '';
  }

  // Plain terminal sessions: remove from sidebar entirely (ephemeral)
  if (session?.type === 'terminal') {
    pendingSessions.delete(sessionId);
    for (const projList of [cachedProjects, cachedAllProjects]) {
      for (const proj of projList) {
        proj.sessions = proj.sessions.filter(s => s.sessionId !== sessionId);
      }
    }
    sessionMap.delete(sessionId);
    refreshSidebar();
    pollActiveSessions();
    return;
  }

  // Clean up no-op pending sessions (never created a .jsonl)
  if (pendingSessions.has(sessionId)) {
    pendingSessions.delete(sessionId);
    // Remove from cached project data
    for (const projList of [cachedProjects, cachedAllProjects]) {
      for (const proj of projList) {
        proj.sessions = proj.sessions.filter(s => s.sessionId !== sessionId);
      }
    }
    sessionMap.delete(sessionId);
    refreshSidebar();
  }

  pollActiveSessions();
});

// --- Terminal notifications (iTerm2 OSC 9 — "needs attention") ---
window.api.onTerminalNotification((sessionId, message) => {
  // Only mark as needing attention for "attention" messages, not "waiting for input"
  // Matches all four CLI notification types:
  // 1. "Claude Code needs your attention"         → attention
  // 2. "Claude Code needs your approval for the plan" → approval, needs your
  // 3. "Claude needs your permission to use {tool}"   → permission, needs your
  // 4. "Claude Code wants to enter plan mode"         → wants to enter
  if (/attention|approval|permission|needs your|wants to enter/i.test(message) && sessionId !== activeSessionId) {
    attentionSessions.add(sessionId);
    window.vueSidebar?.addAttention(sessionId);
  } else if (/waiting for your input/i.test(message)) {
    // "Claude is waiting for your input" — delayed idle notification, mark response-ready
    setActivity(sessionId, false);
  }

  // Show in header if active
  if (sessionId === activeSessionId && terminalHeaderPtyTitle) {
    terminalHeaderPtyTitle.textContent = message;
    terminalHeaderPtyTitle.style.display = '';
  }
});

// --- Session status (Claude Code lifecycle hooks; OSC fallback) ---
// The main process owns the state machine — see session-status.js. Three states
// arrive here; this maps them onto the sets the sidebar and board already read.
function applySessionStatus(sessionId, status) {
  if (!status) return;
  const state = status.state;

  if (state === 'exited') {
    // Belt and braces with onProcessExited: whichever lands first wins, and the
    // sets must not keep a spinner for a session that is gone.
    sessionBusyState.delete(sessionId);
    window.vueSidebar?.setBusy(sessionId, false);
    setBlocked(sessionId, false);   // a session that is gone is not waiting
    clearNotifications(sessionId);
    setReadPending(sessionId, false);
    return;
  }

  if (state === 'requires_action') {
    // The session is blocked on the user — a permission prompt, a set of
    // questions, an MCP elicitation. Distinct from "finished a turn", which is
    // what setActivity(false) records.
    //
    // Recorded for the open session too. It used to be skipped there, on the
    // grounds that you can already see the dialog — but the board reads this
    // same set to place a card, and a session waiting on an answer would drop
    // out of WAITING INPUT into IDLE for exactly as long as you had it open.
    // The card has to say what the session is doing, not what you are.
    sessionBusyState.delete(sessionId);
    window.vueSidebar?.setBusy(sessionId, false);
    setBlocked(sessionId, true);
    attentionSessions.add(sessionId);
    window.vueSidebar?.addAttention(sessionId);
    return;
  }

  // 'running' | 'idle' — a real turn boundary, so whatever the session was
  // blocked on is resolved.
  setBlocked(sessionId, false);
  if (attentionSessions.has(sessionId)) {
    attentionSessions.delete(sessionId);
    window.vueSidebar?.clearNotifications(sessionId);
  }
  // setActivity ignores everything while a session sits in responseReady, which
  // is normally fine because opening a session clears it. A session that starts
  // a new turn without ever being opened — an external launcher driving it —
  // would otherwise never show as running again.
  if (state === 'running') clearUnread(sessionId);
  setActivity(sessionId, state === 'running');
}

window.api.onSessionStatus(applySessionStatus);

// The traffic lights vanish in full screen; css/shell.css drops the gap it
// keeps for them when this flips.
window.api.onWindowFullscreen((isFullscreen) => {
  document.documentElement.dataset.fullscreen = isFullscreen ? '1' : '0';
});

// A renderer reload loses every set above while the sessions keep running, so
// ask the main process for the states it is still holding.
window.api.getSessionStatuses().then(list => {
  for (const status of list || []) applySessionStatus(status.sessionId, status);
}).catch(() => {});

// --- Single entry point for all sidebar renders ---
// resort=true: re-sort items by priority+time (use for user-initiated actions)
// resort=false (default): preserve existing DOM order, new items go to top
function refreshSidebar({ resort = false } = {}) {
  // When searching, always use all projects (search ignores archive filter)
  const projects = (searchMatchIds !== null)
    ? cachedAllProjects
    : (showArchived ? cachedAllProjects.filter(p => !p.hidden) : cachedProjects);

  // Vue sidebar handles its own filtering; just pass the full project list
  window.vueSidebar?.setProjects(projects);
  // The project page is not downstream of the sidebar's filter tab — it shows
  // a project's archived sessions whether or not the sidebar is.
  window.vueSidebar?.setAllProjects(cachedAllProjects);
  window.vueSidebar?.setSearch(searchMatchIds, searchMatchProjectPaths);
  window.vueSidebar?.setFilters({ showStarredOnly, showRunningOnly, showTodayOnly, showArchived });
}

// --- Search & filter handlers moved to App.vue ---
// App.vue calls window.__sb.search(query) and window.__sb.clearSearch()
// App.vue calls window.__sb.onFilterChange(filters) for filter toggles

function clearSearch() {
  const activeTab = window.vueStore?.activeTab || 'sessions';
  searchMatchIds = null;
  searchMatchProjectPaths = null;
  window.vueSidebar?.setSearch(null, null);
  if (activeTab === 'sessions') {
    refreshSidebar({ resort: true });
  } else if (activeTab === 'plans') {
    renderPlans();
  } else if (activeTab === 'projects') {
    projectsSearchQuery = '';
    window.vueProjects?.setSearch('');
  } else if (activeTab === 'accounts') {
    window.vueAccounts?.setSearch('');
  }
}

// --- Stop session helper (exposed globally for Vue components) ---
let _stoppingSession = false;
async function confirmAndStopSession(sessionId) {
  if (_stoppingSession) return;
  _stoppingSession = true;
  try {
    if (!confirm('Stop this session?')) return;
    await window.api.stopSession(sessionId);
    activePtyIds.delete(sessionId);

    const session = sessionMap.get(sessionId);
    if (session?.type === 'terminal') {
      // Plain terminals are ephemeral — clean up immediately without waiting for process-exited
      destroySession(sessionId);
      pendingSessions.delete(sessionId);
      for (const projList of [cachedProjects, cachedAllProjects]) {
        for (const proj of projList) {
          proj.sessions = proj.sessions.filter(s => s.sessionId !== sessionId);
        }
      }
      sessionMap.delete(sessionId);
      if (activeSessionId === sessionId) {
        setActiveSession(null);
        placeholder.style.display = '';
      }
      refreshSidebar();
      pollActiveSessions();
      return;
    }

    if (!gridViewActive && activeSessionId === sessionId) {
      setActiveSession(null);
      terminalHeader.style.display = 'none';
      placeholder.style.display = '';
    }
    refreshSidebar();
  } finally {
    _stoppingSession = false;
  }
}

window.confirmAndStopSession = confirmAndStopSession;

// --- Terminal header controls ---
terminalStopBtn.addEventListener('click', () => {
  if (activeSessionId) confirmAndStopSession(activeSessionId);
});


// --- Poll for active PTY sessions ---
async function pollActiveSessions() {
  try {
    const ids = await window.api.getActiveSessions();
    activePtyIds = new Set(ids);
    window.vueSidebar?.setActivePtyIds(ids);
    updateRunningIndicators();
    updateTerminalHeader();
  } catch {}
}

function updateRunningIndicators() {
  document.querySelectorAll('.session-item').forEach(item => {
    const id = item.dataset.sessionId;
    const running = activePtyIds.has(id);
    item.classList.toggle('has-running-pty', running);
    // Only when there is something to clear. This runs for every row on screen
    // twenty times a minute, and unguarded it did six set operations and two
    // store writes per row each time, every one of them a no-op.
    if (!running && hasSessionState(id)) {
      item.classList.remove('needs-attention', 'response-ready', 'cli-busy');
      setBlocked(id, false);   // no process, nothing left to answer
      attentionSessions.delete(id);
      responseReadySessions.delete(id);
      setReadPending(id, false);
      sessionBusyState.delete(id);
      // The board and the header read the store, not these local sets. Clearing
      // only the local copies left the Vue side showing "Working…" for a
      // session that had already exited.
      window.vueSidebar?.setBusy(id, false);
      window.vueSidebar?.clearNotifications(id);
    }
    const dot = item.querySelector('.session-status-dot');
    if (dot) dot.classList.toggle('running', running);
  });
  // The loop above only reaches sessions that have a row on screen. An id whose
  // row is filtered out, scrolled out of the virtual list, or on a tab you are
  // not looking at was never cleared — and the dock badge counts these sets, so
  // it went on reporting a session the board had stopped drawing. Sweep by
  // liveness instead of by what happens to be rendered.
  for (const id of [...attentionSessions, ...responseReadySessions, ...readPendingSessions]) {
    if (activePtyIds.has(id)) continue;
    setBlocked(id, false);
    attentionSessions.delete(id);
    responseReadySessions.delete(id);
    setReadPending(id, false);
    if (sessionBusyState.delete(id)) window.vueSidebar?.setBusy(id, false);
    window.vueSidebar?.clearNotifications(id);
  }

  // Update grid cards via Vue
  for (const [sid] of gridCards) {
    const running = activePtyIds.has(sid);
    const busy = sessionBusyState.get(sid) || false;
    const time = formatDate(lastActivityTime.get(sid) || new Date(sessionMap.get(sid)?.modified));
    window.vueGrid?.updateCard(sid, running, busy, time);
  }
}

function updateTerminalHeader() {
  if (!activeSessionId) return;
  const running = activePtyIds.has(activeSessionId);
  terminalHeaderStatus.className = running ? 'running' : 'stopped';
  terminalHeaderStatus.textContent = running ? 'Active' : 'Stopped';
  terminalStopBtn.style.display = running ? '' : 'none';
  updatePtyTitle();
}

const terminalHeaderPtyTitle = document.getElementById('terminal-header-pty-title');

function updatePtyTitle() {
  if (!activeSessionId) return;
  const entry = openSessions.get(activeSessionId);
  const title = entry?.ptyTitle || '';
  window.vueSidebar?.setHeaderPtyTitle(title || null);
  // Legacy DOM fallback
  if (terminalHeaderPtyTitle) {
    terminalHeaderPtyTitle.textContent = title;
    terminalHeaderPtyTitle.style.display = title ? '' : 'none';
  }
}

setInterval(pollActiveSessions, 3000);

// Refresh sidebar timeago labels every 30s so "just now" ticks forward
setInterval(() => {
  for (const [sessionId, time] of lastActivityTime) {
    const item = document.getElementById('si-' + sessionId);
    if (!item) continue;
    // Write into the dedicated text span, never into .session-meta itself:
    // setting textContent on the container wipes its element children, and the
    // context-usage ring SessionItem renders there is one of them.
    const target = item.querySelector('.session-meta-text') || item.querySelector('.session-meta');
    if (!target) continue;
    const session = sessionMap.get(sessionId);
    const msgSuffix = session?.messageCount ? ' \u00b7 ' + session.messageCount + ' msgs' : '';
    target.textContent = formatDate(time) + msgSuffix;
  }
}, 30000);

// Shared session map so all caches reference the same objects
const sessionMap = new Map();

/**
 * Point both project lists at one object per session — this refresh's object.
 *
 * `visible` and `all` are two separate passes over the same cache, so the same
 * session arrives as two equal-but-distinct objects; anything that writes to
 * one (a rename, a star) has to be visible through the other. Hence a map.
 *
 * What it must *not* do is keep the object from last time and copy the new
 * values into it, which is what it used to do. Vue tracks what it reads, and
 * what it reads through a reactive proxy is the raw object underneath — so a
 * row whose values were assigned onto the object it was already holding was a
 * row whose values had, as far as Vue was concerned, not changed. A session
 * created as "New session" kept that name through every refresh, including the
 * one the refresh button asks for, until something unrelated forced the list to
 * be rebuilt. A new object per refresh is a new identity, and an identity is
 * the one thing every layer here agrees to watch.
 *
 * @param {Array<object>} projects
 * @param {Set<string>} seen  ids already claimed by an earlier list this refresh
 */
function dedup(projects, seen = new Set()) {
  for (const p of projects) {
    for (let i = 0; i < p.sessions.length; i++) {
      const s = p.sessions[i];
      const id = s.sessionId;
      if (seen.has(id)) {
        // The other list got here first; share its object rather than this copy.
        p.sessions[i] = sessionMap.get(id);
        continue;
      }
      seen.add(id);
      sessionMap.set(id, s);
    }
  }
}

async function loadProjects({ resort = false } = {}) {
  const wasEmpty = cachedProjects.length === 0;
  if (wasEmpty && window.vueStore) window.vueStore.loadingStatus = 'Loading\u2026';
  // One round trip for both lists: they come from the same scan of the cache
  // and differ only by the archive filter.
  const { visible, all } = await window.api.getProjectSets();
  cachedProjects = visible;
  cachedAllProjects = all;
  if (window.vueStore) window.vueStore.loadingStatus = '';
  // One `seen` across both passes: the two lists must end up sharing one object
  // per session, and it must be this refresh's.
  const claimed = new Set();
  dedup(cachedProjects, claimed);
  dedup(cachedAllProjects, claimed);

  // Reconcile pending sessions: remove ones that now have real data
  let hasReinjected = false;
  for (const [sid, pending] of [...pendingSessions]) {
    const realExists = cachedAllProjects.some(p => p.sessions.some(s => s.sessionId === sid));
    if (realExists) {
      pendingSessions.delete(sid);
    } else {
      hasReinjected = true;
      // Still pending — re-inject into cached data
      injectSessionRow(pending.session, pending);
    }
  }

  // Track active plain terminals in pendingSessions/sessionMap (data now comes from backend)
  try {
    const activeTerminals = await window.api.getActiveTerminals();
    for (const { sessionId, projectPath } of activeTerminals) {
      if (pendingSessions.has(sessionId)) continue; // already tracked
      const folder = encodeProjectPath(projectPath);
      // Find the session object already injected by the backend
      let session;
      for (const proj of cachedAllProjects) {
        session = proj.sessions.find(s => s.sessionId === sessionId);
        if (session) break;
      }
      if (!session) continue;
      pendingSessions.set(sessionId, { session, projectPath, folder });
      sessionMap.set(sessionId, session);
    }
  } catch {}

  await pollActiveSessions();
  refreshSidebar({ resort });
  refreshHeaderSession();
}

/**
 * A new name for a session, everywhere it is written, without waiting.
 *
 * The name also reaches the cache and comes back on the next refresh — from
 * this window, and from the CLI's own `/rename`, which writes a `custom-title`
 * record the indexer promotes. That round trip is a folder rescan away, and a
 * row that keeps its old name for a second after you rename it reads as the
 * rename not having worked. So it is written here as well, and the refresh
 * that follows agrees with what is already on screen.
 */
function renameLocally(id, name) {
  const current = sessionMap.get(id);
  // A fresh object rather than an assignment: identity is what the lists and
  // the header watch — see dedup.
  const renamed = { ...(current || { sessionId: id }), name };
  sessionMap.set(id, renamed);
  for (const list of [cachedProjects, cachedAllProjects]) {
    for (const p of list) {
      const i = (p.sessions || []).findIndex(s => s?.sessionId === id);
      if (i !== -1) p.sessions[i] = renamed;
    }
  }
  if (window.vueStore?.headerSession?.sessionId === id) {
    window.vueSidebar?.setHeaderSession(renamed);
  }
  refreshSidebar();
}

/**
 * Put the open session's fresh row back in the header.
 *
 * The header is handed a session object once, when the session is opened, and
 * then keeps it. For a session that already existed that is harmless — its name
 * and counts were settled before it was opened. For one created a moment ago it
 * is the whole problem: the row is built as "New session" with no messages, and
 * everything that then becomes true about it — the first prompt, the model's
 * title, a `/rename` — lands in the cache and never reaches the thing on screen
 * with the session's name on it. It said "New session" until the session was
 * closed and opened again.
 */
function refreshHeaderSession() {
  const open = window.vueStore?.headerSession;
  if (!open) return;
  const fresh = sessionMap.get(open.sessionId);
  // Only when something actually moved: the header is watched, and rewriting it
  // with an equal object re-renders everything downstream of it for nothing.
  if (!fresh || fresh === open) return;
  window.vueSidebar?.setHeaderSession(fresh);
}




// Put a session's row into both cached lists before the cache has heard of it.
//
// A group session's row does not go under its own project path — that is the
// group's folder, which the list never shows — but under the one "Grouped
// sessions" entry every group folds into (see foldGroups in session-cache.js).
// `pending.listPath` says which; everything else is the project's own path.
function injectSessionRow(session, pending) {
  const listPath = pending.listPath || pending.projectPath;
  for (const projList of [cachedProjects, cachedAllProjects]) {
    let proj = projList.find(p => p.projectPath === listPath);
    if (!proj) {
      // Project not in list (no other sessions) — create a synthetic entry
      proj = {
        folder: pending.folder, projectPath: listPath, sessions: [],
        ...(pending.listPath ? { isGroupContainer: true, groups: [] } : {}),
      };
      projList.unshift(proj);
    }
    if (!proj.sessions.some(s => s.sessionId === session.sessionId)) {
      proj.sessions.unshift(session);
    }
  }
}

// The fields a group session's row carries, from its manifest. The cache adds
// the same ones on every rebuild; a row injected before that needs them too,
// or it is drawn as a project-less session until the next refresh.
function groupFields(group) {
  if (!group) return {};
  return { group, groupId: group.id, groupProjects: group.projects || [] };
}

// `sessionOptions` is what the session is started with — permission mode,
// worktree, model, and which transport it runs on. Omitting it does not mean
// "no options": it means "whatever this project is configured for", which is
// what resolveDefaultSessionOptions answers. Callers that passed nothing got a
// terminal even where the project's Chat view setting said otherwise, so a
// session opened from the accounts page or from a deep link came up as the one
// view the setting was there to replace — and with an xterm behind it.
//
// A caller that genuinely wants a plain shell says so with `{ type: 'terminal' }`.
async function launchNewSession(project, sessionOptions, extra = {}) {
  const options = sessionOptions || await resolveDefaultSessionOptions(project);
  const sessionId = crypto.randomUUID();
  const projectPath = project.projectPath;
  const session = {
    ...groupFields(extra.group),
    sessionId,
    summary: 'New session',
    firstPrompt: '',
    projectPath,
    name: null,
    starred: 0,
    archived: 0,
    messageCount: 0,
    modified: new Date().toISOString(),
    created: new Date().toISOString(),
    accountId: options.accountId || activeAccountId,
  };
  if (extra.name) session.name = extra.name;

  // Track as pending (no .jsonl yet)
  const folder = encodeProjectPath(extra.listPath || projectPath);
  const pending = { session, projectPath, folder, listPath: extra.listPath || null };
  pendingSessions.set(sessionId, pending);

  // Inject into cached project data so it appears in sidebar immediately
  sessionMap.set(sessionId, session);
  injectSessionRow(session, pending);
  // Sent by the chat view once it is up, so it is echoed like a typed one.
  if (extra.prompt) window.vueStore?.pendingPrompts?.set(sessionId, extra.prompt);
  refreshSidebar();

  // Switch to sessions tab and highlight the new session
  if (window.vueStore?.activeTab !== 'sessions') {
    window.vueApp?.setTab('sessions');
  }
  setActiveSession(sessionId);

  // Expand the project group in sidebar if it's collapsed
  // and the working tree inside it.
  for (const path of [project.worktreeOf, extra.listPath || projectPath]) {
    if (!path) continue;
    const id = 'ph-project-' + path.replace(/[^a-zA-Z0-9_-]/g, '_');
    for (const header of [document.getElementById(id), document.getElementById(id + '_main')]) {
      if (header?.classList.contains('collapsed')) header.click();
    }
  }

  const entry = createTerminalEntry(session);

  // Open terminal in main process with session options
  const result = await window.api.openTerminal(sessionId, projectPath, true, options);
  if (!result.ok) {
    entry.terminal.write(`\r\nError: ${result.error}\r\n`);
    entry.closed = true;
    return;
  }
  if (typeof setSessionMcpActive === 'function') setSessionMcpActive(sessionId, !!result.mcpActive);
  // A session's transport decides which view renders it — terminal bytes or
  // structured messages. main.js reports which one it started.
  markSessionMode(sessionId, result.mode);

  showSession(sessionId);
  pollActiveSessions();
}

// --- Group sessions ---
// One session over several projects, run from a folder of its own — see
// session-groups.js. main.js creates the folder; from there it is an ordinary
// launch, which open-terminal recognises by its path and starts as a chat with
// every project mounted.
async function launchGroupSession({ projects, name, prompt }) {
  const res = await window.api.createSessionGroup({ projects, name });
  if (!res?.ok) return res || { ok: false, error: 'Could not create the group' };
  const group = res.group;
  // The groups root — the folder above the group's own. Either separator: on
  // Windows main.js builds the path with `\`.
  const listPath = group.dir.replace(/[\\/][^\\/]*[\\/]?$/, '');
  await launchNewSession({ projectPath: group.dir }, { mode: 'sdk' }, {
    group, listPath, name: group.name, prompt,
  });
  return { ok: true, group };
}

// Projects and their working trees: a group can span a tree as well as a
// project. Not the group container, and not a tree that has been removed.
function pickableProjects() {
  return cachedAllProjects
    .filter(p => !p.isGroupContainer && !p.tree?.gone && !p.hidden)
    .map(p => ({
      projectPath: p.projectPath, tree: p.tree, worktreeOf: p.worktreeOf,
      lastActivity: p.sessions[0]?.modified || null,
      // Says which trees are free.
      running: p.sessions.filter(s => activePtyIds.has(s.sessionId)).length,
    }));
}

function showNewGroupDialog() {
  window.vueDialogs?.openNewGroup(pickableProjects(), (answers) => launchGroupSession(answers), { min: 2 });
}

/**
 * The command bar's +: which project, and a session in it.
 *
 * The same picker the group header opens, asking for one project instead of
 * two — pick one and it is an ordinary session, pick several and it is a group
 * session spanning them. One list answers both, so the + does not have to ask
 * which kind of session you meant before it knows what it is for.
 */
function showNewSessionPicker() {
  window.vueDialogs?.openNewGroup(pickableProjects(), async ({ projects, name, prompt }) => {
    if (projects.length > 1) return launchGroupSession({ projects, name, prompt });
    const project = cachedAllProjects.find(p => p.projectPath === projects[0]) || { projectPath: projects[0] };
    window.vueApp?.setTab?.('sessions');
    await launchNewSession(project, await resolveDefaultSessionOptions(project), {
      name: name || null,
      prompt,
    });
    return { ok: true };
  }, { min: 1 });
}

// A session the Chat tab's assistant started. main.js has already launched it
// and queued its prompt; this only gives it a row, marks it as a chat and lets
// the running dot catch up. The view stays where it is — the user is in the
// middle of talking to the assistant.
// Buddy asked for a shell in a folder (wooton-mcp open_terminal). The renderer
// owns session rows and the terminal grid, so it starts it — the same call the
// new-session popover's Terminal option makes.
window.api.onOpenTerminalIn?.(({ projectPath, name }) => {
  if (!projectPath) return;
  window.vueApp?.setTab?.('sessions');
  launchNewSession({ projectPath }, { type: 'terminal' }, name ? { name } : {});
});

window.api.onExternalSessionStarted?.((info) => {
  if (!info?.sessionId || sessionMap.has(info.sessionId)) return;
  const now = new Date().toISOString();
  const session = {
    ...groupFields(info.group),
    sessionId: info.sessionId,
    summary: 'New session',
    firstPrompt: info.prompt || '',
    projectPath: info.projectPath,
    name: info.name || null,
    starred: 0, archived: 0, messageCount: 0,
    startedBy: info.startedBy || null,
    modified: now, created: now,
    accountId: info.accountId || activeAccountId,
  };
  const listPath = info.groupsRoot || null;
  const pending = {
    session, projectPath: info.projectPath,
    folder: encodeProjectPath(listPath || info.projectPath), listPath,
  };
  pendingSessions.set(info.sessionId, pending);
  sessionMap.set(info.sessionId, session);
  injectSessionRow(session, pending);
  markSessionMode(info.sessionId, info.mode || 'sdk');
  refreshSidebar();
  pollActiveSessions();
  // The conversation on screen moved: go where it went.
  if (info.continues && info.continues === activeSessionId) {
    setActiveSession(info.sessionId);
    openSession(session);
  }
});

window.api.onSessionRenamed?.((sessionId, name) => {
  const pending = pendingSessions.get(sessionId);
  renameLocally(sessionId, name);
  // Re-injected on every refresh until it has a transcript, under this object.
  if (pending) pending.session = sessionMap.get(sessionId);
});

// Buddy rewrote its memory; the Memory pane beside it re-reads.
window.api.onBuddyMemoryChanged?.(() => {
  if (window.vueStore) window.vueStore.buddyMemoryRevision++;
});

// A note written by the assistant. Anything showing notes re-reads on this.
window.api.onNotesChanged?.(() => {
  if (window.vueStore) window.vueStore.notesRevision++;
  window.vuePlans?.refreshNotes?.();
});

// Legacy alias
function openNewSession(project) {
  return launchNewSession(project);
}

async function showTerminalHeader(session) {
  // Drive Vue header
  window.vueSidebar?.setHeaderSession(session);

  // Account badge
  if (accounts.length > 1) {
    const acc = getAccountById(session.accountId || 'default');
    window.vueSidebar?.setHeaderAccount(acc.name);
  } else {
    window.vueSidebar?.setHeaderAccount(null);
  }

  // Shell profile (async)
  try {
    const effective = await window.api.getEffectiveSettings(session.projectPath);
    const profileId = effective.shellProfile || 'auto';
    if (profileId !== 'auto') {
      const profiles = await window.api.getShellProfiles();
      const profile = profiles.find(p => p.id === profileId);
      window.vueSidebar?.setHeaderShellProfile(profile ? profile.name : profileId);
    } else {
      window.vueSidebar?.setHeaderShellProfile(null);
    }
  } catch {
    window.vueSidebar?.setHeaderShellProfile(null);
  }

  // Keep legacy DOM header hidden (Vue header renders instead)
  terminalHeader.style.display = 'none';
}

// Terminal lifecycle (createTerminalEntry, destroySession, showSession, setupDragAndDrop) → terminal-manager.js

async function openSession(session, customOptions) {
  const { sessionId, projectPath } = session;

  // If already open, handle closed-session cleanup or just show it.
  //
  // Asking for it *with options* — "Resume with config…", or a prompt typed
  // into a session whose process is gone — is a launch and not a re-show. An
  // SDK session has no PTY to exit, so stopping one leaves its view here with
  // `closed` unset, and this branch used to swallow the request whole: the
  // options were dropped on the floor and the session merely brought forward.
  if (openSessions.has(sessionId)) {
    const entry = openSessions.get(sessionId);
    const relaunch = entry.closed
      || (!!customOptions && !window.isPlainTerminal?.(session));
    if (!relaunch) {
      showSession(sessionId);
      return;
    }
    destroySession(sessionId);
    // A plain terminal has no conversation to resume — it is a shell, and the
    // only thing to do with a dead one is open another.
    if (entry.closed && session.type === 'terminal') {
      launchTerminalSession({ projectPath: session.projectPath });
      return;
    }
  }

  // Create new terminal entry (hidden until showSession)
  const entry = createTerminalEntry(session);

  // Open terminal in main process
  const resumeOptions = customOptions || await resolveDefaultSessionOptions({ projectPath });
  // A plain terminal is a shell, not a conversation: no transcript to render as
  // chat, no Claude process behind it. The project's "Chat view" setting is
  // about its Claude sessions and used to follow a terminal into one too —
  // reopening an old terminal came up as an empty chat.
  if (window.isPlainTerminal?.(session)) delete resumeOptions.mode;
  const result = await window.api.openTerminal(sessionId, projectPath, false, resumeOptions);
  if (!result.ok) {
    entry.terminal.write(`\r\nError: ${result.error}\r\n`);
    entry.closed = true;
    return result;
  }
  if (typeof setSessionMcpActive === 'function') setSessionMcpActive(sessionId, !!result.mcpActive);
  // A session's transport decides which view renders it — terminal bytes or
  // structured messages. main.js reports which one it started.
  markSessionMode(sessionId, result.mode);

  showSession(sessionId);
  pollActiveSessions();
  return result;
}

// Handle window resize
window.addEventListener('resize', () => {
  window.fitPanelTerminal?.();
  if (gridViewActive) {
    for (const entry of openSessions.values()) {
      fitAndScroll(entry);
    }
    return;
  }
  if (activeSessionId && openSessions.has(activeSessionId)) {
    const entry = openSessions.get(activeSessionId);
    safeFit(entry);
  }
});

// Tab switching is handled by App.vue (store.activeTab).
// App.vue calls window.__sb.onTabChange(tabName) — defined near bottom of this file.

// Grid view → grid-view.js
// Initialize grid observers now that DOM refs are ready
initGridObservers();


// Stats view (loadStats, buildUsageSection, buildDailyBarChart, buildHeatmap, calculateStreak, buildStatsSummary) → stats-view.js

// Dialogs (resolveDefaultSessionOptions, forkSession, showNewSessionPopover,
// showNewSessionDialog, showResumeSessionDialog, showAddProjectDialog, launchTerminalSession) → dialogs.js


// Sidebar toggle is handled by App.vue (store.sidebarCollapsed).

// --- Sidebar resize ---
{
  const sidebar = document.getElementById('sidebar');
  const handle = document.getElementById('sidebar-resize-handle');
  let dragging = false;

  handle.addEventListener('mousedown', (e) => {
    e.preventDefault();
    dragging = true;
    handle.classList.add('dragging');
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  });

  window.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    const width = Math.min(600, Math.max(200, e.clientX));
    sidebar.style.width = width + 'px';
  });

  window.addEventListener('mouseup', () => {
    if (!dragging) return;
    dragging = false;
    handle.classList.remove('dragging');
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
    // Refit active terminal
    if (!gridViewActive && activeSessionId && openSessions.has(activeSessionId)) {
      const entry = openSessions.get(activeSessionId);
      safeFit(entry);
    }
    // Save sidebar width to settings
    const width = parseInt(sidebar.style.width);
    if (width) {
      window.api.getSetting('global').then(g => {
        const global = g || {};
        global.sidebarWidth = width;
        window.api.setSetting('global', global);
      });
    }
  });
}

// Grid toggle button is rendered by App.vue. Global keyboard shortcuts:
// When a terminal is focused, xterm's customKeyEventHandler fires first and sets
// e._handled to prevent the document listener from double-firing the same action.
document.addEventListener('keydown', (e) => {
  if (e._handled) return;
  // Cmd/Ctrl+Shift+G → toggle grid view
  const mod = isMac ? e.metaKey : e.ctrlKey;
  if (e.key === 'g' && mod && e.shiftKey && !e.altKey) {
    e.preventDefault();
    toggleGridView();
    return;
  }
  // Session navigation: Cmd+Shift+[/], Cmd+Arrow
  handleSessionNavKey(e);
});

// Warm up xterm.js renderer so first terminal open is fast
setTimeout(() => {
  const warmEl = document.createElement('div');
  warmEl.style.cssText = 'position:absolute;left:-9999px;width:400px;height:200px;';
  document.body.appendChild(warmEl);
  const warmTerm = new Terminal({ cols: 80, rows: 10 });
  const warmFit = new FitAddon.FitAddon();
  warmTerm.loadAddon(warmFit);
  warmTerm.open(warmEl);
  warmTerm.write(' ');
  requestAnimationFrame(() => {
    warmTerm.dispose();
    warmEl.remove();
  });
}, 100);


// --- Init: restore settings ---
(async () => {
  const global = await window.api.getSetting('global');
  if (global) {
    if (global.sidebarWidth) {
      document.getElementById('sidebar').style.width = global.sidebarWidth + 'px';
    }
    if (global.visibleSessionCount) {
      visibleSessionCount = global.visibleSessionCount;
    }
    if (global.sessionMaxAgeDays) {
      sessionMaxAgeDays = global.sessionMaxAgeDays;
    }
    // A setting written before a theme was renamed still names the old key.
    const themeName = window.resolveTerminalTheme?.(global.terminalTheme) || global.terminalTheme;
    if (themeName && TERMINAL_THEMES[themeName]) {
      currentThemeName = themeName;
      TERMINAL_THEME = getTerminalTheme();
    }
    if (global.monoFont && window.TERMINAL_FONTS?.[global.monoFont]) {
      window._applyTerminalFont?.(window.TERMINAL_FONTS[global.monoFont].family);
    }
    // Must land before the first terminal is constructed: font size and line
    // height change the character box, so applying them later refits a live
    // terminal and leaves whatever the CLI already painted mis-wrapped until
    // its next redraw.
    window._applyUiMetrics?.(global);
    // The same path the settings panel takes when the choice changes, so boot
    // and a later change cannot disagree about what the font applies to.
    window._applyUiFont?.(global.uiFont || 'default');
    window._applyAccent?.(global.accentColor);
    if (global.showAvatars === false) {
      document.body.classList.add('hide-avatars');
    }
    window._setReduceMotion?.(global.reduceMotion === true);
    window._setUnreadCounters?.(global.unreadCounters === true);
    window._setTaskBaseUrl?.(global.taskBaseUrl, global.gitlabBaseUrl);
    window._setBuddyPrompts?.(global.buddyPrompts);
    window._setBuddyDesign?.(global.buddyDesign);
  }
})();

window._setShowAvatars = (val) => {
  document.body.classList.toggle('hide-avatars', !val);
};

// The board reads this off the store when deciding whether to fly a card.
window._setReduceMotion = (val) => {
  if (window.vueStore) window.vueStore.reduceMotion = val === true;
};

// Unread counters on rows, Buddy and the tabs — see src/vue/unread.js.
window._setUnreadCounters = (val) => {
  if (window.vueStore) window.vueStore.unreadCounters = val === true;
};

// Where task numbers (DEV-1) and merge request numbers (!27) lead.
window._setTaskBaseUrl = (url, gitlab) => {
  if (!window.vueStore) return;
  window.vueStore.taskBaseUrl = url || '';
  window.vueStore.gitlabBaseUrl = gitlab || '';
};

window._setBuddyDesign = (id) => {
  // Picked in the sidebar before it moved into Settings; the old choice is
  // still someone's choice, so it is the fallback until they make a new one.
  const stored = id || (() => { try { return localStorage.getItem('buddyDesign'); } catch { return null; } })();
  if (window.vueStore) window.vueStore.buddyDesign = stored || 'classic';
};

window._setBuddyPrompts = (list) => {
  if (window.vueStore) window.vueStore.buddyPrompts = Array.isArray(list) ? list : [];
};

window._applyUiFont = (fontKey) => {
  const root = document.documentElement;
  const font = window.TERMINAL_FONTS?.[fontKey];
  if (fontKey === 'default' || !font) {
    root.style.removeProperty('--font-ui');
    root.style.removeProperty('--font-mono');
    return;
  }
  // Both, because the app's chrome is split between them: dialogs and labels
  // inherit --font-ui, while most panels ask for --font-mono by name. Setting
  // only the first left the choice showing in patches — one dialog in the
  // chosen face, the sidebar beside it in another. The setting says "the
  // application interface", so it is the interface's font.
  //
  // The app's own mono stays at the end of the stack: a font a machine turns
  // out not to have falls back to the one that ships with the app rather than
  // to whatever `monospace` means there.
  const named = font.family.split(',').map(s => s.trim())
    .filter(s => s && !/^(monospace|sans-serif|serif|ui-monospace|system-ui)$/i.test(s));
  const stack = [...named, "'JetBrains Mono'", 'monospace'].join(', ');
  root.style.setProperty('--font-ui', stack);
  root.style.setProperty('--font-mono', stack);
};

// Called by SettingsPanelApp (and window.closeSettingsViewer) after settings closes.
// Restores whichever main-area panel was active before settings opened.
window._restoreAfterSettings = () => {
  if (gridViewActive) {
    terminalArea.style.display = '';
  } else if (activeSessionId && openSessions.has(activeSessionId)) {
    terminalArea.style.display = '';
  } else {
    placeholder.style.display = '';
  }
};

// ── UI state persistence ──────────────────────────────────────────
let _uiState = {};

async function saveUiState(patch) {
  Object.assign(_uiState, patch);
  try { await window.api.setSetting('ui_state', _uiState); } catch {}
}

loadProjects().then(async () => {
  // Restore grid view preference before opening sessions so they enter grid mode
  if (localStorage.getItem('gridViewActive') === '1') {
    showGridView();
  }
  // Restore active session after reload. Awaited: openSession only calls
  // showSession() after the openTerminal round trip, and showSession hides every
  // main-area viewer — so leaving it in flight lets the terminal reappear on top
  // of whichever panel the restore below just opened.
  if (activeSessionId && !openSessions.has(activeSessionId)) {
    const session = sessionMap.get(activeSessionId);
    if (session) await openSession(session);
  }
  // Restore last open panel + sidebar tab
  try {
    _uiState = (await window.api.getSetting('ui_state')) || {};
    // Before the panel restore below, so the board or a project page that is
    // about to be reopened draws with the right setting rather than flipping
    // under the cursor. Absent means never touched, which keeps the default on.
    if (typeof _uiState.highlightFresh === 'boolean' && window.vueStore) {
      window.vueStore.highlightFresh = _uiState.highlightFresh;
    }
    // Restore sidebar tab first
    if (_uiState.sidebarTab && _uiState.sidebarTab !== 'sessions') {
      window.vueApp?.setTab(_uiState.sidebarTab);
    }
    // Restore main panel
    if (_uiState.panel === 'project' && _uiState.projectPath) {
      const proj = cachedAllProjects.find(p => p.projectPath === _uiState.projectPath);
      if (proj) {
        openProjectViewer(proj);
        if (_uiState.pvTab) setTimeout(() => window.vueProjectViewer?.setTab(_uiState.pvTab), 50);
      }
    } else if (_uiState.panel === 'board') {
      hideAllViewers();
      terminalArea.style.display = 'none';
      if (window.vueStore) window.vueStore.showBoard = true;
    }
  } catch {}
});

window.api.onLaunchProjectSession((projectPath, continueSession) => {
  if (continueSession) {
    const proj = cachedProjects.find(p => p.projectPath === projectPath);
    const last = proj?.sessions?.find(s => !s.archived);
    if (last) {
      if (window.vueStore?.activeTab !== 'sessions') window.vueApp?.setTab('sessions');
      setActiveSession(last.sessionId);
      openSession(last);
      return;
    }
  }
  launchNewSession({ projectPath });
});

// Live-reload sidebar when filesystem changes are detected
let projectsChangedTimer = null;
let projectsChangedWhileAway = false;
window.api.onProjectsChanged(() => {
  window.dispatchEvent(new Event('sessions-changed'));
  if (pendingAccountSwitch) {
    pendingAccountSwitch = false;
    if (window.vueStore) window.vueStore.accountSwitching = false;
    loadProjects();
    return;
  }

  // The board draws the same sessions as the sidebar, so it needs the same
  // reload. Leaving it out is why a card's file count and diff totals sat
  // still while you watched them: the change arrived, and was deferred until
  // you happened to switch tabs.
  const LIVE_TABS = ['sessions', 'projects', 'board'];
  const activeTab = window.vueStore?.activeTab || 'sessions';
  if (!LIVE_TABS.includes(activeTab)) {
    projectsChangedWhileAway = true;
    return;
  }
  // Already on its way. Restarting the wait instead let a steady stream of
  // changes put it off for as long as the stream lasted.
  if (projectsChangedTimer) return;
  projectsChangedTimer = setTimeout(() => {
    projectsChangedTimer = null;
    const tab = window.vueStore?.activeTab || 'sessions';
    if (tab === 'projects') loadProjects().then(() => renderProjectsPanel());
    else if (LIVE_TABS.includes(tab)) loadProjects();
  }, 300);
});

// --- Auto-update status + toast ---
// The status bar these lines used to be written into is gone. The one state
// that has to reach the user — a downloaded update waiting for a restart —
// has its own toast below; the rest are progress notes and go to the console.
function setUpdaterStatus(text) {
  console.info('[updater]', text);
}
const updaterHandler = (type, data) => {
  switch (type) {
    case 'checking':
      setUpdaterStatus('Checking for updates…');
      break;
    case 'update-available':
      setUpdaterStatus(`Update available: v${data.version}`);
      break;
    case 'update-not-available':
      setUpdaterStatus('Up to date', 3000);
      break;
    case 'download-progress':
      setUpdaterStatus(`Updating… ${Math.round(data.percent)}%`);
      break;
    case 'update-downloaded': {
      setUpdaterStatus(`v${data.version} ready — restart to update`);
      const dismissed = localStorage.getItem('update-dismissed');
      if (dismissed === data.version) return;
      const toast = document.getElementById('update-toast');
      const msg = document.getElementById('update-toast-msg');
      const notice = (data.releaseName && data.releaseName !== `v${data.version}` && data.releaseName !== data.version) ? `<span class="update-summary">${escapeHtml(data.releaseName)}</span>` : '';
      msg.innerHTML = `New Version Ready<br><span class="update-version">v${data.version}</span> (<a href="https://github.com/dabbleton/wootonpad/releases" target="_blank" class="update-notes-link">release notes</a>)${notice}`;
      toast.classList.remove('hidden');
      document.getElementById('update-restart-btn').onclick = () => window.api.updaterInstall();
      document.getElementById('update-dismiss-btn').onclick = () => {
        toast.classList.add('hidden');
        localStorage.setItem('update-dismissed', data.version);
      };
      break;
    }
    case 'error':
      setUpdaterStatus('Update check failed', 5000);
      break;
  }
};
window.api.onUpdaterEvent(updaterHandler);

// --- Initialize file panel (MCP bridge UI) ---
if (typeof initFilePanel === 'function') initFilePanel();

// ─── Multi-account ────────────────────────────────────────────────────────────

let accounts = [];
let activeAccountId = 'default';
let accountsUsage = {};
let pendingAccountSwitch = false;

const terminalHeaderAccount = document.getElementById('terminal-header-account');

function getAccountById(id) {
  return accounts.find(a => a.id === id) || { id: 'default', name: 'Default', configDir: '' };
}

function updateAccountDropdown() {
  window.vueAccountDropdown?.setAccounts(accounts, activeAccountId, accountsUsage);
}

async function openAccountHomeSession(account) {
  const homedir = await window.api.getHomedir();

  // Reuse an already-open home-dir terminal for this account
  for (const [sid, entry] of openSessions) {
    if (!entry.closed &&
        (entry.session?.accountId || 'default') === account.id &&
        entry.session?.projectPath === homedir) {
      showSession(sid);
      return;
    }
  }

  // Nothing open yet — launch a new session in the account's home directory.
  // No options of its own: it takes the same defaults as a session started
  // anywhere else, chat view included.
  const project = { projectPath: homedir };
  await launchNewSession(project, { ...await resolveDefaultSessionOptions(project), accountId: account.id });
}

async function switchAccount(id) {
  if (id === activeAccountId) return;
  activeAccountId = id;
  updateAccountDropdown();
  renderAccountsPanel();

  if (window.vueStore) window.vueStore.accountSwitching = true;
  pendingAccountSwitch = true;

  await window.api.setActiveAccountId(id);

  const activeTab = window.vueStore?.activeTab || 'sessions';
  if (activeTab === 'projects') loadProjects().then(() => renderProjectsPanel());
  // The detail panel labels one account "Active" — that badge just moved.
  if (activeTab === 'accounts') window.vueAccountViewer?.reload();
  // accountSwitching stays true — cleared in onProjectsChanged once new data arrives
}

function renderAccountsPanel() {
  window.vueAccounts?.setAccounts(accounts, activeAccountId);
  window.vueAccounts?.setUsage(accountsUsage);
}

// Accounts tab main area: same shape as the stats branch — clear whatever the
// previous tab had open, hide the terminal so xterm can't eat clicks, then show
// the account detail panel.
function showAccountViewer(accountId) {
  if (!accountId) return;
  hideAllViewers();
  terminalArea.style.display = 'none';
  if (window.vueStore) {
    window.vueStore.accountViewerId = accountId;
    window.vueStore.accountViewerOpen = true;
  }
  window.vueAccountViewer?.load(accountId);
}

let projectsSearchQuery = '';
let projectsSortOrder = 'name'; // 'name' | 'changes'
const projectInfoCache = new Map(); // persists across renders

function openProjectViewer(project) {
  // The sidebar follows the main area. Reached from the spotlight while the
  // board was up, this left the board's own sidebar — its summary box and its
  // project filter — standing beside a project page, which is the other half
  // of the two pages looking mixed together.
  window.vueApp?.setTab('projects');
  hideAllViewers();
  placeholder.style.display = 'none';
  terminalArea.style.display = 'none';
  projectViewer.style.display = 'flex';
  window.vueProjectViewer?.open(project);
  saveUiState({ panel: 'project', projectPath: project.projectPath });
}

function renderProjectsPanel() {
  // The Grouped sessions entry is not a project — it has no folder the user
  // chose, no git state and no page. It lives in the session list only.
  window.vueProjects?.setProjects(cachedAllProjects.filter(p => !p.isGroupContainer));
}

async function refreshAccountUsage() {
  try {
    accountsUsage = await window.api.getAccountsUsage();
    window.vueAccounts?.setUsage(accountsUsage);
    window.vueAccountDropdown?.setUsage(accountsUsage);
  } catch {}
}

async function initAccounts() {
  [accounts, activeAccountId] = await Promise.all([
    window.api.getAccounts(),
    window.api.getActiveAccountId(),
  ]);
  await refreshAccountUsage();
  updateAccountDropdown();
}

// Custom tooltip system
(function () {
  const tip = document.getElementById('app-tooltip');
  if (!tip) return;
  let timer = null;
  let activeEl = null;

  function showTip(el) {
    tip.textContent = el.dataset.tooltip;
    tip.style.display = 'block';
    tip.style.opacity = '0';

    const rect = el.getBoundingClientRect();
    const tw = tip.offsetWidth;
    const th = tip.offsetHeight;
    let left = rect.left + rect.width / 2 - tw / 2;
    let top = rect.bottom + 6;
    if (left < 4) left = 4;
    if (left + tw > window.innerWidth - 4) left = window.innerWidth - tw - 4;
    if (top + th > window.innerHeight - 4) top = rect.top - th - 6;

    tip.style.left = left + 'px';
    tip.style.top = top + 'px';
    tip.style.opacity = '1';
  }

  function hideTip() {
    clearTimeout(timer);
    tip.style.opacity = '0';
    activeEl = null;
  }

  document.addEventListener('mouseover', (e) => {
    const el = e.target.closest('[data-tooltip]');
    if (el === activeEl) return;
    clearTimeout(timer);
    tip.style.opacity = '0';
    activeEl = el;
    if (!el) return;
    timer = setTimeout(() => showTip(el), 350);
  });

  document.addEventListener('mouseout', (e) => {
    if (!activeEl) return;
    if (!activeEl.contains(e.relatedTarget)) hideTip();
  });

  document.addEventListener('click', hideTip);
  document.addEventListener('scroll', hideTip, true);
}());

initAccounts();

// --- App.vue side-effect callbacks ---
// App.vue calls these when the user interacts with the sidebar shell
// (tabs, filters, search). Each callback syncs local app.js state and
// triggers whatever data loading or rendering is needed.
/**
 * Stop showing a session that is no longer in the list.
 *
 * Archiving already kills the PTY, but the view it was drawn in stayed: the row
 * left the sidebar and a dead terminal went on filling the main area, which is
 * what "archive all" looked like leaving a session hanging. Deleting has always
 * done this; archiving has the same obligation.
 */
function retireOpenSession(id) {
  destroySession(id);
  activePtyIds.delete(id);
  if (window.vueStore?.boardPreviewId === id) window.vueStore.boardPreviewId = null;
  if (activeSessionId === id) {
    setActiveSession(null);
    placeholder.style.display = '';
  }
}

window.__sb = {
  onTabChange(tabName) {
    activeTab = tabName;
    searchMatchIds = null;
    searchMatchProjectPaths = null;
    window.vueSidebar?.setSearch(null, null);
    // App.vue empties the field on a tab switch; the two tabs that filter
    // their own list from a local copy of the query have to hear about it, or
    // they keep filtering by a query no longer on screen.
    projectsSearchQuery = '';
    window.vueProjects?.setSearch('');
    window.vueAccounts?.setSearch('');
    saveUiState({ sidebarTab: tabName });

    // Not every branch below routes through hideAllViewers() (the sessions tab
    // with nothing open only un-hides the placeholder), so retire the board
    // here rather than trusting each one to do it.
    if (tabName !== 'board' && window.vueStore) window.vueStore.showBoard = false;

    // The grid belongs to the sessions tab. Every other tab draws its own main
    // area — the board especially, whose preview pane shows one session — so
    // the grid comes down on the way out and goes back up on the way in. The
    // stored preference is untouched by either.
    if (tabName === 'sessions') resumeGridView(); else suspendGridView();

    if (tabName === 'sessions') {
      saveUiState({ panel: 'terminal', sidebarTab: tabName });
      if (gridViewActive) {
        for (const entry of openSessions.values()) {
          if (!entry.closed) fitAndScroll(entry);
        }
      } else if (activeSessionId && openSessions.has(activeSessionId)) {
        showSession(activeSessionId);
      } else {
        placeholder.style.display = '';
      }
      if (projectsChangedWhileAway) {
        projectsChangedWhileAway = false;
        loadProjects();
      }
    } else if (tabName === 'chat') {
      // The assistant's view is a Vue panel over the main area (ChatApp.vue).
      // The session pane under it has to go, or its xterm canvas keeps taking
      // the pointer events meant for the chat.
      saveUiState({ panel: 'chat' });
      hideAllViewers();
      terminalArea.style.display = 'none';
      placeholder.style.display = 'none';
    } else if (tabName === 'plans') {
      hideAllViewers();
      loadPlans();
    } else if (tabName === 'board') {
      // A main-area panel over the hidden terminal. The board derives
      // everything it draws from the live store, so there is nothing to load
      // here.
      saveUiState({ panel: 'board' });
      hideAllViewers();
      terminalArea.style.display = 'none';
      if (window.vueStore) window.vueStore.showBoard = true;
    } else if (tabName === 'accounts') {
      saveUiState({ panel: 'accounts' });
      renderAccountsPanel();
      // Nothing selected yet — the account you are running on is the one you
      // most likely came here to look at.
      showAccountViewer(window.vueStore?.accountViewerId || activeAccountId);
      refreshAccountUsage().then(() => renderAccountsPanel());
    } else if (tabName === 'projects') {
      if (projectsChangedWhileAway) {
        projectsChangedWhileAway = false;
        loadProjects().then(() => renderProjectsPanel());
      } else {
        renderProjectsPanel();
      }
    }
  },

  onFilterChange({ showStarredOnly: s, showRunningOnly: r, showTodayOnly: t, showArchived: a }) {
    showStarredOnly = s;
    showRunningOnly = r;
    showTodayOnly = t;
    showArchived = a;
    refreshSidebar({ resort: true });
  },

  // What each tab searches is fixed per tab — there is no modifier on the
  // field. Sessions and the board match a session's own title and the name of
  // the project holding it; plans match their title and their text; projects
  // and accounts match the name and the folder on the row.
  async search(query) {
    const tab = activeTab;
    try {
      if (tab === 'sessions') {
        // Titles only. A transcript hit puts a row on screen whose visible text
        // has nothing to do with the query, which reads as a wrong result.
        const results = await window.api.search('session', query, true);
        searchMatchIds = new Set(results.map(r => r.id));
        // The index has no rows for projects — see src/vue/project-search.js.
        searchMatchProjectPaths = window.sbMatchProjectPaths?.(cachedAllProjects, query) || null;
        window.vueSidebar?.setSearch(searchMatchIds, searchMatchProjectPaths);
        refreshSidebar({ resort: true });
      } else if (tab === 'plans') {
        // A plan is one document; its body is the thing worth finding in it.
        const results = await window.api.search('plan', query, false);
        const matchIds = new Set(results.map(r => r.id));
        renderPlans(window.cachedPlans.filter(p => matchIds.has(p.filename)));
      } else if (tab === 'projects') {
        projectsSearchQuery = query;
        window.vueProjects?.setSearch(query);
      } else if (tab === 'accounts') {
        window.vueAccounts?.setSearch(query);
      }
    } catch {
      if (tab === 'sessions') {
        searchMatchIds = null;
        searchMatchProjectPaths = null;
        window.vueSidebar?.setSearch(null, null);
        refreshSidebar({ resort: true });
      }
    }
  },

  clearSearch,

  resort: () => loadProjects({ resort: true }),

  addProject: () => showAddProjectDialog(),
  addProjectsFolder: () => showAddProjectDialog('folder'),

  openGlobalSettings: () => openSettingsViewer('global'),

  toggleGridView: () => toggleGridView(),

  openSession: (session) => openSession(session),

  // For views that hold a session id and want the running dot to catch up now
  // rather than on the next three-second poll — the Chat tab after starting
  // its assistant.
  pollActive: () => pollActiveSessions(),

  // A `@project:` chip in a chat, or a project avatar under a group session.
  // Only projects in the list can be opened; a path the app has never seen is
  // not somewhere it can show anything about.
  openProjectByPath: (projectPath) => {
    const project = cachedAllProjects.find(p => p.projectPath === projectPath);
    if (!project) return;
    window.vueApp?.setTab('projects');
    openProjectViewer(project);
  },

  // The + on the Grouped sessions header. Picks the projects, then starts the
  // session through the same path as any other — see launchGroupSession.
  newGroupSession: () => showNewGroupDialog(),
  newSessionPicker: () => showNewSessionPicker(),

  // Puts the session view away without touching the session. The PTY keeps
  // running and the row stays in the sidebar — this is "stop looking at it",
  // which is a different thing from Stop and from Delete.
  closeSessionView: () => {
    // Closing the view is what retires the DONE card: the turn has been read
    // and put away. Everything else — reading it, switching to another
    // session — leaves it standing.
    const closing = (window.vueStore?.activeTab === 'board' && window.vueStore.boardPreviewId)
      || activeSessionId;
    if (closing) {
      setReadPending(closing, false);
      responseReadySessions.delete(closing);
      // The unread mark only. A session blocked on a dialog is still blocked
      // after you look away — closing the view is not an answer, and clearing
      // its attention here is what used to turn a waiting session green and
      // drop it back into IDLE. Only the status tracker retires that.
      window.vueSidebar?.clearResponseReady(closing);
    }
    // In the board's bottom split the pane belongs to the board, so closing it
    // is the board's own state change; the board stays up.
    if (window.vueStore?.activeTab === 'board' && window.vueStore.boardPreviewId) {
      window.vueStore.boardPreviewId = null;
      return;
    }
    setActiveSession(null);
    window.vueSidebar?.clearHeader();
    terminalHeader.style.display = 'none';
    terminalArea.style.display = 'none';
    placeholder.style.display = '';
    saveUiState({ panel: null });
  },

  stopSession: (id) => confirmAndStopSession(id),

  toggleStar: async (id) => {
    const { starred } = await window.api.toggleStar(id);
    const s = sessionMap.get(id);
    if (s) {
      const updated = { ...s, starred };
      sessionMap.set(id, updated);
      for (const list of [cachedProjects, cachedAllProjects]) {
        for (const p of list) {
          const idx = p.sessions.findIndex(x => x.sessionId === id);
          if (idx !== -1) p.sessions[idx] = updated;
        }
      }
    }
    refreshSidebar({ resort: true });
  },

  archiveSession: async (id) => {
    const session = sessionMap.get(id);
    if (!session) return;
    const newVal = session.archived ? 0 : 1;
    if (newVal && activePtyIds.has(id)) {
      await window.api.stopSession(id);
      pollActiveSessions();
    }
    await window.api.archiveSession(id, newVal);
    if (newVal) retireOpenSession(id);
    session.archived = newVal;
    loadProjects();
  },

  // The menu confirms before calling. Main kills the PTY and removes the
  // transcript; here we only have to stop showing it.
  deleteSession: async (id) => {
    // A session that has not written a transcript yet exists only here, so the
    // project has to travel with the id — main cannot look it up.
    const projectPath = sessionMap.get(id)?.projectPath || pendingSessions.get(id)?.projectPath || null;
    const result = await window.api.deleteSession(id, projectPath);
    if (!result?.ok) {
      alert('Delete failed: ' + (result?.error || 'unknown error'));
      return;
    }
    destroySession(id);
    pendingSessions.delete(id);
    activePtyIds.delete(id);
    sessionMap.delete(id);
    for (const projList of [cachedProjects, cachedAllProjects]) {
      for (const proj of projList) {
        proj.sessions = proj.sessions.filter(s => s.sessionId !== id);
      }
    }
    if (activeSessionId === id) {
      setActiveSession(null);
      placeholder.style.display = '';
    }
    if (window.vueStore?.boardPreviewId === id) window.vueStore.boardPreviewId = null;
    pollActiveSessions();
    loadProjects();
  },

  forkSession: (id) => {
    const session = sessionMap.get(id);
    const project = [...cachedAllProjects, ...cachedProjects].find(p =>
      p.sessions.some(s => s.sessionId === id)
    );
    if (session && project && typeof forkSession === 'function') forkSession(session, project);
  },

  showJsonl: (id) => {
    const session = sessionMap.get(id);
    if (!session) return;
    hideAllViewers();
    terminalArea.style.display = 'none';
    if (window.vueStore) window.vueStore.showJsonl = true;
    window.vueJsonlViewer?.open(session);
  },

  // By id, for callers holding one rather than the session object — the
  // sub-agent view's way back to the session that spawned it.
  openSessionById: (id) => {
    const session = sessionMap.get(id);
    if (session) openSession(session);
  },

  launchConfig: (id) => {
    const session = sessionMap.get(id);
    if (session && typeof showResumeSessionDialog === 'function') showResumeSessionDialog(session);
  },

  // Start a process for a session that has none, on the project's own defaults.
  // Sending a message is the ordinary way to pick a conversation back up, so
  // the composer calls this rather than refusing the prompt — see send() in
  // SessionSdkApp.vue. It asks only once main has said there is no process, so
  // activePtyIds is not consulted: that is a poll, seconds behind.
  resumeSession: async (id) => {
    const session = sessionMap.get(id);
    if (!session) return { ok: false, error: 'The session is no longer in the list' };
    const options = await resolveDefaultSessionOptions({ projectPath: session.projectPath });
    const result = await openSession(session, options);
    await pollActiveSessions();
    return result || { ok: true };
  },

  renameSession: async (id, name) => {
    await window.api.renameSession(id, name);
    renameLocally(id, name);
  },

  newSession: (project, anchorEl) => {
    if (typeof showNewSessionPopover === 'function') showNewSessionPopover(project, anchorEl);
  },

  // Spotlight's Enter on a project. The popover asks Claude / Claude with
  // config / Terminal; picking a project in the palette has already answered
  // the question the palette was opened to answer, so this takes the popover's
  // first button directly. The other two stay on the project header's +.
  quickNewSession: async (project) => {
    if (!project?.projectPath) return;
    window.vueApp?.setTab?.('sessions');
    const options = typeof resolveDefaultSessionOptions === 'function'
      ? await resolveDefaultSessionOptions(project)
      : undefined;
    launchNewSession(project, options);
  },

  openSettings: (path) => openSettingsViewer('project', path),

  archiveSessions: async (sessions) => {
    const active = sessions.filter(s => !s.archived);
    if (!active.length) return;
    const shortName = active[0]?.projectPath?.split('/').filter(Boolean).slice(-2).join('/') || '';
    if (!confirm(`Archive all ${active.length} session${active.length > 1 ? 's' : ''} in ${shortName}?`)) return;
    for (const s of active) {
      if (activePtyIds.has(s.sessionId)) await window.api.stopSession(s.sessionId);
      await window.api.archiveSession(s.sessionId, 1);
      retireOpenSession(s.sessionId);
      s.archived = 1;
    }
    pollActiveSessions();
    loadProjects();
  },

  // The x on a working tree in the sessions list.
  removeProject: async (path) => {
    const name = path.split('/').pop();
    if (!confirm(`Hide worktree "${name}" from the sessions list?\n\nIt stays on the Projects tab, where you can bring it back.`)) return;
    await window.__sb.setTreeHidden(path, true);
  },

  setTreeHidden: async (path, hidden) => {
    await window.api.setProjectHidden(path, hidden);
    await loadProjects();
    renderProjectsPanel();
  },

  openPlan: (plan) => openPlan(plan),


  openAccountViewer: (id) => showAccountViewer(id),

  switchAccount: (id) => switchAccount(id),

  openAccountHomeSession: (acc) => openAccountHomeSession(acc),

  renameAccount: async (id, name) => {
    await window.api.renameAccount(id, name);
    updateAccountDropdown();
  },

  deleteAccount: async (id) => {
    if (activeAccountId === id) await switchAccount('default');
    accounts = accounts.filter(a => a.id !== id);
    await window.api.deleteAccount(id);
    updateAccountDropdown();
    renderAccountsPanel();
    // The panel was showing an account that no longer exists.
    if (window.vueStore?.accountViewerId === id) showAccountViewer(activeAccountId);
  },

  createAccount: async (name) => {
    const newAcc = await window.api.createAccount(name);
    if (!newAcc) return null;
    accounts = [...accounts, newAcc];
    await refreshAccountUsage();
    updateAccountDropdown();
    renderAccountsPanel();
    return newAcc;
  },

  discoverWslClaudeHomes: () => window.api.discoverWslClaudeHomes(),

  createWslAccount: async (distro, name) => {
    const newAcc = await window.api.createWslAccount(distro, name);
    if (!newAcc || newAcc.error) return newAcc;
    accounts = [...accounts, newAcc];
    await refreshAccountUsage();
    updateAccountDropdown();
    renderAccountsPanel();
    return newAcc;
  },

  openProject: (project) => openProjectViewer(project),

  // The session side panel shows a file read-only; this is where it hands one
  // over to be edited. The Projects tab already owns the tree, the save button
  // and the modified marker, so the panel does not grow a second editor.
  openProjectFile: (projectPath, relPath) => {
    const proj = cachedAllProjects.find(p => p.projectPath === projectPath)
      || { projectPath, name: projectPath.split('/').filter(Boolean).pop() };
    openProjectViewer(proj);
    // After open(), which resets viewedPath — the tree is read off that.
    setTimeout(() => window.vueProjectViewer?.openFile(relPath), 50);
  },
  onPvTabChange: (tab) => saveUiState({ pvTab: tab }),

  // "Highlight fresh", from either of the two buttons that flip it. Guarded
  // because the watcher driving this also fires when the stored value is
  // restored into the store at startup, which would write back what was just
  // read.
  setHighlightFresh: (on) => {
    if (_uiState.highlightFresh === !!on) return;
    saveUiState({ highlightFresh: !!on });
  },

  openSessionById: (sessionId) => {
    const session = sessionMap.get(sessionId);
    if (!session) return;
    hideAllViewers();
    window.vueApp?.setTab('sessions');
    openSession(session);
  },

  projectRemoved: () => loadProjects().then(() => renderProjectsPanel()),
};

// Sync initial account dropdown state (initAccounts may already have run)
updateAccountDropdown();
