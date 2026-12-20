<template>
  <!-- Overlaid on the terminal rather than living in the session header,
       because the header is hidden in the board's bottom split and these
       controls have to reach both views. Sitting inside #terminal-area also
       means the coming SDK-backed session view inherits them for free: it
       replaces what is under the rail, not the rail itself. -->
  <!-- `is-open` shifts the rail clear of the panel. A terminal never has one
       open beside it, however the store's remembered tab happens to be set. -->
  <div class="sbx-panelrail" :class="{ 'is-open': !!openTab && visibleTabs.some(t => t.id === openTab) }">
    <button
      v-for="tab in visibleTabs"
      :key="tab.id"
      type="button"
      class="sbx-panelrail__btn"
      :class="{ 'is-active': openTab === tab.id }"
      :data-tooltip="tipFor(tab)"
      :aria-pressed="openTab === tab.id"
      :aria-label="tab.label"
      @click="select(tab.id)"
    >
      <SbIcon :name="tab.icon" :size="14" />
      <span
        v-if="badgeFor(tab.id)"
        class="sbx-panelrail__badge"
        :class="{ 'is-danger': tab.id === 'todos' && overdueTodos > 0 }"
      >{{ badgeFor(tab.id) }}</span>
    </button>

    <span v-if="visibleTabs.length" class="sbx-panelrail__sep" role="separator"></span>

    <!-- Stop kills the process. Close only puts the view away — two different
         things, so they do not share a look. -->
    <button
      type="button"
      class="sbx-panelrail__btn sbx-panelrail__btn--danger"
      :data-tooltip="withKey('Stop session', 'stop')"
      aria-label="Stop session"
      @click="stop"
    >
      <SbIcon name="square" :size="14" />
    </button>

    <!-- The assistant's view is the Chat tab itself; there is nothing to put
         away it into. -->
    <button
      v-if="scope !== 'chat'"
      type="button"
      class="sbx-panelrail__btn"
      data-tooltip="Close this view — the session keeps running"
      aria-label="Close session view"
      @click="closeView"
    >
      <SbIcon name="x" :size="15" />
    </button>
  </div>
</template>

<script setup>
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue';
import { store } from '../store.js';
import SbIcon from './SbIcon.vue';
import { tabsFor, panelTab, setSidePanelTab } from '../side-panel-tabs.js';
import { matchShortcut, formatShortcut } from '../panel-shortcuts.js';
import { useToday, overdueCount } from '../todo-dates.js';
import { isPlainTerminal } from '../session-filter.js';

// Two rails exist at once: the one over the open session and the one beside
// the Chat tab's assistant. Each takes its subject and its own open pane — see
// side-panel-tabs.js.
const props = defineProps({
  session: { type: Object, default: null },
  scope: { type: String, default: 'session' },   // 'session' | 'chat'
});

const subject = computed(() => props.session || store.headerSession);
const openTab = computed(() => panelTab(props.scope));
const projectPath = computed(() => subject.value?.projectPath || '');
const sessionId = computed(() => subject.value?.sessionId || '');
// A group session has no working tree of its own; its badges are the sum of
// the projects it spans.
const groupProjects = computed(() => subject.value?.groupProjects || []);

// Stop and Close stay for everything — a terminal is still a process you may
// want to end and a view you may want to put away. The three panel tabs do
// not: changes, containers and a scratch shell are what you want *beside* a
// session working in a project, and a terminal already is a shell in that
// project. Offering it a second one is the rail answering a question its own
// subject has answered.
const visibleTabs = computed(() => tabsFor(subject.value, props.scope));

// Whatever `get-project-detail` last wrote for this project, straight out of
// SQLite. A plain row read: no git, no docker, no `projects-changed` broadcast
// — so the badges can be there the moment the rail is, instead of appearing
// only once the panel has been opened. Stale-while-revalidate: the panel
// refreshes the row for real whenever it is opened.
const cached = ref(null);

async function loadCounts() {
  const p = projectPath.value;
  // Nothing draws these for a terminal, so nothing should fetch them either —
  // nor for the assistant, which has no working tree.
  if (!p || isPlainTerminal(subject.value) || props.scope === 'chat') { cached.value = null; return; }
  if (groupProjects.value.length) {
    const rows = await Promise.all(groupProjects.value.map(gp =>
      window.api.getProjectGitCache(gp).catch(() => null)));
    if (projectPath.value !== p) return;
    cached.value = { changedCount: rows.reduce((n, r) => n + (r?.changedCount || 0), 0) };
    return;
  }
  const row = await window.api.getProjectGitCache(p).catch(() => null);
  if (projectPath.value === p) cached.value = row;
}

// The open panel holds fresher numbers than the row does, so prefer it — except
// for a group, where the panel holds one project's and the badge means all.
const detail = computed(() =>
  (groupProjects.value.length || props.scope === 'chat') ? cached.value : (store.sidePanelDetail || cached.value));

function badgeFor(id) {
  if (id === 'changes') return detail.value?.changedFiles?.length ?? detail.value?.changedCount ?? 0;
  if (id === 'containers') {
    const running = (detail.value?.containers || [])
      .filter(c => (c.state || '').includes('running')).length;
    return running || 0;
  }
  // Open items, not notes: "3" beside a checklist means three things left.
  if (id === 'todos') return openTodos.value;
  // Only what is still working — a finished sub-agent is history, and history
  // does not belong on a badge.
  if (id === 'tasks') return runningAgents.value;
  return 0;
}

