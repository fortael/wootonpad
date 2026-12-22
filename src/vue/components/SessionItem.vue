<template>
  <div
    class="session-item"
    :class="itemClasses"
    :id="'si-' + session.sessionId"
    :data-session-id="session.sessionId"
    @click="$emit('open', session)"
  >
    <div class="session-row">
      <span class="session-status-dot" :class="{ running: isRunning }"></span>
      <!-- A group session's fingerprint: the projects it spans, tiled. Every
           row under "Grouped sessions" shares one header, so this is the only
           thing telling two of them apart at a glance. -->
      <GroupAvatar
        v-if="session.groupProjects?.length"
        class="session-group-avatar"
        :project-paths="session.groupProjects"
        :size="18"
      />

      <div class="session-info">
        <div class="session-summary">
          <!-- eslint-disable-next-line vue/no-v-html -->
          <span v-if="session.type === 'terminal'" class="terminal-badge"><SbIcon name="terminal" :size="13" /></span>
          <!-- Buddy started this one — the same sparkles as Buddy's own tab. -->
          <span
            v-if="session.startedBy === 'buddy'"
            class="buddy-badge"
            data-tooltip="Started by Buddy"
          ><SbIcon name="sparkles" :size="12" /></span>
          <!-- The name is still being decided — see awaitingTitle. The bar is
               the honest shape of "a title is coming", and the sentence that
               opened the conversation is already on the line below. -->
          <span
            v-if="pending"
            class="session-title-wait"
            role="status"
            aria-label="Naming this session"
          ></span>
          <!-- Keyed by the name itself, so the element is replaced when the
               title resolves and the fade runs exactly once — on the change,
               not on every re-render. -->
          <span v-else :key="displayName" class="session-title-in">{{ displayName }}</span>
        </div>
        <div v-if="subtitle" class="session-subtitle">{{ subtitle }}</div>
        <!-- Sessions of a group share its folder the way others share a working
             tree, and have no row over them to say what is worked on there. -->
        <div v-if="place?.tree.alias" class="session-place" :title="place.tree.alias">{{ place.tree.alias }}</div>
        <TreeMarks v-if="place" class="session-marks" :project="place" />
        <div class="session-meta">
          <UsageRing
            v-if="contextPct !== null"
            class="session-context-ring"
            :value="contextPct"
            :size="11"
            :label="contextLabel"
          />
          <AccountLabel :account-id="session.accountId" />
          <!-- app.js's 30s timeago tick writes into this span by class. It must
               stay a separate element: textContent on .session-meta would wipe
               the ring beside it. -->
          <span class="session-meta-text">{{ timeStr }}{{ msgSuffix }}</span>
          <!-- What this session changed, the same numbers the board's cards
               show. A separate element for the same reason as the ring. -->
          <span v-if="churn" class="session-churn">
            <span class="session-churn__added">+{{ churn.added }}</span>
            <span class="session-churn__removed">&minus;{{ churn.removed }}</span>
          </span>
          <!-- Sub-agents this session has out working. They have no rows of
               their own anywhere, so their only trace in the list is here. -->
          <span
            v-if="runningAgents"
            class="session-agents"
            :data-tooltip="`${runningAgents} background task${runningAgents > 1 ? 's' : ''} running`"
          >
            <SbIcon name="bot" :size="11" />{{ runningAgents }}
          </span>
          <!-- Other sessions forked from the same conversation, under this row
               once it is clicked — see SessionForks.vue. -->
          <button
            v-if="forkCount"
            type="button"
            class="session-fork-count"
            :class="{ open: forksOpen }"
            :disabled="forksFixed"
            :aria-expanded="forksOpen"
            :aria-label="forkHint"
            :data-tooltip="forkHint"
            @click.stop="$emit('toggle-forks')"
          ><SbIcon name="git-fork" :size="11" />{{ forkCount }}</button>
        </div>
      </div>

      <!-- Messages from Claude you have not seen — unread.js. A number that
           grows while the session works, so you can tell it is moving
           without opening it: grey while it is still growing, the accent once
           the turn is over or the session is waiting on you. -->
      <span
        v-if="unread"
        class="session-unread"
        :class="{ 'session-unread--working': unreadComing }"
        :data-tooltip="`${unread} new message${unread > 1 ? 's' : ''}${unreadComing ? ' — still working' : ''}`"
      >{{ formatUnread(unread) }}</span>

      <!-- One menu instead of the five hover buttons this row used to carry —
           the same menu the board's cards open, so an action is in one place
           whichever view you are looking at. Renaming is in there too: the
           board has no row to double-click. -->
      <div class="session-actions">
        <SessionMenu :session="session" :is-running="isRunning" />
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue';
import SbIcon from './SbIcon.vue';
import GroupAvatar from './GroupAvatar.vue';
import UsageRing from './UsageRing.vue';
import SessionMenu from './SessionMenu.vue';
import AccountLabel from './AccountLabel.vue';
import TreeMarks from './TreeMarks.vue';
import { contextPercent, formatContextLabel, contextTokensFor } from '../context-window.js';
import { sessionChurn } from '../session-churn.js';
import { tick, fastTick } from '../time-tick.js';
import {
  sessionTitle, sessionSubtitle, sessionFirstPrompt, awaitingTitle,
} from '../session-title.js';
import { store } from '../store.js';
import { unreadFor, formatUnread, unreadStillComing } from '../unread.js';

