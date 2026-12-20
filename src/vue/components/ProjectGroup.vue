<template>
  <div :class="isWorktree ? 'worktree-group' : 'project-group'" :id="folderId">

    <!-- One working tree of the project. -->
    <div v-if="isWorktree" class="worktree-header" :class="{ collapsed, 'has-active-session': hasActiveSession }" :id="'ph-' + folderId" :data-tooltip="treeHint" @click.self="toggle">
      <span class="worktree-branch-icon" @click.stop="toggle"><SbIcon :name="project.worktreeOf ? 'git-branch' : 'folder'" :size="13" tone="muted" /></span>
      <TreeName ref="nameRef" class="worktree-name" :project="project" @click.stop="toggle" />
      <div class="worktree-actions">
        <button v-if="!project.tree?.gone" class="project-open-btn" data-tooltip="Label what is worked on here" aria-label="Label this tree" @click.stop="nameRef.edit()"><SbIcon name="pencil" :size="12" tone="muted" /></button>
        <button class="project-open-btn" data-tooltip="Open this tree" aria-label="Open this tree" @click.stop="openProject"><SbIcon name="square-arrow-out-up-right" :size="12" tone="muted" /></button>
        <button class="project-archive-btn" data-tooltip="Archive this tree's sessions" aria-label="Archive this tree's sessions" @click.stop="archiveAll"><SbIcon name="archive" :size="12" tone="muted" /></button>
        <button v-if="project.worktreeOf" class="worktree-hide-btn" data-tooltip="Hide worktree" aria-label="Hide worktree" @click.stop="$emit('remove-project', project.projectPath)"><SbIcon name="x" :size="12" tone="muted" /></button>
        <button v-if="!project.tree?.gone" class="project-new-btn worktree-new-btn" data-tooltip="New session in worktree" aria-label="New session in worktree" @click.stop="$emit('new-session', project, $event.currentTarget)"><SbIcon name="plus" :size="12" tone="muted" /></button>
      </div>
    </div>

    <!-- Grouped sessions header. Not a project: it has no page to open, no
         settings of its own and no single project to start a session in —
         the + asks which projects the new one should span instead. -->
    <div v-else-if="project.isGroupContainer" class="project-header project-header--groups" :class="{ collapsed, 'has-active-session': hasActiveSession }" :id="'ph-' + folderId" data-tooltip="Grouped sessions" @click.self="toggle">
      <span class="arrow" @click.stop="toggle">&#9660;</span>
      <span class="project-header-avatar project-header-avatar--groups" @click.stop="toggle"><SbIcon name="layers" :size="13" /></span>
      <span class="project-name" @click.stop="toggle">Grouped sessions</span>
      <!-- Over the end of the name rather than beside it: hidden, they take no
           width, so the name has the whole row; shown, the name runs on under
           their fade. -->
      <div class="project-header-actions">
        <button class="project-archive-btn" data-tooltip="Archive all sessions" @click.stop="archiveAll"><SbIcon name="archive" :size="13" tone="muted" /></button>
        <button class="project-new-btn" data-tooltip="New group session" @click.stop="newGroup"><SbIcon name="plus" :size="13" tone="muted" /></button>
      </div>
    </div>

    <!-- Project header -->
    <!-- The tooltip is the full path: a narrow column can leave no room for
         the name at all. -->
    <div v-else class="project-header" :class="{ collapsed, 'has-active-session': hasActiveSession }" :id="'ph-' + folderId" :data-tooltip="project.projectPath" @click.self="toggle">
      <span class="arrow" @click.stop="toggle">&#9660;</span>
      <ProjectAvatar class="project-header-avatar" :project-path="project.projectPath" @click.stop="toggle" />
      <span class="project-name" @click.stop="toggle">{{ shortName }}</span>
      <div class="project-header-actions">
      <!-- Jumps to the project view. Lives on the group header, not on the
           session rows: the target is the same for every row in the group,
           and this is where the other project-scoped controls already are.
           Goes through the global bridge so no callback prop has to be
           threaded down from App.vue. -->
      <button
        type="button"
        class="project-open-btn"
        data-tooltip="Open project"
        aria-label="Open project"
        @click.stop="openProject"
      >
        <SbIcon name="square-arrow-out-up-right" :size="13" tone="muted" />
      </button>
      <button class="project-settings-btn" data-tooltip="Project settings" @click.stop="$emit('settings', project.projectPath)"><SbIcon name="settings" :size="13" tone="muted" /></button>
      <button class="project-archive-btn" data-tooltip="Archive all sessions" @click.stop="archiveAll"><SbIcon name="archive" :size="13" tone="muted" /></button>
      <button class="project-new-btn" data-tooltip="New session" @click.stop="$emit('new-session', project, $event.currentTarget)"><SbIcon name="plus" :size="13" tone="muted" /></button>
      </div>
    </div>

    <!-- Sessions list -->
    <div :class="isWorktree ? 'worktree-sessions' : 'project-sessions'" :id="'sessions-' + folderId">
      <!-- A project with several working trees is a group of them, the main one
           included: its own sessions are one tree's among the others. -->
      <ProjectGroup
        v-for="wt in trees"
        :key="wt.projectPath"
        :project="wt"
        :is-worktree="true"
        :active-pty-ids="activePtyIds"
        :active-session-id="activeSessionId"
        :session-busy-state="sessionBusyState"
        :attention-sessions="attentionSessions"
        :response-ready-sessions="responseReadySessions"
        :search-match-ids="wt._projectMatched ? null : searchMatchIds"
        :show-archived="showArchived"
        :show-starred-only="showStarredOnly"
        :show-running-only="showRunningOnly"
        :show-today-only="showTodayOnly"
        :visible-session-count="visibleSessionCount"
        :session-max-age-days="sessionMaxAgeDays"
        @open="(s) => $emit('open', s)"
        @new-session="(p, btn) => $emit('new-session', p, btn)"
        @settings="(path) => $emit('settings', path)"
        @archive-sessions="(sessions) => $emit('archive-sessions', sessions)"
        @remove-project="(path) => $emit('remove-project', path)"
      />

      <template v-if="!trees.length">
        <template v-for="item in visibleItems" :key="item.type === 'slug' ? 'slug-' + item.slug : item.session.sessionId">
          <SlugGroup
            v-if="item.type === 'slug'"
            :slug="item.slug"
            :sessions="item.sessions"
            :active-pty-ids="activePtyIds"
            :active-session-id="activeSessionId"
            :session-busy-state="sessionBusyState"
            :attention-sessions="attentionSessions"
            :response-ready-sessions="responseReadySessions"
            @open="(s) => $emit('open', s)"
            @archive-all="(sessions) => $emit('archive-sessions', sessions)"
          />
          <SessionItem
            v-else
            :session="item.session"
            :is-active="activeSessionId === item.session.sessionId"
            :is-running="activePtyIds.has(item.session.sessionId)"
            :is-busy="sessionBusyState.get(item.session.sessionId) || false"
            :is-attention="attentionSessions.has(item.session.sessionId)"
            :is-response-ready="responseReadySessions.has(item.session.sessionId)"
            @open="$emit('open', item.session)"
          />
        </template>

        <div
          v-if="olderItems.length > 0"
          class="sessions-more-toggle"
          :class="{ expanded: showOlder }"
          @click="showOlder = !showOlder"
        >
          {{ showOlder ? '- hide older' : `+ ${olderItems.length} older` }}
        </div>

        <template v-if="showOlder">
          <template v-for="item in olderItems" :key="item.type === 'slug' ? 'slug-' + item.slug : item.session.sessionId">
            <SlugGroup
              v-if="item.type === 'slug'"
              :slug="item.slug"
              :sessions="item.sessions"
              :active-pty-ids="activePtyIds"
              :active-session-id="activeSessionId"
              :session-busy-state="sessionBusyState"
              :attention-sessions="attentionSessions"
              :response-ready-sessions="responseReadySessions"
              @open="(s) => $emit('open', s)"
              @archive-all="(sessions) => $emit('archive-sessions', sessions)"
            />
            <SessionItem
              v-else
              :session="item.session"
              :is-active="activeSessionId === item.session.sessionId"
              :is-running="activePtyIds.has(item.session.sessionId)"
              :is-busy="sessionBusyState.get(item.session.sessionId) || false"
              :is-attention="attentionSessions.has(item.session.sessionId)"
              :is-response-ready="responseReadySessions.has(item.session.sessionId)"
              @open="$emit('open', item.session)"
            />
          </template>
        </template>
      </template>
    </div>
  </div>
