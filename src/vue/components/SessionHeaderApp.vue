<template>
  <div v-if="store.headerSession" class="sbx-sesshead">
    <!-- Two lines whatever the session is: what it is called, and over it one
         quiet line saying where it runs and what for. The branch and the
         opening message are in the tooltips — with them on screen this was
         three lines of six different things. -->
    <div class="sbx-sesshead__identity">
      <GroupAvatar
        v-if="session.groupProjects?.length"
        class="sbx-sesshead__avatar"
        :project-paths="session.groupProjects"
        :size="22"
      />
      <ProjectAvatar v-else class="sbx-sesshead__avatar" :project-path="session.projectPath" />

      <div class="sbx-sesshead__text">
        <!-- In a working tree: which one, what it is for, and its task and
             merge requests a click away. -->
        <span v-if="tree" class="sbx-sesshead__sub" :title="treeHint">
          <TreeGlyph :project="tree" :size="12" />
          <TaskText class="sbx-sesshead__where" :text="treeName(tree)" :urls="taskUrls" />
          <TaskText v-if="treeNote" class="sbx-sesshead__note" :text="treeNote" :urls="taskUrls" />
          <span v-if="chips.length" class="sbx-sesshead__links">
            <a
              v-for="link in chips"
              :key="link.url"
              class="sbx-worklink"
              :href="link.url"
              :data-tooltip="link.url"
              @click.prevent="openLink(link.url)"
            ><SbIcon v-if="link.kind === 'request'" name="git-pull-request" :size="11" /><SbIcon v-else-if="link.kind === 'task'" name="ticket" :size="11" />{{ link.label }}</a>
          </span>
        </span>
        <span v-else class="sbx-sesshead__sub">
          <span class="sbx-sesshead__where" :title="session.projectPath">{{ projectShortPath }}</span>
          <span v-if="subtitle" class="sbx-sesshead__note" :title="subtitle">{{ subtitle }}</span>
        </span>

        <div class="sbx-sesshead__titlerow">
          <!-- Still being named. The same wait the sidebar row shows, in the
               same place the name will land — see awaitingTitle. -->
          <span
            v-if="pending"
            class="sbx-sesshead__title sbx-sesshead__title--wait session-title-wait"
            role="status"
            aria-label="Naming this session"
          ></span>
          <span
            v-else
            :key="sessionName"
            class="sbx-sesshead__title session-title-in"
            :title="nameHint"
          >{{ sessionName }}</span>
        </div>
      </div>
    </div>

    <div class="sbx-sesshead__controls">
      <span v-if="messageCount || timeStr" class="sbx-sesshead__meta">
        <span v-if="messageCount">{{ messageCount }} msgs</span>
        <span v-if="messageCount && timeStr" class="sbx-sesshead__meta-sep">·</span>
        <span v-if="timeStr">{{ timeStr }}</span>
      </span>

      <!-- What the four words actually mean. "Active" and "Stopped" are the
           pair worth explaining: they are about whether a Claude process
           exists, not about whether the conversation is finished, and nothing
           else on screen says so. -->
      <span
        class="sbx-sesshead__badge"
        :class="statusClass"
        :data-tooltip="statusHint"
      >
        <span class="sbx-sesshead__dot"></span>
        <span class="sbx-sesshead__badge-label">{{ statusLabel }}</span>
      </span>

      <span
        v-if="store.headerAccount"
        class="sbx-sesshead__chip"
        :title="store.headerAccount"
      >{{ store.headerAccount }}</span>

      <span
        v-if="store.headerShellProfile"
        class="sbx-sesshead__chip sbx-sesshead__chip--mono"
        :title="store.headerShellProfile"
      >{{ store.headerShellProfile }}</span>

      <span
        v-if="store.headerPtyTitle"
        class="sbx-sesshead__chip sbx-sesshead__chip--mono sbx-sesshead__chip--pty"
        :title="store.headerPtyTitle"
      >{{ store.headerPtyTitle }}</span>

      <!-- The same menu the list rows and the board cards carry, on the open
           session itself: rename, fork, archive, delete and the session's
           facts were all a trip back to the sidebar. The session id went with
           it — nothing here needed eight hex digits, and the menu's own copy
           button hands over the whole thing. -->
      <SessionMenu :session="session" :is-running="isRunning" />

      <!-- The panel toggles and Stop used to live here. They are all on
           SessionPanelRail now, overlaid on the terminal: this header is
           hidden in the board's bottom split, and those controls have to
           reach that view too. -->
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue';
import { store } from '../store.js';
import ProjectAvatar from './ProjectAvatar.vue';
import GroupAvatar from './GroupAvatar.vue';
import SessionMenu from './SessionMenu.vue';
import SbIcon from './SbIcon.vue';
import TaskText from './TaskText.vue';
import TreeGlyph from './TreeGlyph.vue';
import { workOf, taskKeys, requestKeys, refUrl } from '../../../work-links.js';
import { treeName, treeBranch, placeAt } from '../worktrees.js';
import { sessionTitle, sessionSubtitle, sessionFirstPrompt, awaitingTitle } from '../session-title.js';
import { tick, fastTick } from '../time-tick.js';

