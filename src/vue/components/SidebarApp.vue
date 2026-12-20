<template>
  <!-- One block holding the whole list, matching the projects tab: the project
       headers inside stay what they are, section headings within the list
       rather than blocks of their own. Ten bordered cards down a narrow rail
       reads as ten unrelated panels, which is not what a project group is. -->
  <div class="sbx-blockpanel">
    <section class="sbx-block sbx-block--fill">
      <div class="sbx-block__body sbx-block__body--scroll">
    <ProjectGroup
      v-for="{ project, trees } in visibleProjects"
      :key="project.projectPath"
      :project="project"
      :trees="trees"
      :active-pty-ids="store.activePtyIds"
      :active-session-id="store.activeSessionId"
      :session-busy-state="store.sessionBusyState"
      :attention-sessions="store.attentionSessions"
      :response-ready-sessions="store.responseReadySessions"
      :search-match-ids="project._projectMatched ? null : store.searchMatchIds"
      :show-archived="store.showArchived"
      :show-starred-only="store.showStarredOnly"
      :show-running-only="store.showRunningOnly"
      :show-today-only="store.showTodayOnly"
      :visible-session-count="store.visibleSessionCount"
      :session-max-age-days="store.sessionMaxAgeDays"
      @open="onOpen"
      @new-session="onNewSession"
      @settings="onSettings"
      @archive-sessions="onArchiveSessions"
      @remove-project="onRemoveProject"
    />
      </div>
    </section>
  </div>
</template>

<script setup>
import { computed } from 'vue';
import { store } from '../store.js';
import ProjectGroup from './ProjectGroup.vue';
import { projectHasVisibleSessions } from '../session-filter.js';
import { splitTrees } from '../worktrees.js';

const props = defineProps({
  callbacks: { type: Object, required: true },
});

/** A project as the search left it, or null when nothing in it matched. */
function matched(p) {
  // A project that matched by name keeps all of its sessions — the query named
  // the project, so the whole project is the result; trimming it to the
  // sessions whose titles happen to contain the same string would answer a
  // question nobody asked.
  const byName = !!store.searchMatchProjectPaths?.has(p.projectPath);
  const hits = p.sessions.filter(s => store.searchMatchIds.has(s.sessionId));
  if (!byName && !hits.length) return null;
  return {
    ...p,
    sessions: byName ? p.sessions : hits,
    _projectMatched: byName,
    _projectMatchedOnly: byName && !hits.length,
  };
}

// The rules are filterSessions' — written out a second time here, they drifted.
const hasVisible = p => projectHasVisibleSessions(p, {
  showArchived: store.showArchived,
  showStarredOnly: store.showStarredOnly,
  showRunningOnly: store.showRunningOnly,
  showTodayOnly: store.showTodayOnly,
  activePtyIds: store.activePtyIds,
});

/**
 * The projects to list, each with its working trees (none when it has only the
 * one). Unfiltered, every tree is there, an idle one too: it is where the next
 * task goes. A filter or a search is a question, and only trees that answer it
 * stay.
 *
 * A project with nothing to show in any tree is a header with nothing behind
 * it, so it is not listed — Grouped sessions included: the command bar's +
 * starts those.
 */
const visibleProjects = computed(() => {
  const { tops, linked } = splitTrees(store.projects);
  const searching = store.searchMatchIds !== null;
  const narrowed = store.showStarredOnly || store.showRunningOnly || store.showTodayOnly;
  const out = [];
  for (const top of tops) {
    const trees = [top, ...(linked.get(top.projectPath) || [])];
    if (searching) {
      const project = matched(top);
      const kept = project?._projectMatched ? trees : trees.map(matched).filter(Boolean);
      if (kept.length) out.push({ project: project || top, trees: trees.length > 1 ? kept : [] });
      continue;
    }
    const busy = trees.filter(hasVisible);
    if (busy.length) out.push({ project: top, trees: trees.length > 1 ? (narrowed ? busy : trees) : [] });
  }
  return out;
});

function onOpen(session) { props.callbacks.openSession?.(session); }
function onNewSession(project, btn) { props.callbacks.newSession?.(project, btn); }
function onSettings(path) { props.callbacks.openSettings?.(path); }
function onArchiveSessions(sessions) { props.callbacks.archiveSessions?.(sessions); }
function onRemoveProject(path) { props.callbacks.removeProject?.(path); }
</script>