</template>

<script setup>
import { computed, ref } from 'vue';
import SessionItem from './SessionItem.vue';
import SlugGroup from './SlugGroup.vue';
import ProjectAvatar from './ProjectAvatar.vue';
import SbIcon from './SbIcon.vue';
import { filterSessions } from '../session-filter.js';
import TreeName from './TreeName.vue';

const props = defineProps({
  project: { type: Object, required: true },
  isWorktree: { type: Boolean, default: false },
  activePtyIds: { type: Set, required: true },
  activeSessionId: { type: String, default: null },
  sessionBusyState: { type: Map, required: true },
  attentionSessions: { type: Set, required: true },
  responseReadySessions: { type: Set, required: true },
  searchMatchIds: { type: Set, default: null },
  showArchived: Boolean,
  showStarredOnly: Boolean,
  showRunningOnly: Boolean,
  showTodayOnly: Boolean,
  visibleSessionCount: { type: Number, default: 10 },
  sessionMaxAgeDays: { type: Number, default: 3 },
  // Every working tree of the project, the main one first; empty when there is
  // only that.
  trees: { type: Array, default: () => [] },
});

const emit = defineEmits([
  'open', 'new-session', 'settings', 'archive-sessions', 'remove-project',
]);

// The main tree is listed twice, as the project and as one of its trees.
const folderId = computed(() => 'project-' + props.project.projectPath.replace(/[^a-zA-Z0-9_-]/g, '_')
  + (props.isWorktree && !props.project.worktreeOf ? '_main' : ''));

