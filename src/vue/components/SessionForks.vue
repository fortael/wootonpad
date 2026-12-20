<template>
  <!-- A session and, under it, the copies forked from the same conversation.
       Folded away they are a count on its meta line; a copy that is running,
       open or starred is on screen either way. -->
  <SessionItem
    :session="session"
    v-bind="state(session)"
    :fork-count="forks.length"
    :forks-open="open"
    :forks-fixed="!foldable"
    @open="$emit('open', session)"
    @toggle-forks="toggle"
  />
  <div v-if="shown.length" class="session-forks">
    <SessionItem
      v-for="s in shown"
      :key="s.sessionId"
      :session="s"
      v-bind="state(s)"
      @open="$emit('open', s)"
    />
  </div>
</template>

<script setup>
import { computed, ref } from 'vue';
import SessionItem from './SessionItem.vue';

const props = defineProps({
  session: { type: Object, required: true },
  forks: { type: Array, default: () => [] },
  // The list is narrowed to what was asked for: nothing found may be folded.
  showAll: Boolean,
  activePtyIds: { type: Set, required: true },
  activeSessionId: { type: String, default: null },
  sessionBusyState: { type: Map, required: true },
  attentionSessions: { type: Set, required: true },
  responseReadySessions: { type: Set, required: true },
});

defineEmits(['open']);

const STORE_KEY = 'expandedForks';

function stored() {
  try { return new Set(JSON.parse(sessionStorage.getItem(STORE_KEY) || '[]')); } catch { return new Set(); }
}

// By the conversation's name: which session stands for it can change.
const expanded = ref(stored().has(props.session.slug));

function toggle() {
  expanded.value = !expanded.value;
  const set = stored();
  if (expanded.value) set.add(props.session.slug); else set.delete(props.session.slug);
  try { sessionStorage.setItem(STORE_KEY, JSON.stringify([...set])); } catch { /* not remembered, still toggled */ }
}

const alwaysShown = s => props.showAll || !!s.starred
  || props.activePtyIds.has(s.sessionId) || props.activeSessionId === s.sessionId;

const foldable = computed(() => props.forks.some(s => !alwaysShown(s)));
const open = computed(() => expanded.value || !foldable.value);
const shown = computed(() => (open.value ? props.forks : props.forks.filter(alwaysShown)));

function state(s) {
  return {
    isActive: props.activeSessionId === s.sessionId,
    isRunning: props.activePtyIds.has(s.sessionId),
    isBusy: props.sessionBusyState.get(s.sessionId) || false,
    isAttention: props.attentionSessions.has(s.sessionId),
    isResponseReady: props.responseReadySessions.has(s.sessionId),
  };
}
</script>