const session = computed(() => store.headerSession);
const sessionId = computed(() => session.value?.sessionId);

/** The session's working tree, when there is something to say about it. */
const tree = computed(() => {
  const path = session.value?.group?.dir || session.value?.projectPath;
  const own = path && placeAt(store.allProjects, path);
  if (!own?.tree) return null;
  const { tasks, links } = workOf(own.tree, where.value);
  const told = own.tree.alias || own.tree.icon || links.length || tasks.some(t => t.url);
  return told || own.worktreeOf || store.allProjects.some(p => p.worktreeOf === path) ? own : null;
});

/** Where numbers lead: Settings → Integrations, and the tree's remotes. */
const where = computed(() => ({ base: store.taskBaseUrl, gitlab: store.gitlabBaseUrl }));
const work = computed(() => workOf(tree.value?.tree, where.value));
/** Number → address, for every number the line shows. */
const taskUrls = computed(() => {
  const t = tree.value;
  if (!t) return {};
  const saved = work.value.links.filter(l => l.kind === 'task');
  const line = [treeName(t), treeNote.value].join(' ');
  const at = { ...where.value, remotes: t.tree.remotes || [] };
  return Object.fromEntries([...taskKeys(line), ...requestKeys(line)]
    .map(key => [key, saved.find(l => l.label === key)?.url || refUrl(key, at)]));
});
/** What the tree is for: its label, or the branch when it has none. */
const treeNote = computed(() => (tree.value ? tree.value.tree.alias || treeBranch(tree.value) : ''));
const treeHint = computed(() => [session.value?.projectPath, tree.value?.tree.branch].filter(Boolean).join(' · '));
/**
 * The links the line does not carry already: a task can be in its text. One
 * named only by the branch is not, when a label stands in the branch's place.
 */
const chips = computed(() => {
  const t = tree.value;
  if (!t) return [];
  const line = [treeName(t), treeNote.value].join(' ');
  const said = [...taskKeys(line), ...requestKeys(line)];
  const saved = work.value.links.filter(l => !(l.named || l.kind === 'task') || !said.includes(l.label));
  const fromBranch = work.value.tasks
    .filter(task => task.url && !said.includes(task.key) && !saved.some(l => l.label === task.key))
    .map(task => ({ kind: 'task', label: task.key, url: task.url }));
  return [...fromBranch, ...saved];
});

function openLink(url) { window.api?.openExternal?.(url); }

const projectShortPath = computed(() => {
  // A group session's folder is `groups/group-3`, which says nothing. Its
  // group's name is what the user chose, or the projects joined if they did not.
  if (session.value?.group?.name) return session.value.group.name;
  const p = session.value?.projectPath || '';
  return p.split('/').filter(Boolean).slice(-2).join('/');
});

// The top line is what the session is about; how it opened goes after the
// project under it. See session-title.js.
const sessionName = computed(() => (session.value ? sessionTitle(session.value) : ''));
// Subscribed to the fast clock only while actually waiting — see SessionItem
// for why round that way, and time-tick.js for what the two clocks are.
const pending = computed(() => {
  if (!awaitingTitle(session.value, isBusy.value)) { tick.value; return false; }
  fastTick.value;
  return awaitingTitle(session.value, isBusy.value);
});
const subtitle = computed(() => (pending.value
  ? sessionFirstPrompt(session.value)
  : sessionSubtitle(session.value)));
/** The name in full, and how the session opened when the line below is the tree's. */
const nameHint = computed(() => (tree.value && subtitle.value
  ? `${sessionName.value}\n${subtitle.value}` : sessionName.value));

const isRunning = computed(() => store.activePtyIds?.has(sessionId.value));
const isBusy = computed(() => store.sessionBusyState?.get(sessionId.value) || false);
const isAttention = computed(() => store.attentionSessions?.has(sessionId.value));

const statusClass = computed(() => ({
  'is-running': isRunning.value,
  'is-busy': isBusy.value,
  'is-attention': isAttention.value,
}));

const statusLabel = computed(() => {
  if (isAttention.value) return 'Needs attention';
  if (isBusy.value) return 'Working…';
  if (isRunning.value) return 'Active';
  return 'Stopped';
});

// The distinction the label alone does not carry: this is about the process,
// not about the conversation. A session with a hundred messages in it can be
// Stopped, and an empty one that was just opened is Active.
const statusHint = computed(() => {
  if (isAttention.value) {
    return 'Claude has stopped to ask you something and will not go on until it is answered.';
  }
  if (isBusy.value) {
    return 'Claude is running and answering right now.';
  }
  if (isRunning.value) {
    return 'A live Claude process is running for this session, idle and waiting for your next message. '
      + 'Closing this view leaves it running; Stop ends it.';
  }
  return 'No Claude process is running. The conversation is saved on disk — sending a message '
    + 'starts one again and carries on where it left off.';
});

const messageCount = computed(() => session.value?.messageCount || null);

const timeStr = computed(() => {
  const s = session.value;
  if (!s) return '';
  const t = window.lastActivityTime?.get(s.sessionId) || new Date(s.modified);
  return window.formatDate ? window.formatDate(t) : '';
});

</script>