const avatar = computed(() =>
  window.getProjectAvatar ? window.getProjectAvatar(props.project.projectPath) : { initials: '?', color: '#666' }
);

const shortName = computed(() =>
  props.project.projectPath.split('/').filter(Boolean).slice(-2).join('/')
);

/** What is behind this header, in all of its trees. */
const allSessions = computed(() => (props.trees.length ? props.trees : [props.project]).flatMap(p => p.sessions || []));

const hasActiveSession = computed(() =>
  !!props.activeSessionId && allSessions.value.some(s => s.sessionId === props.activeSessionId)
);

const treeHint = computed(() => {
  const { tree, projectPath } = props.project;
  if (tree?.gone) return `${projectPath} — the tree was removed, its sessions are kept`;
  return tree?.branch ? `${projectPath} · ${tree.branch}` : projectPath;
});

// Initial collapse state: auto-collapse stale or project-name-only matches.
// This used to be `ref(() => {...})`, which stored the function itself — always
// truthy, so every group mounted collapsed and the heuristic never ran.
function initialCollapsed() {
  if (props.project._projectMatchedOnly) return true;
  // A name match with session hits inside it arrives with searchMatchIds null
  // — the list already picked the sessions (SidebarApp) — so the flag, not the
  // match set, is what says "this group is a search result, open it".
  if (props.project._projectMatched) return false;
  if (props.searchMatchIds || props.showStarredOnly || props.showRunningOnly) return false;
  const sessions = allSessions.value;
  if (sessions.length === 0) return false;
  const mostRecent = sessions.reduce((a, b) => new Date(b.modified) > new Date(a.modified) ? b : a);
  return (Date.now() - new Date(mostRecent.modified)) > props.sessionMaxAgeDays * 86400000;
}

