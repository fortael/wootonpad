<template>
  <div v-if="status" class="sbx-buddymcp">
    <button
      type="button"
      class="sbx-buddymcp__switch"
      role="switch"
      :aria-checked="wanted"
      :disabled="busy"
      data-tooltip="Let agents outside the app use Buddy's tools"
      @click="set(!wanted)"
    >
      <span class="sbx-buddymcp__track"><span class="sbx-buddymcp__knob"></span></span>
      Buddy MCP
    </button>

    <span class="sbx-buddymcp__state" :class="`is-${status.state}`">
      <span class="sbx-buddymcp__dot"></span>{{ stateText }}
    </span>

    <template v-if="status.state === 'on'">
      <code class="sbx-buddymcp__address">{{ status.address }}</code>
      <button
        type="button"
        class="sbx-buddymcp__btn"
        data-tooltip="A command that adds it to Claude Code; run it in a terminal"
        @click="copy('command')"
      >
        <SbIcon :name="copied === 'command' ? 'check' : 'copy'" :size="11" />
        {{ copied === 'command' ? 'Copied' : 'Copy for Claude Code' }}
      </button>
      <button
        type="button"
        class="sbx-buddymcp__btn"
        data-tooltip="The mcpServers entry for any other client's config"
        @click="copy('json')"
      >
        <SbIcon :name="copied === 'json' ? 'check' : 'copy'" :size="11" />
        {{ copied === 'json' ? 'Copied' : 'Copy JSON' }}
      </button>
    </template>
    <button
      v-else-if="status.state === 'error'"
      type="button"
      class="sbx-buddymcp__btn"
      data-tooltip="Connections copied before will need copying again"
      @click="changePort"
    >Use another port</button>
  </div>
</template>

<script setup>
// The switch for Buddy's MCP server, under Buddy's composer — buddy-mcp.js.
import { ref, computed, onMounted, onBeforeUnmount } from 'vue';
import SbIcon from './SbIcon.vue';
import { relativeTime } from '../chat-text.js';

const status = ref(null);
const busy = ref(false);
const copied = ref('');

const wanted = computed(() => status.value?.state !== 'off');

const stateText = computed(() => {
  const { state, error, lastUse } = status.value;
  if (state === 'off') return 'Off';
  if (state === 'starting') return 'Starting…';
  if (state === 'error') return error;
  return lastUse ? `Running · used by ${lastUse.name || 'an agent'} ${relativeTime(lastUse.at)}` : 'Running';
});

async function run(call) {
  busy.value = true;
  try { status.value = await call(); } finally { busy.value = false; }
}
const set = enabled => run(() => window.api.buddyMcpSet(enabled));
const changePort = () => run(() => window.api.buddyMcpChangePort());

function copy(what) {
  navigator.clipboard?.writeText(status.value[what]);
  copied.value = what;
  setTimeout(() => { copied.value = ''; }, 1500);
}

let off = null;
onMounted(() => {
  off = window.api.onBuddyMcpChanged((next) => { status.value = next; });
  run(() => window.api.buddyMcpStatus());
});
onBeforeUnmount(() => off?.());
</script>