// The notes count is a cheap read the rail can afford without the panel open:
// a directory of small Markdown files.
const openTodos = ref(0);
const overdueTodos = ref(0);
const today = useToday();
watch(today, loadTodoBadge);

// The agent count is not this component's to fetch. App.vue polls it for every
// running session — the sidebar rows and the board cards read the same map —
// and the rail used to load it once, on mount and on a change of session. A
// session that spawns an agent mid-turn changes neither, so the badge sat at
// whatever it happened to be when the view opened.
const runningAgents = computed(() => store.subagentCounts.get(sessionId.value) || 0);

async function loadTodoBadge() {
  const p = projectPath.value;
  if (!p || isPlainTerminal(subject.value)) { openTodos.value = 0; return; }
  const notes = await window.api.getNotes().catch(() => []);
  if (projectPath.value !== p) return;
  // The assistant's list is the whole account's; a group's is every project
  // it spans; anything else is its own project's.
  const scopeOf = props.scope === 'chat'
    ? null
    : new Set(groupProjects.value.length ? groupProjects.value : [p]);
  const inScope = (notes || [])
    .filter(n => !n.archived)
    .filter(n => !scopeOf || (n.projects || []).some(q => scopeOf.has(q)));
  openTodos.value = inScope.reduce((sum, n) => sum + Math.max((n.total || 0) - (n.done || 0), 0), 0);
  // Red while anything counted is past its date — see todo-due.js.
  overdueTodos.value = inScope.reduce((sum, n) => sum + overdueCount(n, today.value), 0);
}

function loadAll() {
  loadCounts();
  loadTodoBadge();
}

onMounted(loadAll);
watch(projectPath, loadAll);

// Ticking an item off in the panel beside this rail changes the number on it.
// The notes are files, and nothing about writing one reaches a badge that only
// shows a count derived from them — see store.notesRevision.
watch(() => store.notesRevision, loadTodoBadge);

// Closing the panel drops store.sidePanelDetail, so re-read the row it just
// refreshed rather than falling back to whatever this component loaded first.
// Opening the TODO pane is also a moment the count is worth re-reading: the
// notes are files on disk and anything — a session, an editor, another window
// — may have written one since this rail last looked.
watch(openTab, (tab) => {
  if (!tab) loadCounts();
  if (tab === 'todos') loadTodoBadge();
});

// A turn that just ended is the moment the working tree stopped moving. The
// row is only rewritten by a real detail load, so this picks up a refresh the
// panel or the Projects tab did while this session was busy.
watch(() => !!store.sessionBusyState.get(sessionId.value), (busy, wasBusy) => {
  if (wasBusy && !busy) loadCounts();
});

// Main read the working tree again — see git-refresh.js. With the panel open
// the panel takes it in, and this badge reads the panel.
let offGit = null;
onMounted(() => {
  offGit = window.api.onProjectGitChanged?.((path) => {
    if (path === projectPath.value || groupProjects.value.includes(path)) loadCounts();
  });
});
onBeforeUnmount(() => offGit?.());

function select(id) {
  setSidePanelTab(openTab.value === id ? null : id, props.scope);
}

// Moved off the session header with the panel toggles, for the same reason:
// the header does not exist in the board's bottom split, and stopping the
// session you are looking at should not require leaving that view.
function stop() {
  const id = sessionId.value;
  if (id && window.confirmAndStopSession) window.confirmAndStopSession(id);
}

// app.js knows which of the two views is showing and closes the right one —
// the board's bottom split belongs to the board, the full view does not.
function closeView() { window.__sb?.closeSessionView?.(); }

// ── Keys ──────────────────────────────────────────────────────────
//
// Bound here rather than globally: the rail exists exactly when a session is
// open, which is exactly when these mean anything. Capture phase, because the
// focus is usually inside a terminal and xterm's helper textarea is downstream
// — the same reason the command palette takes its key that way.
const isMac = /Mac|iPhone|iPad/.test(navigator.platform);

function tipFor(tab) {
  const label = openTab.value === tab.id ? `Hide ${tab.label.toLowerCase()}` : tab.label;
  return withKey(label, tab.id);
}

function withKey(label, id) {
  const key = formatShortcut(id, isMac);
  return key ? `${label}  ${key}` : label;
}

function onKey(event) {
  // Both rails are mounted while the Chat tab is kept alive behind another
  // one; only the rail on screen answers.
  if ((store.activeTab === 'chat') !== (props.scope === 'chat')) return;
  const id = matchShortcut(event, isMac);
  if (!id) return;
  // Only once it is going to be acted on: everything else on the keyboard
  // still belongs to whatever has focus.
  event.preventDefault();
  event.stopPropagation();

  if (id === 'stop') { stop(); return; }
  if (id === 'hide') { setSidePanelTab(null, props.scope); return; }
  // A pane a terminal does not get is not a pane its rail can open.
  if (visibleTabs.value.some(tab => tab.id === id)) select(id);
}

onMounted(() => document.addEventListener('keydown', onKey, true));
onBeforeUnmount(() => document.removeEventListener('keydown', onKey, true));
</script>
