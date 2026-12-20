// Claude Code mods, drawn for SDK sessions.
//
// A mod is a plugin whose hooks module draws UI through `ui.render`. In a
// terminal the CLI paints it itself; an SDK session is headless, so the CLI
// draws for whoever attached as a remote surface — sdk-session.js attaches us
// as `desktop`. What arrives here:
//
//   - pushes on the ordinary message stream: `ui_panes` (the open panes),
//     `ui_invalidate` (ask the drawn sites again), `ui_status` (one pinned
//     line per plugin), `ui_toast` / `ui_log` (passing notices);
//   - answers to `window.api.sdkModRequest`: a site's tree for `ui_render`,
//     whether a handler ran for `ui_press` / `ui_input` / `ui_select`.
//
// The pane roster is the CLI's, not ours: a view that mounts later asks for it
// (`refreshPanes`) rather than trusting what this module happened to see.
import { reactive } from 'vue';

/** @type {Record<string, ModState>} sessionId → what its mods have put up */
const states = reactive({});

/**
 * @typedef {object} ModState
 * @property {{id: string, title: string, plugin: string}[]} panes
 * @property {string|null} shownId
 * @property {Record<string, string>} statuses   plugin → pinned line
 * @property {{id: number, plugin: string, text: string}[]} toasts
 * @property {{epoch: number, instances: {component: string, instance_id: string}[]|null}} invalidated
 * @property {Record<string, true>} seenPanes   panes already announced once
 */

function stateFor(sessionId) {
  if (!states[sessionId]) {
    states[sessionId] = {
      panes: [],
      shownId: null,
      statuses: {},
      toasts: [],
      invalidated: { epoch: 0, instances: null },
      seenPanes: {},
    };
  }
  return states[sessionId];
}

/** The state for a session, or null when no mod has said anything there. */
export function modState(sessionId) {
  return (sessionId && states[sessionId]) || null;
}

export function hasModPanes(sessionId) {
  return !!modState(sessionId)?.panes.length;
}

let toastSeq = 0;

function pushToast(st, plugin, text, timeoutMs) {
  const id = ++toastSeq;
  st.toasts.push({ id, plugin, text: String(text || '') });
  setTimeout(() => {
    const i = st.toasts.findIndex(t => t.id === id);
    if (i >= 0) st.toasts.splice(i, 1);
  }, Math.max(1500, Math.min(Number(timeoutMs) || 4000, 30000)));
}

function applyRoster(st, roster) {
  if (!roster || !Array.isArray(roster.panes)) return;
  st.panes = roster.panes.map(p => ({ id: p.id, title: p.title || p.id, plugin: p.plugin || '' }));
  st.shownId = roster.shown_id ?? (st.panes[0]?.id || null);
}

/** Listeners for a pane a mod opened that this session had not shown before. */
const paneOpenedListeners = new Set();
export function onModPaneOpened(fn) {
  paneOpenedListeners.add(fn);
  return () => paneOpenedListeners.delete(fn);
}

function announceNewPanes(sessionId, st) {
  for (const pane of st.panes) {
    if (st.seenPanes[pane.id]) continue;
    st.seenPanes[pane.id] = true;
    for (const fn of paneOpenedListeners) {
      try { fn(sessionId, pane); } catch {}
    }
  }
}

/** One message off the SDK stream. Exported for tests. */
export function handleModMessage(sessionId, message) {
  if (message?.type !== 'system' || typeof message.subtype !== 'string') return;
  if (!message.subtype.startsWith('ui_')) return;
  const st = stateFor(sessionId);
  switch (message.subtype) {
    case 'ui_panes':
      applyRoster(st, message);
      announceNewPanes(sessionId, st);
      break;
    case 'ui_invalidate':
      st.invalidated = {
        epoch: st.invalidated.epoch + 1,
        instances: Array.isArray(message.instances) ? message.instances : null,
      };
      break;
    case 'ui_status':
      if (message.text == null || message.text === '') delete st.statuses[message.plugin];
      else st.statuses[message.plugin] = String(message.text);
      break;
    case 'ui_toast':
      pushToast(st, message.plugin, message.text, message.timeout_ms);
      break;
    case 'ui_log':
      pushToast(st, message.plugin, message.text, 6000);
      break;
    default:
      break;
  }
}

/** Whether an invalidation names this site (no list names every site). */
export function invalidates(invalidated, component, instanceId) {
  if (!invalidated?.instances) return true;
  return invalidated.instances.some(i => i.component === component && i.instance_id === instanceId);
}

async function request(sessionId, body) {
  const res = await window.api?.sdkModRequest?.(sessionId, body);
  if (!res?.ok) throw new Error(res?.error || 'No such session');
  return res.value;
}

/** Ask the CLI for the pane roster as it holds it now. */
export async function refreshPanes(sessionId) {
  if (!sessionId) return;
  try {
    const roster = await request(sessionId, { subtype: 'ui_panes' });
    const st = stateFor(sessionId);
    applyRoster(st, roster);
    // Panes already open when the view mounted are not news.
    for (const pane of st.panes) st.seenPanes[pane.id] = true;
  } catch {
    // A PTY session, a stopped one, or a CLI without mods: nothing to show.
  }
}

/** The body of a `ui_render` for one site. */
export function renderBody(component, instanceId, props, viewport) {
  return { subtype: 'ui_render', component, instance_id: instanceId, props, viewport };
}

/** One site's tree: `{ tree, props, hooked }`. */
export function renderSite(sessionId, body) {
  return request(sessionId, body);
}

/** Run a Button's (or a Markdown link's) handler; the answer may carry the redrawn site as `drawn`. */
export function pressElement(sessionId, press, key, render, href) {
  return request(sessionId, {
    subtype: 'ui_press',
    plugin: press.plugin,
    handle: press.handle,
    ...(key ? { key } : {}),
    ...(href ? { href } : {}),
    ...(render ? { render } : {}),
  });
}

export function inputElement(sessionId, press, { key, component, instanceId, kind, value }) {
  return request(sessionId, {
    subtype: 'ui_input',
    plugin: press.plugin,
    handle: press.handle,
    kind,
    value,
    ...(key ? { key, component, instance_id: instanceId } : {}),
  });
}

export function selectElement(sessionId, press, { key, component, instanceId, value }) {
  return request(sessionId, {
    subtype: 'ui_select',
    plugin: press.plugin,
    handle: press.handle,
    value,
    ...(key ? { key, component, instance_id: instanceId } : {}),
  });
}

/** The person picked a pane's tab. */
export async function showPane(sessionId, id) {
  const st = stateFor(sessionId);
  st.shownId = id;
  try {
    const res = await request(sessionId, { subtype: 'ui_pane_show', id });
    if (res?.shown_id !== undefined) st.shownId = res.shown_id;
  } catch {}
}

/** The person closed a pane. A mod may refuse; the roster push says how it ended. */
export async function closePane(sessionId, id) {
  try {
    const res = await request(sessionId, { subtype: 'ui_close', id });
    if (res?.closed) {
      const st = stateFor(sessionId);
      st.panes = st.panes.filter(p => p.id !== id);
      if (st.shownId === id) st.shownId = st.panes[0]?.id || null;
    }
  } catch {}
}

// A fork or a plan accept re-keys the session; what its mods put up goes too.
function rekey(oldId, newId) {
  if (!states[oldId] || oldId === newId) return;
  states[newId] = states[oldId];
  delete states[oldId];
}

if (typeof window !== 'undefined') {
  window.api?.onSdkMessage?.(handleModMessage);
  window.api?.onSessionForked?.(rekey);
}
