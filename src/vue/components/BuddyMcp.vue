<template>
  <section v-if="status" class="sbx-buddymcp">
    <header class="sbx-buddymcp__head">
      <span class="sbx-buddymcp__dot" :class="`is-${status.state}`"></span>
      <span class="sbx-buddymcp__title" data-tooltip="Lets agents outside the app use Buddy's tools">Buddy MCP</span>
      <code v-if="status.state === 'on'" class="sbx-buddymcp__address">{{ status.address }}</code>
      <SbSwitch :model-value="wanted" :disabled="busy" aria-label="Buddy MCP" @update:model-value="set" />
    </header>

    <template v-if="wanted">
      <div class="sbx-buddymcp__state" :class="{ 'is-error': status.state === 'error' }">{{ stateText }}</div>
      <div v-if="status.state === 'on'" class="sbx-buddymcp__copy">
        <button
          v-for="way in COPY"
          :key="way.id"
          type="button"
          class="sbx-buddymcp__btn"
          :data-tooltip="way.hint"
          @click="copy(way.id)"
        >
          <SbIcon :name="copied === way.id ? 'check' : 'copy'" :size="11" />
          {{ copied === way.id ? 'Copied' : way.label }}
        </button>
      </div>
      <div v-else-if="status.state === 'error'" class="sbx-buddymcp__copy">
        <button
          type="button"
          class="sbx-buddymcp__btn"
          data-tooltip="Connections copied before will need copying again"
          @click="changePort"
        >Use another port</button>
      </div>
    </template>
  </section>
</template>

<script setup>
// The switch for Buddy's MCP server, under the search on Buddy's tab — buddy-mcp.js.
import { ref, computed, onMounted, onBeforeUnmount } from 'vue';
import SbIcon from './SbIcon.vue';
import SbSwitch from './SbSwitch.vue';
import { relativeTime } from '../chat-text.js';

const COPY = [
  { id: 'command', label: 'For Claude Code', hint: 'Copy a command that adds it to Claude Code; run it in a terminal' },
  { id: 'json', label: 'JSON', hint: "Copy the mcpServers entry for any other client's config" },
];

const status = ref(null);
const busy = ref(false);
const copied = ref('');

const wanted = computed(() => status.value?.state !== 'off');

const stateText = computed(() => {
  const { state, error, lastUse } = status.value;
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