const nameRef = ref(null);

const collapsed = ref(initialCollapsed());

function toggle() { collapsed.value = !collapsed.value; }

const showOlder = ref(false);

// Build mixed items list: individual sessions + slug groups
const allItems = computed(() => {
  // Shared with the board — see src/vue/session-filter.js.
  const sessions = filterSessions(props.project.sessions, {
    showArchived: props.showArchived,
    showStarredOnly: props.showStarredOnly,
    showRunningOnly: props.showRunningOnly,
    showTodayOnly: props.showTodayOnly,
    searchMatchIds: props.searchMatchIds,
    activePtyIds: props.activePtyIds,
  });

  // Group by slug
  const slugMap = new Map();
  const ungrouped = [];
  for (const s of sessions) {
    if (s.slug) {
      if (!slugMap.has(s.slug)) slugMap.set(s.slug, []);
      slugMap.get(s.slug).push(s);
    } else {
      ungrouped.push(s);
    }
  }

  const items = [];

  for (const s of ungrouped) {
    const running = props.activePtyIds.has(s.sessionId);
    const sortName = (s.name || s.summary || s.sessionId).toLowerCase();
    const sortTime = new Date(s.modified).getTime();
    items.push({ type: 'session', session: s, sortName, sortTime, pinned: !!s.starred, running });
  }

  for (const [slug, slugSessions] of slugMap) {
    if (slugSessions.length === 1) {
      const s = slugSessions[0];
      const sortName = (s.name || s.summary || s.sessionId).toLowerCase();
      const sortTime = new Date(s.modified).getTime();
      items.push({ type: 'session', session: s, sortName, sortTime, pinned: !!s.starred, running: props.activePtyIds.has(s.sessionId) });
    } else {
      const hasRunning = slugSessions.some(s => props.activePtyIds.has(s.sessionId));
      const hasPinned = slugSessions.some(s => s.starred);
      const mostRecentTime = Math.max(...slugSessions.map(s => new Date(s.modified).getTime()));
      items.push({ type: 'slug', slug, sessions: slugSessions, sortName: slug.toLowerCase(), sortTime: mostRecentTime, pinned: hasPinned, running: hasRunning });
    }
  }

  // Sort: running+pinned > running > pinned > alphabetical (stable, no reordering during active sessions)
  items.sort((a, b) => {
    const aPri = (a.pinned && a.running ? 3 : a.running ? 2 : a.pinned ? 1 : 0);
    const bPri = (b.pinned && b.running ? 3 : b.running ? 2 : b.pinned ? 1 : 0);
    if (aPri !== bPri) return bPri - aPri;
    return a.sortName.localeCompare(b.sortName);
  });

  return items;
});

const visibleItems = computed(() => {
  const anyFilter = props.showStarredOnly || props.showRunningOnly || props.showTodayOnly || props.searchMatchIds;
  if (anyFilter) return allItems.value;
  const ageCutoff = Date.now() - props.sessionMaxAgeDays * 86400000;
  let count = 0;
  return allItems.value.filter(item => {
    if (item.running || item.pinned || (count < props.visibleSessionCount && item.sortTime >= ageCutoff)) {
      count++;
      return true;
    }
    return false;
  });
});

const olderItems = computed(() => {
  const visIds = new Set(visibleItems.value.map(i => i.type === 'slug' ? 'slug-' + i.slug : i.session.sessionId));
  return allItems.value.filter(i => !visIds.has(i.type === 'slug' ? 'slug-' + i.slug : i.session.sessionId));
});

async function archiveAll() {
  emit('archive-sessions', allSessions.value.filter(s => !s.archived));
}

// Picks the projects first — see showNewGroupDialog in app.js.
function newGroup() {
  window.__sb?.newGroupSession?.();
}

// ProjectsApp.vue reaches the project viewer the same way.
function openProject() {
  window.__sb?.openProject?.(props.project);
}

// SVG icons
</script>