const props = defineProps({
  session: { type: Object, required: true },
  isActive: Boolean,
  isRunning: Boolean,
  isBusy: Boolean,
  isAttention: Boolean,
  isResponseReady: Boolean,
  forkCount: { type: Number, default: 0 },
  forksOpen: Boolean,
  // Every fork is on screen for a reason of its own: nothing to fold.
  forksFixed: Boolean,
});

// Everything else a row can do lives in SessionMenu, which calls the app.js
// bridge directly rather than emitting up through the list.
defineEmits(['open', 'toggle-forks']);

const forkHint = computed(() => {
  const n = `${props.forkCount} fork${props.forkCount > 1 ? 's' : ''} of this conversation`;
  if (props.forksFixed) return n;
  return props.forksOpen ? `Hide ${n}` : `Show ${n}`;
});

// Kept in the store by App.vue's poller — see store.subagentCounts.
const runningAgents = computed(() => store.subagentCounts.get(props.session.sessionId) || 0);

// Through contextTokensFor, so an open session's ring and its own footer
// cannot disagree — see context-window.js.
const contextTokens = computed(() => contextTokensFor(props.session));
const contextPct = computed(() => contextPercent(contextTokens.value, props.session));
const contextLabel = computed(() => formatContextLabel(contextTokens.value, props.session));

// The model's title leads and the first prompt goes under it — see
// session-title.js for why round that way.
const displayName = computed(() => sessionTitle(props.session, props.session.sessionId));
// The wait has to be able to expire on screen rather than only when something
// else happens to re-render the row. A row that is *not* waiting subscribes to
// the slow clock and nothing else; one that is subscribes to the fast one, so
// the bar comes down within a few seconds of the wait being over rather than at
// the next half-minute. See time-tick.js.
const pending = computed(() => {
  if (!awaitingTitle(props.session, props.isBusy)) { tick.value; return false; }
  fastTick.value;
  return awaitingTitle(props.session, props.isBusy);
});
// While the title is being decided the row would otherwise show the opening
// sentence twice — once as the placeholder's stand-in and once beneath it. The
// line below is the one that keeps it.
const subtitle = computed(() => (pending.value
  ? sessionFirstPrompt(props.session)
  : sessionSubtitle(props.session)));


/** The group's folder, as a tree with a label and links — session-groups.js. */
const place = computed(() => {
  const { group } = props.session;
  return group?.tree ? { projectPath: group.dir, tree: group.tree } : null;
});

const timeStr = computed(() => {
  const t = window.lastActivityTime?.get(props.session.sessionId) || new Date(props.session.modified);
  return window.formatDate ? window.formatDate(t) : '';
});

const msgSuffix = computed(() =>
  props.session.messageCount ? ` · ${props.session.messageCount} msgs` : ''
);

// Shared with the board's cards — see session-churn.js.
const churn = computed(() => sessionChurn(props.session));
const unread = computed(() => unreadFor(props.session));
const unreadComing = computed(() => unreadStillComing(props.session.sessionId));

const itemClasses = computed(() => ({
  active: props.isActive,
  'has-running-pty': props.isRunning,
  'cli-busy': props.isBusy,
  'needs-attention': props.isAttention,
  'response-ready': props.isResponseReady,
  'is-pinned': !!props.session.starred,
  'archived-item': !!props.session.archived,
  'is-terminal': props.session.type === 'terminal',
}));

</script>
