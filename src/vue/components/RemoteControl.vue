<template>
  <button
    ref="triggerRef"
    type="button"
    class="sbx-remote"
    :class="`is-${remote.state}`"
    :data-tooltip="open ? null : HINT[remote.state]"
    aria-label="Remote Control"
    :aria-expanded="open"
    @click.stop="toggle"
  >
    <SbIcon name="smartphone" :size="13" />
    <span v-if="LABEL[remote.state]">{{ LABEL[remote.state] }}</span>
  </button>

  <!-- Teleported: the control bar clips its overflow. -->
  <Teleport to="body">
    <div v-if="open" class="sbx-smenu sbx-remote__menu" :style="pos" role="menu" @click.stop @mousedown.stop>
      <p class="sbx-remote__text">
        <template v-if="remote.state === 'failed'"><span class="sbx-smenu__error">{{ remote.error }}</span></template>
        <template v-else-if="live">
          Open in the Claude app (Code tab) or on claude.ai, signed in as the account this session runs under.
          It stays reachable until the session stops.
        </template>
        <template v-else>
          See and steer this session from the Claude app and claude.ai. Its messages go through
          claude.ai, under the account it runs as.
        </template>
      </p>
      <div class="sbx-smenu__actions">
        <template v-if="live">
          <button v-if="remote.url" type="button" class="sbx-smenu__item" role="menuitem" @click="openLink">
            <SbIcon name="square-arrow-out-up-right" :size="13" tone="muted" /><span>Open on claude.ai</span>
          </button>
          <button v-if="remote.url" type="button" class="sbx-smenu__item" role="menuitem" @click="copyLink">
            <SbIcon :name="copied ? 'check' : 'copy'" :size="13" tone="muted" /><span>{{ copied ? 'Copied' : 'Copy link' }}</span>
          </button>
          <button type="button" class="sbx-smenu__item" role="menuitem" @click="set(false)">
            <SbIcon name="x" :size="13" tone="muted" /><span>Turn off</span>
          </button>
        </template>
        <button
          v-else
          type="button"
          class="sbx-smenu__item"
          role="menuitem"
          :disabled="remote.state === 'starting'"
          @click="set(true)"
        >
          <SbIcon name="smartphone" :size="13" tone="muted" />
          <span>{{ remote.state === 'starting' ? 'Connecting…' : remote.state === 'failed' ? 'Try again' : 'Turn on Remote Control' }}</span>
        </button>
      </div>
    </div>
  </Teleport>
</template>

<script setup>
// Remote Control for one SDK session: the switch in the chat's control bar and
// the link it gives. The state is main's — see sdk-session.js — because the
// session outlives this view; it is read on mount and on every change the CLI
// reports.
import { ref, computed, nextTick, onMounted, onBeforeUnmount } from 'vue';
import SbIcon from './SbIcon.vue';

const props = defineProps({
  sessionId: { type: String, required: true },
  // What the session is called on the other side.
  name: { type: String, default: '' },
});

const LABEL = { starting: 'Connecting…', on: 'Remote', reconnecting: 'Reconnecting…', failed: 'Remote off' };
const HINT = {
  off: 'Remote Control: use this session from your phone',
  starting: 'Connecting to claude.ai',
  on: 'This session is open to your Claude app',
  reconnecting: 'The connection to claude.ai dropped; trying again',
  failed: 'Remote Control is off: click to see why',
};

const remote = ref({ state: 'off', url: '', error: '' });
const live = computed(() => remote.value.state === 'on' || remote.value.state === 'reconnecting');

async function refresh() {
  const id = props.sessionId;
  const state = await window.api.sdkRemoteState(id).catch(() => null);
  if (state && props.sessionId === id) remote.value = state;
}

async function set(enabled) {
  if (!enabled) close();
  remote.value = { state: enabled ? 'starting' : 'off', url: '', error: '' };
  const id = props.sessionId;
  const state = await window.api.sdkSetRemote(id, enabled, props.name).catch(() => null);
  if (props.sessionId !== id) return;
  remote.value = state || { state: 'failed', url: '', error: 'Could not reach the session.' };
  if (open.value) place();
}

// ── The menu ──────────────────────────────────────────────────────
const open = ref(false);
const triggerRef = ref(null);
const pos = ref({});

/** Above the button, grown upward: the bar is the bottom edge of the window. */
function place() {
  const rect = triggerRef.value?.getBoundingClientRect();
  if (!rect) return;
  pos.value = {
    left: Math.min(rect.left, window.innerWidth - 288) + 'px',
    bottom: window.innerHeight - rect.top + 6 + 'px',
    width: '280px',
  };
}

function toggle() {
  if (open.value) { close(); return; }
  open.value = true;
  nextTick(place);
  document.addEventListener('mousedown', close);
  window.addEventListener('resize', close);
}

function close() {
  open.value = false;
  document.removeEventListener('mousedown', close);
  window.removeEventListener('resize', close);
}

function openLink() {
  window.api.openExternal(remote.value.url);
  close();
}

const copied = ref(false);
function copyLink() {
  navigator.clipboard?.writeText(remote.value.url);
  copied.value = true;
  setTimeout(() => { copied.value = false; }, 1500);
}

let off = null;
onMounted(() => {
  refresh();
  off = window.api.onSdkMessage((id, message) => {
    if (id === props.sessionId && message?.subtype === 'bridge_state') refresh();
  });
});
onBeforeUnmount(() => { off?.(); close(); });
</script>
